-- Escritas diretas pela API (PostgREST) que deviam passar só pelas funções de negócio.
--
-- Como se testa: o Supabase dá GRANT por omissão e, sem política RLS, um UPDATE/DELETE
-- afeta 0 linhas sem erro. Por isso tenta-se a escrita com tests.try() (ignora o erro)
-- e verifica-se o EFEITO nos dados com tests.count() (sem RLS).
-- A1, A3 e M13 foram corrigidos na Fase R1.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- SQL reutilizado
\set saida_creme 'INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, resident_id) VALUES (tests.product(''Creme Barreira 200 ml''), tests.wh(''Creme Barreira 200 ml''), ''saida'', -1, 1, ''x'', tests.staff(''auxiliar''), ''c0000000-0000-0000-0000-000000000001'')'

-- ================================================== o que já está protegido

-- ---- auxiliar
SELECT tests.as_user('auxiliar');
SELECT throws_ok($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Creme Barreira 200 ml'), tests.wh('Creme Barreira 200 ml'), 'entrada', 5, 5, 'x', tests.staff('auxiliar'))$$,
  '42501', NULL, 'auxiliar: não insere entradas');
SELECT throws_ok($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Arroz Carolino'), tests.wh('Arroz Carolino'), 'saida', -1, 1, 'x', tests.staff('auxiliar'))$$,
  '42501', NULL, 'auxiliar: não insere saídas noutro armazém');
SELECT throws_ok($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Creme Barreira 200 ml'), tests.wh('Creme Barreira 200 ml'), 'saida', -1, 1, 'x', tests.staff('responsavel'))$$,
  '42501', NULL, 'auxiliar: não insere movimentos em nome de outro');
SELECT throws_ok($$INSERT INTO public.products (warehouse_id, name) VALUES (tests.wh('Creme Barreira 200 ml'), 'X')$$,
  '42501', NULL, 'auxiliar: não cria produtos');
SELECT throws_ok($$INSERT INTO public.invoices (file_name, created_by_staff_id) VALUES ('x', tests.staff('auxiliar'))$$,
  '42501', NULL, 'auxiliar: não cria faturas');
SELECT throws_ok($$INSERT INTO public.residents (name) VALUES ('X')$$, '42501', NULL, 'auxiliar: não cria utentes');
SELECT throws_ok($$INSERT INTO public.user_roles (staff_id, role) VALUES (tests.staff('auxiliar'), 'responsavel')$$,
  '42501', NULL, 'auxiliar: não se dá o papel de responsável');

SELECT tests.try($$UPDATE public.staff SET must_change_pin = false, active = true$$);
SELECT is(tests.count($$SELECT 1 FROM public.staff WHERE id = tests.staff('pendente') AND must_change_pin$$), 1::bigint,
  'auxiliar: não altera fichas de funcionários');

-- ---- PIN por mudar
SELECT tests.as_user('pendente');
SELECT throws_ok($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id, resident_id)
  VALUES (tests.product('Creme Barreira 200 ml'), tests.wh('Creme Barreira 200 ml'), 'saida', -1, 1, 'x', tests.staff('pendente'), 'c0000000-0000-0000-0000-000000000001')$$,
  '42501', NULL, 'PIN por mudar: não insere movimentos');
SELECT tests.try($$UPDATE public.staff SET must_change_pin = false WHERE id = tests.staff('pendente')$$);
SELECT is(tests.count($$SELECT 1 FROM public.staff WHERE id = tests.staff('pendente') AND must_change_pin$$), 1::bigint,
  'PIN por mudar: não desliga a obrigação de mudar o PIN');

-- ---- responsável (sem políticas de UPDATE/DELETE → 0 linhas)
SELECT tests.as_user('responsavel');
SELECT tests.try($$UPDATE public.stock_movements SET quantity = 999$$);
SELECT tests.try($$DELETE FROM public.stock_movements$$);
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE quantity = 999$$), 0::bigint, 'responsável: não altera movimentos');
SELECT ok(tests.count($$SELECT 1 FROM public.stock_movements$$) > 0, 'responsável: não apaga movimentos');

SELECT throws_like($$UPDATE public.invoices SET status = 'anulada' WHERE id = 'd0000000-0000-0000-0000-000000000002'$$,
  '%só muda ao confirmar ou anular%', 'responsável: estado da fatura não muda diretamente');
INSERT INTO public.inventory_counts (id, warehouse_id, staff_id)
VALUES ('f0000000-0000-0000-0000-000000000009', tests.wh('Arroz Carolino'), tests.staff('responsavel'));
SELECT throws_like($$UPDATE public.inventory_counts SET closed_at = now() WHERE id = 'f0000000-0000-0000-0000-000000000009'$$,
  '%só se fecha pela função%', 'responsável: inventário aberto não se fecha diretamente');
SELECT throws_like($$UPDATE public.inventory_counts SET note = 'x' WHERE id = 'f0000000-0000-0000-0000-000000000001'$$,
  '%fechado não pode ser alterado%', 'responsável: inventário fechado não se altera');

SELECT tests.try($$UPDATE public.haccp_receptions SET lot = 'X'$$);
SELECT tests.try($$DELETE FROM public.haccp_receptions$$);
SELECT is(tests.count($$SELECT 1 FROM public.haccp_receptions WHERE lot IS NOT DISTINCT FROM 'X'$$), 0::bigint, 'responsável: não altera receções HACCP');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_receptions WHERE id = 'e0000000-0000-0000-0000-000000000001'$$), 1::bigint, 'responsável: não apaga receções HACCP');

SELECT throws_like($$UPDATE public.haccp_non_conformities SET description = 'mudada' WHERE id = 'e1000000-0000-0000-0000-000000000001'$$,
  '%Só é possível registar a resolução%', 'responsável: descrição da NC não muda');
SELECT tests.try($$DELETE FROM public.haccp_non_conformities$$);
SELECT is(tests.count($$SELECT 1 FROM public.haccp_non_conformities$$), 2::bigint, 'responsável: não apaga NC');

SELECT tests.try($$UPDATE public.app_settings SET refrigerated_max_temp = 10$$);
SELECT is(tests.count($$SELECT 1 FROM public.app_settings WHERE refrigerated_max_temp = 5$$), 1::bigint,
  'responsável: limites HACCP não mudam sem a função (e o código)');

SELECT tests.try($$INSERT INTO public.user_roles (staff_id, role) VALUES (tests.staff('auxiliar'), 'cozinha')$$);
SELECT is(tests.count($$SELECT 1 FROM public.user_roles WHERE staff_id = tests.staff('auxiliar')$$), 1::bigint,
  'responsável: papéis não se atribuem pela API (só pelo servidor, com código)');

-- ---- mesmo com a chave de serviço / dono das tabelas (triggers)
SELECT tests.as_postgres();
SELECT throws_like($$UPDATE public.stock_movements SET quantity = quantity + 1$$, '%não podem ser alterados%',
  'serviço: movimentos não se alteram (trigger)');
SELECT throws_like($$DELETE FROM public.stock_movements$$, '%não podem ser apagados%', 'serviço: movimentos não se apagam (trigger)');
SELECT throws_like($$DELETE FROM public.haccp_receptions$$, '%não podem ser alterados nem apagados%',
  'serviço: receções HACCP não se apagam (trigger)');
SELECT throws_like($$DELETE FROM public.haccp_non_conformities$$, '%não podem ser apagadas%',
  'serviço: NC não se apagam (trigger)');

-- ================================================ A1 — movimentos (Fase R1)
SELECT tests.as_user('auxiliar');
SELECT tests.try(:'saida_creme');
SELECT tests.try($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Lixívia 5 L'), tests.wh('Lixívia 5 L'), 'saida', 50, 50, 'x', tests.staff('auxiliar'))$$);
SELECT tests.as_user('responsavel');
SELECT tests.try($$INSERT INTO public.stock_movements (product_id, warehouse_id, type, quantity, input_quantity, input_unit, staff_id)
  VALUES (tests.product('Arroz Carolino'), tests.wh('Arroz Carolino'), 'entrada', 5, 5, 'x', tests.staff('responsavel'))$$);
SELECT tests.as_postgres();

-- A1 — movimentos só pelas funções de negócio (corrigido na Fase R1)
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE staff_id = tests.staff('auxiliar') AND product_id = tests.product('Creme Barreira 200 ml')$$),
  0::bigint, 'auxiliar: saída direta (sem register_exits) recusada');
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE type = 'saida' AND quantity > 0$$),
  0::bigint, 'auxiliar: «saída» positiva (aumenta o stock) recusada');
SELECT is(tests.count($$SELECT 1 FROM public.stock_movements WHERE type = 'entrada' AND staff_id = tests.staff('responsavel') AND input_unit = 'x'$$),
  0::bigint, 'responsável: entrada direta (sem HACCP) recusada');

-- ============================================ A3 — edições diretas (Fase R1)
SELECT tests.as_user('responsavel');
SELECT tests.try($$INSERT INTO public.invoices (file_name, status, created_by_staff_id) VALUES ('ja-confirmada', 'confirmada', tests.staff('responsavel'))$$);
SELECT tests.try($$UPDATE public.invoices SET total_amount = 1, invoice_number = 'OUTRO' WHERE id = 'd0000000-0000-0000-0000-000000000002'$$);
SELECT tests.try($$UPDATE public.invoice_items SET quantity = 99 WHERE id = 'd1000000-0000-0000-0000-000000000002'$$);
SELECT tests.try($$INSERT INTO public.invoice_items (invoice_id, description) VALUES ('d0000000-0000-0000-0000-000000000002', 'linha nova')$$);
SELECT tests.try($$INSERT INTO public.haccp_receptions (product_id, staff_id, signed_by_name) VALUES (tests.product('Arroz Carolino'), tests.staff('responsavel'), 'Assinatura falsa')$$);
SELECT tests.try($$UPDATE public.inventory_count_lines SET counted = 0, difference = -10 WHERE count_id = 'f0000000-0000-0000-0000-000000000001'$$);
SELECT tests.as_postgres();

-- A3 — faturas, HACCP e inventário só pelas funções (corrigido na Fase R1)
SELECT is(tests.count($$SELECT 1 FROM public.invoices WHERE file_name = 'ja-confirmada'$$), 0::bigint, 'fatura: não se cria já confirmada');
SELECT is(tests.count($$SELECT 1 FROM public.invoices WHERE invoice_number = 'OUTRO'$$), 0::bigint, 'fatura confirmada: cabeçalho não muda');
SELECT is(tests.count($$SELECT 1 FROM public.invoice_items WHERE quantity = 99$$), 0::bigint, 'fatura confirmada: linhas não mudam');
SELECT is(tests.count($$SELECT 1 FROM public.invoice_items WHERE description = 'linha nova'$$), 0::bigint, 'fatura confirmada: não se acrescentam linhas');
SELECT is(tests.count($$SELECT 1 FROM public.haccp_receptions WHERE signed_by_name = 'Assinatura falsa'$$), 0::bigint, 'receção HACCP: não se cria sem assinatura');
SELECT is(tests.count($$SELECT 1 FROM public.inventory_count_lines WHERE difference = -10$$), 0::bigint, 'inventário fechado: linhas não mudam');

-- Apagamentos (por último: se não forem recusados, os dados desaparecem)
SELECT tests.as_user('responsavel');
SELECT tests.try($$DELETE FROM public.invoice_items WHERE id = 'd1000000-0000-0000-0000-000000000002'$$);
SELECT tests.try($$DELETE FROM public.inventory_counts WHERE id = 'f0000000-0000-0000-0000-000000000001'$$);
SELECT tests.try($$DELETE FROM public.equipment_temperatures$$);
SELECT tests.try($$DELETE FROM public.cleaning_logs$$);
SELECT tests.as_postgres();

-- A3 (corrigido na Fase R1)
SELECT is(tests.count($$SELECT 1 FROM public.invoice_items WHERE id = 'd1000000-0000-0000-0000-000000000002'$$), 1::bigint, 'fatura confirmada: linhas não se apagam');
SELECT is(tests.count($$SELECT 1 FROM public.inventory_counts WHERE id = 'f0000000-0000-0000-0000-000000000001'$$), 1::bigint, 'inventário fechado: não se apaga');

-- M13 — temperaturas e limpezas imutáveis (corrigido na Fase R1)
SELECT ok(tests.count($$SELECT 1 FROM public.equipment_temperatures$$) > 0, 'temperaturas: não se apagam');
SELECT ok(tests.count($$SELECT 1 FROM public.cleaning_logs$$) > 0, 'registos de limpeza: não se apagam');

SELECT * FROM finish();
ROLLBACK;
