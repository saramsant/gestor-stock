-- Entradas manuais, assinatura HACCP, não conformidades, temperaturas e limpezas.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- ============================================================ haccp_sign
SELECT tests.as_user('auxiliar');
SELECT throws_like($$SELECT public.haccp_sign('666666')$$, '%Sem permissão%', 'auxiliar: não pede assinaturas');

SELECT tests.as_user('responsavel');
SELECT is(public.haccp_sign('000000'), NULL, 'PIN errado: sem assinatura');
SELECT is(public.haccp_sign('222222'), NULL, 'PIN de um auxiliar: sem assinatura (tem de ser responsável)');
SELECT isnt(public.haccp_sign('666666'), NULL, 'PIN de outro responsável: assinatura emitida');
SELECT isnt(public.haccp_sign('111111'), NULL, 'o próprio PIN: assinatura emitida');
SELECT tests.as_postgres();
SELECT is(tests.count($$SELECT 1 FROM public.login_attempts WHERE kind = 'haccp_signature' AND NOT success$$), 2::bigint,
  'as duas tentativas falhadas ficaram registadas');

-- ======================================================== register_entry
SELECT tests.as_user('auxiliar');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', '{"packagingStatus":"boa"}')$$,
  tests.product('Creme Barreira 200 ml')), '%Sem permissão para registar entradas%', 'auxiliar: não regista entradas');

SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', NULL)$$,
  tests.product('Arroz Carolino')), '%Falta a verificação HACCP%', 'entrada sem HACCP: recusada');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', '{"packagingStatus":"boa"}')$$,
  tests.product('Arroz Carolino')), '%tem de ser assinada%', 'entrada sem assinatura: recusada');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, NULL, '2030-01-01', '{"packagingStatus":"boa"}')$$,
  tests.product('Arroz Carolino')), '%exige lote%', 'produto que exige lote: recusada sem lote');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', NULL, '{"packagingStatus":"boa"}')$$,
  tests.product('Arroz Carolino')), '%exige data de validade%', 'produto que exige validade: recusada sem validade');
SELECT throws_like(format($$SELECT public.register_entry(%L, 0, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', '{"packagingStatus":"boa"}')$$,
  tests.product('Arroz Carolino')), '%Quantidade inválida%', 'quantidade 0: recusada');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', '{"packagingStatus":"boa"}')$$,
  tests.product('Iogurte Natural')), '%exige temperatura de transporte%', 'refrigerado sem temperatura: recusada');

-- Entrada assinada: 2 sacos de 5 kg a 5,50 € = +10 kg, preço 1,10 €/kg
SELECT public.haccp_sign('666666') AS sig \gset
SELECT lives_ok(format($$SELECT public.register_entry(%L, 2, 'purchase', 5.50, NULL, 'teste', 'L1', '2030-01-01', '{"packagingStatus":"boa","signatureId":"%s"}')$$,
  tests.product('Arroz Carolino'), :'sig'), 'entrada assinada por outro responsável');
SELECT is(tests.stock('Arroz Carolino'), 20::numeric, 'arroz: 10 + 2 sacos × 5 kg = 20');
SELECT is(tests.count($$SELECT 1 FROM public.products WHERE name = 'Arroz Carolino' AND last_price = 1.1$$), 1::bigint,
  'último preço por unidade de stock: 5,50 / 5 = 1,10');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_receptions r JOIN public.staff s ON s.id = r.signed_by_staff_id
  WHERE s.name = 'Teste Responsável 2' AND r.staff_id = tests.staff('responsavel') AND r.conform AND r.signature_id IS NOT NULL$$), 1::bigint,
  'receção conforme, assinada pelo dono do PIN, com a sessão do responsável');

-- Assinatura já usada noutra transação / expirada
SELECT tests.as_postgres();
UPDATE public.haccp_signatures SET used_txid = 1 WHERE id = :'sig';
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', '{"packagingStatus":"boa","signatureId":"%s"}')$$,
  tests.product('Arroz Carolino'), :'sig'), '%já foi usada%', 'assinatura reutilizada noutra transação: recusada');

SELECT public.haccp_sign('666666') AS sig2 \gset
SELECT tests.as_postgres();
UPDATE public.haccp_signatures SET created_at = now() - interval '11 minutes' WHERE id = :'sig2';
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', '{"packagingStatus":"boa","signatureId":"%s"}')$$,
  tests.product('Arroz Carolino'), :'sig2'), '%expirou%', 'assinatura com mais de 10 minutos: recusada');

-- Assinatura criada noutra sessão
SELECT tests.as_user('responsavel2');
SELECT public.haccp_sign('111111') AS sig3 \gset
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L1', '2030-01-01', '{"packagingStatus":"boa","signatureId":"%s"}')$$,
  tests.product('Arroz Carolino'), :'sig3'), '%Assinatura inválida%', 'assinatura de outra sessão: recusada');

-- Não conformidades automáticas: refrigerado a 8 °C, validade a 10 dias, embalagem danificada
SELECT public.haccp_sign('666666') AS sig4 \gset
SELECT lives_ok(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L2', (current_date + 10)::text::date,
  '{"transportTemperature":8,"packagingStatus":"danificada","correctiveAction":"Devolvido","signatureId":"%s"}')$$,
  tests.product('Iogurte Natural'), :'sig4'), 'entrada com problemas é registada');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_non_conformities WHERE product_id = tests.product('Iogurte Natural') AND source = 'rececao'$$),
  3::bigint, '3 NC: temperatura, embalagem e validade curta');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_receptions WHERE product_id = tests.product('Iogurte Natural') AND NOT conform$$),
  1::bigint, 'receção não conforme');

-- «Sem informação» de temperatura
SELECT public.haccp_sign('666666') AS sig5 \gset
SELECT lives_ok(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, 'L3', '2030-01-01',
  '{"temperatureUnknown":true,"packagingStatus":"boa","signatureId":"%s"}')$$, tests.product('Iogurte Natural'), :'sig5'),
  'refrigerado com «sem informação» de temperatura: aceite');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_receptions WHERE note LIKE '%Sem informação de temperatura%'$$), 1::bigint,
  'a nota da receção regista a falta de informação');

-- Limites configuráveis (app_settings)
SELECT tests.as_postgres();
UPDATE public.app_settings SET refrigerated_max_temp = 8, short_expiry_days = 5;
SELECT is((SELECT count(*) FROM public.haccp_findings(true, 7, false, 'boa', current_date + 10)), 0::bigint,
  'com limites 8 °C / 5 dias: 7 °C e 10 dias não são NC');
UPDATE public.app_settings SET refrigerated_max_temp = 5, short_expiry_days = 30;

-- B23: assinante com PIN por mudar (Fase R1)
UPDATE public.staff SET must_change_pin = true WHERE id = tests.staff('responsavel2');
SELECT tests.as_user('responsavel');
-- B23 (corrigido na Fase R1)
SELECT is(public.haccp_sign('666666'), NULL, 'responsável com PIN por mudar não assina');
SELECT tests.as_postgres();
UPDATE public.staff SET must_change_pin = false WHERE id = tests.staff('responsavel2');

-- ================================================== não conformidades
SELECT tests.as_user('auxiliar');
SELECT tests.try($$UPDATE public.haccp_non_conformities SET resolved_at = now(), resolved_by_staff_id = tests.staff('auxiliar'), corrective_action = 'x' WHERE id = 'e1000000-0000-0000-0000-000000000001'$$);
SELECT is(tests.count($$SELECT 1 FROM public.haccp_non_conformities WHERE id = 'e1000000-0000-0000-0000-000000000001' AND resolved_at IS NULL$$),
  1::bigint, 'auxiliar: não resolve NC');

SELECT tests.as_user('responsavel');
SELECT throws_like($$UPDATE public.haccp_non_conformities SET resolved_at = now(), resolved_by_staff_id = tests.staff('responsavel2'), corrective_action = 'x' WHERE id = 'e1000000-0000-0000-0000-000000000001'$$,
  '%em nome de quem está com a sessão%', 'resolver em nome de outra pessoa: recusado');
SELECT throws_like($$UPDATE public.haccp_non_conformities SET resolved_at = now(), resolved_by_staff_id = tests.staff('responsavel'), corrective_action = ' ' WHERE id = 'e1000000-0000-0000-0000-000000000001'$$,
  '%Indique a ação corretiva%', 'resolver sem ação corretiva: recusado');
SELECT lives_ok($$UPDATE public.haccp_non_conformities SET resolved_at = now() - interval '5 days', resolved_by_staff_id = tests.staff('responsavel'), corrective_action = 'Produto devolvido' WHERE id = 'e1000000-0000-0000-0000-000000000001'$$,
  'responsável resolve com ação corretiva');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_non_conformities WHERE id = 'e1000000-0000-0000-0000-000000000001' AND resolved_at = now()$$),
  1::bigint, 'a hora da resolução é a do servidor (não a enviada)');
SELECT throws_like($$UPDATE public.haccp_non_conformities SET corrective_action = 'Outra' WHERE id = 'e1000000-0000-0000-0000-000000000001'$$,
  '%já foi resolvida%', 'NC resolvida: não muda');

-- Qualquer funcionário pode registar uma NC em seu nome (política atual)
SELECT tests.as_user('cozinha');
SELECT lives_ok($$INSERT INTO public.haccp_non_conformities (source, type, description, staff_id) VALUES ('rececao', 'outro', 'teste', tests.staff('cozinha'))$$,
  'cozinha: regista NC em seu nome');
SELECT throws_ok($$INSERT INTO public.haccp_non_conformities (source, type, description, staff_id) VALUES ('rececao', 'outro', 'teste', tests.staff('responsavel'))$$,
  '42501', NULL, 'cozinha: não regista NC em nome de outro');

-- ======================================================== temperaturas
SELECT tests.as_user('cozinha');
SELECT is((public.record_temperature((SELECT id FROM public.equipment WHERE name = 'Frigorífico cozinha'), 3))->>'inRange', 'true',
  'leitura dentro dos limites');
SELECT is((public.record_temperature((SELECT id FROM public.equipment WHERE name = 'Frigorífico cozinha'), 9, 'Porta aberta'))->>'inRange', 'false',
  'leitura fora dos limites');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_non_conformities WHERE source = 'temperatura' AND description LIKE 'Frigorífico cozinha: 9°C%'
  AND staff_id = tests.staff('cozinha')$$), 1::bigint, 'leitura fora dos limites cria NC de temperatura');
SELECT is((public.record_temperature((SELECT id FROM public.equipment WHERE name = 'Arca congeladora'), -18, NULL, '99000000-0000-0000-0000-000000000002'::uuid))->>'duplicate',
  'false', 'leitura com id de operação');
SELECT is((public.record_temperature((SELECT id FROM public.equipment WHERE name = 'Arca congeladora'), -18, NULL, '99000000-0000-0000-0000-000000000002'::uuid))->>'duplicate',
  'true', 'reenvio da mesma leitura não duplica');
SELECT tests.as_postgres();
UPDATE public.equipment SET active = false WHERE name = 'Frigorífico copa';
SELECT tests.as_user('cozinha');
SELECT throws_like($$SELECT public.record_temperature((SELECT id FROM public.equipment WHERE name = 'Frigorífico copa'), 3)$$,
  '%Equipamento não encontrado%', 'equipamento inativo: recusado');

SELECT tests.as_user('auxiliar');
-- M12 / D1 (corrigido na Fase R2)
SELECT throws_like(format($$SELECT public.record_temperature(%L, 3)$$, tests.equipment('Câmara de frio')),
  '%Só a cozinha e os responsáveis%', 'auxiliar: não regista temperaturas');

-- ============================================================ limpezas
SELECT tests.as_user('auxiliar');
SELECT is((public.record_cleaning(ARRAY(SELECT id FROM public.cleaning_tasks WHERE frequency = 'diaria'),
  (SELECT id FROM public.zones WHERE name = 'Refeitório')))->>'count', '5', 'auxiliar: regista 5 tarefas diárias');
SELECT throws_like($$SELECT public.record_cleaning(ARRAY[]::uuid[])$$, '%Sem tarefas%', 'sem tarefas: recusado');
SELECT tests.as_user('pendente');
SELECT throws_like($$SELECT public.record_cleaning(ARRAY(SELECT id FROM public.cleaning_tasks LIMIT 1))$$, '%Sessão inválida%',
  'PIN por mudar: não regista limpezas');

-- ======================================================= limites HACCP
SELECT tests.as_user('responsavel');
SELECT throws_like($$SELECT public.update_haccp_settings(8, 10, NULL)$$, '%precisa de confirmação%', 'limites HACCP: sem código, recusado');
SELECT tests.as_user('auxiliar');
SELECT throws_like($$SELECT public.update_haccp_settings(8, 10, NULL)$$, '%Sem permissão%', 'limites HACCP: auxiliar recusado');

SELECT * FROM finish();
ROLLBACK;
