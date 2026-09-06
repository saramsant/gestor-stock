ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS lot text,
  ADD COLUMN IF NOT EXISTS expiry_date date;

CREATE TABLE public.haccp_receptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  movement_id uuid REFERENCES public.stock_movements(id) ON DELETE CASCADE,
  invoice_id uuid REFERENCES public.invoices(id) ON DELETE SET NULL,
  product_id uuid NOT NULL REFERENCES public.products(id),
  supplier_id uuid REFERENCES public.suppliers(id),
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  lot text,
  expiry_date date,
  transport_temperature numeric,
  packaging_status text NOT NULL DEFAULT 'boa' CHECK (packaging_status IN ('boa','danificada')),
  conform boolean NOT NULL DEFAULT true,
  corrective_action text,
  signed_by_name text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.haccp_receptions TO authenticated;
GRANT ALL ON public.haccp_receptions TO service_role;
ALTER TABLE public.haccp_receptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY haccp_receptions_select ON public.haccp_receptions FOR SELECT TO authenticated USING (true);
CREATE POLICY haccp_receptions_insert ON public.haccp_receptions FOR INSERT TO authenticated
  WITH CHECK (staff_id = public.current_staff_id() AND public.has_role(auth.uid(), 'responsavel'));
CREATE POLICY haccp_receptions_update ON public.haccp_receptions FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));
CREATE POLICY haccp_receptions_delete ON public.haccp_receptions FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'));
CREATE INDEX haccp_receptions_created_idx ON public.haccp_receptions(created_at DESC);
CREATE INDEX haccp_receptions_movement_idx ON public.haccp_receptions(movement_id);

CREATE TABLE public.haccp_non_conformities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reception_id uuid REFERENCES public.haccp_receptions(id) ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'rececao',
  type text NOT NULL CHECK (type IN ('temperatura','embalagem','validade','outro')),
  description text NOT NULL,
  corrective_action text,
  product_id uuid REFERENCES public.products(id),
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  resolved_at timestamptz,
  resolved_by_staff_id uuid REFERENCES public.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.haccp_non_conformities TO authenticated;
GRANT ALL ON public.haccp_non_conformities TO service_role;
ALTER TABLE public.haccp_non_conformities ENABLE ROW LEVEL SECURITY;
CREATE POLICY haccp_nc_select ON public.haccp_non_conformities FOR SELECT TO authenticated USING (true);
CREATE POLICY haccp_nc_insert ON public.haccp_non_conformities FOR INSERT TO authenticated
  WITH CHECK (staff_id = public.current_staff_id() AND public.has_role(auth.uid(), 'responsavel'));
CREATE POLICY haccp_nc_update ON public.haccp_non_conformities FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')) WITH CHECK (public.has_role(auth.uid(), 'responsavel'));
CREATE POLICY haccp_nc_delete ON public.haccp_non_conformities FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'));
CREATE INDEX haccp_nc_open_idx ON public.haccp_non_conformities(resolved_at, created_at DESC);
CREATE TRIGGER update_haccp_nc_updated_at BEFORE UPDATE ON public.haccp_non_conformities
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();