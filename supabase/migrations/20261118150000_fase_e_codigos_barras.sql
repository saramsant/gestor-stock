-- =====================================================================
-- Fase E — Códigos de barras
-- Um código de barras identifica um só produto. Compara-se sem espaços e
-- sem zeros à esquerda (UPC-A «012345…» = EAN-13 «0012345…»).
-- =====================================================================
CREATE OR REPLACE FUNCTION public.normalize_barcode(_s text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(ltrim(regexp_replace(COALESCE(_s, ''), '\s', '', 'g'), '0'), '')
$$;

UPDATE public.products SET barcode = NULL WHERE public.normalize_barcode(barcode) IS NULL AND barcode IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS products_barcode_unique
  ON public.products (public.normalize_barcode(barcode))
  WHERE public.normalize_barcode(barcode) IS NOT NULL;
