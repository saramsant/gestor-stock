-- =====================================================================
-- Faturas: código de barras das linhas
-- Muitas faturas imprimem o código de barras (EAN) de cada artigo. O Claude
-- passa a lê-lo; a linha fica associada ao produto com esse código antes de
-- qualquer outra regra (memória do fornecedor, nome).
-- =====================================================================
ALTER TABLE public.invoice_items ADD COLUMN IF NOT EXISTS barcode text;

ALTER TABLE public.invoice_items DROP CONSTRAINT IF EXISTS invoice_items_match_source_check;
ALTER TABLE public.invoice_items ADD CONSTRAINT invoice_items_match_source_check
  CHECK (match_source IN ('codigo_barras', 'memoria', 'nome'));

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

    -- a) código de barras impresso na linha
    IF public.normalize_barcode(it->>'barcode') IS NOT NULL THEN
      SELECT p.id INTO prod FROM public.products p
       WHERE p.active AND public.normalize_barcode(p.barcode) = public.normalize_barcode(it->>'barcode');
      IF prod IS NOT NULL THEN src := 'codigo_barras'; END IF;
    END IF;

    -- b) o que foi escolhido em faturas anteriores deste fornecedor
    IF prod IS NULL THEN
    SELECT a.product_id INTO prod
      FROM public.supplier_product_aliases a JOIN public.products p ON p.id = a.product_id AND p.active
     WHERE a.supplier_id IS NOT DISTINCT FROM sup AND a.description_norm = d_norm;
    IF prod IS NOT NULL THEN src := 'memoria'; END IF;
    END IF;

    -- c) nome do produto igual à descrição, ou contido nela (o nome mais longo ganha)
    IF prod IS NULL THEN
      SELECT p.id INTO prod FROM public.products p
       WHERE p.active AND length(public.normalize_text(p.name)) >= 4
         AND (' ' || d_norm || ' ') LIKE ('% ' || public.normalize_text(p.name) || ' %')
       ORDER BY (public.normalize_text(p.name) = d_norm) DESC, length(p.name) DESC
       LIMIT 1;
      IF prod IS NOT NULL THEN src := 'nome'; END IF;
    END IF;

    INSERT INTO public.invoice_items
      (invoice_id, product_id, match_source, barcode, description, quantity, unit, unit_price, total_price, lot, expiry_date, status, created_at)
    VALUES (
      _invoice_id, prod, src, NULLIF(regexp_replace(COALESCE(it->>'barcode', ''), '\s', '', 'g'), ''), d,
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
