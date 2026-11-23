-- Quem consegue ler o quê (RLS).
-- A2/S14 corrigidos na Fase R1; A4 (leitura por papel) na Fase R2.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- ---------------------------------------------------------------- visitante
SELECT tests.as_user('anon');
-- (O Supabase dá GRANT por omissão a anon/authenticated; quem protege é a RLS.)
SELECT is((SELECT count(*) FROM public.invoices), 0::bigint, 'anon: não lê faturas');
SELECT is((SELECT count(*) FROM public.residents), 0::bigint, 'anon: não lê utentes');
SELECT throws_ok('SELECT id FROM public.staff', '42501', NULL, 'anon: sem acesso à tabela de funcionários');
SELECT is((SELECT count(*) FROM public.products), 0::bigint, 'anon: não lê produtos');

-- ------------------------------------------- conta Auth sem funcionário / PIN por mudar
SELECT tests.as_user('intruso');
SELECT is((SELECT count(*) FROM public.products), 0::bigint, 'intruso: não vê produtos');
SELECT is((SELECT count(*) FROM public.residents), 0::bigint, 'intruso: não vê utentes');
SELECT is((SELECT count(*) FROM public.invoices), 0::bigint, 'intruso: não vê faturas');
SELECT is((SELECT count(*) FROM public.haccp_receptions), 0::bigint, 'intruso: não vê receções');
SELECT is((SELECT count(*) FROM storage.objects WHERE bucket_id = 'invoices'), 0::bigint, 'intruso: não vê ficheiros de faturas');

SELECT tests.as_user('pendente');
SELECT is((SELECT count(*) FROM public.products), 0::bigint, 'PIN por mudar: não vê produtos');
SELECT is((SELECT count(*) FROM public.invoices), 0::bigint, 'PIN por mudar: não vê faturas');
SELECT is((SELECT count(*) FROM public.residents), 0::bigint, 'PIN por mudar: não vê utentes');

-- ----------------------------------------------------------------- auxiliar
SELECT tests.as_user('auxiliar');
SELECT is((SELECT count(*) FROM public.products p JOIN public.warehouses w ON w.id = p.warehouse_id WHERE w.code = 'alimentar'),
          0::bigint, 'auxiliar: não vê produtos alimentares');
SELECT ok((SELECT count(*) FROM public.products p JOIN public.warehouses w ON w.id = p.warehouse_id WHERE w.code = 'higiene') > 0,
          'auxiliar: vê produtos de higiene');
SELECT ok((SELECT count(*) FROM public.residents) > 0, 'auxiliar: vê utentes (saídas de higiene)');
SELECT is((SELECT count(*) FROM public.stock_movements WHERE staff_id <> tests.staff('auxiliar')), 0::bigint,
          'auxiliar: só vê os seus movimentos');
SELECT is((SELECT count(*) FROM public.staff), 1::bigint, 'auxiliar: só vê a sua ficha');
SELECT lives_ok('SELECT id, name, active, must_change_pin, phone, pin_provisional_expires_at FROM public.staff', 'auxiliar: lê as colunas públicas da sua ficha');
SELECT is(public.has_role(tests.uid('auxiliar'), 'auxiliar'), true, 'auxiliar: has_role sobre si próprio funciona');
SELECT is((SELECT count(*) FROM public.suppliers), 0::bigint, 'auxiliar: não vê fornecedores');
SELECT ok((SELECT count(*) FROM public.cleaning_tasks) > 0, 'auxiliar: vê tarefas de limpeza');

-- A4 — leitura por papel (corrigido na Fase R2)
SELECT is((SELECT count(*) FROM public.invoices), 0::bigint, 'auxiliar: não vê faturas');
SELECT is((SELECT count(*) FROM public.invoice_items), 0::bigint, 'auxiliar: não vê linhas de faturas');
SELECT is((SELECT count(*) FROM storage.objects WHERE bucket_id = 'invoices'), 0::bigint, 'auxiliar: não vê ficheiros de faturas');
SELECT is((SELECT count(*) FROM public.haccp_receptions), 0::bigint, 'auxiliar: não vê receções HACCP');
SELECT is((SELECT count(*) FROM public.haccp_non_conformities), 0::bigint, 'auxiliar: não vê não conformidades');
SELECT is((SELECT count(*) FROM public.equipment_temperatures), 0::bigint, 'auxiliar: não vê temperaturas');
SELECT is((SELECT count(*) FROM public.equipment), 0::bigint, 'auxiliar: não vê equipamentos');

-- A2 (corrigido na Fase R1)
SELECT throws_ok('SELECT pin_hash FROM public.staff', '42501', NULL, 'auxiliar: não lê o pin_hash');

-- S14 (corrigido na Fase R1)
SELECT is(public.has_role(tests.uid('responsavel'), 'responsavel'), false, 'auxiliar: não descobre papéis de outros');

-- ------------------------------------------------------------------ cozinha
SELECT tests.as_user('cozinha');
SELECT is((SELECT count(*) FROM public.products p JOIN public.warehouses w ON w.id = p.warehouse_id WHERE w.code <> 'alimentar'),
          0::bigint, 'cozinha: só vê produtos alimentares');
SELECT ok((SELECT count(*) FROM public.equipment) > 0, 'cozinha: vê equipamentos');
SELECT ok((SELECT count(*) FROM public.equipment_temperatures) > 0, 'cozinha: vê temperaturas');
SELECT ok((SELECT count(*) FROM public.haccp_non_conformities WHERE source = 'temperatura') > 0, 'cozinha: vê NC de temperatura');

-- A4 — leitura por papel (corrigido na Fase R2)
SELECT is((SELECT count(*) FROM public.invoices), 0::bigint, 'cozinha: não vê faturas');
SELECT is((SELECT count(*) FROM public.residents), 0::bigint, 'cozinha: não vê utentes');
SELECT is((SELECT count(*) FROM public.haccp_receptions), 0::bigint, 'cozinha: não vê receções HACCP');
SELECT is((SELECT count(*) FROM public.haccp_non_conformities WHERE source <> 'temperatura'), 0::bigint,
          'cozinha: só vê NC de temperatura');
SELECT is((SELECT count(*) FROM storage.objects WHERE bucket_id = 'invoices'), 0::bigint, 'cozinha: não vê ficheiros de faturas');

-- -------------------------------------------------------------- responsável
SELECT tests.as_user('responsavel');
SELECT ok((SELECT count(*) FROM public.invoices) >= 2, 'responsável: vê faturas');
SELECT ok((SELECT count(*) FROM public.haccp_receptions) >= 1, 'responsável: vê receções');
SELECT ok((SELECT count(*) FROM public.haccp_non_conformities) >= 2, 'responsável: vê todas as NC');
SELECT ok((SELECT count(*) FROM public.staff) >= 5, 'responsável: vê todos os funcionários');
SELECT ok((SELECT count(*) FROM public.stock_movements) > 0, 'responsável: vê todos os movimentos');
SELECT ok((SELECT count(*) FROM storage.objects WHERE bucket_id = 'invoices') >= 1, 'responsável: vê ficheiros de faturas');
-- Tabelas sem políticas: nenhuma linha visível, nem para o responsável.
SELECT tests.as_postgres();
INSERT INTO public.login_attempts (ip, success) VALUES ('teste', false);
SELECT tests.as_user('responsavel');
SELECT is((SELECT count(*) FROM public.step_up_challenges), 0::bigint, 'responsável: não lê códigos de confirmação');
SELECT is((SELECT count(*) FROM public.haccp_signatures), 0::bigint, 'responsável: não lê assinaturas');
SELECT is((SELECT count(*) FROM public.login_attempts), 0::bigint, 'responsável: não lê tentativas de login');

-- A2 (corrigido na Fase R1)
SELECT throws_ok('SELECT pin_hash FROM public.staff', '42501', NULL, 'responsável: não lê o pin_hash dos colegas');

SELECT * FROM finish();
ROLLBACK;
