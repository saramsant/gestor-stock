-- =====================================================================
-- Fase A — integridade e segurança
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Stock correto para todos os perfis
--    A view antiga corria com as permissões de quem consultava; como
--    auxiliares/cozinha só leem os seus próprios movimentos, o stock que
--    viam era apenas a soma das suas saídas. A soma passa a ser feita numa
--    função SECURITY DEFINER que considera todos os movimentos, mas só
--    devolve produtos de armazéns a que o utilizador tem acesso.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_product_stock()
RETURNS TABLE (product_id uuid, stock numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, COALESCE(SUM(m.quantity), 0)::numeric(14,4)
  FROM public.products p
  LEFT JOIN public.stock_movements m ON m.product_id = p.id
  WHERE public.can_access_warehouse(auth.uid(), p.warehouse_id)
  GROUP BY p.id
$$;
REVOKE ALL ON FUNCTION public.get_product_stock() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_stock() TO authenticated, service_role;

DROP VIEW IF EXISTS public.product_stock;
CREATE VIEW public.product_stock WITH (security_invoker = true) AS
  SELECT product_id, stock FROM public.get_product_stock();
GRANT SELECT ON public.product_stock TO authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2) Movimentos imutáveis: nunca se apagam nem se alteram.
--    Correções e anulações fazem-se com movimentos de estorno.
--    Única alteração permitida: marcar o envio para a contabilidade.
-- ---------------------------------------------------------------------
ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS reverses_movement_id uuid REFERENCES public.stock_movements(id);
CREATE UNIQUE INDEX IF NOT EXISTS stock_movements_reverses_uidx
  ON public.stock_movements(reverses_movement_id) WHERE reverses_movement_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.forbid_movement_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Os movimentos de stock não podem ser apagados; registe um movimento de correção.';
  END IF;
  IF (to_jsonb(NEW) - 'accounting_export_id') IS DISTINCT FROM (to_jsonb(OLD) - 'accounting_export_id') THEN
    RAISE EXCEPTION 'Os movimentos de stock não podem ser alterados; registe um movimento de correção.';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS forbid_movement_change ON public.stock_movements;
CREATE TRIGGER forbid_movement_change BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.forbid_movement_change();

-- Os registos HACCP nunca devem desaparecer em cascata.
ALTER TABLE public.haccp_receptions DROP CONSTRAINT IF EXISTS haccp_receptions_movement_id_fkey;
ALTER TABLE public.haccp_receptions
  ADD CONSTRAINT haccp_receptions_movement_id_fkey
  FOREIGN KEY (movement_id) REFERENCES public.stock_movements(id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------
-- 3) Anular fatura: só responsável, transacional, com estornos.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_invoice(_invoice_id uuid, _reason text DEFAULT NULL)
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

  UPDATE public.invoices SET status = 'anulada' WHERE id = _invoice_id;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.cancel_invoice(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_invoice(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------
-- 4) Mudança de PIN obrigatória aplicada na base de dados:
--    enquanto must_change_pin = true o funcionário não tem perfis ativos
--    (logo, não lê nem escreve dados de negócio).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_staff_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM public.staff
  WHERE auth_user_id = auth.uid() AND active = true AND must_change_pin = false
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    JOIN public.staff s ON s.id = ur.staff_id
    WHERE s.auth_user_id = _user_id AND s.active = true AND s.must_change_pin = false
      AND ur.role = _role
  )
$$;

-- PINs passam a ter 6 dígitos: todos os funcionários definem um PIN novo
-- no próximo acesso.
UPDATE public.staff SET must_change_pin = true WHERE must_change_pin = false;

-- ---------------------------------------------------------------------
-- 5) Tentativas de acesso: por aparelho, por IP e globais; e tentativas
--    de mudança de PIN que colidem com o PIN de outra pessoa.
-- ---------------------------------------------------------------------
ALTER TABLE public.login_attempts
  ADD COLUMN IF NOT EXISTS device_id text,
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'login',
  ADD COLUMN IF NOT EXISTS staff_id uuid REFERENCES public.staff(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS login_attempts_device_idx ON public.login_attempts(device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS login_attempts_created_idx ON public.login_attempts(created_at DESC);
CREATE INDEX IF NOT EXISTS login_attempts_staff_idx ON public.login_attempts(staff_id, kind, created_at DESC);
