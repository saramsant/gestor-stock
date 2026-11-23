-- =====================================================================
-- Remover os produtos e fornecedores de exemplo da migração inicial
-- (20260903134229), para a instituição começar a testar com os seus dados.
--
-- Apaga-se só o que nunca foi usado. Um produto ou fornecedor de exemplo que
-- já tenha movimentos, faturas, contagens, registos HACCP ou correspondências
-- fica DESATIVADO (os movimentos e registos HACCP são imutáveis e o histórico
-- não se perde).
--
-- Ficam: armazéns, categorias, zonas, equipamentos e tarefas de limpeza
-- (configuração genérica de um lar, editável na Gestão).
-- Os testes usam os mesmos produtos de demonstração, criados por
-- supabase/tests/helpers/demo-data.psql (nunca em produção).
-- =====================================================================

CREATE TEMP TABLE _exemplo_produtos (name text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO _exemplo_produtos VALUES
  ('Arroz Carolino'), ('Massa Esparguete'), ('Azeite Virgem Extra'), ('Leite Meio-Gordo UHT'), ('Iogurte Natural'),
  ('Frango Inteiro Congelado'), ('Água 1,5 L'), ('Fralda Adulto Tamanho M'), ('Fralda Adulto Tamanho L'),
  ('Creme Barreira 200 ml'), ('Toalhitas Húmidas'), ('Luvas Nitrilo M'), ('Detergente Multiusos 5 L'),
  ('Lixívia 5 L'), ('Papel Higiénico Industrial');

CREATE TEMP TABLE _exemplo_fornecedores (name text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO _exemplo_fornecedores VALUES ('Makro Portugal'), ('Distribuidora Alimentar Local'), ('Higiene & Cuidados Lda');

-- Produtos usados: desativar
UPDATE public.products p SET active = false
 WHERE p.name IN (SELECT name FROM _exemplo_produtos)
   AND (EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.product_id = p.id)
     OR EXISTS (SELECT 1 FROM public.invoice_items i WHERE i.product_id = p.id)
     OR EXISTS (SELECT 1 FROM public.inventory_count_lines l WHERE l.product_id = p.id)
     OR EXISTS (SELECT 1 FROM public.haccp_receptions r WHERE r.product_id = p.id)
     OR EXISTS (SELECT 1 FROM public.haccp_non_conformities n WHERE n.product_id = p.id));

-- Produtos nunca usados: apagar (as correspondências da memória vão em cascata)
DELETE FROM public.products p
 WHERE p.name IN (SELECT name FROM _exemplo_produtos)
   AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.product_id = p.id)
   AND NOT EXISTS (SELECT 1 FROM public.invoice_items i WHERE i.product_id = p.id)
   AND NOT EXISTS (SELECT 1 FROM public.inventory_count_lines l WHERE l.product_id = p.id)
   AND NOT EXISTS (SELECT 1 FROM public.haccp_receptions r WHERE r.product_id = p.id)
   AND NOT EXISTS (SELECT 1 FROM public.haccp_non_conformities n WHERE n.product_id = p.id);

-- Fornecedores usados: desativar
UPDATE public.suppliers s SET active = false
 WHERE s.name IN (SELECT name FROM _exemplo_fornecedores)
   AND (EXISTS (SELECT 1 FROM public.invoices i WHERE i.supplier_id = s.id)
     OR EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.supplier_id = s.id)
     OR EXISTS (SELECT 1 FROM public.haccp_receptions r WHERE r.supplier_id = s.id));

-- Fornecedores nunca usados: apagar
DELETE FROM public.suppliers s
 WHERE s.name IN (SELECT name FROM _exemplo_fornecedores)
   AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.supplier_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.supplier_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM public.haccp_receptions r WHERE r.supplier_id = s.id);
