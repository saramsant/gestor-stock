CREATE TABLE public.inventory_counts (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  note text,
  started_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_counts TO authenticated;
GRANT ALL ON public.inventory_counts TO service_role;
ALTER TABLE public.inventory_counts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Responsável gere inventários" ON public.inventory_counts FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'))
  WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

CREATE TABLE public.inventory_count_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  count_id uuid NOT NULL REFERENCES public.inventory_counts(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id),
  theoretical numeric NOT NULL,
  counted numeric,
  difference numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (count_id, product_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_count_lines TO authenticated;
GRANT ALL ON public.inventory_count_lines TO service_role;
ALTER TABLE public.inventory_count_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Responsável gere linhas de inventário" ON public.inventory_count_lines FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'))
  WITH CHECK (public.has_role(auth.uid(), 'responsavel'));

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS barcode text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS photo_path text;