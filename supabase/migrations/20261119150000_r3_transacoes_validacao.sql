-- =====================================================================
-- Fase R3 — Regras transacionais e validação no servidor
-- (docs/PLANO-CORRECOES.md; problemas M4, M5, M6, M7, M8, M9, M10, M11,
--  M22, B7, B8 de docs/ANALISE_FUNCIONAL.md §10)
--
--  1) Inventário: início numa função (uma só contagem aberta por armazém),
--     hora da contagem por linha, acerto que desconta os movimentos feitos
--     durante a contagem, código de confirmação gasto só depois de validar
--  2) Funcionários: criar/alterar numa só transação; PIN único com trinco
--  3) Entradas manuais sem duplicados (id de operação, como as saídas)
--  4) Faturas: ≥ 1 linha confirmada e validações do QR no servidor; unidade
--     explícita por linha (compra/stock)
--  5) Anular fatura que deixa stock negativo: só com confirmação explícita
--  6) Produtos com movimentos: armazém, fatores e unidade de stock fixos
--  7) Restrições: stock mínimo ≥ 0, IVA 0–100, mín. < máx. nos equipamentos,
--     frequência das tarefas, NIF de fornecedor válido e único
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Inventário
-- ---------------------------------------------------------------------
ALTER TABLE public.inventory_count_lines ADD COLUMN IF NOT EXISTS counted_at timestamptz;

-- Uma só contagem aberta por armazém. Contagens abertas repetidas (possíveis
-- antes, por pedidos em simultâneo) e ainda sem nada contado são apagadas;
-- se sobrar alguma repetida com contagens, a migração para e pede decisão.
DO $$
BEGIN
  DELETE FROM public.inventory_counts c
   WHERE c.closed_at IS NULL
     AND EXISTS (SELECT 1 FROM public.inventory_counts o
                  WHERE o.warehouse_id = c.warehouse_id AND o.closed_at IS NULL
                    AND (o.started_at, o.id) < (c.started_at, c.id))
     AND NOT EXISTS (SELECT 1 FROM public.inventory_count_lines l WHERE l.count_id = c.id AND l.counted IS NOT NULL);
  IF EXISTS (SELECT warehouse_id FROM public.inventory_counts WHERE closed_at IS NULL GROUP BY warehouse_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Há armazéns com mais de uma contagem de inventário aberta e já com quantidades: feche ou apague as repetidas antes desta migração.';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS inventory_counts_one_open_per_warehouse
  ON public.inventory_counts (warehouse_id) WHERE closed_at IS NULL;

/** Inicia (ou retoma) a contagem de um armazém, com o stock teórico congelado. */
CREATE OR REPLACE FUNCTION public.start_inventory(_warehouse_id uuid, _note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  open_id uuid;
  new_id uuid;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('inventory:' || _warehouse_id));

  SELECT id INTO open_id FROM public.inventory_counts WHERE warehouse_id = _warehouse_id AND closed_at IS NULL;
  IF open_id IS NOT NULL THEN
    RETURN jsonb_build_object('countId', open_id, 'reused', true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE warehouse_id = _warehouse_id AND active) THEN
    RAISE EXCEPTION 'Este armazém não tem produtos ativos';
  END IF;

  INSERT INTO public.inventory_counts (warehouse_id, staff_id, note)
  VALUES (_warehouse_id, me, NULLIF(trim(_note), ''))
  RETURNING id INTO new_id;

  INSERT INTO public.inventory_count_lines (count_id, product_id, theoretical)
  SELECT new_id, p.id, COALESCE(SUM(m.quantity), 0)
    FROM public.products p
    LEFT JOIN public.stock_movements m ON m.product_id = p.id
   WHERE p.warehouse_id = _warehouse_id AND p.active
   GROUP BY p.id;

  RETURN jsonb_build_object('countId', new_id, 'reused', false);
END $$;
REVOKE ALL ON FUNCTION public.start_inventory(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_inventory(uuid, text) TO authenticated;

/** Movimentos de um produto depois do início da contagem e até à hora indicada. */
CREATE OR REPLACE FUNCTION public.inventory_moves_since(_product_id uuid, _from timestamptz, _to timestamptz)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT COALESCE(SUM(quantity), 0) FROM public.stock_movements
   WHERE product_id = _product_id AND created_at > _from AND created_at <= _to
$$;

/**
 * Grava a quantidade contada. A diferença é contado − (teórico + movimentos
 * feitos desde o início da contagem até agora): saídas e entradas registadas
 * durante a contagem não contam como quebra ou sobra.
 */
CREATE OR REPLACE FUNCTION public.save_count_line(_line_id uuid, _counted numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  l record;
  expected numeric;
  diff numeric;
  at timestamptz := clock_timestamp();
BEGIN
  IF public.current_staff_id() IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  IF _counted IS NOT NULL AND (_counted < 0 OR _counted > 1000000) THEN
    RAISE EXCEPTION 'Quantidade contada inválida';
  END IF;
  SELECT cl.id, cl.product_id, cl.theoretical, c.started_at, c.closed_at INTO l
    FROM public.inventory_count_lines cl JOIN public.inventory_counts c ON c.id = cl.count_id
   WHERE cl.id = _line_id FOR UPDATE OF cl;
  IF NOT FOUND THEN RAISE EXCEPTION 'Linha não encontrada'; END IF;
  IF l.closed_at IS NOT NULL THEN RAISE EXCEPTION 'Este inventário já está fechado'; END IF;

  IF _counted IS NULL THEN
    UPDATE public.inventory_count_lines SET counted = NULL, difference = NULL, counted_at = NULL WHERE id = _line_id;
    RETURN jsonb_build_object('difference', NULL, 'expected', NULL);
  END IF;
  expected := l.theoretical + public.inventory_moves_since(l.product_id, l.started_at, at);
  diff := _counted - expected;
  UPDATE public.inventory_count_lines SET counted = _counted, difference = diff, counted_at = at WHERE id = _line_id;
  RETURN jsonb_build_object('difference', diff, 'expected', expected);
END $$;
REVOKE ALL ON FUNCTION public.save_count_line(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_count_line(uuid, numeric) TO authenticated;

DROP FUNCTION IF EXISTS public.close_inventory(uuid, uuid);
CREATE OR REPLACE FUNCTION public.close_inventory(_count_id uuid, _step_up uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  c record;
  n_counted integer;
  n_adjusted integer;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  SELECT id, warehouse_id, started_at, closed_at INTO c FROM public.inventory_counts WHERE id = _count_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inventário não encontrado'; END IF;
  IF c.closed_at IS NOT NULL THEN RAISE EXCEPTION 'Este inventário já está fechado'; END IF;
  -- M22: o código só é gasto depois das validações.
  PERFORM public.step_up_consume(_step_up, 'close_inventory');

  SELECT count(*) INTO n_counted FROM public.inventory_count_lines
   WHERE count_id = _count_id AND inventory_count_lines.counted IS NOT NULL;

  -- M5: acerto = contado − (teórico + movimentos entre o início e a hora da contagem da linha).
  UPDATE public.inventory_count_lines l
     SET difference = l.counted - (l.theoretical + public.inventory_moves_since(l.product_id, c.started_at, COALESCE(l.counted_at, now())))
   WHERE l.count_id = _count_id AND l.counted IS NOT NULL;

  PERFORM set_config('app.stock_write', 'on', true);
  INSERT INTO public.stock_movements
    (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, batch_id, note)
  SELECT l.product_id, c.warehouse_id, 'ajuste', l.difference, abs(l.difference), p.stock_unit, me, _count_id,
         'Inventário físico — acerto de ' || CASE WHEN l.difference > 0 THEN 'sobra' ELSE 'quebra' END
    FROM public.inventory_count_lines l JOIN public.products p ON p.id = l.product_id
   WHERE l.count_id = _count_id AND l.counted IS NOT NULL AND l.difference <> 0;
  GET DIAGNOSTICS n_adjusted = ROW_COUNT;

  PERFORM set_config('app.inventory_close', 'on', true);
  UPDATE public.inventory_counts SET closed_at = now() WHERE id = _count_id;
  RETURN jsonb_build_object('counted', n_counted, 'adjusted', n_adjusted);
END $$;
REVOKE ALL ON FUNCTION public.close_inventory(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_inventory(uuid, uuid) TO authenticated;

-- ---------------------------------------------------------------------
-- 2) Funcionários (só a chave de serviço; o código de confirmação é gasto antes, pelo servidor)
-- ---------------------------------------------------------------------
/** Cria o funcionário, os papéis e o código provisório numa só transação. */
CREATE OR REPLACE FUNCTION public.admin_create_staff(_name text, _roles public.app_role[], _phone text DEFAULT NULL, _hours integer DEFAULT 72)
RETURNS TABLE (staff_id uuid, staff_name text, code text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE new_id uuid;
BEGIN
  IF length(trim(COALESCE(_name, ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Nome inválido (2 a 80 caracteres)'; END IF;
  IF COALESCE(array_length(_roles, 1), 0) = 0 THEN RAISE EXCEPTION 'Escolha pelo menos um perfil'; END IF;

  INSERT INTO public.staff (name, pin_hash, must_change_pin, phone)
  VALUES (trim(_name), extensions.crypt(gen_random_uuid()::text, extensions.gen_salt('bf')), true, NULLIF(_phone, ''))
  RETURNING id INTO new_id;
  INSERT INTO public.user_roles (staff_id, role) SELECT DISTINCT new_id, r FROM unnest(_roles) r;

  RETURN QUERY SELECT * FROM public.issue_provisional_pins(ARRAY[new_id], _hours);
END $$;
REVOKE ALL ON FUNCTION public.admin_create_staff(text, public.app_role[], text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_create_staff(text, public.app_role[], text, integer) TO service_role;

/**
 * Altera nome, estado, telemóvel e papéis numa só transação.
 * Nunca deixa a instituição sem um responsável ativo (serializado com um trinco).
 * Argumentos NULL = não alterar; _set_phone = true para gravar _phone (NULL apaga).
 */
CREATE OR REPLACE FUNCTION public.admin_update_staff(
  _staff_id uuid, _name text DEFAULT NULL, _active boolean DEFAULT NULL,
  _roles public.app_role[] DEFAULT NULL, _phone text DEFAULT NULL, _set_phone boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  is_admin boolean;
  loses boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('staff:admin'));
  IF NOT EXISTS (SELECT 1 FROM public.staff WHERE id = _staff_id) THEN RAISE EXCEPTION 'Funcionário não encontrado'; END IF;
  IF _name IS NOT NULL AND length(trim(_name)) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Nome inválido (2 a 80 caracteres)'; END IF;
  IF _roles IS NOT NULL AND COALESCE(array_length(_roles, 1), 0) = 0 THEN RAISE EXCEPTION 'Escolha pelo menos um perfil'; END IF;

  is_admin := EXISTS (SELECT 1 FROM public.user_roles WHERE staff_id = _staff_id AND role = 'responsavel');
  loses := is_admin AND (_active IS FALSE OR (_roles IS NOT NULL AND NOT ('responsavel' = ANY (_roles))));
  IF loses AND NOT EXISTS (
    SELECT 1 FROM public.user_roles r JOIN public.staff s ON s.id = r.staff_id
     WHERE r.role = 'responsavel' AND s.active AND s.id <> _staff_id) THEN
    RAISE EXCEPTION 'Tem de existir pelo menos um responsável ativo.';
  END IF;

  UPDATE public.staff
     SET name = COALESCE(trim(_name), name),
         active = COALESCE(_active, active),
         phone = CASE WHEN _set_phone THEN NULLIF(_phone, '') ELSE phone END
   WHERE id = _staff_id;

  IF _roles IS NOT NULL THEN
    INSERT INTO public.user_roles (staff_id, role) SELECT DISTINCT _staff_id, r FROM unnest(_roles) r
    ON CONFLICT (staff_id, role) DO NOTHING;
    DELETE FROM public.user_roles WHERE staff_id = _staff_id AND NOT (role = ANY (_roles));
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.admin_update_staff(uuid, text, boolean, public.app_role[], text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_staff(uuid, text, boolean, public.app_role[], text, boolean) TO service_role;

/** Muda o PIN do próprio (chamado pelo servidor). Devolve false se o PIN já for de outra pessoa. */
CREATE OR REPLACE FUNCTION public.change_staff_pin(_staff_id uuid, _pin text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF _pin !~ '^\d{6}$' THEN RAISE EXCEPTION 'O PIN deve ter 6 dígitos'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('staff:pins'));
  IF public.pin_in_use(_pin, _staff_id) THEN RETURN false; END IF;
  UPDATE public.staff
     SET pin_hash = extensions.crypt(_pin, extensions.gen_salt('bf')), must_change_pin = false, pin_provisional_expires_at = NULL
   WHERE id = _staff_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário não encontrado'; END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.change_staff_pin(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_staff_pin(uuid, text) TO service_role;

-- ---------------------------------------------------------------------
-- 3) Entradas manuais com id de operação (reenvios não duplicam)
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.register_entry(uuid, numeric, text, numeric, uuid, text, text, date, jsonb);
CREATE OR REPLACE FUNCTION public.register_entry(
  _product_id uuid, _quantity numeric, _unit text DEFAULT 'purchase',
  _unit_price numeric DEFAULT NULL, _supplier_id uuid DEFAULT NULL, _note text DEFAULT NULL,
  _lot text DEFAULT NULL, _expiry date DEFAULT NULL, _haccp jsonb DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  p record;
  factor numeric;
  qty_stock numeric;
  movement_id uuid;
  findings jsonb := '[]'::jsonb;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão para registar entradas' USING ERRCODE = '42501';
  END IF;
  prev := public.client_op_begin(_client_op_id, me, 'entry');
  IF prev IS NOT NULL THEN RETURN prev; END IF;

  IF _quantity IS NULL OR _quantity <= 0 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;
  IF _haccp IS NULL THEN RAISE EXCEPTION 'Falta a verificação HACCP da receção'; END IF;
  IF _unit NOT IN ('purchase', 'stock') THEN RAISE EXCEPTION 'Unidade inválida'; END IF;

  SELECT id, warehouse_id, purchase_to_stock, purchase_unit, stock_unit, refrigerated, requires_lot, requires_expiry, active
    INTO p FROM public.products WHERE id = _product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado'; END IF;
  IF NOT p.active THEN RAISE EXCEPTION 'Este produto está inativo'; END IF;

  IF p.requires_lot AND NULLIF(trim(_lot), '') IS NULL THEN RAISE EXCEPTION 'Este produto exige lote'; END IF;
  IF p.requires_expiry AND _expiry IS NULL THEN RAISE EXCEPTION 'Este produto exige data de validade'; END IF;
  IF p.refrigerated AND (_haccp->>'transportTemperature') IS NULL
     AND NOT COALESCE((_haccp->>'temperatureUnknown')::boolean, false) THEN
    RAISE EXCEPTION 'Produto refrigerado exige temperatura de transporte (ou marque «sem informação»)';
  END IF;

  PERFORM set_config('app.stock_write', 'on', true);
  factor := CASE WHEN _unit = 'purchase' THEN COALESCE(NULLIF(p.purchase_to_stock, 0), 1) ELSE 1 END;
  qty_stock := _quantity * factor;

  INSERT INTO public.stock_movements
    (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
     supplier_id, unit_price, note, lot, expiry_date, client_op_id)
  VALUES
    (p.id, p.warehouse_id, 'entrada', qty_stock, _quantity,
     CASE WHEN _unit = 'purchase' THEN p.purchase_unit ELSE p.stock_unit END, me,
     _supplier_id, CASE WHEN _unit_price IS NULL THEN NULL ELSE _unit_price / factor END,
     NULLIF(trim(_note), ''), NULLIF(trim(_lot), ''), _expiry, _client_op_id)
  RETURNING id INTO movement_id;

  IF _unit_price IS NOT NULL THEN
    UPDATE public.products SET last_price = _unit_price / factor WHERE id = p.id;
  END IF;

  findings := public.haccp_create_reception(movement_id, NULL, p.id, _supplier_id, me,
    p.refrigerated, _lot, _expiry, _haccp);

  RETURN public.client_op_finish(_client_op_id, jsonb_build_object('quantityStock', qty_stock, 'findings', findings));
END $$;
REVOKE ALL ON FUNCTION public.register_entry(uuid, numeric, text, numeric, uuid, text, text, date, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_entry(uuid, numeric, text, numeric, uuid, text, text, date, jsonb, uuid) TO authenticated;

-- ---------------------------------------------------------------------
-- 5) Anular fatura: se deixar stock negativo, recusa com a lista (HINT
--    'stock_negativo', DETAIL em JSON) até ser confirmado (_accept_negative).
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cancel_invoice(uuid, text, uuid);
CREATE OR REPLACE FUNCTION public.cancel_invoice(_invoice_id uuid, _reason text, _step_up uuid, _accept_negative boolean DEFAULT false)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  inv record;
  me uuid := public.current_staff_id();
  n integer := 0;
  pid uuid;
  negatives jsonb;
  names text;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão para anular faturas' USING ERRCODE = '42501';
  END IF;

  SELECT id, status, accounting_export_id, invoice_number INTO inv
  FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fatura não encontrada'; END IF;
  IF inv.accounting_export_id IS NOT NULL THEN
    RAISE EXCEPTION 'Fatura já enviada para a contabilidade; não pode ser anulada';
  END IF;
  IF inv.status = 'anulada' THEN RAISE EXCEPTION 'Esta fatura já está anulada'; END IF;

  -- Mesmos trincos das saídas: o stock não muda enquanto se decide.
  FOR pid IN SELECT DISTINCT product_id FROM public.stock_movements WHERE invoice_id = _invoice_id AND type = 'entrada' ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtext(pid::text));
  END LOOP;

  SELECT jsonb_agg(jsonb_build_object('product', p.name, 'unit', p.stock_unit,
                                      'stock', trim_scale(s.stock), 'after', trim_scale(s.stock - e.qty)) ORDER BY p.name),
         string_agg(format('%s (fica com %s %s)', p.name, trim_scale(s.stock - e.qty), p.stock_unit), '; ' ORDER BY p.name)
    INTO negatives, names
    FROM (SELECT m.product_id, SUM(m.quantity) AS qty FROM public.stock_movements m
           WHERE m.invoice_id = _invoice_id AND m.type = 'entrada'
             AND NOT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_movement_id = m.id)
           GROUP BY m.product_id) e
    JOIN public.products p ON p.id = e.product_id
    CROSS JOIN LATERAL (SELECT COALESCE(SUM(quantity), 0) AS stock FROM public.stock_movements WHERE product_id = e.product_id) s
   WHERE s.stock - e.qty < 0;

  IF negatives IS NOT NULL AND NOT COALESCE(_accept_negative, false) THEN
    RAISE EXCEPTION 'A anulação deixa stock negativo em: %. Confirme para anular na mesma.', names
      USING ERRCODE = 'P0001', HINT = 'stock_negativo', DETAIL = negatives::text;
  END IF;

  -- Só a anulação de faturas confirmadas (que estorna stock) exige o código; um rascunho descarta-se.
  IF inv.status = 'confirmada' THEN
    PERFORM public.step_up_consume(_step_up, 'cancel_invoice');
  END IF;

  PERFORM set_config('app.stock_write', 'on', true);
  INSERT INTO public.stock_movements
    (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
     supplier_id, invoice_id, lot, expiry_date, unit_price, reverses_movement_id, note)
  SELECT m.product_id, m.warehouse_id, 'ajuste', -m.quantity, m.input_quantity, m.input_unit, me,
         m.supplier_id, m.invoice_id, m.lot, m.expiry_date, m.unit_price, m.id,
         'Anulação da fatura' || COALESCE(' ' || inv.invoice_number, '')
           || COALESCE(' — ' || NULLIF(trim(_reason), ''), '')
           || CASE WHEN negatives IS NOT NULL THEN ' (stock negativo aceite)' ELSE '' END
  FROM public.stock_movements m
  WHERE m.invoice_id = _invoice_id
    AND m.type = 'entrada'
    AND NOT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_movement_id = m.id);
  GET DIAGNOSTICS n = ROW_COUNT;

  PERFORM set_config('app.invoice_status_change', 'on', true);
  UPDATE public.invoices SET status = 'anulada', updated_at = now() WHERE id = _invoice_id;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.cancel_invoice(uuid, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_invoice(uuid, text, uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------------
-- 6) Produtos com movimentos: armazém, fatores de conversão e unidade de stock fixos
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.product_conversion_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF (NEW.warehouse_id, NEW.purchase_to_stock, NEW.stock_to_consumption, NEW.stock_unit)
     IS DISTINCT FROM (OLD.warehouse_id, OLD.purchase_to_stock, OLD.stock_to_consumption, OLD.stock_unit)
     AND EXISTS (SELECT 1 FROM public.stock_movements WHERE product_id = OLD.id) THEN
    RAISE EXCEPTION 'Este produto já tem movimentos: o armazém, a unidade de stock e os fatores de conversão não podem mudar. Crie um produto novo e desative este.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS product_conversion_guard ON public.products;
CREATE TRIGGER product_conversion_guard BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.product_conversion_guard();

-- ---------------------------------------------------------------------
-- 7) Restrições de valores (NOT VALID: só para dados novos/alterados)
-- ---------------------------------------------------------------------
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_min_stock_nonneg;
ALTER TABLE public.products ADD CONSTRAINT products_min_stock_nonneg CHECK (min_stock >= 0) NOT VALID;
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_vat_rate_range;
ALTER TABLE public.products ADD CONSTRAINT products_vat_rate_range CHECK (vat_rate BETWEEN 0 AND 100) NOT VALID;
ALTER TABLE public.equipment DROP CONSTRAINT IF EXISTS equipment_temp_range;
ALTER TABLE public.equipment ADD CONSTRAINT equipment_temp_range CHECK (min_temp < max_temp) NOT VALID;
ALTER TABLE public.cleaning_tasks DROP CONSTRAINT IF EXISTS cleaning_tasks_frequency_check;
ALTER TABLE public.cleaning_tasks ADD CONSTRAINT cleaning_tasks_frequency_check CHECK (frequency IN ('diaria', 'semanal', 'mensal')) NOT VALID;

-- NIF de fornecedor: guardado normalizado, válido e sem repetições
-- (trigger em vez de índice único: não falha por repetidos antigos).
CREATE OR REPLACE FUNCTION public.supplier_nif_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE other text;
BEGIN
  NEW.nif := public.normalize_nif(NEW.nif);
  IF TG_OP = 'UPDATE' AND NEW.nif IS NOT DISTINCT FROM public.normalize_nif(OLD.nif) THEN RETURN NEW; END IF;
  IF NEW.nif IS NOT NULL THEN
    IF NOT public.nif_is_valid(NEW.nif) THEN
      RAISE EXCEPTION 'O NIF % não é válido', NEW.nif USING ERRCODE = '23514';
    END IF;
    SELECT name INTO other FROM public.suppliers
     WHERE id <> NEW.id AND public.normalize_nif(nif) = NEW.nif LIMIT 1;
    IF other IS NOT NULL THEN
      RAISE EXCEPTION 'Já existe o fornecedor «%» com o NIF %', other, NEW.nif USING ERRCODE = '23505';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS supplier_nif_guard ON public.suppliers;
CREATE TRIGGER supplier_nif_guard BEFORE INSERT OR UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION public.supplier_nif_guard();

-- ---------------------------------------------------------------------
-- 4) Faturas e trinco dos PINs (funções da R1, com as linhas marcadas)
-- ---------------------------------------------------------------------
-- confirm_invoice (versão da R1 + M9/M10)
CREATE OR REPLACE FUNCTION public.confirm_invoice(
  _invoice_id uuid, _header jsonb, _items jsonb, _haccp jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  inv record;
  it jsonb;
  p record;
  supplier uuid := NULLIF(_header->>'supplierId', '')::uuid;
  new_sup jsonb := _header->'newSupplier';
  new_name text;
  new_nif text;
  qr jsonb;
  qr_nif text;
  sup_nif text;
  hdr_number text;
  hdr_date date;
  hdr_total numeric;
  num text;
  dup record;
  qty numeric;
  factor numeric;
  unit_price numeric;
  price_stock numeric;
  movement_id uuid;
  d_norm text;
  n integer := 0;
  supplier_created boolean := false;
  findings jsonb := '[]'::jsonb;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão para confirmar faturas' USING ERRCODE = '42501';
  END IF;

  SELECT id, status, qr_data INTO inv FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fatura não encontrada'; END IF;
  IF inv.status = 'confirmada' THEN RAISE EXCEPTION 'Fatura já confirmada'; END IF;
  IF inv.status = 'anulada' THEN RAISE EXCEPTION 'Fatura anulada'; END IF;
  IF _haccp IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(_items) e WHERE e->>'status' = 'confirmado') THEN
    RAISE EXCEPTION 'Falta a verificação HACCP da receção';
  END IF;

  -- Dados oficiais do QR da AT: têm prioridade sobre o que foi escrito/lido.
  qr := inv.qr_data;
  IF qr IS NOT NULL THEN
    IF qr->>'documentType' IN ('NC', 'ND') THEN
      RAISE EXCEPTION 'Notas de crédito e de débito não dão entrada de stock';
    END IF;
    IF qr->>'documentStatus' = 'A' THEN
      RAISE EXCEPTION 'O documento está anulado pelo emitente';
    END IF;
    -- M10: as validações do QR também no servidor (antes só no ecrã).
    IF NOT public.nif_is_valid(qr->>'issuerNif') THEN
      RAISE EXCEPTION 'O NIF do emitente no código QR (%) não é válido', qr->>'issuerNif';
    END IF;
    IF NULLIF(trim(qr->>'number'), '') IS NULL THEN RAISE EXCEPTION 'O código QR não tem o n.º do documento'; END IF;
    IF public.safe_date(qr->>'date') IS NULL THEN RAISE EXCEPTION 'O código QR não tem a data do documento'; END IF;
    IF NULLIF(qr->>'total', '') IS NULL THEN RAISE EXCEPTION 'O código QR não tem o total do documento'; END IF;
    qr_nif := public.normalize_nif(qr->>'issuerNif');
  END IF;
  hdr_number := COALESCE(NULLIF(trim(qr->>'number'), ''), NULLIF(trim(_header->>'invoiceNumber'), ''));
  hdr_date := COALESCE(public.safe_date(qr->>'date'), NULLIF(_header->>'invoiceDate', '')::date);
  hdr_total := COALESCE(NULLIF(qr->>'total', '')::numeric, NULLIF(_header->>'totalAmount', '')::numeric);
  num := public.normalize_invoice_number(hdr_number);

  -- Fornecedor: escolhido, ou novo (reutiliza um existente com o mesmo NIF).
  IF supplier IS NULL AND new_sup IS NOT NULL AND jsonb_typeof(new_sup) = 'object' THEN
    new_name := NULLIF(trim(new_sup->>'name'), '');
    new_nif := COALESCE(qr_nif, public.normalize_nif(new_sup->>'nif'));
    IF new_name IS NULL THEN RAISE EXCEPTION 'Indique o nome do fornecedor novo'; END IF;
    IF new_nif IS NOT NULL AND NOT public.nif_is_valid(new_nif) THEN
      RAISE EXCEPTION 'O NIF % do fornecedor não é válido. Corrija-o ou deixe-o em branco.', new_nif;
    END IF;
    supplier := public.match_supplier(new_name, new_nif);
    IF supplier IS NOT NULL THEN
      UPDATE public.suppliers SET nif = new_nif WHERE id = supplier AND nif IS NULL AND new_nif IS NOT NULL;
    ELSE
      INSERT INTO public.suppliers (name, nif) VALUES (new_name, new_nif) RETURNING id INTO supplier;
      supplier_created := true;
    END IF;
  END IF;

  -- O fornecedor tem de ser o emitente indicado no QR.
  IF qr_nif IS NOT NULL THEN
    IF supplier IS NULL THEN
      RAISE EXCEPTION 'Indique o fornecedor da fatura (NIF % no código QR)', qr_nif;
    END IF;
    SELECT public.normalize_nif(nif) INTO sup_nif FROM public.suppliers WHERE id = supplier;
    IF sup_nif IS NULL THEN
      UPDATE public.suppliers SET nif = qr_nif WHERE id = supplier;
    ELSIF sup_nif <> qr_nif THEN
      RAISE EXCEPTION 'O fornecedor escolhido tem o NIF %, mas o código QR da fatura indica %', sup_nif, qr_nif;
    END IF;
  END IF;

  -- Fatura duplicada (o lock evita duas confirmações em simultâneo).
  IF num IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('invoice:' || num));
    SELECT * INTO dup FROM public.find_duplicate_invoice(_invoice_id, num, supplier, NULL) f
     WHERE f.status = 'confirmada' LIMIT 1;
    IF dup.id IS NOT NULL THEN
      RAISE EXCEPTION 'Fatura duplicada: a fatura % de % já foi confirmada (ficheiro «%»).',
        dup.invoice_number, COALESCE(dup.supplier_name, 'fornecedor desconhecido'), dup.file_name;
    END IF;
  END IF;

  -- M10: pelo menos uma linha a dar entrada (depois das validações do documento e do fornecedor).
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(_items, '[]'::jsonb)) e WHERE e->>'status' = 'confirmado') THEN
    RAISE EXCEPTION 'Marque pelo menos uma linha para dar entrada (estado «Confirmar»)';
  END IF;

  -- Validar tudo antes de escrever.
  FOR it IN SELECT * FROM jsonb_array_elements(_items) WHERE value->>'status' = 'confirmado' LOOP
    IF NULLIF(it->>'productId', '') IS NULL THEN
      RAISE EXCEPTION 'A linha «%» está confirmada mas não tem produto associado', it->>'description';
    END IF;
    SELECT name, refrigerated, requires_lot, requires_expiry INTO p
      FROM public.products WHERE id = (it->>'productId')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado (linha «%»)', it->>'description'; END IF;
    IF it->>'unitKind' IS NOT NULL AND it->>'unitKind' NOT IN ('purchase', 'stock') THEN
      RAISE EXCEPTION 'Unidade inválida na linha «%»', it->>'description';
    END IF;
    IF COALESCE((it->>'quantity')::numeric, 0) <= 0 THEN
      RAISE EXCEPTION 'Quantidade inválida em «%»', p.name;
    END IF;
    IF p.requires_lot AND NULLIF(trim(it->>'lot'), '') IS NULL THEN
      RAISE EXCEPTION '«%» exige lote', p.name;
    END IF;
    IF p.requires_expiry AND NULLIF(it->>'expiryDate', '') IS NULL THEN
      RAISE EXCEPTION '«%» exige data de validade', p.name;
    END IF;
    IF p.refrigerated AND _haccp IS NOT NULL AND (_haccp->>'transportTemperature') IS NULL
       AND NOT COALESCE((_haccp->>'temperatureUnknown')::boolean, false) THEN
      RAISE EXCEPTION 'Há produtos refrigerados: indique a temperatura de transporte (ou marque «sem informação»)';
    END IF;
  END LOOP;

  PERFORM set_config('app.invoice_status_change', 'on', true);
  PERFORM set_config('app.stock_write', 'on', true);
  UPDATE public.invoices SET
    supplier_id = supplier,
    invoice_number = hdr_number,
    invoice_date = hdr_date,
    total_amount = hdr_total,
    status = 'confirmada',
    updated_at = now()
  WHERE id = _invoice_id;

  FOR it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    UPDATE public.invoice_items SET
      product_id = NULLIF(it->>'productId', '')::uuid,
      description = trim(it->>'description'),
      quantity = (it->>'quantity')::numeric,
      unit = it->>'unit',
      unit_price = NULLIF(it->>'unitPrice', '')::numeric,
      total_price = NULLIF(it->>'totalPrice', '')::numeric,
      lot = NULLIF(trim(it->>'lot'), ''),
      expiry_date = NULLIF(it->>'expiryDate', '')::date,
      status = it->>'status'
    WHERE id = (it->>'itemId')::uuid AND invoice_id = _invoice_id;

    CONTINUE WHEN it->>'status' <> 'confirmado';

    SELECT id, warehouse_id, purchase_to_stock, purchase_unit, stock_unit, refrigerated INTO p
      FROM public.products WHERE id = (it->>'productId')::uuid;
    qty := (it->>'quantity')::numeric;
    -- M9: a unidade vem explícita do ecrã (compra ou stock); sem ela, compara-se o texto (como antes).
    factor := CASE
      WHEN it->>'unitKind' = 'purchase' THEN COALESCE(NULLIF(p.purchase_to_stock, 0), 1)
      WHEN it->>'unitKind' = 'stock' THEN 1
      WHEN public.normalize_unit(it->>'unit') = public.normalize_unit(p.purchase_unit) THEN COALESCE(NULLIF(p.purchase_to_stock, 0), 1)
      ELSE 1 END;
    unit_price := COALESCE(NULLIF(it->>'unitPrice', '')::numeric,
                           NULLIF(it->>'totalPrice', '')::numeric / qty);
    price_stock := unit_price / factor;

    INSERT INTO public.stock_movements
      (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
       supplier_id, invoice_id, unit_price, lot, expiry_date)
    VALUES
      (p.id, p.warehouse_id, 'entrada', qty * factor, qty,
       CASE it->>'unitKind' WHEN 'purchase' THEN p.purchase_unit WHEN 'stock' THEN p.stock_unit
            ELSE COALESCE(NULLIF(it->>'unit', ''), p.purchase_unit) END, me,
       supplier, _invoice_id, price_stock, NULLIF(trim(it->>'lot'), ''), NULLIF(it->>'expiryDate', '')::date)
    RETURNING id INTO movement_id;
    n := n + 1;

    IF price_stock IS NOT NULL THEN
      UPDATE public.products SET last_price = price_stock WHERE id = p.id;
    END IF;

    -- Memorizar: esta descrição deste fornecedor corresponde a este produto.
    d_norm := public.normalize_text(it->>'description');
    IF d_norm <> '' THEN
      INSERT INTO public.supplier_product_aliases (supplier_id, description_norm, product_id, unit)
      VALUES (supplier, d_norm, p.id, NULLIF(it->>'unit', ''))
      ON CONFLICT (COALESCE(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid), description_norm)
      DO UPDATE SET product_id = EXCLUDED.product_id, unit = EXCLUDED.unit,
                    times_used = supplier_product_aliases.times_used + 1, last_used_at = now();
    END IF;

    IF _haccp IS NOT NULL THEN
      findings := findings || public.haccp_create_reception(movement_id, _invoice_id, p.id, supplier, me,
        p.refrigerated, it->>'lot', NULLIF(it->>'expiryDate', '')::date, _haccp);
    END IF;
  END LOOP;

  RETURN jsonb_build_object('movementCount', n, 'findings', findings,
                            'supplierId', supplier, 'supplierCreated', supplier_created);
END $$;
REVOKE ALL ON FUNCTION public.confirm_invoice(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_invoice(uuid, jsonb, jsonb, jsonb) TO authenticated;

-- issue_provisional_pins (versão da R1 + trinco)
CREATE OR REPLACE FUNCTION public.issue_provisional_pins(_staff_ids uuid[], _hours integer DEFAULT 72)
RETURNS TABLE (staff_id uuid, staff_name text, code text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  ids uuid[];
  sid uuid;
  c text;
  chosen text[] := '{}';
  tries integer;
  exp timestamptz := now() + make_interval(hours => _hours);
BEGIN
  -- PINs únicos: serializado com as outras mudanças de PIN.
  PERFORM pg_advisory_xact_lock(hashtext('staff:pins'));
  SELECT array_agg(DISTINCT x) INTO ids FROM unnest(_staff_ids) x WHERE x IS NOT NULL;
  IF COALESCE(array_length(ids, 1), 0) = 0 THEN RAISE EXCEPTION 'Sem funcionários'; END IF;
  IF _hours IS NULL OR _hours < 1 OR _hours > 720 THEN RAISE EXCEPTION 'Validade inválida'; END IF;

  FOREACH sid IN ARRAY ids LOOP
    IF NOT EXISTS (SELECT 1 FROM public.staff s WHERE s.id = sid AND s.active) THEN
      RAISE EXCEPTION 'Funcionário não encontrado ou inativo';
    END IF;
    tries := 0;
    LOOP
      tries := tries + 1;
      IF tries > 50 THEN RAISE EXCEPTION 'Não foi possível gerar um código livre'; END IF;
      c := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
      CONTINUE WHEN c = ANY (chosen);
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.staff s
         WHERE s.id <> ALL (ids) AND s.pin_hash = extensions.crypt(c, s.pin_hash));
      EXIT;
    END LOOP;
    chosen := chosen || c;

    UPDATE public.staff s
       SET pin_hash = extensions.crypt(c, extensions.gen_salt('bf')),
           must_change_pin = true,
           pin_provisional_expires_at = exp
     WHERE s.id = sid;

    staff_id := sid;
    SELECT s.name INTO staff_name FROM public.staff s WHERE s.id = sid;
    code := c;
    expires_at := exp;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.issue_provisional_pins(uuid[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_provisional_pins(uuid[], integer) TO service_role;
