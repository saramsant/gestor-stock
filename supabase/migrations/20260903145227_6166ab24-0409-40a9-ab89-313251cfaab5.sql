-- Add invoice_id to stock_movements
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS invoice_id uuid;

-- Create invoices table
CREATE TABLE public.invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  invoice_number text,
  invoice_date date,
  total_amount numeric,
  file_path text,
  file_name text NOT NULL,
  status text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'confirmada', 'anulada')),
  extracted_json jsonb,
  created_by_staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE RESTRICT,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.invoices TO authenticated;
GRANT ALL ON public.invoices TO service_role;

ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Responsáveis gerem faturas"
  ON public.invoices
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'responsavel'::app_role));

CREATE POLICY "Funcionários consultam faturas"
  ON public.invoices
  FOR SELECT
  TO authenticated
  USING (true);

-- Create invoice_items table
CREATE TABLE public.invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  description text NOT NULL,
  quantity numeric NOT NULL DEFAULT 1,
  unit text NOT NULL DEFAULT 'unidade',
  unit_price numeric,
  total_price numeric,
  lot text,
  expiry_date date,
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'ignorado', 'confirmado')),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.invoice_items TO authenticated;
GRANT ALL ON public.invoice_items TO service_role;

ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Responsáveis gerem linhas de fatura"
  ON public.invoice_items
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'responsavel'::app_role));

CREATE POLICY "Funcionários consultam linhas de fatura"
  ON public.invoice_items
  FOR SELECT
  TO authenticated
  USING (true);

-- Add foreign key from stock_movements to invoices
ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_invoice_id_fkey
  FOREIGN KEY (invoice_id) REFERENCES public.invoices(id) ON DELETE SET NULL;

-- Indexes
CREATE INDEX idx_invoices_supplier ON public.invoices(supplier_id);
CREATE INDEX idx_invoices_status ON public.invoices(status);
CREATE INDEX idx_invoices_date ON public.invoices(invoice_date);
CREATE INDEX idx_invoice_items_invoice ON public.invoice_items(invoice_id);
CREATE INDEX idx_stock_movements_invoice ON public.stock_movements(invoice_id);

-- Trigger for updated_at on invoices
CREATE TRIGGER update_invoices_updated_at
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();