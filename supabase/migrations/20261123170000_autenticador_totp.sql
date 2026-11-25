-- =====================================================================
-- Confirmação por app autenticadora (Google Authenticator, TOTP)
--  Substitui o código por WhatsApp nas ações sensíveis (anular fatura,
--  fechar inventário, gerir funcionários, limites HACCP).
--
--  - Cada responsável associa uma app autenticadora (QR) e passa a
--    confirmar com o código de 6 dígitos que a app mostra (RFC 6238:
--    HMAC-SHA1, 30 s, aceita ±30 s de desvio do relógio).
--  - O segredo fica em staff_totp, sem acesso pelo browser: só as funções
--    com a chave de serviço o leem; é mostrado uma única vez, ao associar.
--  - Um código não pode ser usado duas vezes (last_step).
--  - O fluxo de confirmação mantém-se: pedido (step_up_challenges) →
--    verificação → a ação consome a confirmação (uso único, 5 min).
--  - Um responsável pode repor o autenticador de outro (com confirmação);
--    o Administrador sem acesso repõe-se com `bun run admin:pin`.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.staff_totp (
  staff_id uuid PRIMARY KEY REFERENCES public.staff(id) ON DELETE CASCADE,
  secret bytea NOT NULL CHECK (length(secret) = 20),
  confirmed_at timestamptz,
  last_step bigint NOT NULL DEFAULT 0,
  failed_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.staff_totp ENABLE ROW LEVEL SECURITY;  -- sem políticas: só pelas funções
REVOKE ALL ON public.staff_totp FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.staff_totp TO service_role;

-- O pedido de confirmação deixa de ter código próprio (o código vem da app).
ALTER TABLE public.step_up_challenges ALTER COLUMN code_hash DROP NOT NULL;

/** Código TOTP de 6 dígitos para um passo de 30 s (RFC 4226/6238, HMAC-SHA1). */
CREATE OR REPLACE FUNCTION public.totp_code(_secret bytea, _step bigint)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = public, extensions AS $$
DECLARE
  h bytea := extensions.hmac(int8send(_step), _secret, 'sha1');
  o integer := get_byte(h, 19) & 15;
  bin bigint;
BEGIN
  bin := ((get_byte(h, o) & 127)::bigint << 24)
       | (get_byte(h, o + 1)::bigint << 16)
       | (get_byte(h, o + 2)::bigint << 8)
       |  get_byte(h, o + 3)::bigint;
  RETURN lpad((bin % 1000000)::text, 6, '0');
END $$;
REVOKE ALL ON FUNCTION public.totp_code(bytea, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.totp_code(bytea, bigint) TO service_role;

/**
 * Verifica um código contra o segredo (passo atual ±1). Devolve o passo aceite,
 * ou NULL. Não aceita passos já usados (≤ last_step). Uso interno.
 */
CREATE OR REPLACE FUNCTION public.totp_match(_secret bytea, _last_step bigint, _code text)
RETURNS bigint LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  now_step bigint := floor(extract(epoch FROM clock_timestamp()) / 30)::bigint;
  s bigint;
BEGIN
  IF _code IS NULL OR _code !~ '^\d{6}$' THEN RETURN NULL; END IF;
  FOR s IN SELECT generate_series(now_step - 1, now_step + 1) LOOP
    IF s > _last_step AND public.totp_code(_secret, s) = _code THEN RETURN s; END IF;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.totp_match(bytea, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.totp_match(bytea, bigint, text) TO service_role;

/** O responsável tem autenticador associado? (só a chave de serviço) */
CREATE OR REPLACE FUNCTION public.totp_enrolled(_staff_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.staff_totp WHERE staff_id = _staff_id AND confirmed_at IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.totp_enrolled(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.totp_enrolled(uuid) TO service_role;

/**
 * Início da associação: cria (ou substitui, se ainda não confirmado) um segredo
 * novo e devolve-o em hexadecimal, para o servidor montar o QR. Só a chave de serviço.
 */
CREATE OR REPLACE FUNCTION public.totp_enroll_begin(_staff_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE s bytea := extensions.gen_random_bytes(20);
BEGIN
  IF public.totp_enrolled(_staff_id) THEN
    RAISE EXCEPTION 'Já tem uma app autenticadora associada. Para a trocar, peça a outro responsável para a repor (Funcionários).';
  END IF;
  INSERT INTO public.staff_totp (staff_id, secret) VALUES (_staff_id, s)
  ON CONFLICT (staff_id) DO UPDATE
    SET secret = EXCLUDED.secret, last_step = 0, failed_attempts = 0, created_at = now();
  RETURN encode(s, 'hex');
END $$;
REVOKE ALL ON FUNCTION public.totp_enroll_begin(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.totp_enroll_begin(uuid) TO service_role;

/** Fim da associação: o primeiro código certo confirma-a. 'ok' | 'invalid' | 'not_started' | 'already' | 'blocked'. */
CREATE OR REPLACE FUNCTION public.totp_enroll_confirm(_staff_id uuid, _code text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t record;
  st bigint;
BEGIN
  SELECT * INTO t FROM public.staff_totp WHERE staff_id = _staff_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_started'; END IF;
  IF t.confirmed_at IS NOT NULL THEN RETURN 'already'; END IF;
  IF t.failed_attempts >= 10 THEN RETURN 'blocked'; END IF;
  st := public.totp_match(t.secret, t.last_step, _code);
  IF st IS NULL THEN
    UPDATE public.staff_totp SET failed_attempts = failed_attempts + 1 WHERE staff_id = _staff_id;
    RETURN 'invalid';
  END IF;
  UPDATE public.staff_totp SET confirmed_at = now(), last_step = st, failed_attempts = 0 WHERE staff_id = _staff_id;
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.totp_enroll_confirm(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.totp_enroll_confirm(uuid, text) TO service_role;

/** Abre um pedido de confirmação (sem código: o código vem da app). Só a chave de serviço. */
CREATE OR REPLACE FUNCTION public.step_up_start(_staff_id uuid, _action text, _ttl_seconds integer DEFAULT 180)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  recent integer;
  new_id uuid;
BEGIN
  IF NOT public.totp_enrolled(_staff_id) THEN
    RAISE EXCEPTION 'totp_not_enrolled' USING HINT = 'Associe primeiro a app autenticadora.';
  END IF;
  SELECT count(*) INTO recent FROM public.step_up_challenges s
   WHERE s.staff_id = _staff_id AND s.created_at > now() - interval '10 minutes';
  IF recent >= 20 THEN
    RAISE EXCEPTION 'Demasiados pedidos de confirmação. Aguarde 10 minutos.';
  END IF;
  INSERT INTO public.step_up_challenges (staff_id, action, code_hash, expires_at)
  VALUES (_staff_id, _action, NULL, now() + make_interval(secs => _ttl_seconds))
  RETURNING id INTO new_id;
  RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.step_up_start(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.step_up_start(uuid, text, integer) TO service_role;

/**
 * Verifica o código da app para um pedido (só a chave de serviço).
 * 'ok' | 'invalid' | 'expired' | 'blocked' | 'used' | 'not_enrolled'.
 */
CREATE OR REPLACE FUNCTION public.step_up_verify_totp(_id uuid, _staff_id uuid, _code text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s record;
  t record;
  st bigint;
BEGIN
  SELECT * INTO s FROM public.step_up_challenges WHERE step_up_challenges.id = _id FOR UPDATE;
  IF NOT FOUND OR s.staff_id <> _staff_id OR s.code_hash IS NOT NULL THEN RETURN 'invalid'; END IF;
  IF s.verified_at IS NOT NULL OR s.used_at IS NOT NULL THEN RETURN 'used'; END IF;
  IF s.attempts >= 5 THEN RETURN 'blocked'; END IF;
  IF s.expires_at < now() THEN RETURN 'expired'; END IF;
  SELECT * INTO t FROM public.staff_totp WHERE staff_id = _staff_id AND confirmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_enrolled'; END IF;
  st := public.totp_match(t.secret, t.last_step, _code);
  IF st IS NOT NULL THEN
    UPDATE public.staff_totp SET last_step = st WHERE staff_id = _staff_id;
    UPDATE public.step_up_challenges SET verified_at = now() WHERE step_up_challenges.id = _id;
    RETURN 'ok';
  END IF;
  UPDATE public.step_up_challenges SET attempts = attempts + 1 WHERE step_up_challenges.id = _id;
  RETURN CASE WHEN s.attempts + 1 >= 5 THEN 'blocked' ELSE 'invalid' END;
END $$;
REVOKE ALL ON FUNCTION public.step_up_verify_totp(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.step_up_verify_totp(uuid, uuid, text) TO service_role;

/** Mensagem da ação protegida sem confirmação válida (texto sem WhatsApp). */
CREATE OR REPLACE FUNCTION public.step_up_consume(_id uuid, _action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.step_up_challenges WHERE id = _id FOR UPDATE;
  IF _id IS NULL OR NOT FOUND OR s.staff_id IS DISTINCT FROM public.current_staff_id() OR s.action <> _action
     OR s.verified_at IS NULL OR s.used_at IS NOT NULL OR s.verified_at < now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'Esta ação precisa de confirmação com o código da app autenticadora. Tente novamente.'
      USING ERRCODE = '42501';
  END IF;
  UPDATE public.step_up_challenges SET used_at = now() WHERE id = _id;
END $$;
REVOKE ALL ON FUNCTION public.step_up_consume(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.step_up_consume(uuid, text) TO authenticated, service_role;

/** Quem tem autenticador associado (para a lista de Funcionários). Só responsáveis. */
CREATE OR REPLACE FUNCTION public.staff_totp_status()
RETURNS TABLE (staff_id uuid, enrolled boolean) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT t.staff_id, t.confirmed_at IS NOT NULL FROM public.staff_totp t;
END $$;
REVOKE ALL ON FUNCTION public.staff_totp_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_totp_status() TO authenticated;

/** Repor o autenticador de um funcionário (responsável, com confirmação «staff_admin»). */
CREATE OR REPLACE FUNCTION public.admin_reset_totp(_staff_id uuid, _step_up uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me uuid := public.current_staff_id();
BEGIN
  IF me IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.staff WHERE id = _staff_id) THEN
    RAISE EXCEPTION 'Funcionário não encontrado';
  END IF;
  PERFORM public.step_up_consume(_step_up, 'staff_admin');
  DELETE FROM public.staff_totp WHERE staff_id = _staff_id;
  INSERT INTO public.access_logs (staff_id, action, details)
  VALUES (me, 'totp_reset', jsonb_build_object('staffId', _staff_id,
          'name', (SELECT name FROM public.staff WHERE id = _staff_id)));
END $$;
REVOKE ALL ON FUNCTION public.admin_reset_totp(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_totp(uuid, uuid) TO authenticated;

