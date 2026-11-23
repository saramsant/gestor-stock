-- Códigos de confirmação (step-up) e inventário.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- ============================================== códigos de confirmação
SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT * FROM public.step_up_create(tests.staff('responsavel'), 'cancel_invoice')$$, '42501', NULL,
  'o browser não gera códigos (só o servidor)');
SELECT throws_ok($$SELECT public.step_up_verify(gen_random_uuid(), tests.staff('responsavel'), '123456')$$, '42501', NULL,
  'o browser não verifica códigos (só o servidor)');

SELECT tests.as_postgres();
SELECT id AS ch, code AS cd FROM public.step_up_create(tests.staff('responsavel'), 'close_inventory') \gset
SELECT ok(:'cd' ~ '^\d{6}$', 'código com 6 dígitos');
SELECT is(tests.count(format($$SELECT 1 FROM public.step_up_challenges WHERE id = %L AND code_hash <> %L
  AND expires_at BETWEEN now() + interval '179 seconds' AND now() + interval '181 seconds'$$, :'ch', :'cd')), 1::bigint,
  'guardado só o hash; válido 180 s');
SELECT is(public.step_up_verify(:'ch', tests.staff('responsavel2'), :'cd'), 'invalid', 'código de outra pessoa: inválido');
SELECT is(public.step_up_verify(:'ch', tests.staff('responsavel'), '000000'), 'invalid', '1.ª tentativa errada');

-- Consumir antes de verificar
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.step_up_consume(%L, 'close_inventory')$$, :'ch'), '%precisa de confirmação%',
  'código ainda não verificado: não serve');
SELECT tests.as_postgres();
SELECT is(public.step_up_verify(:'ch', tests.staff('responsavel'), :'cd'), 'ok', 'código certo: ok');
SELECT is(public.step_up_verify(:'ch', tests.staff('responsavel'), :'cd'), 'used', 'verificar outra vez: «used»');

SELECT tests.as_user('responsavel2');
SELECT throws_like(format($$SELECT public.step_up_consume(%L, 'close_inventory')$$, :'ch'), '%precisa de confirmação%',
  'outra pessoa não usa o código');
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.step_up_consume(%L, 'cancel_invoice')$$, :'ch'), '%precisa de confirmação%',
  'código de outra ação não serve');
SELECT lives_ok(format($$SELECT public.step_up_consume(%L, 'close_inventory')$$, :'ch'), 'código usado na ação certa');
SELECT throws_like(format($$SELECT public.step_up_consume(%L, 'close_inventory')$$, :'ch'), '%precisa de confirmação%',
  'código só serve uma vez');

-- Bloqueio às 5 tentativas, expiração e validade de 5 minutos depois de verificado
SELECT tests.as_postgres();
SELECT id AS ch2, code AS cd2 FROM public.step_up_create(tests.staff('responsavel'), 'staff_admin') \gset
SELECT public.step_up_verify(:'ch2', tests.staff('responsavel'), '000000') AS r1 \gset
SELECT public.step_up_verify(:'ch2', tests.staff('responsavel'), '000000') AS r2 \gset
SELECT public.step_up_verify(:'ch2', tests.staff('responsavel'), '000000') AS r3 \gset
SELECT public.step_up_verify(:'ch2', tests.staff('responsavel'), '000000') AS r4 \gset
SELECT is(public.step_up_verify(:'ch2', tests.staff('responsavel'), '000000'), 'blocked', '5.ª tentativa errada: bloqueado');
SELECT is(public.step_up_verify(:'ch2', tests.staff('responsavel'), :'cd2'), 'blocked', 'depois de bloqueado, nem o certo serve');

SELECT id AS ch3, code AS cd3 FROM public.step_up_create(tests.staff('responsavel'), 'staff_admin') \gset
UPDATE public.step_up_challenges SET expires_at = now() - interval '1 second' WHERE id = :'ch3';
SELECT is(public.step_up_verify(:'ch3', tests.staff('responsavel'), :'cd3'), 'expired', 'código expirado');

SELECT id AS ch4, code AS cd4 FROM public.step_up_create(tests.staff('responsavel'), 'staff_admin') \gset
SELECT public.step_up_verify(:'ch4', tests.staff('responsavel'), :'cd4') AS r5 \gset
UPDATE public.step_up_challenges SET verified_at = now() - interval '6 minutes' WHERE id = :'ch4';
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.step_up_consume(%L, 'staff_admin')$$, :'ch4'), '%precisa de confirmação%',
  'verificado há mais de 5 minutos: não serve');

-- Limite de 10 códigos por 10 minutos (já foram pedidos 4)
SELECT tests.as_postgres();
DO $$ BEGIN
  FOR i IN 1..6 LOOP PERFORM * FROM public.step_up_create(tests.staff('responsavel'), 'staff_admin'); END LOOP;
END $$;
SELECT throws_like($$SELECT * FROM public.step_up_create(tests.staff('responsavel'), 'staff_admin')$$, '%Demasiados códigos%',
  '11.º código em 10 minutos: recusado');

-- ============================================================ inventário
SELECT tests.as_user('responsavel');
INSERT INTO public.inventory_counts (id, warehouse_id, staff_id)
VALUES ('f0000000-0000-0000-0000-000000000002', tests.wh('Arroz Carolino'), tests.staff('responsavel'));
INSERT INTO public.inventory_count_lines (count_id, product_id, theoretical, counted, difference) VALUES
  ('f0000000-0000-0000-0000-000000000002', tests.product('Arroz Carolino'), 10, 7, -3),
  ('f0000000-0000-0000-0000-000000000002', tests.product('Iogurte Natural'), 10, 12, 2),
  ('f0000000-0000-0000-0000-000000000002', tests.product('Azeite Virgem Extra'), 0, NULL, NULL);

SELECT throws_like($$SELECT public.close_inventory('f0000000-0000-0000-0000-000000000002', NULL)$$, '%precisa de confirmação%',
  'fechar inventário sem código: recusado');

SELECT tests.as_user('auxiliar');
SELECT throws_like($$SELECT public.close_inventory('f0000000-0000-0000-0000-000000000002', NULL)$$, '%Sem permissão%',
  'auxiliar: não fecha inventários');
SELECT tests.try($$INSERT INTO public.inventory_counts (warehouse_id, staff_id) VALUES (tests.wh('Lixívia 5 L'), tests.staff('auxiliar'))$$);
SELECT is(tests.count($$SELECT 1 FROM public.inventory_counts WHERE staff_id = tests.staff('auxiliar')$$), 0::bigint,
  'auxiliar: não inicia contagens');

SELECT tests.as_postgres();
SELECT id AS ch5, code AS cd5 FROM public.step_up_create(tests.staff('responsavel2'), 'close_inventory') \gset
SELECT public.step_up_verify(:'ch5', tests.staff('responsavel2'), :'cd5') AS r6 \gset
SELECT tests.as_user('responsavel2');
SELECT is(public.close_inventory('f0000000-0000-0000-0000-000000000002', :'ch5'), '{"counted": 2, "adjusted": 2}'::jsonb,
  'fecho: 2 linhas contadas, 2 acertos');
SELECT is(tests.stock('Arroz Carolino'), 7::numeric, 'arroz acertado para o contado (7)');
SELECT is(tests.stock('Iogurte Natural'), 12::numeric, 'iogurte acertado para o contado (12)');
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE batch_id = 'f0000000-0000-0000-0000-000000000002' AND type = 'ajuste'
  AND note LIKE 'Inventário físico — acerto de quebra'$$), 1::bigint, 'acerto de quebra registado');
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE product_id = tests.product('Azeite Virgem Extra')$$), 0::bigint,
  'linha não contada: sem acerto');
SELECT is(tests.count($$SELECT 1 FROM public.inventory_counts WHERE id = 'f0000000-0000-0000-0000-000000000002' AND closed_at IS NOT NULL$$),
  1::bigint, 'contagem fechada');

SELECT tests.as_postgres();
SELECT id AS ch6, code AS cd6 FROM public.step_up_create(tests.staff('responsavel2'), 'close_inventory') \gset
SELECT public.step_up_verify(:'ch6', tests.staff('responsavel2'), :'cd6') AS r7 \gset
SELECT tests.as_user('responsavel2');
SELECT throws_like(format($$SELECT public.close_inventory('f0000000-0000-0000-0000-000000000002', %L)$$, :'ch6'), '%já está fechado%',
  'fechar outra vez: recusado');

SELECT * FROM finish();
ROLLBACK;
