-- Fase R5: PIN atual para mudar, telemóvel do próprio, registo de atividade, limpeza periódica, over_stock.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- ============================================================ mudar o PIN
SELECT tests.as_user('auxiliar');
SELECT throws_ok($$SELECT public.change_staff_pin(tests.staff('auxiliar'), '222222', '777777')$$, '42501', NULL, 'o browser não muda PINs diretamente');
SELECT tests.as_postgres();
SELECT is(public.change_staff_pin(tests.staff('auxiliar'), '000000', '777777'), 'wrong_current', 'PIN atual errado: recusado');
SELECT is(public.change_staff_pin(tests.staff('auxiliar'), '', '777777'), 'wrong_current', 'sem PIN atual: recusado');
SELECT is(public.change_staff_pin(tests.staff('auxiliar'), '222222', '222222'), 'same', 'PIN novo igual ao atual: recusado');
SELECT is(public.change_staff_pin(tests.staff('auxiliar'), '222222', '777777'), 'ok', 'PIN atual certo: aceite');
SELECT is(public.verify_pin('777777'), tests.staff('auxiliar'), 'o PIN novo dá acesso');
-- Código provisório como «PIN atual»
SELECT code AS prov FROM public.issue_provisional_pins(ARRAY[tests.staff('cozinha')]) \gset
SELECT is(public.change_staff_pin(tests.staff('cozinha'), :'prov', '888888'), 'ok', 'com o código provisório como PIN atual: aceite');
SELECT code AS prov2 FROM public.issue_provisional_pins(ARRAY[tests.staff('cozinha')]) \gset
UPDATE public.staff SET pin_provisional_expires_at = now() - interval '1 minute' WHERE id = tests.staff('cozinha');
SELECT is(public.change_staff_pin(tests.staff('cozinha'), :'prov2', '898989'), 'expired', 'código provisório expirado: recusado');

-- ===================================================== telemóvel do próprio
SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT * FROM public.step_up_create_phone(tests.staff('responsavel'), '+351910000077')$$, '42501', NULL, 'o browser não gera estes códigos');
SELECT tests.as_postgres();
SELECT throws_like($$SELECT * FROM public.step_up_create_phone(tests.staff('responsavel2'), '912')$$, '%Telemóvel inválido%', 'número inválido: recusado');
SELECT id AS ph, code AS phc FROM public.step_up_create_phone(tests.staff('responsavel2'), '+351910000077') \gset
SELECT throws_like(format($$SELECT public.set_own_phone(tests.staff('responsavel2'), %L)$$, :'ph'), '%inválida%', 'antes de verificar o código: recusado');
SELECT is(public.step_up_verify(:'ph', tests.staff('responsavel2'), :'phc'), 'ok', 'código enviado para o número novo verificado');
SELECT throws_like(format($$SELECT public.set_own_phone(tests.staff('responsavel'), %L)$$, :'ph'), '%inválida%', 'outra pessoa não usa a confirmação');
SELECT is(public.set_own_phone(tests.staff('responsavel2'), :'ph'), '+351910000077', 'telemóvel gravado');
SELECT is(tests.count($$SELECT 1 FROM public.staff WHERE id = tests.staff('responsavel2') AND phone = '+351910000077'$$), 1::bigint, '… na ficha');
SELECT throws_like(format($$SELECT public.set_own_phone(tests.staff('responsavel2'), %L)$$, :'ph'), '%inválida%', 'a confirmação só serve uma vez');
SELECT id AS ph2, code AS phc2 FROM public.step_up_create(tests.staff('responsavel2'), 'staff_admin') \gset
SELECT public.step_up_verify(:'ph2', tests.staff('responsavel2'), :'phc2') AS v \gset
SELECT throws_like(format($$SELECT public.set_own_phone(tests.staff('responsavel2'), %L)$$, :'ph2'), '%inválida%', 'código de outra ação não grava telemóvel');

-- ==================================================== registo de atividade
SELECT tests.as_user('responsavel');
SELECT (public.create_invoice_draft('audit.pdf'))->>'invoiceId' AS inv \gset
SELECT public.cancel_invoice(:'inv', NULL, NULL) AS c \gset
SELECT is(tests.count(format($$SELECT 1 FROM public.access_logs WHERE action = 'invoice_cancelled' AND staff_id = tests.staff('responsavel')
  AND details->>'invoiceId' = %L AND details->>'previousStatus' = 'rascunho'$$, :'inv')), 1::bigint, 'anulação de fatura registada, com quem a fez');

INSERT INTO public.inventory_counts (id, warehouse_id, staff_id) VALUES ('f0000000-0000-0000-0000-0000000000a1', tests.wh('Lixívia 5 L'), tests.staff('responsavel'));
SELECT tests.as_postgres();
SELECT id AS ch, code AS cd FROM public.step_up_create(tests.staff('responsavel'), 'close_inventory') \gset
SELECT public.step_up_verify(:'ch', tests.staff('responsavel'), :'cd') AS v2 \gset
SELECT tests.as_user('responsavel');
SELECT public.close_inventory('f0000000-0000-0000-0000-0000000000a1', :'ch') AS cl \gset
SELECT is(tests.count($$SELECT 1 FROM public.access_logs WHERE action = 'inventory_closed' AND details->>'warehouse' = 'Limpeza'$$), 1::bigint,
  'fecho de inventário registado');

SELECT tests.as_postgres();
SELECT id AS ch3, code AS cd3 FROM public.step_up_create(tests.staff('responsavel'), 'haccp_settings') \gset
SELECT public.step_up_verify(:'ch3', tests.staff('responsavel'), :'cd3') AS v3 \gset
SELECT tests.as_user('responsavel');
SELECT public.update_haccp_settings(6, 20, :'ch3') AS u \gset
SELECT is(tests.count($$SELECT 1 FROM public.access_logs WHERE action = 'haccp_settings_changed'
  AND details #>> '{refrigeratedMaxTemp,to}' = '6.0' AND details #>> '{shortExpiryDays,from}' = '30'$$), 1::bigint, 'alteração dos limites HACCP registada (de → para)');

SELECT tests.try($$DELETE FROM public.access_logs$$);
SELECT ok(tests.count($$SELECT 1 FROM public.access_logs$$) >= 3, 'responsável: não apaga o registo de atividade');
SELECT tests.as_postgres();
SELECT throws_like($$UPDATE public.access_logs SET action = 'x'$$, '%não pode ser alterado%', 'nem o serviço altera o registo');
SELECT tests.as_user('auxiliar');
SELECT is((SELECT count(*) FROM public.access_logs), 0::bigint, 'auxiliar: não lê o registo de atividade');

-- ============================================================ limpeza
SELECT tests.as_postgres();
INSERT INTO public.login_attempts (ip, success, created_at) VALUES ('velho', false, now() - interval '40 days'), ('novo', false, now());
INSERT INTO public.rate_limit_events (key, created_at) VALUES ('velho', now() - interval '40 days');
INSERT INTO public.client_ops (id, staff_id, kind, created_at) VALUES (gen_random_uuid(), tests.staff('auxiliar'), 'exit', now() - interval '100 days');
SELECT ok((public.purge_technical_data()->>'loginAttempts')::int >= 1, 'limpeza: tentativas de login antigas apagadas');
SELECT is(tests.count($$SELECT 1 FROM public.login_attempts WHERE ip = 'novo'$$), 1::bigint, 'as recentes ficam');
SELECT is(tests.count($$SELECT 1 FROM public.rate_limit_events WHERE key = 'velho'$$), 0::bigint, 'contadores antigos apagados');
SELECT is(tests.count($$SELECT 1 FROM public.client_ops WHERE created_at < now() - interval '90 days'$$), 0::bigint, 'operações offline antigas apagadas');
SELECT is((SELECT schedule FROM cron.job WHERE jobname = 'limpeza-dados-tecnicos'), '30 3 * * *', 'limpeza agendada todos os dias (pg_cron)');

-- ============================================================ over_stock
SELECT hasnt_column('public', 'stock_movements', 'over_stock', 'coluna over_stock retirada');

SELECT * FROM finish();
ROLLBACK;
