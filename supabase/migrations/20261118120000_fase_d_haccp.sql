-- =====================================================================
-- Fase D — HACCP
--  1) Assinatura da receção com o PIN de um responsável
--  2) Receção HACCP obrigatória em todas as entradas
--  3) Registos HACCP imutáveis; não conformidades só podem ser resolvidas
--  4) Limites configuráveis (temperatura de refrigerados, validade curta)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 4) Definições (uma só linha)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  refrigerated_max_temp numeric(4,1) NOT NULL DEFAULT 5 CHECK (refrigerated_max_temp BETWEEN -5 AND 15),
  short_expiry_days integer NOT NULL DEFAULT 30 CHECK (short_expiry_days BETWEEN 0 AND 365),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by_staff_id uuid REFERENCES public.staff(id)
);
INSERT INTO public.app_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
GRANT SELECT, UPDATE ON public.app_settings TO authenticated;
GRANT ALL ON public.app_settings TO service_role;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Funcionários leem definições" ON public.app_settings;
CREATE POLICY "Funcionários leem definições" ON public.app_settings FOR SELECT TO authenticated
  USING (public.current_staff_id() IS NOT NULL);
DROP POLICY IF EXISTS "Responsáveis alteram definições" ON public.app_settings;
CREATE POLICY "Responsáveis alteram definições" ON public.app_settings FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'))
  WITH CHECK (public.has_role(auth.uid(), 'responsavel') AND updated_by_staff_id = public.current_staff_id());

CREATE OR REPLACE FUNCTION public.haccp_findings(
  _refrigerated boolean, _temp numeric, _temp_unknown boolean, _packaging text, _expiry date)
RETURNS TABLE (type text, description text) LANGUAGE plpgsql STABLE AS $$
DECLARE
  days integer;
  max_temp numeric := 5;
  short_days integer := 30;
BEGIN
  SELECT s.refrigerated_max_temp, s.short_expiry_days INTO max_temp, short_days FROM public.app_settings s LIMIT 1;
  max_temp := COALESCE(max_temp, 5);
  short_days := COALESCE(short_days, 30);
  IF _refrigerated THEN
    IF _temp IS NULL THEN
      IF NOT COALESCE(_temp_unknown, false) THEN
        type := 'temperatura';
        description := 'Temperatura de transporte não registada em produto refrigerado';
        RETURN NEXT;
      END IF;
    ELSIF _temp > max_temp THEN
      type := 'temperatura';
      description := format('Temperatura de transporte %s°C acima do limite (%s°C)', trim_scale(_temp), trim_scale(max_temp));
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
    ELSIF days < short_days THEN
      type := 'validade'; description := format('Validade curta: expira em %s dia(s)', days); RETURN NEXT;
    END IF;
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1) Assinatura com PIN
--    O servidor troca o PIN por uma assinatura de uso único (10 min),
--    que a transação da entrada/fatura consome.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.haccp_signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signer_staff_id uuid NOT NULL REFERENCES public.staff(id),
  session_staff_id uuid NOT NULL REFERENCES public.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  used_txid bigint
);
ALTER TABLE public.haccp_signatures ENABLE ROW LEVEL SECURITY;  -- sem políticas: só pelas funções
GRANT ALL ON public.haccp_signatures TO service_role;

ALTER TABLE public.haccp_receptions
  ADD COLUMN IF NOT EXISTS signed_by_staff_id uuid REFERENCES public.staff(id),
  ADD COLUMN IF NOT EXISTS signature_id uuid REFERENCES public.haccp_signatures(id);

/** Valida o PIN de um responsável e devolve uma assinatura (ou NULL se o PIN estiver errado). */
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
   WHERE s.active AND _pin ~ '^\d{4,6}$' AND s.pin_hash = extensions.crypt(_pin, s.pin_hash)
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

/** Consome a assinatura (pode ser usada por várias linhas da mesma transação). Devolve quem assinou. */
CREATE OR REPLACE FUNCTION public.haccp_consume_signature(_signature_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s record;
BEGIN
  IF _signature_id IS NULL THEN
    RAISE EXCEPTION 'A receção tem de ser assinada com o PIN de um responsável';
  END IF;
  SELECT * INTO s FROM public.haccp_signatures WHERE id = _signature_id FOR UPDATE;
  IF NOT FOUND OR s.session_staff_id IS DISTINCT FROM public.current_staff_id() THEN
    RAISE EXCEPTION 'Assinatura inválida';
  END IF;
  IF s.used_at IS NOT NULL AND s.used_txid IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'Esta assinatura já foi usada. Introduza o PIN outra vez.';
  END IF;
  IF s.used_at IS NULL THEN
    IF s.created_at < now() - interval '10 minutes' THEN
      RAISE EXCEPTION 'A assinatura expirou. Introduza o PIN outra vez.';
    END IF;
    UPDATE public.haccp_signatures SET used_at = now(), used_txid = txid_current() WHERE id = _signature_id;
  END IF;
  RETURN s.signer_staff_id;
END $$;
REVOKE ALL ON FUNCTION public.haccp_consume_signature(uuid) FROM PUBLIC, anon;
-- Chamada dentro das transações de entrada/fatura (com as permissões de quem está na sessão);
-- só aceita assinaturas criadas na própria sessão.
GRANT EXECUTE ON FUNCTION public.haccp_consume_signature(uuid) TO authenticated;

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

-- ---------------------------------------------------------------------
-- 3) Registos HACCP imutáveis
-- ---------------------------------------------------------------------
DROP POLICY IF EXISTS "haccp_receptions_delete" ON public.haccp_receptions;
DROP POLICY IF EXISTS "haccp_receptions_update" ON public.haccp_receptions;
DROP POLICY IF EXISTS "haccp_nc_delete" ON public.haccp_non_conformities;

-- Não conformidade: só se pode registar a resolução (uma vez), em nome de quem está na sessão.
CREATE OR REPLACE FUNCTION public.haccp_nc_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Não conformidades não podem ser apagadas';
  END IF;
  IF OLD.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'Esta não conformidade já foi resolvida';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['resolved_at', 'resolved_by_staff_id', 'corrective_action'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['resolved_at', 'resolved_by_staff_id', 'corrective_action']) THEN
    RAISE EXCEPTION 'Só é possível registar a resolução da não conformidade';
  END IF;
  IF NEW.resolved_at IS NULL OR NULLIF(trim(NEW.corrective_action), '') IS NULL THEN
    RAISE EXCEPTION 'Indique a ação corretiva';
  END IF;
  IF NEW.resolved_by_staff_id IS DISTINCT FROM public.current_staff_id() THEN
    RAISE EXCEPTION 'A resolução fica em nome de quem está com a sessão aberta';
  END IF;
  NEW.resolved_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS haccp_nc_guard ON public.haccp_non_conformities;
CREATE TRIGGER haccp_nc_guard BEFORE UPDATE OR DELETE ON public.haccp_non_conformities
  FOR EACH ROW EXECUTE FUNCTION public.haccp_nc_guard();

-- Receções: sem alterações nem remoções (nem pela API, nem por engano).
CREATE OR REPLACE FUNCTION public.haccp_reception_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Os registos de receção HACCP não podem ser alterados nem apagados';
END $$;
DROP TRIGGER IF EXISTS haccp_reception_guard ON public.haccp_receptions;
CREATE TRIGGER haccp_reception_guard BEFORE UPDATE OR DELETE ON public.haccp_receptions
  FOR EACH ROW EXECUTE FUNCTION public.haccp_reception_guard();

-- ---------------------------------------------------------------------
-- 2) Receção HACCP obrigatória (substitui as versões anteriores)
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
