-- Fase R2: limites de utilização, aviso de PINs errados, temperaturas e leituras por papel.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- ================================================ limites de utilização
SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT public.rate_limit_take('x', 1, 60)$$, '42501', NULL, 'o browser não mexe nos limites (só o servidor)');

SELECT tests.as_postgres();
SELECT is(public.rate_limit_take('teste:a', 3, 3600), true, '1.ª utilização: aceite');
SELECT is(public.rate_limit_take('teste:a', 3, 3600), true, '2.ª utilização: aceite');
SELECT is(public.rate_limit_take('teste:a', 3, 3600), true, '3.ª utilização: aceite');
SELECT is(public.rate_limit_take('teste:a', 3, 3600), false, '4.ª utilização: recusada (máximo 3)');
SELECT is(tests.count($$SELECT 1 FROM public.rate_limit_events WHERE key = 'teste:a'$$), 3::bigint, 'a recusa não conta como utilização');
SELECT is(public.rate_limit_take('teste:b', 3, 3600), true, 'outra chave tem o seu próprio limite');
UPDATE public.rate_limit_events SET created_at = now() - interval '2 hours' WHERE key = 'teste:a';
SELECT is(public.rate_limit_take('teste:a', 3, 3600), true, 'fora da janela, volta a ser aceite');
SELECT is(tests.count($$SELECT 1 FROM public.rate_limit_events WHERE key = 'teste:a'$$), 1::bigint, 'as utilizações antigas são limpas');
SELECT throws_like($$SELECT public.rate_limit_take('teste:c', 0, 60)$$, '%Parâmetros inválidos%', 'parâmetros inválidos: recusados');

-- ======================================= aviso de PINs errados (Painel)
INSERT INTO public.login_attempts (ip, device_id, success) VALUES ('1.1.1.1', 'a', false), ('1.1.1.1', 'b', false), ('2.2.2.2', 'c', false);
INSERT INTO public.login_attempts (ip, device_id, success, created_at) VALUES ('3.3.3.3', 'd', false, now() - interval '2 hours');
INSERT INTO public.login_attempts (ip, device_id, success) VALUES ('1.1.1.1', 'a', true);
SELECT tests.as_user('responsavel');
SELECT is((SELECT row(failures, networks, devices)::text FROM public.login_failures_recent(60)), '(3,2,3)',
  'responsável: 3 falhas na última hora, de 2 redes e 3 aparelhos');
SELECT tests.as_user('auxiliar');
SELECT throws_like($$SELECT * FROM public.login_failures_recent()$$, '%Sem permissão%', 'auxiliar: não vê o aviso');

-- ============================================================ temperaturas
SELECT tests.as_user('cozinha');
SELECT lives_ok(format($$SELECT public.record_temperature(%L, 4)$$, tests.equipment('Câmara de frio')), 'cozinha: regista temperatura');
SELECT tests.as_user('responsavel');
SELECT lives_ok(format($$SELECT public.record_temperature(%L, 4)$$, tests.equipment('Câmara de frio')), 'responsável: regista temperatura');
SELECT tests.as_user('pendente');
SELECT throws_like(format($$SELECT public.record_temperature(%L, 4)$$, tests.equipment('Câmara de frio')), '%Sessão inválida%',
  'PIN por mudar: não regista');

-- ===================================================== leituras positivas
SELECT tests.as_user('auxiliar');
SELECT ok((SELECT count(*) FROM public.zones) > 0, 'auxiliar: vê zonas (saídas de limpeza)');
SELECT tests.as_user('cozinha');
SELECT is((SELECT count(*) FROM public.residents), 0::bigint, 'cozinha: não vê utentes');
SELECT ok((SELECT count(*) FROM public.equipment) >= 4, 'cozinha: vê os equipamentos');
SELECT tests.as_user('responsavel');
SELECT ok((SELECT count(*) FROM public.residents) > 0, 'responsável: vê utentes');
SELECT ok((SELECT count(*) FROM public.haccp_receptions) > 0, 'responsável: vê receções');

SELECT * FROM finish();
ROLLBACK;
