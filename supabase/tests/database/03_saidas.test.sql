-- Saídas de stock: função register_exits (versão da migração 20261118200000).
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();


-- ---------------------------------------------------------------- auxiliar
SELECT tests.as_user('auxiliar');

SELECT lives_ok(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 2)), %L)$$,
  tests.product('Creme Barreira 200 ml'), 'c0000000-0000-0000-0000-000000000001'), 'auxiliar: saída de higiene para um utente');
SELECT is(tests.stock('Creme Barreira 200 ml'), 8::numeric, 'stock do creme desce de 10 para 8');
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE type = 'saida' AND staff_id = tests.staff('auxiliar')
  AND resident_id = 'c0000000-0000-0000-0000-000000000001' AND quantity = -2 AND input_quantity = 2$$), 1::bigint,
  'movimento gravado com utente, quantidade negativa e em nome de quem tem a sessão');

-- Conversão para a unidade de stock: 15 fraldas = 1,5 pacotes (stock_to_consumption = 10)
SELECT lives_ok(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 15)), %L)$$,
  tests.product('Fralda Adulto Tamanho M'), 'c0000000-0000-0000-0000-000000000001'), 'auxiliar: saída de 15 fraldas');
SELECT is(tests.stock('Fralda Adulto Tamanho M'), 3.5::numeric, 'fraldas: 5 − 1,5 = 3,5 pacotes');

SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)))$$,
  tests.product('Creme Barreira 200 ml')), '%têm de indicar o utente%', 'higiene sem utente: recusada');
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 9)), %L)$$,
  tests.product('Creme Barreira 200 ml'), 'c0000000-0000-0000-0000-000000000001'), 'Stock insuficiente%', 'acima do stock: recusada');
SELECT lives_ok(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 8)), %L)$$,
  tests.product('Creme Barreira 200 ml'), 'c0000000-0000-0000-0000-000000000001'), 'exatamente o stock disponível: aceite');
SELECT is(tests.stock('Creme Barreira 200 ml'), 0::numeric, 'creme fica a zero');
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)))$$,
  tests.product('Arroz Carolino')), '%não encontrado ou sem acesso%', 'auxiliar: produto alimentar recusado');
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 0)))$$,
  tests.product('Lixívia 5 L')), '%Quantidade inválida%', 'quantidade 0: recusada');
SELECT throws_like($$SELECT public.register_exits('[]'::jsonb)$$, '%Sem produtos%', 'lista vazia: recusada');

-- Produto inativo
SELECT tests.as_postgres();
UPDATE public.products SET active = false WHERE name = 'Lixívia 5 L';
SELECT tests.as_user('auxiliar');
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)))$$,
  tests.product('Lixívia 5 L')), '%está inativo%', 'produto inativo: recusado');
SELECT tests.as_postgres();
UPDATE public.products SET active = true WHERE name = 'Lixívia 5 L';

-- Idempotência: a mesma operação enviada duas vezes só conta uma vez
SELECT tests.as_user('auxiliar');
SELECT is((public.register_exits(jsonb_build_array(jsonb_build_object('productId', tests.product('Lixívia 5 L'), 'quantity', 1)),
  NULL, NULL, NULL, '99000000-0000-0000-0000-000000000001'::uuid))->>'duplicate', 'false', 'primeiro envio: duplicate = false');
SELECT is((public.register_exits(jsonb_build_array(jsonb_build_object('productId', tests.product('Lixívia 5 L'), 'quantity', 1)),
  NULL, NULL, NULL, '99000000-0000-0000-0000-000000000001'::uuid))->>'duplicate', 'true', 'reenvio: duplicate = true');
SELECT is(tests.stock('Lixívia 5 L'), 9::numeric, 'lixívia: só uma saída contada (10 → 9)');

-- Saída com zona (limpeza)
SELECT lives_ok(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)), NULL, %L)$$,
  tests.product('Lixívia 5 L'), (SELECT id FROM public.zones WHERE name = 'Cozinha')), 'saída de limpeza com zona');

-- O mesmo id de operação usado por outra pessoa é recusado
SELECT tests.as_user('cozinha');
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)), NULL, NULL, NULL, '99000000-0000-0000-0000-000000000001')$$,
  tests.product('Arroz Carolino')), '%Identificador de operação inválido%', 'id de operação de outra pessoa: recusado');

-- ----------------------------------------------------------------- cozinha
-- Várias linhas numa só transação: se uma falha, nenhuma fica gravada
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(
    jsonb_build_object('productId', %L, 'quantity', 2),
    jsonb_build_object('productId', %L, 'quantity', 999)))$$,
  tests.product('Arroz Carolino'), tests.product('Iogurte Natural')), 'Stock insuficiente%', 'cozinha: uma linha acima do stock recusa tudo');
SELECT is(tests.stock('Arroz Carolino'), 10::numeric, 'arroz não foi descontado');
SELECT lives_ok(format($$SELECT public.register_exits(jsonb_build_array(
    jsonb_build_object('productId', %L, 'quantity', 2),
    jsonb_build_object('productId', %L, 'quantity', 3)))$$,
  tests.product('Arroz Carolino'), tests.product('Iogurte Natural')), 'cozinha: duas linhas');
SELECT is(tests.count($$SELECT DISTINCT batch_id FROM public.stock_movements WHERE staff_id = tests.staff('cozinha') AND type = 'saida'$$),
  1::bigint, 'as duas linhas ficam no mesmo lote (batch_id)');
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)), %L)$$,
  tests.product('Creme Barreira 200 ml'), 'c0000000-0000-0000-0000-000000000001'), '%não encontrado ou sem acesso%', 'cozinha: produto de higiene recusado');

-- ---------------------------------------------------- sem sessão de funcionário
SELECT tests.as_user('pendente');
SELECT throws_like(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)))$$,
  tests.product('Lixívia 5 L')), '%Sessão inválida%', 'PIN por mudar: recusado');
SELECT tests.as_user('anon');
SELECT throws_ok(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)))$$,
  tests.product('Lixívia 5 L')), '42501', NULL, 'anon: sem permissão de execução');

-- ------------------------------------------------- responsável: todos os armazéns
SELECT tests.as_user('responsavel');
SELECT lives_ok(format($$SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', %L, 'quantity', 1)))$$,
  tests.product('Arroz Carolino')), 'responsável: saída alimentar');

SELECT * FROM finish();
ROLLBACK;
