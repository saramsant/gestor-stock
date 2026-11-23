-- =====================================================================
-- Fase R2 — Leitura por papel, limites de utilização
-- (docs/PLANO-CORRECOES.md; problemas A4, A5, A6, M12 de docs/ANALISE_FUNCIONAL.md §10)
--
--  1) Leitura por papel (substitui o «qualquer funcionário lê» da migração 20261118091000):
--       faturas, linhas e ficheiros de faturas ........ só responsável
--       utentes ....................................... auxiliar + responsável
--       equipamentos, temperaturas .................... cozinha + responsável
--       receções HACCP ................................ só responsável
--       não conformidades ............................. responsável (todas); cozinha (só de temperatura)
--     (Os responsáveis já leem tudo pelas políticas «FOR ALL» de administração.)
--  2) Temperaturas registadas só pela cozinha e pelos responsáveis
--  3) Limites de utilização (rate limiting) genéricos, só pelo servidor
--  4) Contagem de PINs errados recentes para o aviso no Painel do responsável
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Leitura por papel
-- ---------------------------------------------------------------------
-- Faturas e linhas: só as políticas de responsável («Responsáveis gerem …», FOR ALL)
DROP POLICY IF EXISTS "Funcionários consultam faturas" ON public.invoices;
DROP POLICY IF EXISTS "Funcionários consultam linhas de fatura" ON public.invoice_items;

-- Ficheiros das faturas
ALTER POLICY "Utilizadores autenticados lêem faturas" ON storage.objects
  USING (bucket_id = 'invoices' AND public.has_role(auth.uid(), 'responsavel'));

-- Utentes: auxiliares (saídas de higiene) e responsáveis
DROP POLICY IF EXISTS residents_select ON public.residents;
CREATE POLICY residents_select ON public.residents FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'auxiliar') OR public.has_role(auth.uid(), 'responsavel'));

-- Equipamentos e temperaturas: cozinha e responsáveis
DROP POLICY IF EXISTS equipment_select ON public.equipment;
CREATE POLICY equipment_select ON public.equipment FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'cozinha') OR public.has_role(auth.uid(), 'responsavel'));
DROP POLICY IF EXISTS temps_select ON public.equipment_temperatures;
CREATE POLICY temps_select ON public.equipment_temperatures FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'cozinha') OR public.has_role(auth.uid(), 'responsavel'));

-- Receções HACCP: só responsáveis
DROP POLICY IF EXISTS haccp_receptions_select ON public.haccp_receptions;
CREATE POLICY haccp_receptions_select ON public.haccp_receptions FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel'));

-- Não conformidades: responsáveis todas; cozinha só as de temperatura
DROP POLICY IF EXISTS haccp_nc_select ON public.haccp_non_conformities;
CREATE POLICY haccp_nc_select ON public.haccp_non_conformities FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'responsavel')
         OR (source = 'temperatura' AND public.has_role(auth.uid(), 'cozinha')));

-- ---------------------------------------------------------------------
-- 3) Limites de utilização
--    rate_limit_take(chave, máximo, janela): regista uma utilização e devolve
--    true; devolve false (sem registar) se já houve «máximo» utilizações na
--    janela. Serializado por chave. Só a chave de serviço.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rate_limit_events (
  id bigserial PRIMARY KEY,
  key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_limit_events_key_idx ON public.rate_limit_events (key, created_at DESC);
ALTER TABLE public.rate_limit_events ENABLE ROW LEVEL SECURITY;  -- sem políticas: só pelas funções
REVOKE ALL ON public.rate_limit_events FROM anon, authenticated;
GRANT ALL ON public.rate_limit_events TO service_role;

CREATE OR REPLACE FUNCTION public.rate_limit_take(_key text, _max integer, _window_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF _key IS NULL OR _max < 1 OR _window_seconds < 1 THEN RAISE EXCEPTION 'Parâmetros inválidos'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('rate:' || _key));
  -- Limpeza: o que já saiu da janela desta chave não conta mais.
  DELETE FROM public.rate_limit_events WHERE key = _key AND created_at < now() - make_interval(secs => _window_seconds);
  SELECT count(*) INTO n FROM public.rate_limit_events WHERE key = _key;
  IF n >= _max THEN RETURN false; END IF;
  INSERT INTO public.rate_limit_events (key) VALUES (_key);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.rate_limit_take(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_take(text, integer, integer) TO service_role;

-- ---------------------------------------------------------------------
-- 4) PINs errados recentes (aviso no Painel do responsável)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.login_failures_recent(_minutes integer DEFAULT 60)
RETURNS TABLE (failures bigint, networks bigint, devices bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.current_staff_id() IS NULL OR NOT public.has_role(auth.uid(), 'responsavel') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT count(*), count(DISTINCT ip), count(DISTINCT device_id)
      FROM public.login_attempts
     WHERE kind = 'login' AND NOT success
       AND created_at > now() - make_interval(mins => LEAST(GREATEST(_minutes, 1), 1440));
END $$;
REVOKE ALL ON FUNCTION public.login_failures_recent(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.login_failures_recent(integer) TO authenticated;

-- ---------------------------------------------------------------------
-- 2) Temperaturas: só cozinha e responsáveis (corpo igual ao da migração
--    20261117150000, mais a verificação do papel)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_temperature(
  _equipment_id uuid, _temperature numeric, _note text DEFAULT NULL, _client_op_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  me uuid := public.current_staff_id();
  prev jsonb;
  eq record;
  in_range boolean;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501'; END IF;
  IF NOT (public.has_role(auth.uid(), 'cozinha') OR public.has_role(auth.uid(), 'responsavel')) THEN
    RAISE EXCEPTION 'Só a cozinha e os responsáveis registam temperaturas' USING ERRCODE = '42501';
  END IF;
  prev := public.client_op_begin(_client_op_id, me, 'temperature');
  IF prev IS NOT NULL THEN RETURN prev; END IF;

  SELECT id, name, min_temp, max_temp, active INTO eq FROM public.equipment WHERE id = _equipment_id;
  IF NOT FOUND OR NOT eq.active THEN RAISE EXCEPTION 'Equipamento não encontrado'; END IF;
  in_range := _temperature BETWEEN eq.min_temp AND eq.max_temp;

  INSERT INTO public.equipment_temperatures (equipment_id, staff_id, temperature, in_range, note)
  VALUES (eq.id, me, _temperature, in_range, NULLIF(trim(_note), ''));

  IF NOT in_range THEN
    INSERT INTO public.haccp_non_conformities (source, type, description, equipment_id, staff_id, corrective_action)
    VALUES ('temperatura', 'temperatura',
      format('%s: %s°C fora dos limites (%s°C a %s°C)', eq.name, trim_scale(_temperature),
             trim_scale(eq.min_temp), trim_scale(eq.max_temp)),
      eq.id, me, NULLIF(trim(_note), ''));
  END IF;

  RETURN public.client_op_finish(_client_op_id,
    jsonb_build_object('inRange', in_range, 'min', eq.min_temp, 'max', eq.max_temp));
END $$;
REVOKE ALL ON FUNCTION public.record_temperature(uuid, numeric, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_temperature(uuid, numeric, text, uuid) TO authenticated;
