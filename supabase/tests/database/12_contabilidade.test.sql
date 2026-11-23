-- Exportação para a contabilidade (D6).
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- Faturas: A confirmada em outubro, B confirmada em novembro, C rascunho em outubro
SELECT tests.as_postgres();
SELECT id AS makro FROM public.suppliers WHERE name = 'Makro Portugal' \gset
SELECT set_config('app.invoice_status_change', 'on', true);
INSERT INTO public.invoices (id, file_name, status, created_by_staff_id, invoice_number, invoice_date, total_amount, supplier_id) VALUES
  ('ca000000-0000-0000-0000-00000000000a', 'a.pdf', 'confirmada', tests.staff('responsavel'), 'FT A/1', '2026-10-15', 123.00, :'makro'),
  ('ca000000-0000-0000-0000-00000000000b', 'b.pdf', 'confirmada', tests.staff('responsavel'), 'FT A/2', '2026-11-05', 50.00, :'makro'),
  ('ca000000-0000-0000-0000-00000000000c', 'c.pdf', 'rascunho', tests.staff('responsavel'), 'FT A/3', '2026-10-20', 10.00, :'makro');
SELECT set_config('app.invoice_status_change', '', true);

SELECT tests.as_user('auxiliar');
SELECT throws_like($$SELECT public.accounting_export_preview('2026-10-01', '2026-10-31')$$, '%Sem permissão%', 'auxiliar: não vê a exportação');
SELECT throws_like($$SELECT public.create_accounting_export('2026-10-01', '2026-10-31')$$, '%Sem permissão%', 'auxiliar: não exporta');

SELECT tests.as_user('responsavel');
SELECT is(public.accounting_export_preview('2026-10-01', '2026-10-31'),
  '{"drafts": 1, "toExport": 1, "withoutTotal": 0, "toExportTotal": 123.00, "alreadyExported": 0}'::jsonb,
  'pré-visualização de outubro: 1 confirmada por exportar (123 €), 1 rascunho');
SELECT throws_like($$SELECT public.create_accounting_export('2026-10-31', '2026-10-01')$$, '%Período inválido%', 'período invertido: recusado');
SELECT throws_like($$SELECT public.create_accounting_export('2025-01-01', '2026-10-31')$$, '%mais de um ano%', 'período de mais de um ano: recusado');

SELECT public.create_accounting_export('2026-10-01', '2026-10-31', 'Outubro') AS exp \gset
SELECT is(tests.count(format($$SELECT 1 FROM public.accounting_exports WHERE id = %L AND row_count = 1 AND total_amount = 123
  AND period_from = '2026-10-01' AND note = 'Outubro' AND exported_by_staff_id = tests.staff('responsavel')$$, :'exp')), 1::bigint,
  'exportação registada (1 fatura, 123 €)');
SELECT is(tests.count(format($$SELECT 1 FROM public.invoices WHERE accounting_export_id = %L$$, :'exp')), 1::bigint, 'só a fatura de outubro confirmada fica marcada');
SELECT is(tests.count($$SELECT 1 FROM public.invoices WHERE id = 'ca000000-0000-0000-0000-00000000000c' AND accounting_export_id IS NULL$$), 1::bigint,
  'o rascunho não é exportado');
SELECT is(tests.count(format($$SELECT 1 FROM public.access_logs WHERE action = 'accounting_export' AND details->>'exportId' = %L$$, :'exp')), 1::bigint,
  'exportação no registo de atividade');
SELECT throws_like($$SELECT public.create_accounting_export('2026-10-01', '2026-10-31')$$, '%Não há faturas confirmadas por exportar%',
  'exportar outra vez o mesmo período: nada a exportar');
SELECT is((public.accounting_export_preview('2026-10-01', '2026-10-31'))->>'alreadyExported', '1', 'pré-visualização mostra a já exportada');

-- Depois de enviada: não se anula nem se altera
SELECT tests.as_postgres();
SELECT id AS ch, code AS cd FROM public.step_up_create(tests.staff('responsavel'), 'cancel_invoice') \gset
SELECT public.step_up_verify(:'ch', tests.staff('responsavel'), :'cd') AS v \gset
SELECT tests.as_user('responsavel');
SELECT throws_like(format($$SELECT public.cancel_invoice('ca000000-0000-0000-0000-00000000000a', NULL, %L)$$, :'ch'),
  '%enviada para a contabilidade%', 'fatura enviada: não se anula');
SELECT tests.as_postgres();
SELECT throws_like($$UPDATE public.invoices SET total_amount = 1 WHERE id = 'ca000000-0000-0000-0000-00000000000a'$$, '%não pode ser alterada%',
  'fatura enviada: não se altera (nem com a chave de serviço)');

-- Fatura sem data: conta pelo dia em que foi registada (Lisboa)
SELECT set_config('app.invoice_status_change', 'on', true);
INSERT INTO public.invoices (id, file_name, status, created_by_staff_id, total_amount)
VALUES ('ca000000-0000-0000-0000-00000000000d', 'd.pdf', 'confirmada', tests.staff('responsavel'), 7);
SELECT set_config('app.invoice_status_change', '', true);
SELECT is((SELECT public.invoice_accounting_date(i) FROM public.invoices i WHERE id = 'ca000000-0000-0000-0000-00000000000d'),
  (now() AT TIME ZONE 'Europe/Lisbon')::date, 'sem data: dia de registo em Lisboa');

-- Consumos ao custo médio (hoje)
SELECT tests.as_user('responsavel');
SELECT public.haccp_sign('111111') AS s1 \gset
SELECT public.register_entry(tests.product('Lixívia 5 L'), 1, 'purchase', 8, NULL, NULL, NULL, NULL,
  jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'s1')) AS e1 \gset
SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', tests.product('Lixívia 5 L'), 'quantity', 3))) AS x1 \gset
SELECT (now() AT TIME ZONE 'Europe/Lisbon')::date AS hoje \gset
SELECT is((SELECT quantity_value FROM public.accounting_consumption(:'hoje', :'hoje') WHERE warehouse = 'Limpeza' AND kind = 'entrada_manual'),
  8.00::numeric, 'entrada manual: 4 garrafões × 2 € = 8,00');
SELECT is((SELECT quantity_value FROM public.accounting_consumption(:'hoje', :'hoje') WHERE warehouse = 'Limpeza' AND kind = 'saida'),
  round(3 * (14 * 2.0 / 14), 2)::numeric, 'saída de 3 garrafões ao custo médio');
SELECT is((SELECT without_cost FROM public.accounting_consumption(:'hoje', :'hoje') WHERE warehouse = 'Limpeza' AND kind = 'saida'), 0::bigint,
  'saída depois de uma entrada com preço: valorizada');
SELECT ok((SELECT sum(without_cost) FROM public.accounting_consumption(:'hoje', :'hoje') WHERE kind = 'entrada_manual' AND warehouse <> 'Limpeza') > 0,
  'stock inicial sem preço aparece como «sem custo»');
SELECT tests.as_user('auxiliar');
SELECT throws_like(format($$SELECT * FROM public.accounting_consumption(%L, %L)$$, :'hoje', :'hoje'), '%Sem permissão%', 'auxiliar: não vê os consumos');

SELECT * FROM finish();
ROLLBACK;
