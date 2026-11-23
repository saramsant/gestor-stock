-- =====================================================================
-- Fase R5 — Sessão e PIN, auditoria, limpezas periódicas, código morto
-- (docs/PLANO-CORRECOES.md; problemas S10, S12, B14, B17, M15, B2 de
--  docs/ANALISE_FUNCIONAL.md §10)
--
--  1) Mudar o PIN exige o PIN atual (ou o código provisório)
--  2) Responsável sem telemóvel regista o próprio, com PIN + código enviado para esse número
--  3) Registo de atividade: anulação/confirmação de faturas, fecho de inventário e
--     limites HACCP registados por trigger (o resto é registado pelo servidor)
--  4) Limpeza diária dos dados técnicos (pg_cron)
--  5) Retirada a coluna over_stock (sempre falsa desde 20261118200000)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Mudar o PIN: confirma o atual
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.change_staff_pin(uuid, text);
/** 'ok' | 'wrong_current' | 'same' | 'in_use' | 'expired'. Só a chave de serviço. */
CREATE OR REPLACE FUNCTION public.change_staff_pin(_staff_id uuid, _current text, _pin text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE s record;
BEGIN
  IF _pin !~ '^\d{6}$' THEN RAISE EXCEPTION 'O PIN deve ter 6 dígitos'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('staff:pins'));
  SELECT id, pin_hash, must_change_pin, pin_provisional_expires_at INTO s FROM public.staff WHERE id = _staff_id AND active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionário não encontrado'; END IF;
  IF COALESCE(_current, '') = '' OR s.pin_hash <> extensions.crypt(_current, s.pin_hash) THEN RETURN 'wrong_current'; END IF;
  IF s.must_change_pin AND s.pin_provisional_expires_at IS NOT NULL AND s.pin_provisional_expires_at < now() THEN RETURN 'expired'; END IF;
  IF _pin = _current THEN RETURN 'same'; END IF;
  IF public.pin_in_use(_pin, _staff_id) THEN RETURN 'in_use'; END IF;
  UPDATE public.staff
     SET pin_hash = extensions.crypt(_pin, extensions.gen_salt('bf')), must_change_pin = false, pin_provisional_expires_at = NULL
   WHERE id = _staff_id;
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.change_staff_pin(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_staff_pin(uuid, text, text) TO service_role;

-- ---------------------------------------------------------------------
-- 2) Telemóvel do próprio responsável
-- ---------------------------------------------------------------------
ALTER TABLE public.step_up_challenges ADD COLUMN IF NOT EXISTS target_phone text;
ALTER TABLE public.step_up_challenges DROP CONSTRAINT IF EXISTS step_up_challenges_action_check;
ALTER TABLE public.step_up_challenges ADD CONSTRAINT step_up_challenges_action_check
  CHECK (action IN ('cancel_invoice', 'close_inventory', 'staff_admin', 'haccp_settings', 'own_phone'));

/** Código para confirmar um telemóvel novo (enviado para esse número). Só a chave de serviço. */
CREATE OR REPLACE FUNCTION public.step_up_create_phone(_staff_id uuid, _phone text, _ttl_seconds integer DEFAULT 180)
RETURNS TABLE (id uuid, code text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  r record;
BEGIN
  IF _phone IS NULL OR _phone !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'Telemóvel inválido'; END IF;
  SELECT * INTO r FROM public.step_up_create(_staff_id, 'own_phone', _ttl_seconds);
  UPDATE public.step_up_challenges SET target_phone = _phone WHERE step_up_challenges.id = r.id;
  RETURN QUERY SELECT r.id, r.code;
END $$;
REVOKE ALL ON FUNCTION public.step_up_create_phone(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.step_up_create_phone(uuid, text, integer) TO service_role;

/** Grava o telemóvel confirmado (código verificado há ≤ 5 min, uso único). Devolve o número. */
CREATE OR REPLACE FUNCTION public.set_own_phone(_staff_id uuid, _challenge_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.step_up_challenges WHERE id = _challenge_id FOR UPDATE;
  IF NOT FOUND OR s.staff_id <> _staff_id OR s.action <> 'own_phone' OR s.target_phone IS NULL
     OR s.verified_at IS NULL OR s.used_at IS NOT NULL OR s.verified_at < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'Confirmação do telemóvel inválida. Peça um código novo.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.step_up_challenges SET used_at = now() WHERE id = _challenge_id;
  UPDATE public.staff SET phone = s.target_phone WHERE id = _staff_id;
  RETURN s.target_phone;
END $$;
REVOKE ALL ON FUNCTION public.set_own_phone(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_own_phone(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------
-- 3) Registo de atividade (access_logs)
-- ---------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS access_logs_created_idx ON public.access_logs (created_at DESC);

CREATE OR REPLACE FUNCTION public.audit(_action text, _details jsonb, _staff_id uuid DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.access_logs (staff_id, action, details) VALUES (COALESCE(_staff_id, public.current_staff_id()), _action, _details)
$$;
REVOKE ALL ON FUNCTION public.audit(text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.audit(text, jsonb, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.audit_invoice_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('confirmada', 'anulada') THEN
    PERFORM public.audit(CASE NEW.status WHEN 'confirmada' THEN 'invoice_confirmed' ELSE 'invoice_cancelled' END,
      jsonb_build_object('invoiceId', NEW.id, 'invoiceNumber', NEW.invoice_number, 'previousStatus', OLD.status,
                         'total', NEW.total_amount,
                         'supplier', (SELECT name FROM public.suppliers WHERE id = NEW.supplier_id)));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS audit_invoice_status ON public.invoices;
CREATE TRIGGER audit_invoice_status AFTER UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.audit_invoice_status();

CREATE OR REPLACE FUNCTION public.audit_inventory_close()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL THEN
    PERFORM public.audit('inventory_closed', jsonb_build_object('countId', NEW.id,
      'warehouse', (SELECT name FROM public.warehouses WHERE id = NEW.warehouse_id),
      'adjustments', (SELECT count(*) FROM public.stock_movements WHERE batch_id = NEW.id AND type = 'ajuste')));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS audit_inventory_close ON public.inventory_counts;
CREATE TRIGGER audit_inventory_close AFTER UPDATE ON public.inventory_counts
  FOR EACH ROW EXECUTE FUNCTION public.audit_inventory_close();

CREATE OR REPLACE FUNCTION public.audit_settings()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.audit('haccp_settings_changed', jsonb_build_object(
    'refrigeratedMaxTemp', jsonb_build_object('from', OLD.refrigerated_max_temp, 'to', NEW.refrigerated_max_temp),
    'shortExpiryDays', jsonb_build_object('from', OLD.short_expiry_days, 'to', NEW.short_expiry_days)));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS audit_settings ON public.app_settings;
CREATE TRIGGER audit_settings AFTER UPDATE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.audit_settings();

-- O registo de atividade não se altera nem se apaga (salvo a limpeza do ponto 4, que não lhe toca).
CREATE OR REPLACE FUNCTION public.access_logs_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'O registo de atividade não pode ser alterado nem apagado' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS access_logs_guard ON public.access_logs;
CREATE TRIGGER access_logs_guard BEFORE UPDATE OR DELETE ON public.access_logs
  FOR EACH ROW EXECUTE FUNCTION public.access_logs_guard();
REVOKE UPDATE, DELETE, TRUNCATE ON public.access_logs FROM anon, authenticated;

-- ---------------------------------------------------------------------
-- 4) Limpeza diária dos dados técnicos
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_technical_data()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  n_ops integer; n_login integer; n_rate integer; n_codes integer; n_sigs integer;
BEGIN
  DELETE FROM public.client_ops WHERE created_at < now() - interval '90 days';
  GET DIAGNOSTICS n_ops = ROW_COUNT;
  DELETE FROM public.login_attempts WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS n_login = ROW_COUNT;
  DELETE FROM public.rate_limit_events WHERE created_at < now() - interval '31 days';
  GET DIAGNOSTICS n_rate = ROW_COUNT;
  DELETE FROM public.step_up_challenges WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS n_codes = ROW_COUNT;
  -- Assinaturas HACCP nunca usadas (as usadas ficam: estão ligadas às receções).
  DELETE FROM public.haccp_signatures s
   WHERE s.used_at IS NULL AND s.created_at < now() - interval '1 day'
     AND NOT EXISTS (SELECT 1 FROM public.haccp_receptions r WHERE r.signature_id = s.id);
  GET DIAGNOSTICS n_sigs = ROW_COUNT;
  RETURN jsonb_build_object('clientOps', n_ops, 'loginAttempts', n_login, 'rateLimit', n_rate,
                            'stepUpCodes', n_codes, 'unusedSignatures', n_sigs);
END $$;
REVOKE ALL ON FUNCTION public.purge_technical_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_technical_data() TO service_role;

-- Agendamento com pg_cron (todos os dias às 03:30 UTC). Se a extensão não
-- estiver disponível, a migração continua: a função pode ser chamada à mão.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
  PERFORM cron.schedule('limpeza-dados-tecnicos', '30 3 * * *', 'SELECT public.purge_technical_data()');
EXCEPTION WHEN others THEN
  RAISE NOTICE 'pg_cron indisponível (%): agende public.purge_technical_data() de outra forma.', SQLERRM;
END $$;

-- ---------------------------------------------------------------------
-- 5) over_stock: register_exits sem a coluna (versão da R1, sem over_stock)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_exits(
  _items jsonb, _resident_id uuid DEFAULT NULL, _zone_id uuid DEFAULT NULL,
  _note text DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  batch uuid := gen_random_uuid();
  it jsonb;
  p record;
  qty numeric;
  qty_stock numeric;
  current_stock numeric;
  n integer := 0;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) = 0 THEN
    RAISE EXCEPTION 'Sem produtos para dar saída';
  END IF;

  prev := public.client_op_begin(_client_op_id, me, 'exit');
  IF prev IS NOT NULL THEN RETURN prev; END IF;
  PERFORM set_config('app.stock_write', 'on', true);

  FOR it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    qty := (it->>'quantity')::numeric;
    IF qty IS NULL OR qty <= 0 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;

    SELECT pr.id, pr.name, pr.warehouse_id, pr.stock_to_consumption, pr.consumption_unit, pr.active, w.code AS wh_code
      INTO p
      FROM public.products pr JOIN public.warehouses w ON w.id = pr.warehouse_id
     WHERE pr.id = (it->>'productId')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado ou sem acesso'; END IF;
    IF NOT p.active THEN RAISE EXCEPTION 'O produto % está inativo', p.name; END IF;
    IF p.wh_code = 'higiene' AND _resident_id IS NULL THEN
      RAISE EXCEPTION 'As saídas de higiene têm de indicar o utente';
    END IF;

    -- Serializa saídas do mesmo produto: duas pessoas não gastam o mesmo stock.
    PERFORM pg_advisory_xact_lock(hashtext(p.id::text));
    qty_stock := qty / COALESCE(NULLIF(p.stock_to_consumption, 0), 1);
    current_stock := COALESCE(public.stock_of(p.id), 0);

    -- Não se dá saída de mais do que existe em stock (tolerância de arredondamento).
    IF qty_stock > current_stock + 0.0001 THEN
      RAISE EXCEPTION 'Stock insuficiente de %: há % % disponíveis.', p.name,
        trim_scale(round(GREATEST(current_stock, 0) * COALESCE(NULLIF(p.stock_to_consumption, 0), 1), 2)),
        p.consumption_unit
        USING ERRCODE = 'P0001', HINT = 'stock_insuficiente';
    END IF;

    INSERT INTO public.stock_movements
      (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id,
       resident_id, zone_id, batch_id, note, client_op_id)
    VALUES
      (p.id, p.warehouse_id, 'saida', -qty_stock, qty, p.consumption_unit, me,
       _resident_id, _zone_id, batch, NULLIF(trim(_note), ''), _client_op_id);
    n := n + 1;
  END LOOP;

  RETURN public.client_op_finish(_client_op_id,
    jsonb_build_object('batchId', batch, 'count', n));
END $$;
REVOKE ALL ON FUNCTION public.register_exits(jsonb, uuid, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_exits(jsonb, uuid, uuid, text, uuid) TO authenticated;

DROP INDEX IF EXISTS public.stock_movements_over_stock_idx;
ALTER TABLE public.stock_movements DROP COLUMN IF EXISTS over_stock;
