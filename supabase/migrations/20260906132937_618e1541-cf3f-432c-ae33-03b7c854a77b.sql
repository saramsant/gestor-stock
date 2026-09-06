CREATE TABLE public.accounting_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exported_by_staff_id uuid NOT NULL REFERENCES public.staff(id),
  period_from date,
  period_to date,
  row_count integer NOT NULL DEFAULT 0,
  total_amount numeric NOT NULL DEFAULT 0,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON public.accounting_exports TO authenticated;
GRANT ALL ON public.accounting_exports TO service_role;
ALTER TABLE public.accounting_exports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "exports_select_responsavel" ON public.accounting_exports FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'));
CREATE POLICY "exports_insert_responsavel" ON public.accounting_exports FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'responsavel') AND exported_by_staff_id = public.current_staff_id());

ALTER TABLE public.invoices ADD COLUMN accounting_export_id uuid REFERENCES public.accounting_exports(id);
ALTER TABLE public.stock_movements ADD COLUMN accounting_export_id uuid REFERENCES public.accounting_exports(id);
ALTER TABLE public.products ADD COLUMN vat_rate numeric NOT NULL DEFAULT 23;

CREATE INDEX idx_invoices_acc_export ON public.invoices(accounting_export_id);
CREATE INDEX idx_movements_acc_export ON public.stock_movements(accounting_export_id);

-- Bloquear alterações depois de enviado para contabilidade
CREATE OR REPLACE FUNCTION public.protect_exported_invoice()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.accounting_export_id IS NOT NULL THEN
    IF NEW.accounting_export_id IS DISTINCT FROM OLD.accounting_export_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
       OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
       OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
       OR NEW.invoice_date IS DISTINCT FROM OLD.invoice_date THEN
      RAISE EXCEPTION 'Fatura já enviada para a contabilidade; não pode ser alterada';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_exported_invoice BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.protect_exported_invoice();

CREATE OR REPLACE FUNCTION public.protect_exported_movement()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.accounting_export_id IS NOT NULL THEN
    RAISE EXCEPTION 'Movimento já enviado para a contabilidade; não pode ser alterado';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_exported_movement_del BEFORE DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.protect_exported_movement();
CREATE TRIGGER protect_exported_movement_upd BEFORE UPDATE ON public.stock_movements
  FOR EACH ROW WHEN (OLD.accounting_export_id IS NOT NULL AND NEW.accounting_export_id IS DISTINCT FROM OLD.accounting_export_id)
  EXECUTE FUNCTION public.protect_exported_movement();