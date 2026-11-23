# Plano de melhorias (a seguir às fases A–F)

Acordado em 18/11/2026. Cada fase tem o seu commit e os seus testes.

## Fase G — Fundações

- **G1. Testes no projeto e automáticos.** Os testes E2E (Playwright), os simuladores (Claude e WhatsApp) e o script de reposição da base de dados passam para `e2e/`. `bun run test:e2e` corre-os localmente; o GitHub Actions corre-os a cada push (Supabase de teste + build Cloudflare).
- **G2. Registo de erros em produção.** Registos da Cloudflare (Workers Logs) para o servidor; erros do browser enviados para o mesmo registo.
- **G3. Cópias de segurança diárias.** Tarefa diária no GitHub Actions: exportação da base de dados (e, semanalmente, das fotos e PDFs das faturas), cifrada com uma palavra-passe da instituição. Instruções testadas para repor.
- **G4. Tipos gerados automaticamente.** `src/integrations/supabase/types.ts` gerado a partir da base de dados; o CI avisa se uma migração não atualizou os tipos.

## Fase H — Avisos de stock

- O responsável define em Definições, por categoria de produto, quando é emitido o aviso; um produto pode ter exceção.
- Avisos no Painel («Precisa de atenção») e contador no menu de Gestão.
- **Por decidir:**
  1. Regra: quantidade fixa, dias de consumo (ritmo do último mês), ou ambas à escolha por categoria.
  2. Incluir avisos de validade (dias antes, por categoria)? Aproximados enquanto as saídas não registarem o lote.
  3. Só na app, ou também resumo diário (email/Telegram, gratuitos)?

## Fase I — Lista de compras

- Gerada a partir dos avisos de stock, agrupada pelo último fornecedor de cada produto, com último preço e quantidade sugerida; editável.
- Exporta para PDF/impressão e CSV; guardada como «encomenda»; ao chegar a fatura, mostra o que ficou por entregar.
- **Por decidir:** quantidade sugerida até um stock máximo (por produto/categoria) ou para N dias de consumo.

## Fase J — App instalável que abre sem rede

- Instalável no tablet; abre sem rede (aplicação e listas de produtos/utentes/equipamentos guardadas no aparelho); registos sem rede enviados quando a ligação voltar; aviso «Nova versão disponível».
- Limite: sem rede não se inicia sessão (o PIN é verificado no servidor). Quem já tem sessão continua; se a sessão terminar por inatividade sem rede, só se volta a entrar com rede.

## Fase K — RGPD

- Prazos de conservação com limpeza automática: faturas 10 anos (obrigação fiscal); registos HACCP pelo prazo do plano HACCP; registos técnicos (logins, códigos, operações offline) 30–90 dias.
- Utente que sai: exportar os seus dados e anonimizar o nome no histórico (os movimentos de stock mantêm-se).
- Página «Privacidade» na app: o que é recolhido, para quê, e subcontratantes (Supabase, Cloudflare, Anthropic, serviço de códigos).
- **Por decidir:** prazo de conservação dos registos HACCP segundo o plano HACCP do lar.

## Também em aberto

- Canal dos códigos de confirmação: WhatsApp (pago, já implementado) ou alternativa gratuita — app autenticadora (recomendada), Telegram ou email.
- Ponto 6 (lotes nas saídas / FEFO) ficou de fora por agora.
