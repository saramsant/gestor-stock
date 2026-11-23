-- Fase R4: custo médio ponderado, valorização dos movimentos, reconstrução do histórico,
-- campo «reversed» e nota das leituras de temperatura.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

CREATE OR REPLACE FUNCTION tests.avg(_name text) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT avg_cost FROM public.products WHERE name = _name
$$;

-- ======================================================= regra (função pura)
SELECT is((public.movement_cost('entrada', 10, 2, NULL, false, 0, NULL)).new_avg, 2::numeric, 'entrada sem stock: custo = preço');
SELECT is((public.movement_cost('entrada', 10, 2, NULL, false, 10, 1)).new_avg, 1.5::numeric, 'entrada: média ponderada (10×1 + 10×2)/20');
SELECT is((public.movement_cost('entrada', 10, 2, NULL, false, -3, 1)).new_avg, 2::numeric, 'entrada com stock negativo: custo = preço');
SELECT is((public.movement_cost('entrada', 10, NULL, NULL, false, 10, 1.25)).unit_cost, 1.25::numeric, 'entrada sem preço: valorizada ao custo médio');
SELECT is((public.movement_cost('entrada', 10, NULL, NULL, false, 10, 1.25)).new_avg, 1.25::numeric, '… e não altera o custo médio');
SELECT is((public.movement_cost('saida', -4, NULL, NULL, false, 10, 1.25)).unit_cost, 1.25::numeric, 'saída: ao custo médio');
SELECT is((public.movement_cost('saida', -4, NULL, NULL, false, 10, 1.25)).new_avg, 1.25::numeric, '… sem o alterar');
SELECT is((public.movement_cost('ajuste', -10, NULL, 2, true, 20, 1.5)).new_avg, 1::numeric, 'estorno: retira a entrada (20×1,5 − 10×2)/10');
SELECT is((public.movement_cost('ajuste', -10, NULL, 2, true, 10, 1.5)).new_avg, 1.5::numeric, 'estorno que deixa stock 0: custo mantém-se');
SELECT is((public.movement_cost('ajuste', -10, NULL, 5, true, 20, 1.5)).new_avg, 1.5::numeric, 'estorno que daria custo negativo: mantém-se');
SELECT is((public.movement_cost('ajuste', 3, NULL, NULL, false, 10, 1.5)).unit_cost, 1.5::numeric, 'ajuste de inventário: ao custo médio');

-- ================================================ movimentos pelas funções
-- Arroz: 10 kg iniciais sem preço (custo desconhecido)
SELECT is(tests.avg('Arroz Carolino'), NULL::numeric, 'arroz começa sem custo médio');

SELECT tests.as_user('responsavel');
SELECT public.haccp_sign('111111') AS s1 \gset
SELECT public.register_entry(tests.product('Arroz Carolino'), 2, 'purchase', 5.50, NULL, NULL, 'L1', '2030-01-01',
  jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'s1')) AS e1 \gset
SELECT is(tests.avg('Arroz Carolino'), 1.1::numeric, '1.ª entrada com preço: custo médio = 5,50 / 5 = 1,10 €/kg');

SELECT public.haccp_sign('111111') AS s2 \gset
SELECT public.register_entry(tests.product('Arroz Carolino'), 10, 'stock', 2, NULL, NULL, 'L2', '2030-01-01',
  jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'s2')) AS e2 \gset
SELECT is(tests.avg('Arroz Carolino'), 1.4::numeric, '2.ª entrada: (20 × 1,10 + 10 × 2) / 30 = 1,40');

SELECT tests.as_user('cozinha');
SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', tests.product('Arroz Carolino'), 'quantity', 3))) AS x1 \gset
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE type = 'saida' AND product_id = tests.product('Arroz Carolino') AND unit_cost = 1.4$$),
  1::bigint, 'saída valorizada ao custo médio (1,40 €/kg) — custo nos relatórios deixa de ser 0');
SELECT is(tests.avg('Arroz Carolino'), 1.4::numeric, 'a saída não altera o custo médio');

-- Fatura confirmada e anulada: o estorno tira a entrada do custo médio
SELECT tests.as_user('responsavel');
SELECT (public.create_invoice_draft('r4.pdf'))->>'invoiceId' AS inv \gset
SELECT public.apply_invoice_extraction(:'inv', '{"items":[{"description":"ARROZ","quantity":1,"unit":"saco 5 kg"}]}'::jsonb) AS ext \gset
SELECT id AS it FROM public.invoice_items WHERE invoice_id = :'inv' \gset
SELECT public.haccp_sign('111111') AS s3 \gset
SELECT public.confirm_invoice(:'inv', '{"invoiceNumber":"R4-1"}', jsonb_build_array(jsonb_build_object(
  'itemId', :'it', 'productId', tests.product('Arroz Carolino'), 'description', 'ARROZ', 'quantity', 1, 'unit', 'saco 5 kg', 'unitKind', 'purchase',
  'unitPrice', 10, 'lot', 'L3', 'expiryDate', '2030-01-01', 'status', 'confirmado')),
  jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'s3')) AS c1 \gset
SELECT is(tests.avg('Arroz Carolino'), round((27 * 1.4 + 5 * 2)::numeric / 32, 6), 'entrada da fatura (5 kg a 2 €): (27 × 1,40 + 5 × 2) / 32');

SELECT tests.as_postgres();
SELECT id AS ch, code AS cd FROM public.step_up_create(tests.staff('responsavel'), 'cancel_invoice') \gset
SELECT public.step_up_verify(:'ch', tests.staff('responsavel'), :'cd') AS v \gset
SELECT tests.as_user('responsavel');
SELECT public.cancel_invoice(:'inv', NULL, :'ch') AS cancelled \gset
SELECT is(tests.avg('Arroz Carolino'), 1.4::numeric, 'anulação: o custo médio volta a 1,40');
SELECT is(tests.count(format($$SELECT 1 FROM public.stock_movements WHERE invoice_id = %L AND reverses_movement_id IS NOT NULL AND unit_cost = 2$$, :'inv')),
  1::bigint, 'o estorno é valorizado ao preço da entrada estornada (2 €/kg)');

-- Campo calculado «reversed» (relatórios ignoram o que foi estornado)
SELECT is((SELECT m.reversed FROM public.stock_movements m WHERE m.invoice_id = :'inv' AND m.type = 'entrada'), true, 'entrada estornada: reversed = true');
SELECT is((SELECT bool_or(public.reversed(m)) FROM public.stock_movements m WHERE m.type = 'saida'), false, 'saídas: reversed = false');

-- ================================== reconstrução do histórico (por ordem cronológica)
SELECT tests.as_postgres();
SELECT set_config('app.stock_write', 'on', true);
INSERT INTO public.stock_movements (id, product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, unit_price, created_at) VALUES
  ('aa000000-0000-0000-0000-000000000001', tests.product('Massa Esparguete'), tests.wh('Massa Esparguete'), 'entrada', 10, 10, 'x', tests.staff('responsavel'), 1, now() + interval '1 second'),
  ('aa000000-0000-0000-0000-000000000002', tests.product('Massa Esparguete'), tests.wh('Massa Esparguete'), 'entrada', 10, 10, 'x', tests.staff('responsavel'), 2, now() + interval '2 seconds');
INSERT INTO public.stock_movements (id, product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, created_at) VALUES
  ('aa000000-0000-0000-0000-000000000003', tests.product('Massa Esparguete'), tests.wh('Massa Esparguete'), 'saida', -5, 5, 'x', tests.staff('responsavel'), now() + interval '3 seconds');
INSERT INTO public.stock_movements (id, product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, reverses_movement_id, created_at) VALUES
  ('aa000000-0000-0000-0000-000000000004', tests.product('Massa Esparguete'), tests.wh('Massa Esparguete'), 'ajuste', -10, 10, 'x', tests.staff('responsavel'),
   'aa000000-0000-0000-0000-000000000002', now() + interval '4 seconds');
SELECT set_config('app.stock_write', '', true);
SELECT is(tests.avg('Massa Esparguete'), 0.5::numeric, 'massa: 10×1, 10×2 (média 1,5), sai 5, estorno de 10×2 → (15×1,5 − 20)/5 = 0,5');
SELECT is((SELECT unit_cost FROM public.stock_movements WHERE id = 'aa000000-0000-0000-0000-000000000003'), 1.5::numeric, 'saída da massa a 1,50');
SELECT is(public.rebuild_movement_costs(tests.product('Massa Esparguete')), 0, 'reconstrução dá os mesmos custos (0 alterações)');
SELECT is(tests.avg('Massa Esparguete'), 0.5::numeric, '… e o mesmo custo médio');

UPDATE public.products SET avg_cost = 99 WHERE name = 'Massa Esparguete';
SELECT public.rebuild_movement_costs(tests.product('Massa Esparguete')) AS rb \gset
SELECT is(tests.avg('Massa Esparguete'), 0.5::numeric, 'reconstrução corrige um custo médio errado');

SELECT throws_like($$UPDATE public.stock_movements SET unit_cost = 7 WHERE id = 'aa000000-0000-0000-0000-000000000003'$$,
  '%não podem ser alterados%', 'unit_cost não se altera fora da reconstrução');
SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT public.rebuild_movement_costs()$$, '42501', NULL, 'o browser não reconstrói custos');

-- ============================================ nota das leituras de temperatura
SELECT tests.as_user('cozinha');
SELECT public.record_temperature(tests.equipment('Frigorífico cozinha'), 9, 'Porta ficou aberta') AS t1 \gset
SELECT is(tests.count($$SELECT 1 FROM public.haccp_non_conformities WHERE description LIKE 'Frigorífico cozinha: 9°C%— Nota: Porta ficou aberta'
  AND corrective_action IS NULL$$), 1::bigint, 'nota da leitura fica na descrição da NC; ação corretiva vazia até resolver (B11)');

SELECT * FROM finish();
ROLLBACK;
