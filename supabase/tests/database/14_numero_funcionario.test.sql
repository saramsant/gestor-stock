-- Número de funcionário, entrada com número + código, código provisório cifrado.
BEGIN;
\ir ../helpers/fixtures.psql
SELECT no_plan();

-- ============================================================ números
SELECT is((SELECT employee_number FROM public.staff WHERE id = '00000000-0000-0000-0000-000000000001'), 1,
  'Administrador com o n.º 1');
SELECT is(tests.count($$SELECT employee_number FROM public.staff GROUP BY employee_number HAVING count(*) > 1$$), 0::bigint,
  'números únicos');
INSERT INTO public.staff (name, pin_hash) VALUES ('Nova Pessoa', extensions.crypt('818181', extensions.gen_salt('bf')));
SELECT is((SELECT employee_number FROM public.staff WHERE name = 'Nova Pessoa'),
          (SELECT max(employee_number) FROM public.staff WHERE name <> 'Nova Pessoa') + 1,
  'funcionário novo recebe o número seguinte');
SELECT throws_like($$UPDATE public.staff SET employee_number = 999 WHERE name = 'Nova Pessoa'$$, '%não pode ser alterado%',
  'o número não muda');

-- ============================================================ entrada
SELECT is(public.verify_login((SELECT employee_number FROM public.staff WHERE name = 'Nova Pessoa'), '818181'),
          (SELECT id FROM public.staff WHERE name = 'Nova Pessoa'), 'número + código certos: entra');
SELECT is(public.verify_login((SELECT employee_number FROM public.staff WHERE name = 'Nova Pessoa'), '000000'), NULL,
  'código errado: recusado');
SELECT is(public.verify_login(1, '818181'), NULL, 'código certo com o número de outra pessoa: recusado');
SELECT is(public.verify_login(99999, '818181'), NULL, 'número inexistente: recusado');
SELECT is(public.verify_login((SELECT employee_number FROM public.staff WHERE name = 'Nova Pessoa'), '818181'' OR ''1''=''1'), NULL,
  'código mal formado: recusado');

-- ============================================================ código provisório cifrado
SELECT code AS prov FROM public.issue_provisional_pins(ARRAY[(SELECT id FROM public.staff WHERE name = 'Nova Pessoa')]) \gset
SELECT lives_ok($$SELECT public.store_provisional_code((SELECT id FROM public.staff WHERE name = 'Nova Pessoa'), 'v1:abc:def')$$,
  'servidor guarda o código cifrado');
SELECT is((SELECT provisional_code_enc FROM public.staff WHERE name = 'Nova Pessoa'), 'v1:abc:def', '… guardado');

SELECT tests.as_user('responsavel');
SELECT throws_ok($$SELECT provisional_code_enc FROM public.staff$$, '42501', NULL, 'responsável: não lê o código cifrado diretamente');
SELECT lives_ok($$SELECT employee_number FROM public.staff$$, 'responsável: lê os números');
SELECT throws_ok($$SELECT public.store_provisional_code(tests.staff('auxiliar'), 'x')$$, '42501', NULL, 'browser: não guarda códigos');
SELECT throws_ok($$SELECT public.verify_login(1, '135790')$$, '42501', NULL, 'browser: não verifica entradas');
SELECT tests.as_user('auxiliar');
SELECT throws_ok($$SELECT provisional_code_enc FROM public.staff$$, '42501', NULL, 'auxiliar: não lê o código cifrado');

SELECT tests.as_postgres();
-- Ao escolher o PIN pessoal, o código guardado desaparece.
SELECT is(public.change_staff_pin((SELECT id FROM public.staff WHERE name = 'Nova Pessoa'), :'prov', '727272'), 'ok',
  'funcionário escolhe o PIN pessoal');
SELECT is((SELECT provisional_code_enc FROM public.staff WHERE name = 'Nova Pessoa'), NULL,
  'o código provisório guardado foi apagado');
SELECT lives_ok($$SELECT public.store_provisional_code((SELECT id FROM public.staff WHERE name = 'Nova Pessoa'), 'v1:x:y')$$,
  'guardar depois do PIN pessoal…');
SELECT is((SELECT provisional_code_enc FROM public.staff WHERE name = 'Nova Pessoa'), NULL,
  '… não guarda nada (o PIN pessoal nunca fica legível)');

-- Um código novo substitui o anterior (o antigo apaga-se ao mudar o PIN).
SELECT code AS prov2 FROM public.issue_provisional_pins(ARRAY[(SELECT id FROM public.staff WHERE name = 'Nova Pessoa')]) \gset
SELECT public.store_provisional_code((SELECT id FROM public.staff WHERE name = 'Nova Pessoa'), 'v1:old:old') \gset
SELECT code AS prov3 FROM public.issue_provisional_pins(ARRAY[(SELECT id FROM public.staff WHERE name = 'Nova Pessoa')]) \gset
SELECT is((SELECT provisional_code_enc FROM public.staff WHERE name = 'Nova Pessoa'), NULL,
  'gerar outro código apaga o guardado anterior');
-- Desativar apaga o código.
SELECT public.store_provisional_code((SELECT id FROM public.staff WHERE name = 'Nova Pessoa'), 'v1:a:b') \gset
UPDATE public.staff SET active = false WHERE name = 'Nova Pessoa';
SELECT is((SELECT provisional_code_enc FROM public.staff WHERE name = 'Nova Pessoa'), NULL, 'desativar apaga o código guardado');

SELECT * FROM finish();
ROLLBACK;
