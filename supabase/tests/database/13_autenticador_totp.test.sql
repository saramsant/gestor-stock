-- App autenticadora (TOTP): códigos RFC 6238, associação, confirmação de ações, reposição.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

CREATE OR REPLACE FUNCTION tests.step_now() RETURNS bigint LANGUAGE sql VOLATILE AS $$
  SELECT floor(extract(epoch FROM clock_timestamp()) / 30)::bigint
$$;
CREATE OR REPLACE FUNCTION tests.totp_now(_staff uuid, _offset integer DEFAULT 0) RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER AS $$
  SELECT public.totp_code(secret, tests.step_now() + _offset) FROM public.staff_totp WHERE staff_id = _staff
$$;

-- ============================================================ algoritmo (vetores da RFC 6238, SHA-1)
SELECT is(public.totp_code(convert_to('12345678901234567890', 'UTF8'), 1), '287082', 'RFC 6238: T = 59 s');
SELECT is(public.totp_code(convert_to('12345678901234567890', 'UTF8'), 37037036), '081804', 'RFC 6238: T = 1111111109');
SELECT is(public.totp_code(convert_to('12345678901234567890', 'UTF8'), 41152263), '005924', 'RFC 6238: T = 1234567890');

-- ============================================================ o browser não chega aos segredos
SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT * FROM public.staff_totp$$, '42501', NULL, 'responsável: não lê segredos');
SELECT throws_ok($$SELECT public.totp_enroll_begin(tests.staff('responsavel'))$$, '42501', NULL, 'browser: não começa associações');
SELECT throws_ok($$SELECT public.totp_enroll_confirm(tests.staff('responsavel'), '123456')$$, '42501', NULL, 'browser: não confirma associações');
SELECT throws_ok($$SELECT public.step_up_start(tests.staff('responsavel'), 'staff_admin')$$, '42501', NULL, 'browser: não abre pedidos');
SELECT throws_ok($$SELECT public.step_up_verify_totp(gen_random_uuid(), tests.staff('responsavel'), '123456')$$, '42501', NULL, 'browser: não verifica códigos');
SELECT throws_ok($$SELECT public.totp_code('\x00'::bytea, 1)$$, '42501', NULL, 'browser: não calcula códigos');
SELECT lives_ok($$SELECT * FROM public.staff_totp_status()$$, 'responsável: vê quem tem app associada');
SELECT tests.as_user('auxiliar');
SELECT throws_ok($$SELECT * FROM public.staff_totp_status()$$, '42501', NULL, 'auxiliar: não vê o estado das apps');

-- ============================================================ associação
SELECT tests.as_postgres();
SELECT is(public.totp_enrolled(tests.staff('responsavel')), false, 'sem app associada');
SELECT throws_like($$SELECT public.step_up_start(tests.staff('responsavel'), 'staff_admin')$$, '%totp_not_enrolled%',
  'sem app: não abre pedido de confirmação');
SELECT is(public.totp_enroll_confirm(tests.staff('responsavel'), '123456'), 'not_started', 'confirmar sem começar: recusado');

SELECT public.totp_enroll_begin(tests.staff('responsavel')) AS hex1 \gset
SELECT is(length(:'hex1'), 40, 'segredo de 20 bytes');
SELECT public.totp_enroll_begin(tests.staff('responsavel')) AS hex2 \gset
SELECT isnt(:'hex1'::text, :'hex2'::text, 'recomeçar antes de confirmar gera segredo novo');
SELECT is(public.totp_enroll_confirm(tests.staff('responsavel'), '12345'), 'invalid', 'código mal formado: recusado');
SELECT is(public.totp_enroll_confirm(tests.staff('responsavel'),
  lpad(((tests.totp_now(tests.staff('responsavel'))::int + 1) % 1000000)::text, 6, '0')), 'invalid', 'código errado: recusado');
SELECT is(public.totp_enrolled(tests.staff('responsavel')), false, '… e continua por associar');
SELECT is(public.totp_enroll_confirm(tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'))), 'ok', 'código certo: associada');
SELECT is(public.totp_enrolled(tests.staff('responsavel')), true, 'app associada');
SELECT is(public.totp_enroll_confirm(tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), 1)), 'already', 'confirmar outra vez: «already»');
SELECT throws_like($$SELECT public.totp_enroll_begin(tests.staff('responsavel'))$$, '%Já tem uma app%',
  'com app associada: não troca o segredo sem reposição');

-- Bloqueio da associação após 10 códigos errados
SELECT public.totp_enroll_begin(tests.staff('responsavel2')) AS hex3 \gset
DO $$ BEGIN
  FOR i IN 1..10 LOOP PERFORM public.totp_enroll_confirm(tests.staff('responsavel2'), 'abcdef'); END LOOP;
END $$;
SELECT is(public.totp_enroll_confirm(tests.staff('responsavel2'), tests.totp_now(tests.staff('responsavel2'))), 'blocked',
  'associação: 10 erros bloqueiam (até recomeçar)');
SELECT public.totp_enroll_begin(tests.staff('responsavel2')) AS hex4 \gset
SELECT is(public.totp_enroll_confirm(tests.staff('responsavel2'), tests.totp_now(tests.staff('responsavel2'))), 'ok',
  'recomeçar desbloqueia');

-- ============================================================ confirmação de uma ação
-- O código da associação já foi usado: o próximo aceite é o do passo seguinte.
SELECT public.step_up_start(tests.staff('responsavel'), 'close_inventory') AS ch \gset
SELECT is(public.step_up_verify_totp(:'ch', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'))), 'invalid',
  'o código já usado na associação não serve outra vez');
SELECT is(public.step_up_verify_totp(:'ch', tests.staff('responsavel2'), tests.totp_now(tests.staff('responsavel2'), 1)), 'invalid',
  'pedido de outra pessoa: inválido');
SELECT is(public.step_up_verify_totp(:'ch', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), 1)), 'ok',
  'código seguinte (±30 s): ok');
SELECT is(public.step_up_verify_totp(:'ch', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), 1)), 'used',
  'verificar outra vez: «used»');
SELECT tests.as_user('responsavel');
SELECT lives_ok(format($$SELECT public.step_up_consume(%L, 'close_inventory')$$, :'ch'), 'a ação consome a confirmação');
SELECT throws_like(format($$SELECT public.step_up_consume(%L, 'close_inventory')$$, :'ch'), '%app autenticadora%',
  'segunda vez: recusado, com mensagem da app');

SELECT tests.as_postgres();
-- Repetição do mesmo código noutro pedido
SELECT public.step_up_start(tests.staff('responsavel'), 'staff_admin') AS ch2 \gset
SELECT is(public.step_up_verify_totp(:'ch2', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), 1)), 'invalid',
  'o mesmo código não serve num segundo pedido');
-- Códigos fora da janela
SELECT is(public.step_up_verify_totp(:'ch2', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), 3)), 'invalid',
  'código de daqui a 90 s: recusado');
-- 5 tentativas
SELECT public.step_up_verify_totp(:'ch2', tests.staff('responsavel'), '000000') AS a3 \gset
SELECT public.step_up_verify_totp(:'ch2', tests.staff('responsavel'), '000000') AS a4 \gset
SELECT is(public.step_up_verify_totp(:'ch2', tests.staff('responsavel'), '000000'), 'blocked', '5.ª tentativa errada: bloqueado');
-- Expirado
SELECT public.step_up_start(tests.staff('responsavel'), 'staff_admin') AS ch3 \gset
UPDATE public.step_up_challenges SET expires_at = now() - interval '1 second' WHERE id = :'ch3';
SELECT is(public.step_up_verify_totp(:'ch3', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), 1)), 'expired',
  'pedido expirado');
-- Um pedido com código antigo (WhatsApp) não é verificável por TOTP
SELECT id AS old FROM public.step_up_create(tests.staff('responsavel'), 'staff_admin') \gset
SELECT is(public.step_up_verify_totp(:'old', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), 1)), 'invalid',
  'pedido de código antigo: inválido');

-- ============================================================ reposição por um responsável
SELECT public.step_up_start(tests.staff('responsavel'), 'staff_admin') AS ch4 \gset
SELECT tests.as_user('auxiliar');
SELECT throws_ok(format($$SELECT public.admin_reset_totp(tests.staff('responsavel2'), %L)$$, :'ch4'), '42501', NULL,
  'auxiliar: não repõe apps');
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.admin_reset_totp(tests.staff('responsavel2'), %L)$$, :'ch4'), '%app autenticadora%',
  'sem código confirmado: recusado');
SELECT tests.as_postgres();
SELECT is(public.step_up_verify_totp(:'ch4', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'), -1)), 'invalid',
  'código anterior ao último usado: recusado');
-- Avança o último passo usado para poder confirmar outra vez dentro do mesmo teste.
UPDATE public.staff_totp SET last_step = tests.step_now() - 5 WHERE staff_id = tests.staff('responsavel');
SELECT is(public.step_up_verify_totp(:'ch4', tests.staff('responsavel'), tests.totp_now(tests.staff('responsavel'))), 'ok',
  'confirmado');
SELECT tests.as_user('responsavel');
SELECT lives_ok(format($$SELECT public.admin_reset_totp(tests.staff('responsavel2'), %L)$$, :'ch4'), 'responsável repõe a app de outro');
SELECT tests.as_postgres();
SELECT is(public.totp_enrolled(tests.staff('responsavel2')), false, 'app reposta: tem de associar de novo');
SELECT is(tests.count($$SELECT 1 FROM public.access_logs WHERE action = 'totp_reset' AND details->>'staffId' = tests.staff('responsavel2')::text$$),
  1::bigint, 'reposição no registo de atividade');

SELECT * FROM finish();
ROLLBACK;
