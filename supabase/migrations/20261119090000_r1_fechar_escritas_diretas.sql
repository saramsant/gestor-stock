-- =====================================================================
-- Fase R1 — Fechar as escritas diretas na base de dados
-- (docs/PLANO-CORRECOES.md; problemas A1, A2, A3, M13, B23, S14 de
--  docs/ANALISE_FUNCIONAL.md §10)
--
-- Nota: o Supabase dá GRANT por omissão a anon/authenticated em todas as
-- tabelas de public; só a RLS e os triggers protegem os dados. As funções
-- de negócio correm com as permissões de quem as chama (SECURITY INVOKER),
-- por isso não basta tirar o INSERT: os triggers abaixo só aceitam escritas
-- quando a função ligou a marca da transação (set_config(..., true)),
-- como já se fazia para o estado das faturas (migração 20261118170000).
--
--  1) Movimentos de stock só pelas funções (app.stock_write) + sinal da quantidade
--  2) Receções HACCP só dentro de uma entrada de stock
--  3) Faturas: novas sempre em rascunho; confirmadas/anuladas imutáveis; linhas idem
--  4) Inventário: contagens fechadas imutáveis e não apagáveis
--  5) Temperaturas e registos de limpeza imutáveis
--  6) pin_hash ilegível pela API; papéis e fichas só pelo servidor
--  7) has_role só responde sobre o próprio utilizador
--  8) haccp_sign: PIN de 6 dígitos, assinante com o PIN já mudado
--  9) Códigos provisórios (72 h) gerados pelo servidor
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Movimentos de stock
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.stock_movement_insert_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.stock_write', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Os movimentos de stock só são registados pelas funções da aplicação (saídas, entradas, faturas, inventário)'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS stock_movement_insert_guard ON public.stock_movements;
CREATE TRIGGER stock_movement_insert_guard BEFORE INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.stock_movement_insert_guard();

-- Sinal da quantidade por tipo. NOT VALID: aplica-se às linhas novas sem
-- falhar por causa de dados antigos (os movimentos são imutáveis).
ALTER TABLE public.stock_movements DROP CONSTRAINT IF EXISTS stock_movements_quantity_sign;
ALTER TABLE public.stock_movements ADD CONSTRAINT stock_movements_quantity_sign CHECK (
  (type = 'entrada' AND quantity > 0) OR (type = 'saida' AND quantity < 0) OR (type = 'ajuste' AND quantity <> 0)
) NOT VALID;

REVOKE UPDATE, DELETE, TRUNCATE ON public.stock_movements FROM anon, authenticated;

-- ---------------------------------------------------------------------
-- 2) Receções HACCP só dentro de uma entrada de stock
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.haccp_reception_insert_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.stock_write', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'A receção HACCP só é registada com uma entrada de stock (assinada com PIN)' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS haccp_reception_insert_guard ON public.haccp_receptions;
CREATE TRIGGER haccp_reception_insert_guard BEFORE INSERT ON public.haccp_receptions
  FOR EACH ROW EXECUTE FUNCTION public.haccp_reception_insert_guard();

REVOKE UPDATE, DELETE, TRUNCATE ON public.haccp_receptions FROM anon, authenticated;

-- ---------------------------------------------------------------------
-- 3) Faturas e linhas
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.invoice_status_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean := current_setting('app.invoice_status_change', true) IS NOT DISTINCT FROM 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'rascunho' AND NOT allowed THEN
      RAISE EXCEPTION 'Uma fatura nova começa sempre em rascunho' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'rascunho' THEN
      RAISE EXCEPTION 'Só se podem apagar faturas em rascunho' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT allowed THEN
    RAISE EXCEPTION 'O estado da fatura só muda ao confirmar ou anular a fatura';
  END IF;
  IF OLD.status <> 'rascunho' AND NOT allowed AND
     (NEW.supplier_id, NEW.invoice_number, NEW.invoice_date, NEW.total_amount, NEW.file_path, NEW.file_name,
      NEW.file_sha256, NEW.qr_raw, NEW.qr_data, NEW.atcud, NEW.document_type, NEW.extracted_json, NEW.created_by_staff_id)
     IS DISTINCT FROM
     (OLD.supplier_id, OLD.invoice_number, OLD.invoice_date, OLD.total_amount, OLD.file_path, OLD.file_name,
      OLD.file_sha256, OLD.qr_raw, OLD.qr_data, OLD.atcud, OLD.document_type, OLD.extracted_json, OLD.created_by_staff_id) THEN
    RAISE EXCEPTION 'Uma fatura confirmada ou anulada não pode ser alterada' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS invoice_status_guard ON public.invoices;
CREATE TRIGGER invoice_status_guard BEFORE INSERT OR UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoice_status_guard();

CREATE OR REPLACE FUNCTION public.invoice_items_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  st text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'Uma linha não pode mudar de fatura' USING ERRCODE = '42501';
  END IF;
  IF current_setting('app.invoice_status_change', true) IS DISTINCT FROM 'on' THEN
    SELECT status INTO st FROM public.invoices
     WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
    -- Sem fatura (apagada em cascata, o que só é possível em rascunho): permitido.
    IF FOUND AND st <> 'rascunho' THEN
      RAISE EXCEPTION 'As linhas de uma fatura confirmada ou anulada não podem ser alteradas' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS invoice_items_guard ON public.invoice_items;
CREATE TRIGGER invoice_items_guard BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public.invoice_items_guard();

-- ---------------------------------------------------------------------
-- 4) Inventário
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.inventory_close_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean := current_setting('app.inventory_close', true) IS NOT DISTINCT FROM 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.closed_at IS NOT NULL AND NOT allowed THEN
      RAISE EXCEPTION 'Uma contagem nova começa sempre aberta' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Um inventário fechado não pode ser apagado' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Um inventário fechado não pode ser alterado' USING ERRCODE = '42501';
  END IF;
  IF NEW.closed_at IS DISTINCT FROM OLD.closed_at AND NOT allowed THEN
    RAISE EXCEPTION 'O inventário só se fecha pela função de fecho';
  END IF;
  IF NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id THEN
    RAISE EXCEPTION 'O armazém de uma contagem não pode mudar' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_close_guard ON public.inventory_counts;
CREATE TRIGGER inventory_close_guard BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_counts
  FOR EACH ROW EXECUTE FUNCTION public.inventory_close_guard();

CREATE OR REPLACE FUNCTION public.inventory_lines_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  closed timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.count_id IS DISTINCT FROM OLD.count_id OR NEW.product_id IS DISTINCT FROM OLD.product_id
                           OR NEW.theoretical IS DISTINCT FROM OLD.theoretical) THEN
    RAISE EXCEPTION 'Só se pode alterar a quantidade contada' USING ERRCODE = '42501';
  END IF;
  IF current_setting('app.inventory_close', true) IS DISTINCT FROM 'on' THEN
    SELECT closed_at INTO closed FROM public.inventory_counts
     WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.count_id ELSE NEW.count_id END;
    IF closed IS NOT NULL THEN
      RAISE EXCEPTION 'As linhas de um inventário fechado não podem ser alteradas' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_lines_guard ON public.inventory_count_lines;
CREATE TRIGGER inventory_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_count_lines
  FOR EACH ROW EXECUTE FUNCTION public.inventory_lines_guard();

-- ---------------------------------------------------------------------
-- 5) Temperaturas e registos de limpeza imutáveis
-- ---------------------------------------------------------------------
DROP POLICY IF EXISTS temps_delete ON public.equipment_temperatures;
DROP POLICY IF EXISTS cleaning_logs_delete ON public.cleaning_logs;
REVOKE UPDATE, DELETE, TRUNCATE ON public.equipment_temperatures, public.cleaning_logs FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.haccp_log_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Os registos de temperatura e de limpeza não podem ser alterados nem apagados' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS haccp_log_guard ON public.equipment_temperatures;
CREATE TRIGGER haccp_log_guard BEFORE UPDATE OR DELETE ON public.equipment_temperatures
  FOR EACH ROW EXECUTE FUNCTION public.haccp_log_guard();
DROP TRIGGER IF EXISTS haccp_log_guard ON public.cleaning_logs;
CREATE TRIGGER haccp_log_guard BEFORE UPDATE OR DELETE ON public.cleaning_logs
  FOR EACH ROW EXECUTE FUNCTION public.haccp_log_guard();

-- Apagar um equipamento ou uma tarefa já não apaga o histórico em cascata.
ALTER TABLE public.equipment_temperatures DROP CONSTRAINT IF EXISTS equipment_temperatures_equipment_id_fkey;
ALTER TABLE public.equipment_temperatures ADD CONSTRAINT equipment_temperatures_equipment_id_fkey
  FOREIGN KEY (equipment_id) REFERENCES public.equipment(id) ON DELETE RESTRICT;
ALTER TABLE public.cleaning_logs DROP CONSTRAINT IF EXISTS cleaning_logs_task_id_fkey;
ALTER TABLE public.cleaning_logs ADD CONSTRAINT cleaning_logs_task_id_fkey
  FOREIGN KEY (task_id) REFERENCES public.cleaning_tasks(id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------
-- 6) Funcionários e papéis: leitura só das colunas públicas; escrita só pelo servidor
-- ---------------------------------------------------------------------
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS pin_provisional_expires_at timestamptz;

REVOKE ALL ON public.staff FROM anon, authenticated;
GRANT SELECT (id, auth_user_id, name, active, must_change_pin, created_at, phone, pin_provisional_expires_at)
  ON public.staff TO authenticated;
REVOKE ALL ON public.user_roles FROM anon, authenticated;
GRANT SELECT ON public.user_roles TO authenticated;

-- ---------------------------------------------------------------------
-- 7) has_role só responde sobre o próprio utilizador
--    (sem JWT — servidor com a chave de serviço ou o próprio Postgres — responde sobre qualquer um)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (auth.uid() IS NULL OR _user_id = auth.uid())
     AND EXISTS (
       SELECT 1 FROM public.user_roles ur
       JOIN public.staff s ON s.id = ur.staff_id
       WHERE s.auth_user_id = _user_id AND s.active = true AND s.must_change_pin = false
         AND ur.role = _role
     )
$$;

-- ---------------------------------------------------------------------
-- 9) Códigos provisórios
--    Gera, para cada funcionário ativo indicado, um código de 6 dígitos que
--    não coincide com o PIN de nenhum outro funcionário nem com os outros
--    códigos do mesmo lote. O funcionário fica obrigado a mudar o PIN; o
--    código deixa de servir ao fim de _hours horas. Só a chave de serviço.
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- 1, 2, 8) Funções de negócio redefinidas: ligam app.stock_write antes de
-- escrever movimentos/receções. Corpo igual às versões anteriores
-- (20261118200000, 20261118120000, 20261118170000), salvo as linhas marcadas.
-- ---------------------------------------------------------------------
-- register_exits
CREATE OR REPLACE FUNCTION public.register_exits(
  _items jsonb, _resident_id uuid DEFAULT NULL, _zone_id uuid DEFAULT NULL,
  _note text DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  batch uuid := gen_random_uuid();
  it jsonb;
  p record;
  qty numeric;
  qty_stock numeric;
  current_stock numeric;
  n integer := 0;
  over integer := 0;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) = 0 THEN
    RAISE EXCEPTION 'Sem produtos para dar saída';
  END IF;

  prev := public.client_op_begin(_client_op_id, me, 'exit');
  IF prev IS NOT NULL THEN RETURN prev; END IF;
  PERFORM set_config('app.stock_write', 'on', true);

  FOR it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    qty := (it->>'quantity')::numeric;
    IF qty IS NULL OR qty <= 0 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;

    SELECT pr.id, pr.name, pr.warehouse_id, pr.stock_to_consumption, pr.consumption_unit, pr.active, w.code AS wh_code
      INTO p
      FROM public.products pr JOIN public.warehouses w ON w.id = pr.warehouse_id
     WHERE pr.id = (it->>'productId')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado ou sem acesso'; END IF;
    IF NOT p.active THEN RAISE EXCEPTION 'O produto % está inativo', p.name; END IF;
    IF p.wh_code = 'higiene' AND _resident_id IS NULL THEN
      RAISE EXCEPTION 'As saídas de higiene têm de indicar o utente';
    END IF;

    -- Serializa saídas do mesmo produto: duas pessoas não gastam o mesmo stock.
    PERFORM pg_advisory_xact_lock(hashtext(p.id::text));
    qty_stock := qty / COALESCE(NULLIF(p.stock_to_consumption, 0), 1);
    current_stock := COALESCE(public.stock_of(p.id), 0);

    -- Não se dá saída de mais do que existe em stock (tolerância de arredondamento).
    IF qty_stock > current_stock + 0.0001 THEN
      RAISE EXCEPTION 'Stock insuficiente de %: há % % disponíveis.', p.name,
        trim_scale(round(GREATEST(current_stock, 0) * COALESCE(NULLIF(p.stock_to_consumption, 0), 1), 2)),
        p.consumption_unit
        USING ERRCODE = 'P0001', HINT = 'stock_insuficiente';
    END IF;

    INSERT INTO public.stock_movements
      (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
       resident_id, zone_id, batch_id, note, client_op_id, over_stock)
    VALUES
      (p.id, p.warehouse_id, 'saida', -qty_stock, qty, p.consumption_unit, me,
       _resident_id, _zone_id, batch, NULLIF(trim(_note), ''), _client_op_id, false);
    n := n + 1;
  END LOOP;

  RETURN public.client_op_finish(_client_op_id,
    jsonb_build_object('batchId', batch, 'count', n, 'overStock', over));
END $$;

REVOKE ALL ON FUNCTION public.register_exits(jsonb, uuid, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_exits(jsonb, uuid, uuid, text, uuid) TO authenticated;

-- register_entry
CREATE OR REPLACE FUNCTION public.register_entry(
  _product_id uuid, _quantity numeric, _unit text DEFAULT 'purchase',
  _unit_price numeric DEFAULT NULL, _supplier_id uuid DEFAULT NULL, _note text DEFAULT NULL,
  _lot text DEFAULT NULL, _expiry date DEFAULT NULL, _haccp jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  p record;
  factor numeric;
  qty_stock numeric;
  movement_id uuid;
  findings jsonb := '[]'::jsonb;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão para registar entradas' USING ERRCODE = '42501';
  END IF;
  IF _quantity IS NULL OR _quantity <= 0 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;
  IF _haccp IS NULL THEN RAISE EXCEPTION 'Falta a verificação HACCP da receção'; END IF;

  SELECT id, warehouse_id, purchase_to_stock, purchase_unit, stock_unit, refrigerated, requires_lot, requires_expiry
    INTO p FROM public.products WHERE id = _product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado'; END IF;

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
     supplier_id, unit_price, note, lot, expiry_date)
  VALUES
    (p.id, p.warehouse_id, 'entrada', qty_stock, _quantity,
     CASE WHEN _unit = 'purchase' THEN p.purchase_unit ELSE p.stock_unit END, me,
     _supplier_id, CASE WHEN _unit_price IS NULL THEN NULL ELSE _unit_price / factor END,
     NULLIF(trim(_note), ''), NULLIF(trim(_lot), ''), _expiry)
  RETURNING id INTO movement_id;

  IF _unit_price IS NOT NULL THEN
    UPDATE public.products SET last_price = _unit_price / factor WHERE id = p.id;
  END IF;

  IF _haccp IS NOT NULL THEN
    findings := public.haccp_create_reception(movement_id, NULL, p.id, _supplier_id, me,
      p.refrigerated, _lot, _expiry, _haccp);
  END IF;

  RETURN jsonb_build_object('quantityStock', qty_stock, 'findings', findings);
END $$;

REVOKE ALL ON FUNCTION public.register_entry(uuid, numeric, text, numeric, uuid, text, text, date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_entry(uuid, numeric, text, numeric, uuid, text, text, date, jsonb) TO authenticated;

-- confirm_invoice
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

  -- Validar tudo antes de escrever.
  FOR it IN SELECT * FROM jsonb_array_elements(_items) WHERE value->>'status' = 'confirmado' LOOP
    IF NULLIF(it->>'productId', '') IS NULL THEN
      RAISE EXCEPTION 'A linha «%» está confirmada mas não tem produto associado', it->>'description';
    END IF;
    SELECT name, refrigerated, requires_lot, requires_expiry INTO p
      FROM public.products WHERE id = (it->>'productId')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado (linha «%»)', it->>'description'; END IF;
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

    SELECT id, warehouse_id, purchase_to_stock, purchase_unit, refrigerated INTO p
      FROM public.products WHERE id = (it->>'productId')::uuid;
    qty := (it->>'quantity')::numeric;
    factor := CASE WHEN public.normalize_unit(it->>'unit') = public.normalize_unit(p.purchase_unit)
                   THEN COALESCE(NULLIF(p.purchase_to_stock, 0), 1) ELSE 1 END;
    unit_price := COALESCE(NULLIF(it->>'unitPrice', '')::numeric,
                           NULLIF(it->>'totalPrice', '')::numeric / qty);
    price_stock := unit_price / factor;

    INSERT INTO public.stock_movements
      (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
       supplier_id, invoice_id, unit_price, lot, expiry_date)
    VALUES
      (p.id, p.warehouse_id, 'entrada', qty * factor, qty, COALESCE(NULLIF(it->>'unit', ''), p.purchase_unit), me,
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

-- cancel_invoice
CREATE OR REPLACE FUNCTION public.cancel_invoice(_invoice_id uuid, _reason text, _step_up uuid)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  inv record;
  me uuid := public.current_staff_id();
  n integer := 0;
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
  FROM public.stock_movements m
  WHERE m.invoice_id = _invoice_id
    AND m.type = 'entrada'
    AND NOT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_movement_id = m.id);
  GET DIAGNOSTICS n = ROW_COUNT;

  PERFORM set_config('app.invoice_status_change', 'on', true);
  UPDATE public.invoices SET status = 'anulada', updated_at = now() WHERE id = _invoice_id;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.cancel_invoice(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_invoice(uuid, text, uuid) TO authenticated;

-- close_inventory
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
  PERFORM public.step_up_consume(_step_up, 'close_inventory');
  SELECT id, warehouse_id, closed_at INTO c FROM public.inventory_counts WHERE id = _count_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inventário não encontrado'; END IF;
  IF c.closed_at IS NOT NULL THEN RAISE EXCEPTION 'Este inventário já está fechado'; END IF;

  SELECT count(*) INTO n_counted FROM public.inventory_count_lines
   WHERE count_id = _count_id AND inventory_count_lines.counted IS NOT NULL;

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

-- haccp_create_reception
CREATE OR REPLACE FUNCTION public.haccp_create_reception(
  _movement_id uuid, _invoice_id uuid, _product_id uuid, _supplier_id uuid,
  _staff_id uuid, _refrigerated boolean, _lot text, _expiry date, _haccp jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  temp numeric := (_haccp->>'transportTemperature')::numeric;
  temp_unknown boolean := COALESCE((_haccp->>'temperatureUnknown')::boolean, false);
  packaging text := COALESCE(_haccp->>'packagingStatus', 'boa');
  action text := NULLIF(trim(_haccp->>'correctiveAction'), '');
  note text := NULLIF(trim(_haccp->>'note'), '');
  sig uuid := NULLIF(_haccp->>'signatureId', '')::uuid;
  signer uuid;
  signer_name text;
  findings jsonb;
  reception_id uuid;
BEGIN
  IF current_setting('app.stock_write', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'A receção HACCP só é registada com uma entrada de stock' USING ERRCODE = '42501';
  END IF;
  signer := public.haccp_consume_signature(sig);
  SELECT name INTO signer_name FROM public.staff WHERE id = signer;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('type', f.type, 'description', f.description)), '[]'::jsonb)
    INTO findings
    FROM public.haccp_findings(_refrigerated, temp, temp_unknown, packaging, _expiry) f;

  IF _refrigerated AND temp IS NULL AND temp_unknown THEN
    note := concat_ws(' — ', note, 'Sem informação de temperatura de transporte');
  END IF;

  INSERT INTO public.haccp_receptions
    (movement_id, invoice_id, product_id, supplier_id, staff_id, lot, expiry_date,
     transport_temperature, packaging_status, conform, corrective_action,
     signed_by_name, signed_by_staff_id, signature_id, note)
  VALUES
    (_movement_id, _invoice_id, _product_id, _supplier_id, _staff_id, NULLIF(trim(_lot), ''), _expiry,
     temp, packaging, jsonb_array_length(findings) = 0, action,
     signer_name, signer, sig, note)
  RETURNING id INTO reception_id;

  INSERT INTO public.haccp_non_conformities
    (reception_id, source, type, description, corrective_action, product_id, staff_id)
  SELECT reception_id, 'rececao', f->>'type', f->>'description', action, _product_id, _staff_id
  FROM jsonb_array_elements(findings) f;

  RETURN findings;
END $$;

-- haccp_sign
CREATE OR REPLACE FUNCTION public.haccp_sign(_pin text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  me uuid := public.current_staff_id();
  signer uuid;
  failures integer;
  sig uuid;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO failures FROM public.login_attempts
   WHERE kind = 'haccp_signature' AND staff_id = me AND NOT success AND created_at > now() - interval '15 minutes';
  IF failures >= 5 THEN
    RAISE EXCEPTION 'Demasiados PIN errados na assinatura. Aguarde 15 minutos.';
  END IF;

  SELECT s.id INTO signer FROM public.staff s
   WHERE s.active AND NOT s.must_change_pin AND _pin ~ '^\d{6}$' AND s.pin_hash = extensions.crypt(_pin, s.pin_hash)
     AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.staff_id = s.id AND r.role = 'responsavel')
   LIMIT 1;

  IF signer IS NULL THEN
    -- Sem exceção: a tentativa falhada tem de ficar registada.
    INSERT INTO public.login_attempts (ip, kind, staff_id, success) VALUES ('db', 'haccp_signature', me, false);
    RETURN NULL;
  END IF;

  INSERT INTO public.haccp_signatures (signer_staff_id, session_staff_id) VALUES (signer, me) RETURNING id INTO sig;
  RETURN sig;
END $$;

REVOKE ALL ON FUNCTION public.haccp_sign(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.haccp_sign(text) TO authenticated;
