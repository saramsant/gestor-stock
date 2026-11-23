-- Faturas: rascunho, extração, correspondência de produtos, confirmação, duplicados e anulação.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

SELECT id AS makro FROM public.suppliers WHERE name = 'Makro Portugal' \gset

-- ========================================================= auxiliares
SELECT ok(public.nif_is_valid('500000000'), 'NIF 500000000 válido');
SELECT ok(public.nif_is_valid('PT 500 000 000'), 'NIF com prefixo PT e espaços válido');
SELECT ok(NOT public.nif_is_valid('123456780'), 'NIF com dígito de controlo errado inválido');
SELECT ok(public.nif_is_valid('ESB12345678'), 'NIF estrangeiro com prefixo de país válido');
SELECT is(public.normalize_invoice_number(' ft a/10 '), 'FTA/10', 'n.º de fatura normalizado');
SELECT is(public.normalize_barcode(' 0056 01 '), '5601', 'código de barras sem espaços nem zeros à esquerda');

-- ========================================================= rascunho
SELECT tests.as_user('auxiliar');
SELECT throws_like($$SELECT public.create_invoice_draft('x.pdf')$$, '%Sem permissão%', 'auxiliar: não cria faturas');

SELECT tests.as_user('responsavel');
\set qr '{"issuerNif":"500000000","number":"FT A/10","date":"2026-11-10","total":"24.60","documentType":"FT","atcud":"ABC-10"}'
SELECT (public.create_invoice_draft('fatura-a.pdf', NULL, NULL, 'A:500000000*G:FT A/10', :'qr'::jsonb))->>'invoiceId' AS inv \gset
SELECT is(tests.count(format($$SELECT 1 FROM public.invoices WHERE id = %L AND status = 'rascunho' AND supplier_id = %L
  AND invoice_number = 'FT A/10' AND invoice_date = '2026-11-10' AND total_amount = 24.60 AND atcud = 'ABC-10'$$, :'inv', :'makro')),
  1::bigint, 'rascunho com os dados do QR e o fornecedor encontrado pelo NIF');
SELECT is((public.create_invoice_draft('outra-foto.jpg', 'x.jpg', 'abc', 'A:500000000*G:FT A/10', :'qr'::jsonb))->>'invoiceId', :'inv',
  'o mesmo QR abre o rascunho existente');
SELECT is(tests.count(format($$SELECT 1 FROM public.invoices WHERE id = %L AND file_path = 'x.jpg'$$, :'inv')), 1::bigint,
  'a fotografia é juntada ao rascunho que não a tinha');

-- ========================================================= extração
SELECT tests.as_postgres();
UPDATE public.products SET barcode = '5601234567890' WHERE name = 'Azeite Virgem Extra';
SELECT tests.as_user('responsavel');
SELECT is((public.apply_invoice_extraction(:'inv', jsonb_build_object(
  'supplier_name', 'MAKRO', 'supplier_nif', '999999990', 'invoice_number', 'LIDO-PELA-IA', 'total_amount', 1,
  'items', jsonb_build_array(
    jsonb_build_object('description', 'ARROZ CAROLINO 5KG', 'quantity', 2, 'unit', 'saco 5 kg', 'unit_price', 5.5, 'total_price', 11),
    jsonb_build_object('description', 'AZEITE XPTO', 'barcode', '05601234567890', 'quantity', 1, 'unit', 'caixa 6 garrafas'),
    jsonb_build_object('description', 'Produto desconhecido', 'quantity', -3),
    jsonb_build_object('description', '   ')))))->>'itemCount', '3', 'extração: 3 linhas (a linha vazia é ignorada)');
SELECT is(tests.count(format($$SELECT 1 FROM public.invoices WHERE id = %L AND invoice_number = 'FT A/10' AND total_amount = 24.60$$, :'inv')),
  1::bigint, 'o QR prevalece sobre o que a IA leu (n.º e total)');
SELECT is(tests.count(format($$SELECT 1 FROM public.invoice_items WHERE invoice_id = %L AND description = 'ARROZ CAROLINO 5KG'
  AND product_id = tests.product('Arroz Carolino') AND match_source = 'nome'$$, :'inv')), 1::bigint, 'arroz associado pelo nome');
SELECT is(tests.count(format($$SELECT 1 FROM public.invoice_items WHERE invoice_id = %L AND product_id = tests.product('Azeite Virgem Extra')
  AND match_source = 'codigo_barras'$$, :'inv')), 1::bigint, 'azeite associado pelo código de barras (com zero à esquerda)');
SELECT is(tests.count(format($$SELECT 1 FROM public.invoice_items WHERE invoice_id = %L AND description = 'Produto desconhecido'
  AND product_id IS NULL AND quantity = 1$$, :'inv')), 1::bigint, 'linha desconhecida sem produto; quantidade inválida passa a 1');
SELECT is((public.apply_invoice_extraction(:'inv', '{"items":[{"description":"ARROZ CAROLINO 5KG","quantity":2,"unit":"saco 5 kg","unit_price":5.5}]}'::jsonb))->>'itemCount',
  '1', 'reler substitui as linhas (não duplica)');

SELECT id AS it1 FROM public.invoice_items WHERE invoice_id = :'inv' \gset

-- ========================================================= confirmação
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s"}', jsonb_build_array(jsonb_build_object(
  'itemId', %L, 'productId', tests.product('Arroz Carolino'), 'description', 'ARROZ', 'quantity', 2, 'unit', 'saco 5 kg',
  'lot', 'L1', 'expiryDate', '2030-01-01', 'status', 'confirmado')))$$, :'inv', :'makro', :'it1'),
  '%Falta a verificação HACCP%', 'linhas confirmadas sem HACCP: recusado');
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s"}', jsonb_build_array(jsonb_build_object(
  'itemId', %L, 'description', 'ARROZ', 'quantity', 2, 'unit', 'saco 5 kg', 'status', 'confirmado')), '{"packagingStatus":"boa"}')$$,
  :'inv', :'makro', :'it1'), '%não tem produto associado%', 'linha confirmada sem produto: recusado');
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s"}', jsonb_build_array(jsonb_build_object(
  'itemId', %L, 'productId', tests.product('Arroz Carolino'), 'description', 'ARROZ', 'quantity', 2, 'unit', 'saco 5 kg',
  'expiryDate', '2030-01-01', 'status', 'confirmado')), '{"packagingStatus":"boa"}')$$, :'inv', :'makro', :'it1'),
  '%exige lote%', 'linha sem lote num produto que o exige: recusado');

SELECT public.haccp_sign('666666') AS sig \gset
SELECT is((public.confirm_invoice(:'inv', jsonb_build_object('supplierId', :'makro'), jsonb_build_array(jsonb_build_object(
  'itemId', :'it1', 'productId', tests.product('Arroz Carolino'), 'description', 'ARROZ CAROLINO 5KG', 'quantity', 2, 'unit', 'Saco 5 KG',
  'unitPrice', 5.5, 'lot', 'L1', 'expiryDate', '2030-01-01', 'status', 'confirmado')),
  jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'sig')))->>'movementCount', '1', 'fatura confirmada: 1 entrada');
SELECT is(tests.stock('Arroz Carolino'), 20::numeric, 'unidade igual à de compra (sem maiúsculas): 2 × 5 kg = +10');
SELECT is(tests.count(format($$SELECT 1 FROM public.stock_movements WHERE invoice_id = %L AND unit_price = 1.1 AND supplier_id = %L$$, :'inv', :'makro')),
  1::bigint, 'preço por unidade de stock (5,50 / 5) e fornecedor no movimento');
SELECT is(tests.count(format($$SELECT 1 FROM public.supplier_product_aliases WHERE supplier_id = %L AND description_norm = 'arroz carolino 5kg'
  AND product_id = tests.product('Arroz Carolino')$$, :'makro')), 1::bigint, 'correspondência memorizada para o fornecedor');
SELECT is(tests.count(format($$SELECT 1 FROM public.haccp_receptions WHERE invoice_id = %L$$, :'inv')), 1::bigint, 'receção HACCP criada');
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{}', '[]')$$, :'inv'), '%já confirmada%', 'confirmar outra vez: recusado');

-- Memória usada na fatura seguinte do mesmo fornecedor
SELECT (public.create_invoice_draft('fatura-b.pdf'))->>'invoiceId' AS inv2 \gset
SELECT public.apply_invoice_extraction(:'inv2', '{"supplier_name":"Makro Portugal","supplier_nif":"500000000","items":[{"description":"Arroz  Carolino 5kg","quantity":1}]}'::jsonb) AS ext2 \gset
SELECT is(tests.count(format($$SELECT 1 FROM public.invoice_items WHERE invoice_id = %L AND match_source = 'memoria'$$, :'inv2')), 1::bigint,
  'linha associada pela memória do fornecedor');

-- Duplicado: mesmo n.º e fornecedor de uma fatura já confirmada
SELECT id AS it2 FROM public.invoice_items WHERE invoice_id = :'inv2' \gset
SELECT public.haccp_sign('666666') AS sig2 \gset
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s","invoiceNumber":"ft a/10"}', jsonb_build_array(jsonb_build_object(
  'itemId', %L, 'productId', tests.product('Lixívia 5 L'), 'description', 'X', 'quantity', 1, 'unit', 'garrafão 5 L', 'status', 'confirmado')),
  '{"packagingStatus":"boa","signatureId":"%s"}')$$, :'inv2', :'makro', :'it2', :'sig2'), 'Fatura duplicada%', 'fatura duplicada: recusada');

-- Fornecedor novo
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"newSupplier":{"name":"Novo","nif":"123456780"},"invoiceNumber":"N1"}', '[]')$$, :'inv2'),
  '%não é válido%', 'fornecedor novo com NIF inválido: recusado');
SELECT public.haccp_sign('666666') AS sig3 \gset
SELECT is((public.confirm_invoice(:'inv2', '{"newSupplier":{"name":"Fornecedor Novo, Lda","nif":"123 456 789"},"invoiceNumber":"N1"}',
  jsonb_build_array(jsonb_build_object('itemId', :'it2', 'productId', tests.product('Lixívia 5 L'), 'description', 'LIXIVIA', 'quantity', 1,
  'unit', 'garrafão 5 L', 'status', 'confirmado')), jsonb_build_object('packagingStatus', 'boa', 'signatureId', :'sig3')))->>'supplierCreated',
  'true', 'fornecedor novo criado na confirmação');
SELECT is(tests.count($$SELECT 1 FROM public.suppliers WHERE name = 'Fornecedor Novo, Lda' AND nif = '123456789'$$), 1::bigint,
  'fornecedor novo gravado com o NIF normalizado');

-- QR: nota de crédito e NIF diferente do fornecedor
SELECT (public.create_invoice_draft('nc.pdf', NULL, NULL, 'A:500000000*D:NC',
  '{"issuerNif":"500000000","number":"NC A/1","documentType":"NC"}'::jsonb))->>'invoiceId' AS inv_nc \gset
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s"}', '[]')$$, :'inv_nc', :'makro'),
  '%Notas de crédito%', 'nota de crédito: recusada');
SELECT (public.create_invoice_draft('outro-nif.pdf', NULL, NULL, 'A:123456789*G:FT B/1',
  '{"issuerNif":"999999990","number":"FT B/1","date":"2026-11-10","total":"10","documentType":"FT"}'::jsonb))->>'invoiceId' AS inv_nif \gset
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s"}', '[]')$$, :'inv_nif', :'makro'),
  '%o código QR da fatura indica%', 'fornecedor com NIF diferente do QR: recusado');

-- M10 (corrigido na Fase R3): pelo menos uma linha confirmada e QR completo, verificados no servidor
SELECT (public.create_invoice_draft('vazia.pdf'))->>'invoiceId' AS inv_vazia \gset
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s","invoiceNumber":"V1"}', '[]')$$, :'inv_vazia', :'makro'),
  '%pelo menos uma linha%', 'fatura sem linhas confirmadas: recusada');
SELECT (public.create_invoice_draft('qr-sem-total.pdf', NULL, NULL, 'A:500000000*G:FT C/1',
  '{"issuerNif":"500000000","number":"FT C/1","date":"2026-11-10","documentType":"FT"}'::jsonb))->>'invoiceId' AS inv_qr1 \gset
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s"}', '[]')$$, :'inv_qr1', :'makro'),
  '%não tem o total%', 'QR sem total: recusado no servidor');
SELECT (public.create_invoice_draft('qr-nif-mau.pdf', NULL, NULL, 'A:500000001*G:FT C/2',
  '{"issuerNif":"500000001","number":"FT C/2","date":"2026-11-10","total":"5","documentType":"FT"}'::jsonb))->>'invoiceId' AS inv_qr2 \gset
SELECT throws_like(format($$SELECT public.confirm_invoice(%L, '{"supplierId":"%s"}', '[]')$$, :'inv_qr2', :'makro'),
  '%NIF do emitente no código QR%', 'QR com NIF do emitente inválido: recusado no servidor');

-- ========================================================= anulação
SELECT throws_like(format($$SELECT public.cancel_invoice(%L, 'erro', NULL)$$, :'inv'), '%precisa de confirmação%',
  'anular fatura confirmada sem código: recusado');

SELECT tests.as_postgres();
SELECT id AS ch, code AS cd FROM public.step_up_create(tests.staff('responsavel'), 'cancel_invoice') \gset
SELECT is(public.step_up_verify(:'ch', tests.staff('responsavel'), :'cd'), 'ok', 'código de confirmação verificado');
SELECT tests.as_user('responsavel');
SELECT is(public.cancel_invoice(:'inv', 'erro de teste', :'ch'), 1, 'fatura anulada: 1 entrada estornada');
SELECT is(tests.stock('Arroz Carolino'), 10::numeric, 'stock do arroz volta a 10');
SELECT is(tests.count(format($$SELECT 1 FROM public.stock_movements m JOIN public.stock_movements o ON o.id = m.reverses_movement_id
  WHERE o.invoice_id = %L AND m.type = 'ajuste' AND m.quantity = -o.quantity AND m.note LIKE 'Anulação da fatura FT A/10 — erro de teste'$$, :'inv')),
  1::bigint, 'estorno ligado ao movimento original, com o motivo');
SELECT is(tests.count(format($$SELECT 1 FROM public.haccp_receptions WHERE invoice_id = %L$$, :'inv')), 1::bigint, 'a receção HACCP mantém-se');
SELECT throws_like(format($$SELECT public.cancel_invoice(%L, NULL, NULL)$$, :'inv'), '%já está anulada%', 'anular outra vez: recusado');
SELECT (public.create_invoice_draft('descartar.pdf'))->>'invoiceId' AS inv_desc \gset
SELECT lives_ok(format($$SELECT public.cancel_invoice(%L, NULL, NULL)$$, :'inv_desc'), 'descartar rascunho: sem código');
SELECT is(tests.count(format($$SELECT 1 FROM public.invoices WHERE id = %L AND status = 'anulada'$$, :'inv_desc')), 1::bigint,
  'rascunho descartado fica «anulada» (não é apagado)');

-- M4: anulação que deixa stock negativo (Fase R3: aviso + confirmação explícita)
-- Lixívia: 10 + 1 (fatura inv2) = 11; sai 10,5 → anular a fatura deixaria −0,5
SELECT public.register_exits(jsonb_build_array(jsonb_build_object('productId', tests.product('Lixívia 5 L'), 'quantity', 10.5))) AS saida \gset
SELECT tests.as_postgres();
SELECT id AS ch2, code AS cd2 FROM public.step_up_create(tests.staff('responsavel'), 'cancel_invoice') \gset
SELECT public.step_up_verify(:'ch2', tests.staff('responsavel'), :'cd2') AS v2 \gset
SELECT tests.as_user('responsavel');
-- M4 / D4 (corrigido na Fase R3)
SELECT throws_like(format($$SELECT public.cancel_invoice(%L, NULL, %L)$$, :'inv2', :'ch2'),
  'A anulação deixa stock negativo em: Lixívia 5 L (fica com -0.5 garrafão 5 L)%', 'anular sem aceitar o stock negativo: recusado, com a lista');
SELECT is(tests.count(format($$SELECT 1 FROM public.step_up_challenges WHERE id = %L AND used_at IS NULL$$, :'ch2')), 1::bigint,
  'o código de confirmação não foi gasto na recusa');
SELECT is(public.cancel_invoice(:'inv2', NULL, :'ch2', true), 1, 'anular aceitando o stock negativo');
SELECT is(tests.stock('Lixívia 5 L'), -0.5::numeric, 'lixívia fica com −0,5');
SELECT is(tests.count(format($$SELECT 1 FROM public.stock_movements WHERE invoice_id = %L AND note LIKE '%%stock negativo aceite%%'$$, :'inv2')),
  1::bigint, 'o estorno regista que o stock negativo foi aceite');

SELECT * FROM finish();
ROLLBACK;
