-- Fase R1: códigos provisórios, sinal das quantidades, receção HACCP só com entrada.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

SELECT tests.as_postgres();
-- ================================================ sinal das quantidades
SELECT set_config('app.stock_write', 'on', true);
SELECT throws_ok($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Arroz Carolino'), tests.wh('Arroz Carolino'), 'saida', 5, 5, 'x', tests.staff('cozinha'))$$, '23514', NULL,
  'saída com quantidade positiva: recusada (CHECK)');
SELECT throws_ok($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Arroz Carolino'), tests.wh('Arroz Carolino'), 'entrada', -5, 5, 'x', tests.staff('cozinha'))$$, '23514', NULL,
  'entrada com quantidade negativa: recusada (CHECK)');
SELECT throws_ok($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Arroz Carolino'), tests.wh('Arroz Carolino'), 'ajuste', 0, 0, 'x', tests.staff('cozinha'))$$, '23514', NULL,
  'ajuste a zero: recusado (CHECK)');
SELECT set_config('app.stock_write', '', true);

SELECT throws_like($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Arroz Carolino'), tests.wh('Arroz Carolino'), 'entrada', 5, 5, 'x', tests.staff('cozinha'))$$,
  '%só são registados pelas funções%', 'nem o serviço insere movimentos fora das funções');

-- ============================== receção HACCP só dentro de uma entrada
SELECT tests.as_user('responsavel');
SELECT public.haccp_sign('666666') AS sig \gset
SELECT throws_like(format($$SELECT public.haccp_create_reception(NULL, NULL, %L, NULL, %L, false, NULL, NULL, '{"packagingStatus":"boa","signatureId":"%s"}')$$,
  tests.product('Arroz Carolino'), tests.staff('auxiliar'), :'sig'), '%só é registada com uma entrada%',
  'chamar haccp_create_reception diretamente: recusado');

-- ================================== faturas: rascunho apagável, confirmada não
SELECT lives_ok($$DELETE FROM public.invoices WHERE id = 'd0000000-0000-0000-0000-000000000001'$$, 'rascunho: pode ser apagado');
SELECT is(tests.count($$SELECT 1 FROM public.invoice_items WHERE invoice_id = 'd0000000-0000-0000-0000-000000000001'$$), 0::bigint,
  'as linhas do rascunho vão com ele');
SELECT throws_like($$DELETE FROM public.invoices WHERE id = 'd0000000-0000-0000-0000-000000000002'$$, '%Só se podem apagar faturas em rascunho%',
  'fatura confirmada: não se apaga');

SELECT tests.as_postgres();
-- ================================================== códigos provisórios
SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT * FROM public.issue_provisional_pins(ARRAY[tests.staff('auxiliar')])$$, '42501', NULL,
  'o browser não gera códigos provisórios (só o servidor)');

SELECT tests.as_postgres();
CREATE TEMP TABLE codigos AS
  SELECT * FROM public.issue_provisional_pins(ARRAY[tests.staff('auxiliar'), tests.staff('cozinha'), tests.staff('responsavel'), tests.staff('auxiliar')]);
SELECT is((SELECT count(*) FROM codigos), 3::bigint, 'um código por funcionário (repetidos ignorados)');
SELECT is((SELECT count(DISTINCT code) FROM codigos), 3::bigint, 'códigos diferentes entre si');
SELECT ok((SELECT bool_and(code ~ '^\d{6}$') FROM codigos), 'códigos de 6 dígitos');
SELECT ok((SELECT bool_and(expires_at BETWEEN now() + interval '71 hours 59 minutes' AND now() + interval '72 hours 1 minute') FROM codigos),
  'validade de 72 horas');
SELECT is((SELECT staff_name FROM codigos WHERE staff_id = tests.staff('cozinha')), 'Teste Cozinha', 'devolve o nome do funcionário');
SELECT is(tests.count($$SELECT 1 FROM public.staff s JOIN codigos c ON c.staff_id = s.id
  WHERE s.must_change_pin AND s.pin_provisional_expires_at = c.expires_at$$), 3::bigint,
  'funcionários ficam obrigados a mudar o PIN, com a data de validade gravada');
SELECT is(public.verify_pin((SELECT code FROM codigos WHERE staff_id = tests.staff('auxiliar'))), tests.staff('auxiliar'),
  'o código provisório entra na conta certa');
SELECT is(public.verify_pin('222222'), NULL, 'o PIN antigo deixa de funcionar');
SELECT ok(NOT public.pin_in_use((SELECT code FROM codigos WHERE staff_id = tests.staff('cozinha')), tests.staff('cozinha')),
  'o código não coincide com o PIN de mais ninguém');

-- Com o código provisório, a pessoa fica sem papéis até mudar o PIN
SELECT tests.as_user('auxiliar');
SELECT is(public.current_staff_id(), NULL, 'com código provisório: sem sessão de funcionário até mudar o PIN');
SELECT tests.as_postgres();

SELECT throws_like($$SELECT * FROM public.issue_provisional_pins(ARRAY[]::uuid[])$$, '%Sem funcionários%', 'lista vazia: recusada');
UPDATE public.staff SET active = false WHERE id = tests.staff('responsavel2');
SELECT throws_like($$SELECT * FROM public.issue_provisional_pins(ARRAY[tests.staff('responsavel2')])$$, '%inativo%',
  'funcionário inativo: recusado');
SELECT throws_like($$SELECT * FROM public.issue_provisional_pins(ARRAY[tests.staff('pendente')], 0)$$, '%Validade inválida%',
  'validade inválida: recusada');

SELECT * FROM finish();
ROLLBACK;
