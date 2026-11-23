-- =====================================================================
-- Fase C2 — Código QR da AT
--  As faturas certificadas trazem um QR com os dados oficiais (NIF do
--  emitente, n.º, data, ATCUD, totais). Quando existe, é a fonte de verdade:
--  a IA só lê o nome do fornecedor e as linhas de produtos.
-- =====================================================================

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS qr_raw text,
  ADD COLUMN IF NOT EXISTS qr_data jsonb,
  ADD COLUMN IF NOT EXISTS atcud text,
  ADD COLUMN IF NOT EXISTS document_type text;

-- ---------------------------------------------------------------------
-- Criar o rascunho (com ou sem fotografia, com ou sem QR).
-- O mesmo QR lido duas vezes abre a fatura que já existe.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_invoice_draft(
  _file_name text, _file_path text DEFAULT NULL, _file_sha256 text DEFAULT NULL,
  _qr_raw text DEFAULT NULL, _qr jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  nif text;
  sup uuid;
  dup record;
  attached boolean := false;
  new_id uuid;
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;

  IF _qr IS NOT NULL THEN
    nif := public.normalize_nif(_qr->>'issuerNif');
    sup := public.match_supplier(NULL, nif);
    IF public.normalize_invoice_number(_qr->>'number') IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('invoice:' || public.normalize_invoice_number(_qr->>'number')));
      SELECT * INTO dup FROM public.find_duplicate_invoice(
        '00000000-0000-0000-0000-000000000000'::uuid, _qr->>'number', sup, nif) LIMIT 1;
      IF dup.id IS NOT NULL THEN
        -- Rascunho já existente sem fotografia: junta-lhe esta.
        IF dup.status = 'rascunho' AND _file_path IS NOT NULL THEN
          UPDATE public.invoices SET file_path = _file_path, file_name = _file_name, file_sha256 = _file_sha256, updated_at = now()
           WHERE id = dup.id AND file_path IS NULL;
          attached := FOUND;
        END IF;
        UPDATE public.invoices SET qr_raw = _qr_raw, qr_data = _qr, atcud = _qr->>'atcud', document_type = _qr->>'documentType'
         WHERE id = dup.id AND status = 'rascunho' AND qr_data IS NULL;
        RETURN jsonb_build_object('invoiceId', dup.id, 'created', false, 'attached', attached,
          'duplicate', jsonb_build_object('status', dup.status, 'invoiceNumber', dup.invoice_number, 'fileName', dup.file_name));
      END IF;
    END IF;
  END IF;

  INSERT INTO public.invoices
    (file_name, file_path, file_sha256, created_by_staff_id, status, qr_raw, qr_data, atcud, document_type,
     supplier_id, invoice_number, invoice_date, total_amount)
  VALUES
    (_file_name, _file_path, _file_sha256, me, 'rascunho', _qr_raw, _qr, _qr->>'atcud', _qr->>'documentType',
     sup, NULLIF(trim(_qr->>'number'), ''), public.safe_date(_qr->>'date'), NULLIF(_qr->>'total', '')::numeric)
  RETURNING id INTO new_id;

  RETURN jsonb_build_object('invoiceId', new_id, 'created', true, 'attached', false, 'duplicate', NULL);
END $$;
REVOKE ALL ON FUNCTION public.create_invoice_draft(text, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_invoice_draft(text, text, text, text, jsonb) TO authenticated;

-- ---------------------------------------------------------------------
-- Extração pela IA: o QR prevalece no cabeçalho.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_invoice_extraction(_invoice_id uuid, _data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  inv record;
  sup uuid;
  it jsonb;
  d text;
  d_norm text;
  prod uuid;
  src text;
  n integer := 0;
  dup record;
  qr jsonb;
BEGIN
  IF public.current_staff_id() IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  SELECT id, status, qr_data INTO inv FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fatura não encontrada'; END IF;
  IF inv.status <> 'rascunho' THEN RAISE EXCEPTION 'Só é possível extrair dados de faturas em rascunho'; END IF;

  -- Só associa a fornecedores existentes; um fornecedor novo é criado na confirmação.
  -- Com QR da AT, NIF, n.º, data e total vêm do QR; a IA só dá o nome e as linhas.
  qr := inv.qr_data;
  sup := public.match_supplier(_data->>'supplier_name', COALESCE(qr->>'issuerNif', _data->>'supplier_nif'));

  UPDATE public.invoices SET
    supplier_id = sup,
    invoice_number = COALESCE(NULLIF(trim(qr->>'number'), ''), NULLIF(trim(_data->>'invoice_number'), '')),
    invoice_date = COALESCE(public.safe_date(qr->>'date'), public.safe_date(_data->>'invoice_date')),
    total_amount = COALESCE(NULLIF(qr->>'total', '')::numeric,
      CASE WHEN jsonb_typeof(_data->'total_amount') = 'number' THEN (_data->>'total_amount')::numeric END),
    extracted_json = _data,
    updated_at = now()
  WHERE id = _invoice_id;

  DELETE FROM public.invoice_items WHERE invoice_id = _invoice_id;

  FOR it IN SELECT * FROM jsonb_array_elements(COALESCE(_data->'items', '[]'::jsonb)) LOOP
    d := trim(COALESCE(it->>'description', ''));
    CONTINUE WHEN d = '';
    d_norm := public.normalize_text(d);
    prod := NULL;
    src := NULL;

    -- a) o que foi escolhido em faturas anteriores deste fornecedor
    SELECT a.product_id INTO prod
      FROM public.supplier_product_aliases a JOIN public.products p ON p.id = a.product_id AND p.active
     WHERE a.supplier_id IS NOT DISTINCT FROM sup AND a.description_norm = d_norm;
    IF prod IS NOT NULL THEN src := 'memoria'; END IF;

    -- b) nome do produto igual à descrição, ou contido nela (o nome mais longo ganha)
    IF prod IS NULL THEN
      SELECT p.id INTO prod FROM public.products p
       WHERE p.active AND length(public.normalize_text(p.name)) >= 4
         AND (' ' || d_norm || ' ') LIKE ('% ' || public.normalize_text(p.name) || ' %')
       ORDER BY (public.normalize_text(p.name) = d_norm) DESC, length(p.name) DESC
       LIMIT 1;
      IF prod IS NOT NULL THEN src := 'nome'; END IF;
    END IF;

    INSERT INTO public.invoice_items
      (invoice_id, product_id, match_source, description, quantity, unit, unit_price, total_price, lot, expiry_date, status, created_at)
    VALUES (
      _invoice_id, prod, src, d,
      CASE WHEN jsonb_typeof(it->'quantity') = 'number' AND (it->>'quantity')::numeric > 0 THEN (it->>'quantity')::numeric ELSE 1 END,
      COALESCE(NULLIF(trim(it->>'unit'), ''), 'unidade'),
      CASE WHEN jsonb_typeof(it->'unit_price') = 'number' THEN (it->>'unit_price')::numeric END,
      CASE WHEN jsonb_typeof(it->'total_price') = 'number' THEN (it->>'total_price')::numeric END,
      NULLIF(trim(it->>'lot'), ''),
      public.safe_date(it->>'expiry_date'),
      'pendente',
      clock_timestamp()  -- mantém a ordem da fatura
    );
    n := n + 1;
  END LOOP;

  SELECT * INTO dup FROM public.find_duplicate_invoice(_invoice_id,
    COALESCE(qr->>'number', _data->>'invoice_number'), sup, COALESCE(qr->>'issuerNif', _data->>'supplier_nif')) LIMIT 1;

  RETURN jsonb_build_object(
    'itemCount', n,
    'supplierId', sup,
    'duplicateOf', CASE WHEN dup.id IS NULL THEN NULL ELSE
      jsonb_build_object('id', dup.id, 'status', dup.status, 'invoiceNumber', dup.invoice_number, 'fileName', dup.file_name) END
  );
END $$;
REVOKE ALL ON FUNCTION public.apply_invoice_extraction(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_invoice_extraction(uuid, jsonb) TO authenticated;

-- ---------------------------------------------------------------------
-- Confirmar: cabeçalho do QR, fornecedor tem de ter o NIF do QR,
-- notas de crédito/débito e documentos anulados recusados.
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

