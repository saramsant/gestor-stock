-- =====================================================================
-- Fase F — Confirmação por código (WhatsApp) em ações sensíveis
--  Anular fatura, fechar inventário, gerir funcionários e alterar os
--  limites HACCP exigem, além da sessão, um código de 6 dígitos enviado
--  para o telemóvel do responsável (válido 3 min, 5 tentativas).
--  O código nunca passa pelo browser: é criado e verificado só com a
--  chave de serviço; a ação consome a confirmação (uso único, 5 min).
-- =====================================================================

ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS phone text
  CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$');

CREATE TABLE IF NOT EXISTS public.step_up_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  action text NOT NULL CHECK (action IN ('cancel_invoice', 'close_inventory', 'staff_admin', 'haccp_settings')),
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  verified_at timestamptz,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS step_up_challenges_staff_idx ON public.step_up_challenges (staff_id, created_at DESC);
ALTER TABLE public.step_up_challenges ENABLE ROW LEVEL SECURITY;  -- sem políticas: só pelas funções
GRANT ALL ON public.step_up_challenges TO service_role;

/** Cria um código (só a chave de serviço). Devolve o id e o código em claro, para enviar. */
CREATE OR REPLACE FUNCTION public.step_up_create(_staff_id uuid, _action text, _ttl_seconds integer DEFAULT 180)
RETURNS TABLE (id uuid, code text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  recent integer;
  c text;
  new_id uuid;
BEGIN
  SELECT count(*) INTO recent FROM public.step_up_challenges s
   WHERE s.staff_id = _staff_id AND s.created_at > now() - interval '10 minutes';
  IF recent >= 10 THEN
    RAISE EXCEPTION 'Demasiados códigos pedidos. Aguarde 10 minutos.';
  END IF;
  c := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  INSERT INTO public.step_up_challenges (staff_id, action, code_hash, expires_at)
  VALUES (_staff_id, _action, extensions.crypt(c, extensions.gen_salt('bf', 6)), now() + make_interval(secs => _ttl_seconds))
  RETURNING step_up_challenges.id INTO new_id;
  RETURN QUERY SELECT new_id, c;
END $$;
REVOKE ALL ON FUNCTION public.step_up_create(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.step_up_create(uuid, text, integer) TO service_role;

/** Verifica o código (só a chave de serviço). 'ok' | 'invalid' | 'expired' | 'blocked' | 'used'. */
CREATE OR REPLACE FUNCTION public.step_up_verify(_id uuid, _staff_id uuid, _code text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.step_up_challenges WHERE step_up_challenges.id = _id FOR UPDATE;
  IF NOT FOUND OR s.staff_id <> _staff_id THEN RETURN 'invalid'; END IF;
  IF s.verified_at IS NOT NULL OR s.used_at IS NOT NULL THEN RETURN 'used'; END IF;
  IF s.attempts >= 5 THEN RETURN 'blocked'; END IF;
  IF s.expires_at < now() THEN RETURN 'expired'; END IF;
  IF _code ~ '^\d{6}$' AND s.code_hash = extensions.crypt(_code, s.code_hash) THEN
    UPDATE public.step_up_challenges SET verified_at = now() WHERE step_up_challenges.id = _id;
    RETURN 'ok';
  END IF;
  UPDATE public.step_up_challenges SET attempts = attempts + 1 WHERE step_up_challenges.id = _id;
  RETURN CASE WHEN s.attempts + 1 >= 5 THEN 'blocked' ELSE 'invalid' END;
END $$;
REVOKE ALL ON FUNCTION public.step_up_verify(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.step_up_verify(uuid, uuid, text) TO service_role;

/** Consome a confirmação dentro da ação (sessão do próprio responsável, uso único). */
CREATE OR REPLACE FUNCTION public.step_up_consume(_id uuid, _action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.step_up_challenges WHERE id = _id FOR UPDATE;
  IF _id IS NULL OR NOT FOUND OR s.staff_id IS DISTINCT FROM public.current_staff_id() OR s.action <> _action
     OR s.verified_at IS NULL OR s.used_at IS NOT NULL OR s.verified_at < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'Esta ação precisa de confirmação com o código enviado por WhatsApp. Peça um código novo.'
      USING ERRCODE = '42501';
  END IF;
  UPDATE public.step_up_challenges SET used_at = now() WHERE id = _id;
END $$;
REVOKE ALL ON FUNCTION public.step_up_consume(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.step_up_consume(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- O estado das faturas e o fecho de inventários só mudam pelas funções
-- (antes, a política «Responsáveis gerem faturas» permitia pôr uma fatura
-- «anulada» diretamente, sem estornar o stock nem confirmar por código).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.invoice_status_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND current_setting('app.invoice_status_change', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'O estado da fatura só muda ao confirmar ou anular a fatura';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS invoice_status_guard ON public.invoices;
CREATE TRIGGER invoice_status_guard BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.invoice_status_guard();

CREATE OR REPLACE FUNCTION public.inventory_close_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.closed_at IS DISTINCT FROM OLD.closed_at
     AND current_setting('app.inventory_close', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'O inventário só se fecha pela função de fecho';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inventory_close_guard ON public.inventory_counts;
CREATE TRIGGER inventory_close_guard BEFORE UPDATE ON public.inventory_counts
  FOR EACH ROW EXECUTE FUNCTION public.inventory_close_guard();

-- ---------------------------------------------------------------------
-- Ações protegidas (substituem as versões anteriores)
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cancel_invoice(uuid, text);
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

DROP FUNCTION IF EXISTS public.close_inventory(uuid);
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

-- Limites HACCP: só por esta função (deixa de haver UPDATE direto).
DROP POLICY IF EXISTS "Responsáveis alteram definições" ON public.app_settings;
REVOKE UPDATE ON public.app_settings FROM authenticated;

CREATE OR REPLACE FUNCTION public.update_haccp_settings(_max_temp numeric, _short_days integer, _step_up uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me uuid := public.current_staff_id();
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  PERFORM public.step_up_consume(_step_up, 'haccp_settings');
  UPDATE public.app_settings
     SET refrigerated_max_temp = _max_temp, short_expiry_days = _short_days,
         updated_at = now(), updated_by_staff_id = me
   WHERE id;
END $$;
REVOKE ALL ON FUNCTION public.update_haccp_settings(numeric, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_haccp_settings(numeric, integer, uuid) TO authenticated;
