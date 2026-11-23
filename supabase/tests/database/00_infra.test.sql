-- Verifica que os utilitários de teste funcionam.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT plan(6);

SELECT tests.as_user('responsavel');
SELECT is(public.current_staff_id(), tests.staff('responsavel'), 'responsável tem sessão de funcionário');
SELECT tests.as_user('pendente');
SELECT is(public.current_staff_id(), NULL, 'PIN por mudar: sem sessão de funcionário');
SELECT tests.as_user('intruso');
SELECT is(public.current_staff_id(), NULL, 'conta Auth sem funcionário: sem sessão');
SELECT tests.as_postgres();
SELECT is(tests.stock('Arroz Carolino'), 10::numeric, 'stock inicial do arroz = 10');

-- A base real começa sem os produtos/fornecedores de exemplo (migração 20261123150000):
-- os que existem agora foram todos criados nesta transação pelos dados de demonstração.
SELECT is((SELECT count(*) FROM public.products WHERE created_at < now()), 0::bigint, 'sem produtos de exemplo antigos');
SELECT is((SELECT count(*) FROM public.suppliers WHERE created_at < now()), 0::bigint, 'sem fornecedores de exemplo antigos');
SELECT * FROM finish();
ROLLBACK;
