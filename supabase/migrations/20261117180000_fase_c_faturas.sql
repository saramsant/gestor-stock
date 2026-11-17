-- =====================================================================
-- Fase C — Faturas
--  1) Normalização de texto, NIF e n.º de fatura
--  2) Memória «descrição do fornecedor → produto»
--  3) Deteção de faturas e ficheiros duplicados
--  4) Extração aplicada numa só transação (reextrair já não duplica linhas)
--  5) Fornecedor criado só na confirmação (procurado primeiro pelo NIF)
--  6) Bucket de faturas aceita PDF
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Normalização
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_text(_s text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT trim(regexp_replace(
    translate(lower(COALESCE(_s, '')), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'),
    '[^a-z0-9]+', ' ', 'g'))
$$;

-- NIF sem espaços/pontos/traços e sem o prefixo «PT».
CREATE OR REPLACE FUNCTION public.normalize_nif(_s text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v text := upper(regexp_replace(COALESCE(_s, ''), '[^A-Za-z0-9]', '', 'g'));
BEGIN
  IF v ~ '^PT[0-9]{9}$' THEN v := substr(v, 3); END IF;
  RETURN NULLIF(v, '');
END $$;

-- NIF português (9 dígitos, dígito de controlo) ou NIF estrangeiro com prefixo de país.
CREATE OR REPLACE FUNCTION public.nif_is_valid(_s text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  n text := public.normalize_nif(_s);
  total integer := 0;
  check_digit integer;
BEGIN
  IF n IS NULL THEN RETURN false; END IF;
  IF n ~ '^[A-Z]{2}[A-Z0-9]{2,13}$' THEN RETURN true; END IF;
  IF n !~ '^[0-9]{9}$' THEN RETURN false; END IF;
  FOR i IN 1..8 LOOP
    total := total + substr(n, i, 1)::integer * (10 - i);
  END LOOP;
  check_digit := 11 - (total % 11);
  IF check_digit >= 10 THEN check_digit := 0; END IF;
  RETURN check_digit = substr(n, 9, 1)::integer;
END $$;

CREATE OR REPLACE FUNCTION public.normalize_invoice_number(_s text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(upper(regexp_replace(COALESCE(_s, ''), '\s+', '', 'g')), '')
$$;

CREATE OR REPLACE FUNCTION public.safe_date(_s text)
RETURNS date LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF _s IS NULL OR _s !~ '^\d{4}-\d{2}-\d{2}' THEN RETURN NULL; END IF;
  RETURN left(_s, 10)::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

CREATE INDEX IF NOT EXISTS suppliers_nif_norm_idx ON public.suppliers (public.normalize_nif(nif));

-- ---------------------------------------------------------------------
-- 2) Colunas novas
-- ---------------------------------------------------------------------
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS file_sha256 text;
CREATE INDEX IF NOT EXISTS invoices_file_sha256_idx ON public.invoices (file_sha256) WHERE file_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS invoices_number_norm_idx ON public.invoices (public.normalize_invoice_number(invoice_number));

-- Como a linha foi associada ao produto: 'memoria' (fatura anterior do mesmo fornecedor) ou 'nome'.
ALTER TABLE public.invoice_items ADD COLUMN IF NOT EXISTS match_source text
  CHECK (match_source IN ('memoria', 'nome'));

-- ---------------------------------------------------------------------
-- 3) Memória «descrição do fornecedor → produto»
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.supplier_product_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE CASCADE,
  description_norm text NOT NULL CHECK (description_norm <> ''),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  unit text,
  times_used integer NOT NULL DEFAULT 1,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_product_aliases_key
  ON public.supplier_product_aliases (COALESCE(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid), description_norm);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.supplier_product_aliases TO authenticated;
GRANT ALL ON public.supplier_product_aliases TO service_role;
ALTER TABLE public.supplier_product_aliases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Responsáveis gerem correspondências" ON public.supplier_product_aliases;
CREATE POLICY "Responsáveis gerem correspondências" ON public.supplier_product_aliases FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

-- ---------------------------------------------------------------------
-- 4) Faturas duplicadas: mesmo n.º e mesmo fornecedor (ou mesmo NIF)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_duplicate_invoice(
  _invoice_id uuid, _invoice_number text, _supplier_id uuid DEFAULT NULL, _supplier_nif text DEFAULT NULL)
RETURNS TABLE (id uuid, status text, invoice_number text, invoice_date date, file_name text, supplier_name text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH k AS (
    SELECT public.normalize_invoice_number(_invoice_number) AS num,
           COALESCE(public.normalize_nif(_supplier_nif),
                    (SELECT public.normalize_nif(s.nif) FROM public.suppliers s WHERE s.id = _supplier_id)) AS nif
  )
  SELECT i.id, i.status, i.invoice_number, i.invoice_date, i.file_name, s.name
    FROM public.invoices i
    LEFT JOIN public.suppliers s ON s.id = i.supplier_id
    CROSS JOIN k
   WHERE k.num IS NOT NULL
     AND i.id <> _invoice_id
     AND i.status <> 'anulada'
     AND public.normalize_invoice_number(i.invoice_number) = k.num
     AND (
       (_supplier_id IS NOT NULL AND i.supplier_id = _supplier_id)
       OR (k.nif IS NOT NULL AND public.normalize_nif(s.nif) = k.nif)
       OR (_supplier_id IS NULL AND k.nif IS NULL AND i.supplier_id IS NULL)
     )
   ORDER BY (i.status = 'confirmada') DESC, i.created_at
$$;
REVOKE ALL ON FUNCTION public.find_duplicate_invoice(uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_duplicate_invoice(uuid, text, uuid, text) TO authenticated;

-- Fornecedor existente com este NIF (ou, sem NIF, com o mesmo nome).
CREATE OR REPLACE FUNCTION public.match_supplier(_name text, _nif text)
RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT id FROM (
    SELECT s.id, 1 AS rank, s.active FROM public.suppliers s
     WHERE public.normalize_nif(_nif) IS NOT NULL AND public.normalize_nif(s.nif) = public.normalize_nif(_nif)
    UNION ALL
    SELECT s.id, 2, s.active FROM public.suppliers s
     WHERE public.normalize_text(_name) <> '' AND public.normalize_text(s.name) = public.normalize_text(_name)
       AND (s.nif IS NULL OR public.normalize_nif(_nif) IS NULL)
  ) m ORDER BY rank, active DESC LIMIT 1
$$;

-- ---------------------------------------------------------------------
-- 5) Aplicar o resultado da extração (OCR) a uma fatura em rascunho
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
BEGIN
  IF public.current_staff_id() IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  SELECT id, status INTO inv FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fatura não encontrada'; END IF;
  IF inv.status <> 'rascunho' THEN RAISE EXCEPTION 'Só é possível extrair dados de faturas em rascunho'; END IF;

  -- Só associa a fornecedores existentes; um fornecedor novo é criado na confirmação.
  sup := public.match_supplier(_data->>'supplier_name', _data->>'supplier_nif');

  UPDATE public.invoices SET
    supplier_id = sup,
    invoice_number = NULLIF(trim(_data->>'invoice_number'), ''),
    invoice_date = public.safe_date(_data->>'invoice_date'),
    total_amount = CASE WHEN jsonb_typeof(_data->'total_amount') = 'number' THEN (_data->>'total_amount')::numeric END,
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

  SELECT * INTO dup FROM public.find_duplicate_invoice(_invoice_id, _data->>'invoice_number', sup, _data->>'supplier_nif') LIMIT 1;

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
-- 6) Confirmar fatura (substitui a versão da Fase B)
--    + fornecedor novo criado aqui (ou reutilizado pelo NIF)
--    + recusa faturas já confirmadas com o mesmo n.º e fornecedor
--    + memoriza descrição → produto para as próximas faturas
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
  num text := public.normalize_invoice_number(_header->>'invoiceNumber');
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

  SELECT id, status INTO inv FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fatura não encontrada'; END IF;
  IF inv.status = 'confirmada' THEN RAISE EXCEPTION 'Fatura já confirmada'; END IF;
  IF inv.status = 'anulada' THEN RAISE EXCEPTION 'Fatura anulada'; END IF;

  -- Fornecedor: escolhido, ou novo (reutiliza um existente com o mesmo NIF).
  IF supplier IS NULL AND new_sup IS NOT NULL AND jsonb_typeof(new_sup) = 'object' THEN
    new_name := NULLIF(trim(new_sup->>'name'), '');
    new_nif := public.normalize_nif(new_sup->>'nif');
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
    invoice_number = NULLIF(trim(_header->>'invoiceNumber'), ''),
    invoice_date = NULLIF(_header->>'invoiceDate', '')::date,
    total_amount = NULLIF(_header->>'totalAmount', '')::numeric,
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

-- ---------------------------------------------------------------------
-- 7) Bucket das faturas (privado) e PDF permitido
-- ---------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public) VALUES ('invoices', 'invoices', false)
ON CONFLICT (id) DO NOTHING;
UPDATE storage.buckets
   SET allowed_mime_types = allowed_mime_types || ARRAY['application/pdf']
 WHERE id = 'invoices' AND allowed_mime_types IS NOT NULL
   AND NOT ('application/pdf' = ANY (allowed_mime_types));
