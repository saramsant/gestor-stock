-- Fase R3: inventário, funcionários, entradas sem duplicados, produtos, restrições, NIF, unidade das faturas.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- ============================================================ inventário
SELECT tests.as_user('auxiliar');
SELECT throws_like(format($$SELECT public.start_inventory(%L)$$, tests.wh('Arroz Carolino')), '%Sem permissão%', 'auxiliar: não inicia contagens');

SELECT tests.as_user('responsavel');
SELECT (public.start_inventory(tests.wh('Arroz Carolino'), 'mensal'))->>'countId' AS cnt \gset
SELECT is((public.start_inventory(tests.wh('Arroz Carolino')))->>'countId', :'cnt', 'segunda chamada retoma a contagem aberta');
SELECT is((public.start_inventory(tests.wh('Arroz Carolino')))->>'reused', 'true', '… e indica que foi retomada');
SELECT is(tests.count(format($$SELECT 1 FROM public.inventory_count_lines WHERE count_id = %L AND product_id = tests.product('Arroz Carolino') AND theoretical = 10$$, :'cnt')),
  1::bigint, 'teórico congelado no início (arroz = 10)');
SELECT throws_ok(format($$INSERT INTO public.inventory_counts (warehouse_id, staff_id) VALUES (%L, tests.staff('responsavel'))$$, tests.wh('Arroz Carolino')),
  '23505', NULL, 'segunda contagem aberta no mesmo armazém: recusada (índice único)');

-- Depois do início da contagem, a cozinha gasta 2 kg de arroz. (Num teste tudo corre na mesma
-- transação, com o mesmo now(); a saída leva a hora real do relógio para ficar depois do início.)
SELECT tests.as_postgres();
SELECT set_config('app.stock_write', 'on', true);
INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, created_at)
VALUES (tests.product('Arroz Carolino'), tests.wh('Arroz Carolino'), 'saida', -2, 2, 'kg', tests.staff('cozinha'), clock_timestamp());
SELECT set_config('app.stock_write', '', true);
SELECT tests.as_user('responsavel');
SELECT id AS l_arroz FROM public.inventory_count_lines WHERE count_id = :'cnt' AND product_id = tests.product('Arroz Carolino') \gset
SELECT id AS l_iog FROM public.inventory_count_lines WHERE count_id = :'cnt' AND product_id = tests.product('Iogurte Natural') \gset
SELECT is(((public.save_count_line(:'l_arroz', 8))->>'difference')::numeric, 0::numeric, 'contados 8 kg depois da saída de 2: diferença 0 (M5)');
SELECT is(((public.save_count_line(:'l_iog', 9))->>'difference')::numeric, -1::numeric, 'iogurte: 9 contados de 10 → −1');
SELECT throws_like(format($$SELECT public.save_count_line(%L, -1)$$, :'l_iog'), '%inválida%', 'quantidade negativa: recusada');

SELECT throws_like(format($$SELECT public.close_inventory(%L, NULL)$$, :'cnt'), '%precisa de confirmação%', 'fechar sem código: recusado');
SELECT tests.as_postgres();
SELECT id AS ch, code AS cd FROM public.step_up_create(tests.staff('responsavel'), 'close_inventory') \gset
SELECT public.step_up_verify(:'ch', tests.staff('responsavel'), :'cd') AS v \gset
SELECT tests.as_user('responsavel');
SELECT is(public.close_inventory(:'cnt', :'ch'), '{"counted": 2, "adjusted": 1}'::jsonb, 'fecho: 2 contados, só 1 acerto (o iogurte)');
SELECT is(tests.stock('Arroz Carolino'), 8::numeric, 'arroz não é «reposto» (fica 8)');
SELECT is(tests.stock('Iogurte Natural'), 9::numeric, 'iogurte acertado para 9');

-- M22: inventário inexistente ou já fechado não gasta o código
SELECT tests.as_postgres();
SELECT id AS ch2, code AS cd2 FROM public.step_up_create(tests.staff('responsavel'), 'close_inventory') \gset
SELECT public.step_up_verify(:'ch2', tests.staff('responsavel'), :'cd2') AS v2 \gset
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.close_inventory(%L, %L)$$, :'cnt', :'ch2'), '%já está fechado%', 'fechar outra vez: recusado');
SELECT tests.as_postgres();
SELECT is(tests.count(format($$SELECT 1 FROM public.step_up_challenges WHERE id = %L AND used_at IS NULL$$, :'ch2')), 1::bigint,
  'o código não foi gasto (validação antes do código)');

-- ========================================================== funcionários
SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT * FROM public.admin_create_staff('X Y', ARRAY['auxiliar']::public.app_role[])$$, '42501', NULL,
  'o browser não cria funcionários diretamente');
SELECT tests.as_postgres();
CREATE TEMP TABLE novo AS SELECT * FROM public.admin_create_staff('Novo Funcionário', ARRAY['auxiliar', 'cozinha']::public.app_role[], '+351910000099');
SELECT ok((SELECT code ~ '^\d{6}$' FROM novo), 'funcionário criado com código provisório');
SELECT is(tests.count($$SELECT 1 FROM public.user_roles r JOIN novo n ON n.staff_id = r.staff_id$$), 2::bigint, 'com os dois papéis');
SELECT is(public.verify_pin((SELECT code FROM novo)), (SELECT staff_id FROM novo), 'o código dá acesso');
SELECT throws_like($$SELECT * FROM public.admin_create_staff('Sem Papéis', ARRAY[]::public.app_role[])$$, '%pelo menos um perfil%',
  'sem papéis: recusado (e nada fica gravado)');
SELECT is(tests.count($$SELECT 1 FROM public.staff WHERE name = 'Sem Papéis'$$), 0::bigint, 'nada gravado quando falha');

SELECT lives_ok($$SELECT public.admin_update_staff(tests.staff('responsavel2'), _roles => ARRAY['cozinha']::public.app_role[])$$,
  'retirar o papel de responsável a um de dois responsáveis: aceite');
SELECT throws_like($$SELECT public.admin_update_staff(tests.staff('responsavel'), _active => false)$$, '%pelo menos um responsável ativo%',
  'desativar o último responsável: recusado');
SELECT throws_like($$SELECT public.admin_update_staff(tests.staff('responsavel'), _roles => ARRAY['auxiliar']::public.app_role[])$$,
  '%pelo menos um responsável ativo%', 'retirar o papel ao último responsável: recusado');
SELECT lives_ok($$SELECT public.admin_update_staff(tests.staff('auxiliar'), _name => 'Auxiliar Renomeada', _phone => '+351910000002', _set_phone => true)$$,
  'alterar nome e telemóvel');
SELECT is(tests.count($$SELECT 1 FROM public.staff WHERE id = tests.staff('auxiliar') AND name = 'Auxiliar Renomeada' AND phone = '+351910000002'$$),
  1::bigint, 'nome e telemóvel gravados');
SELECT lives_ok($$SELECT public.admin_update_staff(tests.staff('auxiliar'), _set_phone => true)$$, 'apagar o telemóvel');
SELECT is(tests.count($$SELECT 1 FROM public.staff WHERE id = tests.staff('auxiliar') AND phone IS NULL$$), 1::bigint, 'telemóvel apagado');

SELECT is(public.change_staff_pin(tests.staff('auxiliar'), '222222', '333333'), 'in_use', 'mudar para o PIN de outra pessoa: recusado');
SELECT is(public.change_staff_pin(tests.staff('pendente'), '444444', '555555'), 'ok', 'mudar para um PIN livre: aceite');
SELECT is(tests.count($$SELECT 1 FROM public.staff WHERE id = tests.staff('pendente') AND NOT must_change_pin AND pin_provisional_expires_at IS NULL$$),
  1::bigint, 'deixa de ter o PIN por mudar');

-- ================================================ entradas sem duplicados
SELECT tests.as_user('responsavel');
SELECT public.haccp_sign('111111') AS sig \gset
SELECT is((public.register_entry(tests.product('Lixívia 5 L'), 1, 'purchase', NULL, NULL, NULL, NULL, NULL,
  jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'sig'), '99000000-0000-0000-0000-0000000000e1'))->>'duplicate', 'false', 'entrada com id de operação');
SELECT is((public.register_entry(tests.product('Lixívia 5 L'), 1, 'purchase', NULL, NULL, NULL, NULL, NULL,
  jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'sig'), '99000000-0000-0000-0000-0000000000e1'))->>'duplicate', 'true', 'reenvio: não duplica');
SELECT is(tests.stock('Lixívia 5 L'), 14::numeric, 'lixívia: 10 + 1 fardo de 4 = 14 (contado uma vez)');
SELECT tests.as_postgres();
UPDATE public.products SET active = false WHERE name = 'Detergente Multiusos 5 L';
SELECT tests.as_user('responsavel');
SELECT public.haccp_sign('111111') AS sig2 \gset
SELECT throws_like(format($$SELECT public.register_entry(%L, 1, 'stock', NULL, NULL, NULL, NULL, NULL, '{"packagingStatus":"boa","signatureId":"%s"}')$$,
  tests.product('Detergente Multiusos 5 L'), :'sig2'), '%inativo%', 'entrada em produto inativo: recusada');

-- ============================================== unidade explícita (faturas)
SELECT (public.create_invoice_draft('unidade.pdf'))->>'invoiceId' AS inv \gset
SELECT public.apply_invoice_extraction(:'inv', '{"items":[{"description":"ARROZ","quantity":2,"unit":"saco 5 kg"}]}'::jsonb) AS ext \gset
SELECT id AS it FROM public.invoice_items WHERE invoice_id = :'inv' \gset
SELECT public.haccp_sign('111111') AS sig3 \gset
SELECT tests.stock('Arroz Carolino') AS arroz_antes \gset
SELECT lives_ok(format($$SELECT public.confirm_invoice(%L, '{"invoiceNumber":"U1"}', jsonb_build_array(jsonb_build_object(
  'itemId', %L, 'productId', tests.product('Arroz Carolino'), 'description', 'ARROZ', 'quantity', 2, 'unit', 'saco 5 kg', 'unitKind', 'stock',
  'lot', 'L1', 'expiryDate', '2030-01-01', 'status', 'confirmado')), '{"packagingStatus":"boa","signatureId":"%s"}')$$, :'inv', :'it', :'sig3'),
  'linha com unidade de stock explícita');
SELECT is(tests.stock('Arroz Carolino') - :'arroz_antes'::numeric, 2::numeric, 'unitKind = stock: +2 kg (não 2 × 5)');
SELECT is(tests.count(format($$SELECT 1 FROM public.stock_movements WHERE invoice_id = %L AND input_unit = 'kg'$$, :'inv')), 1::bigint,
  'o movimento regista a unidade de stock');

-- =================================================== produtos e restrições
SELECT throws_like($$UPDATE public.products SET purchase_to_stock = 10 WHERE name = 'Arroz Carolino'$$, '%já tem movimentos%',
  'produto com movimentos: fator de conversão fixo (M11)');
SELECT throws_like($$UPDATE public.products SET warehouse_id = tests.wh('Lixívia 5 L') WHERE name = 'Arroz Carolino'$$, '%já tem movimentos%',
  'produto com movimentos: armazém fixo');
SELECT lives_ok($$UPDATE public.products SET name = 'Arroz Carolino', min_stock = 25 WHERE name = 'Arroz Carolino'$$,
  'produto com movimentos: nome e stock mínimo mudam');
SELECT lives_ok($$UPDATE public.products SET purchase_to_stock = 24 WHERE name = 'Massa Esparguete'$$, 'produto sem movimentos: fator muda');
SELECT throws_ok($$UPDATE public.products SET min_stock = -1 WHERE name = 'Massa Esparguete'$$, '23514', NULL, 'stock mínimo negativo: recusado');
SELECT throws_ok($$UPDATE public.products SET vat_rate = 150 WHERE name = 'Massa Esparguete'$$, '23514', NULL, 'IVA acima de 100: recusado');
SELECT throws_ok($$INSERT INTO public.equipment (name, min_temp, max_temp) VALUES ('Mau', 5, 0)$$, '23514', NULL, 'equipamento com mín. ≥ máx.: recusado');
SELECT throws_ok($$INSERT INTO public.cleaning_tasks (name, frequency) VALUES ('X', 'anual')$$, '23514', NULL, 'frequência desconhecida: recusada');

-- ============================================================= fornecedores
SELECT throws_like($$INSERT INTO public.suppliers (name, nif) VALUES ('Makro 2', 'PT 500 000 000')$$, 'Já existe o fornecedor «Makro Portugal»%',
  'NIF repetido (com outro formato): recusado');
SELECT throws_like($$INSERT INTO public.suppliers (name, nif) VALUES ('Mau NIF', '123456780')$$, '%não é válido%', 'NIF inválido: recusado');
SELECT lives_ok($$INSERT INTO public.suppliers (name, nif) VALUES ('Novo Fornecedor', 'PT123 456 789')$$, 'NIF válido com prefixo e espaços: aceite');
SELECT is(tests.count($$SELECT 1 FROM public.suppliers WHERE name = 'Novo Fornecedor' AND nif = '123456789'$$), 1::bigint, 'NIF guardado normalizado');
SELECT lives_ok($$INSERT INTO public.suppliers (name, nif) VALUES ('Fornecedor Espanhol', 'ESB12345678')$$, 'NIF estrangeiro: aceite');

SELECT * FROM finish();
ROLLBACK;
