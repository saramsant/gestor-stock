# Plano — Fases 3 a 8

## Objetivo
Adicionar à aplicação existente (Fases 1+2) as funcionalidades de OCR de faturas, HACCP, temperaturas, relatórios, exportação contabilidade, inventário físico, offline e fotos/QR.

## Fase 3 — OCR de faturas + confirmação
- Novo ecrã de gestão: "Faturas".
- Upload de PDF/imagem de fatura.
- Extração de dados por Lovable AI Gateway (fornecedor, NIF, data, linhas de produto, quantidades, preços, lote, validade).
- Pré-visualização dos dados extraídos com possibilidade de corrigir/confirmar.
- Ao confirmar, cria automaticamente:
  - fornecedor (se novo);
  - movimentos de entrada de stock para cada linha;
  - ligação ao documento (número, data, ficheiro).
- Tabela `invoices` e `invoice_items` para guardar histórico.

## Fase 4 — HACCP na receção
- Campos adicionais na entrada de stock:
  - lote, data de validade, temperatura de transporte, estado da embalagem;
  - produtos refrigerados obrigam temperatura.
- Registo de não conformidades (temperatura fora, embalagem danificada, validade curta).
- Ecrã "Receção HACCP" com checklist e assinatura digital do responsável.
- Tabela `haccp_receptions` ligada ao movimento de entrada.

## Fase 5 — Temperaturas e limpeza
- Registo diário de temperaturas de equipamentos (frigoríficos, arca, forno).
- Alertas automáticos quando fora dos limites.
- Registo de não conformidades HACCP com ações corretivas.
- Checklist de limpeza por zona com registo de quem limpou e quando.
- Tabelas `equipment_temperatures`, `haccp_non_conformities`, `cleaning_logs`.

## Fase 6 — Relatórios
- Ecrã "Relatórios" com filtros por armazém, período, fornecedor, utente.
- Relatórios:
  - consumo por utente (higiene);
  - consumo por cozinha/carrinho (alimentar);
  - preços por fornecedor e evolução;
  - FEFO/próximo a expirar;
  - stock abaixo do mínimo.
- Exportação CSV/Excel de cada relatório.

## Fase 7 — Exportação contabilidade
- Marcação de movimentos como "enviados para contabilidade".
- Exportação CSV/SAF-T simplificado (fornecedor, NIF, data, produto, valor, IVA estimado).
- Impedir edição de movimentos já exportados.
- Tabela/coluna `accounting_exported_at` em `stock_movements`.

## Fase 8 — Inventário físico, offline e QR/fotos
- Contagem física por armazém com comparação ao stock teórico e registo de quebras.
- Modo offline: guardar operações localmente e sincronizar quando houver rede.
- Fotos de produtos/lotes por telemóvel e leitura de QR/código de barras.
- Tabelas `inventory_counts`, `inventory_breakages`.

## Decisões a confirmar
1. **Fase 3 — OCR**: quer começar por aqui?
2. **Fase 5 — Temperaturas**: equipamentos a registar (frigorífico cozinha, arca, forno, lavandaria)?
3. **Fase 7 — Contabilidade**: basta CSV com IVA estimado, ou precisa de SAF-T completo?
4. **Fase 8 — Offline**: prioridade alta ou pode ficar para o fim?

## Notas técnicas
- Usar Lovable AI Gateway para OCR (sem chave externa).
- Criar buckets de storage para faturas e fotos.
- Manter RLS em todas as novas tabelas; responsável lê tudo, outros perfis apenas o necessário.
- Preservar design existente (creme, azeitona, terracota, Atkinson Hyperlegible, botões grandes).
