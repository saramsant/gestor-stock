-- =====================================================================
-- Fase B — operações transacionais, idempotência (offline) e saídas
-- acima do stock assinaladas
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Operações do cliente (idempotência).
--    Cada operação feita num aparelho leva um id gerado no aparelho; se o
--    servidor a receber duas vezes (rede falhou depois de gravar, fila
--    offline reenviada), devolve o resultado da primeira em vez de repetir.
-- ---------------------------------------------------------------------
CREATE TABLE public.client_ops (
  id uuid PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  kind text NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.client_ops TO authenticated;
GRANT ALL ON public.client_ops TO service_role;
ALTER TABLE public.client_ops ENABLE ROW LEVEL SECURITY;
CREATE POLICY client_ops_own ON public.client_ops FOR ALL TO authenticated
  USING (staff_id = public.current_staff_id())
  WITH CHECK (staff_id = public.current_staff_id());

/** Regista o início de uma operação. Devolve o resultado anterior se já existia. */
CREATE OR REPLACE FUNCTION public.client_op_begin(_op_id uuid, _staff_id uuid, _kind text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE prev jsonb;
BEGIN
  IF _op_id IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.client_ops (id, staff_id, kind) VALUES (_op_id, _staff_id, _kind)
  ON CONFLICT (id) DO NOTHING;
  IF FOUND THEN RETURN NULL; END IF;
  SELECT result INTO prev FROM public.client_ops WHERE id = _op_id AND staff_id = _staff_id AND kind = _kind;
  IF prev IS NULL THEN
    RAISE EXCEPTION 'Identificador de operação inválido';
  END IF;
  RETURN prev || jsonb_build_object('duplicate', true);
END $$;

CREATE OR REPLACE FUNCTION public.client_op_finish(_op_id uuid, _result jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF _op_id IS NOT NULL THEN
    UPDATE public.client_ops SET result = _result WHERE id = _op_id;
  END IF;
  RETURN _result || jsonb_build_object('duplicate', false);
END $$;

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS client_op_id uuid,
  ADD COLUMN IF NOT EXISTS over_stock boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS stock_movements_over_stock_idx
  ON public.stock_movements(created_at DESC) WHERE over_stock;

-- ---------------------------------------------------------------------
-- 2) Utilitários
-- ---------------------------------------------------------------------
/** Stock atual de um produto (todos os movimentos), se o utilizador tiver acesso ao armazém. */
CREATE OR REPLACE FUNCTION public.stock_of(_product_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(SUM(m.quantity), 0)
  FROM public.products p
  LEFT JOIN public.stock_movements m ON m.product_id = p.id
  WHERE p.id = _product_id AND public.can_access_warehouse(auth.uid(), p.warehouse_id)
  GROUP BY p.id
$$;
REVOKE ALL ON FUNCTION public.stock_of(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_of(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.normalize_unit(_s text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT translate(lower(trim(COALESCE(_s, ''))),
    'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')
$$;

/**
 * Não conformidades de uma receção. Mesmas regras que evaluateHaccp()
 * em src/lib/haccp.ts (esse fica só para pré-visualização no ecrã).
 */
CREATE OR REPLACE FUNCTION public.haccp_findings(
  _refrigerated boolean, _temp numeric, _temp_unknown boolean, _packaging text, _expiry date)
RETURNS TABLE (type text, description text) LANGUAGE plpgsql STABLE AS $$
DECLARE days integer;
BEGIN
  IF _refrigerated THEN
    IF _temp IS NULL THEN
      IF NOT COALESCE(_temp_unknown, false) THEN
        type := 'temperatura';
        description := 'Temperatura de transporte não registada em produto refrigerado';
        RETURN NEXT;
      END IF;
    ELSIF _temp > 5 THEN
      type := 'temperatura';
      description := format('Temperatura de transporte %s°C acima do limite (5°C)', trim_scale(_temp));
      RETURN NEXT;
    END IF;
  END IF;
  IF _packaging = 'danificada' THEN
    type := 'embalagem'; description := 'Embalagem danificada na receção'; RETURN NEXT;
  END IF;
  IF _expiry IS NOT NULL THEN
    days := _expiry - current_date;
    IF days < 0 THEN
      type := 'validade'; description := 'Produto recebido com validade expirada'; RETURN NEXT;
    ELSIF days < 30 THEN
      type := 'validade'; description := format('Validade curta: expira em %s dia(s)', days); RETURN NEXT;
    END IF;
  END IF;
END $$;

/**
 * Cria a receção HACCP e as não conformidades de um movimento de entrada.
 * _haccp: { transportTemperature, temperatureUnknown, packagingStatus, correctiveAction, note }
 * Quem assina é sempre o funcionário da sessão.
 */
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
  signer text;
  findings jsonb;
  reception_id uuid;
BEGIN
  SELECT name INTO signer FROM public.staff WHERE id = _staff_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('type', f.type, 'description', f.description)), '[]'::jsonb)
    INTO findings
    FROM public.haccp_findings(_refrigerated, temp, temp_unknown, packaging, _expiry) f;

  IF _refrigerated AND temp IS NULL AND temp_unknown THEN
    note := concat_ws(' — ', note, 'Sem informação de temperatura de transporte');
  END IF;

  INSERT INTO public.haccp_receptions
    (movement_id, invoice_id, product_id, supplier_id, staff_id, lot, expiry_date,
     transport_temperature, packaging_status, conform, corrective_action, signed_by_name, note)
  VALUES
    (_movement_id, _invoice_id, _product_id, _supplier_id, _staff_id, NULLIF(trim(_lot), ''), _expiry,
     temp, packaging, jsonb_array_length(findings) = 0, action, signer, note)
  RETURNING id INTO reception_id;

  INSERT INTO public.haccp_non_conformities
    (reception_id, source, type, description, corrective_action, product_id, staff_id)
  SELECT reception_id, 'rececao', f->>'type', f->>'description', action, _product_id, _staff_id
  FROM jsonb_array_elements(findings) f;

  RETURN findings;
END $$;

-- ---------------------------------------------------------------------
-- 3) Saídas de stock
--    _items: [{ productId, quantity }] na unidade de consumo.
-- ---------------------------------------------------------------------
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

    -- Serializa saídas do mesmo produto para que o aviso de stock seja fiável.
    PERFORM pg_advisory_xact_lock(hashtext(p.id::text));
    qty_stock := qty / COALESCE(NULLIF(p.stock_to_consumption, 0), 1);
    current_stock := COALESCE(public.stock_of(p.id), 0);

    INSERT INTO public.stock_movements
      (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
       resident_id, zone_id, batch_id, note, client_op_id, over_stock)
    VALUES
      (p.id, p.warehouse_id, 'saida', -qty_stock, qty, p.consumption_unit, me,
       _resident_id, _zone_id, batch, NULLIF(trim(_note), ''), _client_op_id,
       current_stock - qty_stock < 0);
    n := n + 1;
    IF current_stock - qty_stock < 0 THEN over := over + 1; END IF;
  END LOOP;

  RETURN public.client_op_finish(_client_op_id,
    jsonb_build_object('batchId', batch, 'count', n, 'overStock', over));
END $$;
REVOKE ALL ON FUNCTION public.register_exits(jsonb, uuid, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_exits(jsonb, uuid, uuid, text, uuid) TO authenticated;

-- ---------------------------------------------------------------------
-- 4) Entrada manual (responsável), com receção HACCP opcional
-- ---------------------------------------------------------------------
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

  SELECT id, warehouse_id, purchase_to_stock, purchase_unit, stock_unit, refrigerated, requires_lot, requires_expiry
    INTO p FROM public.products WHERE id = _product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado'; END IF;

  IF p.requires_lot AND NULLIF(trim(_lot), '') IS NULL THEN RAISE EXCEPTION 'Este produto exige lote'; END IF;
  IF p.requires_expiry AND _expiry IS NULL THEN RAISE EXCEPTION 'Este produto exige data de validade'; END IF;
  IF p.refrigerated AND (_haccp->>'transportTemperature') IS NULL
     AND NOT COALESCE((_haccp->>'temperatureUnknown')::boolean, false) THEN
    RAISE EXCEPTION 'Produto refrigerado exige temperatura de transporte (ou marque «sem informação»)';
  END IF;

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

-- ---------------------------------------------------------------------
-- 5) Confirmar fatura: cabeçalho, linhas, entradas e HACCP numa só transação
--    _header: { supplierId, invoiceNumber, invoiceDate, totalAmount }
--    _items:  [{ itemId, productId, description, quantity, unit, unitPrice,
--                totalPrice, lot, expiryDate, status }]
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_invoice(
  _invoice_id uuid, _header jsonb, _items jsonb, _haccp jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  inv record;
  it jsonb;
  p record;
  supplier uuid := NULLIF(_header->>'supplierId', '')::uuid;
  qty numeric;
  factor numeric;
  unit_price numeric;
  price_stock numeric;
  movement_id uuid;
  n integer := 0;
  findings jsonb := '[]'::jsonb;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão para confirmar faturas' USING ERRCODE = '42501';
  END IF;

  SELECT id, status INTO inv FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fatura não encontrada'; END IF;
  IF inv.status = 'confirmada' THEN RAISE EXCEPTION 'Fatura já confirmada'; END IF;
  IF inv.status = 'anulada' THEN RAISE EXCEPTION 'Fatura anulada'; END IF;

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

  UPDATE public.invoices SET
    supplier_id = supplier,
    invoice_number = NULLIF(trim(_header->>'invoiceNumber'), ''),
    invoice_date = NULLIF(_header->>'invoiceDate', '')::date,
    total_amount = NULLIF(_header->>'totalAmount', '')::numeric,
    status = 'confirmada'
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

    IF _haccp IS NOT NULL THEN
      findings := findings || public.haccp_create_reception(movement_id, _invoice_id, p.id, supplier, me,
        p.refrigerated, it->>'lot', NULLIF(it->>'expiryDate', '')::date, _haccp);
    END IF;
  END LOOP;

  RETURN jsonb_build_object('movementCount', n, 'findings', findings);
END $$;
REVOKE ALL ON FUNCTION public.confirm_invoice(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_invoice(uuid, jsonb, jsonb, jsonb) TO authenticated;

-- ---------------------------------------------------------------------
-- 6) Fechar inventário
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_inventory(_count_id uuid)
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
  SELECT id, warehouse_id, closed_at INTO c FROM public.inventory_counts WHERE id = _count_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inventário não encontrado'; END IF;
  IF c.closed_at IS NOT NULL THEN RAISE EXCEPTION 'Este inventário já está fechado'; END IF;

  SELECT count(*) INTO n_counted FROM public.inventory_count_lines
   WHERE count_id = _count_id AND inventory_count_lines.counted IS NOT NULL;

  INSERT INTO public.stock_movements
    (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, batch_id, note)
  SELECT l.product_id, c.warehouse_id, 'ajuste', l.difference, abs(l.difference), p.stock_unit, me, _count_id,
         'Inventário físico — acerto de ' || CASE WHEN l.difference > 0 THEN 'sobra' ELSE 'quebra' END
    FROM public.inventory_count_lines l JOIN public.products p ON p.id = l.product_id
   WHERE l.count_id = _count_id AND l.counted IS NOT NULL AND l.difference <> 0;
  GET DIAGNOSTICS n_adjusted = ROW_COUNT;

  UPDATE public.inventory_counts SET closed_at = now() WHERE id = _count_id;
  RETURN jsonb_build_object('counted', n_counted, 'adjusted', n_adjusted);
END $$;
REVOKE ALL ON FUNCTION public.close_inventory(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_inventory(uuid) TO authenticated;

-- ---------------------------------------------------------------------
-- 7) Temperaturas e limpezas (também enviadas pela fila offline)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_temperature(
  _equipment_id uuid, _temperature numeric, _note text DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  eq record;
  in_range boolean;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501'; END IF;
  prev := public.client_op_begin(_client_op_id, me, 'temperature');
  IF prev IS NOT NULL THEN RETURN prev; END IF;

  SELECT id, name, min_temp, max_temp, active INTO eq FROM public.equipment WHERE id = _equipment_id;
  IF NOT FOUND OR NOT eq.active THEN RAISE EXCEPTION 'Equipamento não encontrado'; END IF;
  in_range := _temperature BETWEEN eq.min_temp AND eq.max_temp;

  INSERT INTO public.equipment_temperatures (equipment_id, staff_id, temperature, in_range, note)
  VALUES (eq.id, me, _temperature, in_range, NULLIF(trim(_note), ''));

  IF NOT in_range THEN
    INSERT INTO public.haccp_non_conformities (source, type, description, equipment_id, staff_id, corrective_action)
    VALUES ('temperatura', 'temperatura',
      format('%s: %s°C fora dos limites (%s°C a %s°C)', eq.name, trim_scale(_temperature),
             trim_scale(eq.min_temp), trim_scale(eq.max_temp)),
      eq.id, me, NULLIF(trim(_note), ''));
  END IF;

  RETURN public.client_op_finish(_client_op_id,
    jsonb_build_object('inRange', in_range, 'min', eq.min_temp, 'max', eq.max_temp));
END $$;
REVOKE ALL ON FUNCTION public.record_temperature(uuid, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_temperature(uuid, numeric, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.record_cleaning(
  _task_ids uuid[], _zone_id uuid DEFAULT NULL, _note text DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  n integer;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501'; END IF;
  IF COALESCE(array_length(_task_ids, 1), 0) = 0 THEN RAISE EXCEPTION 'Sem tarefas'; END IF;
  prev := public.client_op_begin(_client_op_id, me, 'cleaning');
  IF prev IS NOT NULL THEN RETURN prev; END IF;

  INSERT INTO public.cleaning_logs (task_id, zone_id, staff_id, note)
  SELECT t, _zone_id, me, NULLIF(trim(_note), '') FROM unnest(_task_ids) t;
  GET DIAGNOSTICS n = ROW_COUNT;

  RETURN public.client_op_finish(_client_op_id, jsonb_build_object('count', n));
END $$;
REVOKE ALL ON FUNCTION public.record_cleaning(uuid[], uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_cleaning(uuid[], uuid, text, uuid) TO authenticated;
