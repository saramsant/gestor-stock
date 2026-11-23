# Plano de correções R0–R5

Acordado em 18/11/2026, a partir da análise em [ANALISE_FUNCIONAL.md](ANALISE_FUNCIONAL.md). Os códigos entre parênteses (A1, M4, B7…) remetem para a secção 10 desse documento.

Cada fase tem a sua migração nova (nunca se altera uma migração já aplicada), os seus testes e o seu commit.

## Ordem e relação com as fases G–K

**R0 → R1 → R2** vêm primeiro, porque corrigem falhas de segurança. **R3** pode correr em paralelo com a G2 (registo de erros) e a G3 (cópias de segurança). **R4** vem antes da fase H (avisos de stock), porque os avisos dependem de stock e custos corretos. **R5** absorve a G4 (tipos gerados) e parte da K (RGPD).

O R0 é a parte de base de dados da G1. Os testes E2E com Playwright continuam na G1.

## Decisões tomadas

| # | Tema | Decisão |
| --- | --- | --- |
| D1 | Temperaturas | Só a **cozinha** (e o responsável) registam leituras. Verificação feita também no servidor |
| D2 | PINs | Ao aplicar a R1, **cada funcionário recebe um código provisório** e tem de o mudar para o seu PIN pessoal no primeiro acesso. O responsável pode gerar a qualquer momento um **novo código provisório** para um funcionário, que assim volta a definir o seu PIN. Os códigos são gerados pelo servidor e o responsável não os escolhe |
| D3 | Login | Limite por IP com **rate limiting**: atrasos progressivos e bloqueio temporário só do IP. **Acaba o bloqueio global**. Sem aparelhos autorizados |
| D4 | Anular uma fatura que deixa o stock negativo | **Permitido**, com aviso e confirmação explícita |
| D5 | Custo das saídas | **Custo médio ponderado** |
| D6 | Contabilidade (`accounting_exports`, `vat_rate`) | **Fica como está até ao fim das R0–R5**. Discute-se depois se é para implementar ou retirar |

---

## R0 — Rede de testes ✅ (concluída a 18/11/2026)

> Feito: `supabase/tests/` (7 ficheiros, 232 testes, dos quais 32 `todo()` para as correções R1–R3), `bun run test:db`, secção no README. O Supabase local passa a ser lançado a partir do repositório (`npx supabase@2 start`).


- **Testes SQL** (pgTAP, `supabase test db`) para cada papel (auxiliar, cozinha, responsável, PIN por mudar, sem funcionário).
  - Verificam o que cada papel consegue ler, inserir, alterar e apagar em cada tabela e bucket.
  - Os casos que hoje passam e não deviam (A1–A4) ficam marcados como «falha esperada» e mudam de sinal em R1/R2.
- **Testes das funções transacionais**: `register_exits`, `register_entry`, `confirm_invoice`, `cancel_invoice`, `close_inventory`, `step_up_*` e `haccp_sign`.
- **Script** `bun run test:db`.
- **Concluída quando:** os testes correm localmente contra o Supabase local e descrevem o comportamento atual.

## R1 — Fechar as portas na base de dados ✅ (concluída a 19/11/2026, por aplicar em produção)

> Feito:
> - Migração `20261119090000_r1_fechar_escritas_diretas.sql`.
> - Server functions `createStaff` (agora com código provisório), `issueProvisionalPin` e `issueProvisionalPinsForAll`; `resetStaffPin` foi retirada.
> - Login recusa códigos provisórios expirados.
> - Ecrã de Funcionários com os botões «Códigos para todos» e «Gerar código provisório», estado do acesso e lista para imprimir. A sessão termina quando o próprio código muda.
> - `types.ts` passa a ser gerado (`npx supabase@2 gen types typescript --local`).
> - Testes: 257 pgTAP (os 17 `todo()` da R1 retirados; ficam 15 da R2/R3) e E2E com o browser (18/18).
>
> **Como aplicar em produção (por esta ordem):**
> 1. Cópia de segurança: `npx supabase@2 db dump --data-only -f backup-antes-r1.sql`.
> 2. `npx supabase@2 db push`. O código atual continua a funcionar com a migração.
> 3. `bun run deploy`.
> 4. O responsável entra, vai a Gestão → Funcionários → **Códigos para todos**, confirma com o código WhatsApp, **imprime** a lista e fecha-a (a sessão termina).
> 5. Cada pessoa entra com o seu código nas 72 horas seguintes e escolhe o PIN. Quem não o fizer a tempo pede um código novo ao responsável (botão da chave).


| Problema | Correção |
| --- | --- |
| A1: INSERT direto de movimentos | Trigger em `stock_movements` só aceita INSERT com `app.stock_write = on`, ligado só pelas funções de negócio. CHECK do sinal: `saida` < 0, `entrada` > 0 |
| A2: `pin_hash` legível | Leitura de `staff` só por colunas, sem `pin_hash` |
| A3: edições diretas | `invoices`: trigger também no INSERT (só `rascunho`) e alterações de cabeçalho só em rascunho. `invoice_items`: alterações só com a fatura em rascunho. `haccp_receptions`: INSERT só pelas funções. Inventário: contagem e linhas fechadas imutáveis; sem DELETE |
| M13: registos HACCP apagáveis | Remover DELETE em `equipment_temperatures` e `cleaning_logs`; `ON DELETE RESTRICT` a partir de equipamentos e tarefas |
| B23 | `haccp_sign` exige 6 dígitos e assinante com `must_change_pin = false` |
| S14 | `has_role` só responde sobre o próprio utilizador (ou com a chave de serviço) |

**Códigos provisórios (D2)**

- **Base de dados:** nova coluna `staff.pin_provisional_expires_at`. O código provisório deixa de funcionar ao fim de **72 horas**. Depois disso, é preciso pedir outro ao responsável.
- **Server function `issueProvisionalPin(staffId)`**, para o responsável, com step-up `staff_admin`.
  - Gera no servidor um código aleatório de 6 dígitos que não coincida com o PIN de outra pessoa.
  - Põe `must_change_pin = true` e mostra o código **uma vez**.
  - Substitui o «Redefinir PIN» atual, em que o responsável escolhia o PIN.
- **Server function `issueProvisionalPinsForAll()`**, para o arranque da R1, com step-up.
  - Gera um código para cada funcionário ativo.
  - Mostra a lista **uma vez**, numa página própria para imprimir e distribuir.
  - O responsável que gera a lista recebe também o seu.
- **Primeiro acesso** com um código provisório: vai para `/alterar-pin`, como hoje.
- **Ecrã de Funcionários:** o estado «Código provisório (expira em …)» ou «Código provisório expirado».
- **Script `admin:pin`:** mantém-se como recurso de emergência para o Administrador.

**Concluída quando:** os testes de «contornar a função» do R0 falham como devem; saídas, entradas, faturas e inventário continuam a funcionar; a lista de códigos provisórios é gerada e todos os funcionários passam por `/alterar-pin`.

## R2 — Acesso por papel, custos e login ✅ (concluída a 19/11/2026, por aplicar em produção)

> Feito:
> - Migração `20261119120000_r2_leitura_por_papel_limites.sql`:
>   - leitura por papel, conforme o quadro abaixo;
>   - `record_temperature` só para a cozinha e o responsável;
>   - tabela e função `rate_limit_take`;
>   - função `login_failures_recent` para o aviso no Painel.
> - Login: tentativa registada logo no início; atraso de 1 s, 2 s, 4 s… (até 30 s) a partir da 5.ª falha do IP; bloqueio só do IP às 20 falhas; bloqueio por aparelho às 8; **sem bloqueio global**.
> - Painel: aviso quando há 30 ou mais PINs errados na última hora.
> - Leitura pelo Claude: só responsável; no máximo 3 leituras por fatura e 30 por hora (contadas antes da chamada).
> - Limites por funcionário: 60 faturas/hora, 60 fotos/hora, 10 mudanças de PIN/hora. Os códigos WhatsApp já tinham limite na base de dados (10 em 10 minutos).
> - Testes: 277 pgTAP (os 13 `todo()` da R2 retirados; ficam 2 da R3); E2E da R2 14/14 e regressão da R1 18/18.
>
> **Em produção:** `npx supabase@2 db push` e depois `bun run deploy`. Pode ir junto com a R1, aplicando as duas migrações pela ordem.


**Leitura por papel** (substitui a regra geral da MRO de «qualquer funcionário lê»):

| Dados | Auxiliar | Cozinha | Responsável |
| --- | --- | --- | --- |
| Faturas, linhas, ficheiros, compras | ❌ | ❌ | ✅ |
| Utentes | ✅ (saídas de higiene) | ❌ | ✅ |
| Equipamentos, temperaturas | ❌ | ✅ | ✅ |
| Receções HACCP | ❌ | ❌ | ✅ |
| Não conformidades | ❌ | só as de temperatura | ✅ |
| Tarefas e registos de limpeza, zonas | ✅ | ✅ | ✅ |
| Produtos e stock | só os seus armazéns (como hoje) | só os seus armazéns | ✅ |

**Restantes correções da R2**

- **M12, D1:** `record_temperature` exige o papel cozinha ou responsável.
- **A5:** `extractInvoice` verifica o papel antes de chamar o Claude e tem um limite de leituras: 3 por fatura e 30 por hora no total.
- **A6, D3: limites de login.**
  - Por IP: a partir da 5.ª falha em 15 minutos, cada tentativa espera mais tempo (1 s, 2 s, 4 s… até 30 s). Às 20 falhas, bloqueio de 15 minutos **só desse IP**.
  - Por aparelho: mantém-se, como camada extra.
  - **Sem bloqueio global.** Em vez disso, um registo e um aviso no Painel do responsável quando o total de falhas for anormal.
- **Rate limiting** também em `changeMyPin`, `requestStepUp`, `createInvoice` e `uploadProductPhoto`, com uma tabela única de contadores por funcionário e por IP.

## R3 — Regras transacionais e validação no servidor ✅ (concluída a 19/11/2026, por aplicar em produção)

> Feito (migração `20261119150000_r3_transacoes_validacao.sql`):
> - **Inventário:**
>   - funções `start_inventory` (uma só contagem aberta por armazém, com índice único) e `save_count_line`, com a hora da contagem em cada linha;
>   - o acerto desconta os movimentos feitos durante a contagem;
>   - o código de confirmação só é gasto depois de validar;
>   - o ecrã explica a diferença.
> - **Funcionários:** `admin_create_staff`, `admin_update_staff` e `change_staff_pin` (transacionais; PIN único com trinco).
> - **Entradas:** `register_entry` com `clientOpId` (reenvios não duplicam) e recusa produtos inativos.
> - **Faturas:**
>   - pelo menos uma linha confirmada;
>   - QR completo e com NIF válido, verificados no servidor;
>   - unidade explícita por linha (`unitKind`, enviada pelo ecrã).
> - **Anulação com stock negativo:** recusada com a lista dos produtos; o ecrã pede confirmação e repete com `acceptNegative`, sem pedir outro código WhatsApp; o estorno regista «stock negativo aceite».
> - **Produtos com movimentos:** armazém, unidade de stock e fatores de conversão não mudam. A unidade de stock foi acrescentada ao plano, porque mudá-la também reinterpreta o histórico.
> - **Restrições:** stock mínimo ≥ 0, IVA 0–100, mín. < máx. nos equipamentos, frequência das tarefas, NIF de fornecedor normalizado, válido e único (o formulário aceita o prefixo PT e NIFs estrangeiros).
> - **Datas e não conformidades:** datas validadas com Zod (`src/lib/validation.ts`); resolver uma NC inexistente ou já resolvida dá erro.
> - **Testes:** 333 pgTAP, sem nenhum `todo()` pendente; E2E da R3 14/14 e regressões R1 18/18 e R2 14/14.
>
> **Em produção:** `npx supabase@2 db push` e depois `bun run deploy`, de preferência junto com a R1 e a R2.
> - Se houver armazéns com duas contagens abertas e já com quantidades contadas, a migração para com uma mensagem e é preciso fechar ou apagar a repetida antes. As repetidas sem nada contado são apagadas automaticamente.
> - Fornecedores com NIFs repetidos já existentes não são alterados, mas deixam de poder ser gravados com o mesmo NIF.


- **Inventário (M5, M6, M22).**
  - Nova função SQL `start_inventory`, com índice único parcial: uma só contagem aberta por armazém.
  - Nova coluna `counted_at` nas linhas.
  - No fecho: acerto = contado − (teórico + movimentos entre o início e `counted_at`).
  - O step-up é consumido depois das validações.
- **Funcionários (M7).** `create_staff` e `update_staff` passam a funções SQL transacionais, com a unicidade do PIN protegida por um trinco.
- **Entradas (M8).** `register_entry` passa a usar `clientOpId`, como as saídas.
- **Faturas.**
  - (M10) Erros do QR e exigência de pelo menos uma linha confirmada também em `confirm_invoice`.
  - (M9) Cada linha indica explicitamente `unitKind: purchase | stock`.
  - (M4, D4) `cancel_invoice` calcula o stock resultante. Se ficar negativo, devolve um aviso com a lista dos produtos afetados e só avança com `_accept_negative = true`. O ecrã mostra a lista e pede confirmação.
- **Produtos (M11).** Trigger que impede alterar `purchase_to_stock`, `stock_to_consumption` ou `warehouse_id` num produto com movimentos. A alternativa é criar um produto novo.
- **Restrições na base de dados (B7, B8, B18).**
  - `min_stock ≥ 0`, `vat_rate` entre 0 e 100, `min_temp < max_temp`, `frequency` em `diaria/semanal/mensal`.
  - NIF de fornecedor validado com `nif_is_valid` e único depois de normalizado. Antes disso, um relatório dos duplicados existentes.
  - Datas validadas com Zod (`AAAA-MM-DD`).
- **B12.** `resolveNonConformity` dá erro se nenhuma linha for alterada.

## R4 — Relatórios corretos e custo médio ponderado ✅ (concluída a 23/11/2026, por aplicar em produção)

> Feito (migração `20261123090000_r4_custo_medio_relatorios.sql`):
> - **Custo médio (D5, M1):** `products.avg_cost` e `stock_movements.unit_cost`, calculados num trigger para todos os movimentos com uma só regra (`movement_cost`).
>   - O custo vai para uma coluna nova (`unit_cost`) e não para `unit_price`, que continua a ser o preço de compra das entradas.
>   - O estorno só altera o custo médio quando o resultado não fica negativo.
>   - `rebuild_movement_costs` refaz o histórico; a migração usa-a para preencher os custos das saídas antigas.
> - **Relatórios (M2, B22):** campo calculado `reversed` (o que foi estornado e os estornos não contam); custo das saídas = quantidade × custo médio da altura; médias de preço ponderadas pela quantidade.
> - **Abaixo do mínimo (B6):** a mesma regra no Painel, no relatório e nos cartões dos produtos (mínimo > 0 e stock < mínimo).
> - **Datas (M18):** períodos em dias inteiros no fuso de Lisboa (`src/lib/dates.ts`, verificado nas mudanças de hora); o filtro por fornecedor das Compras passou para o servidor.
> - **Temperaturas (B10, B11):** a mensagem segue a resposta do servidor (e não afirma que a NC existe quando a leitura ficou em fila); a nota da leitura vai para a descrição da NC, não para a ação corretiva.
> - **Testes:** 362 pgTAP; E2E R1 18/18, R2 14/14, R3 14/14, R4 11/11.
> - **Testes E2E no repositório:** os scripts da pasta temporária perderam-se (limpeza do sistema). Foram recriados em `e2e/` (simulador, base de teste, servidor, `bun run test:e2e`), o que antecipa parte da G1. A integração no GitHub Actions continua na G1.
>
> **Em produção:** `npx supabase@2 db push` e depois `bun run deploy`. A migração reconstrói os custos de todo o histórico numa só transação; com o volume atual do lar, é rápida.


- **Custo médio ponderado (M1, D5).**
  - Nova coluna `products.avg_cost`, em euros por unidade de stock.
  - Numa entrada: `novo = (stock × custo + qtd × preço) / (stock + qtd)`. Se o stock anterior for ≤ 0, o custo passa a ser o preço da entrada.
  - Numa saída: grava `unit_price = avg_cost` no movimento; o custo médio não muda.
  - Num estorno de fatura: retira a entrada, com `(stock × custo − qtd × preço) / (stock − qtd)`. Se o stock resultante for ≤ 0, mantém o custo anterior.
  - Num ajuste de inventário: valorizado ao custo médio atual, que não muda.
  - Migração inicial: recalcula `avg_cost` a partir de todo o histórico e preenche o custo das saídas antigas, que hoje estão a 0.
- **M2.** Os movimentos estornados (e os seus estornos) deixam de entrar nos relatórios.
- **B6.** Uma só regra de «abaixo do mínimo»: `min_stock > 0 e stock < min_stock`, no Painel e no Relatório.
- **M18.** Períodos calculados no fuso de Lisboa; o filtro por fornecedor das Compras passa para o servidor, sem o limite de 2000 linhas antes do filtro.
- **B22.** Médias de preço ponderadas pela quantidade.
- **B10, B11.** O ecrã de temperaturas usa a resposta do servidor; a nota da leitura deixa de ser gravada como ação corretiva.
- **M3 (validades por lote/FEFO):** fica para a fase H/I, porque exige o lote nas saídas.

## R5 — Sessão, cliente e limpeza ✅ (concluída a 23/11/2026, por aplicar em produção)

> Feito (migração `20261123120000_r5_sessao_auditoria_limpeza.sql`):
> - **Sessão (M16):** o cliente deixou de renovar o token em segundo plano (`autoRefreshToken: false`); renova-o com a atividade e nos pedidos. Token de 10 minutos no Supabase local (`config.toml`). **Em produção é preciso configurar o JWT expiry no painel** (README, «Sessões»).
> - **Cabeçalhos (M17):** CSP (com `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options`, `nosniff`, `Referrer-Policy` e `Permissions-Policy` (só a câmara), em `src/server.ts`. A CSP precisa de `'unsafe-inline'` nos scripts por causa da hidratação do TanStack Start.
> - **PIN (S10, M21):** mudar o PIN exige o PIN atual ou o código provisório (`change_staff_pin`); o login e a assinatura HACCP só aceitam 6 dígitos.
> - **Fila offline (M19):** os erros de rede são identificados pelo tipo (`TypeError`) e não pelo texto; sem espaço no aparelho, o registo falha com uma mensagem clara.
> - **Utentes (M20):** `xlsx` passou de 0.18.5 para 0.20.3 (pacote oficial do SheetJS); a importação ignora utentes já existentes e linhas repetidas (mesmo nome e quarto).
> - **Limpezas (B14):** `purge_technical_data`, todos os dias com o pg_cron.
> - **Telemóvel próprio (M15):** um responsável sem telemóvel regista-o no próprio pedido de código, com o seu PIN e um código enviado para esse número, e a ação continua.
> - **Auditoria (S12, B17):** o registo de atividade inclui login, mudança de PIN, funcionários, códigos provisórios, telemóvel, faturas confirmadas e anuladas, inventários fechados, limites HACCP e exportações. Não pode ser alterado nem apagado. Ecrã «Registo de atividade» na Gestão.
> - **Limpeza de código (B2, B3, B15, B16, B19):**
>   - retirada a coluna `over_stock` (e o filtro e o CSV), 40 componentes de interface e 32 dependências sem uso;
>   - ligação «Alterar PIN» no cabeçalho;
>   - mensagem para funcionários sem perfis;
>   - pacote renomeado para `gestao-stocks`;
>   - `types.ts` gerado da base (G4, falta só a verificação no CI).
> - **Testes:** 391 pgTAP; E2E R1 18/18, R2 14/14, R3 14/14, R4 11/11, R5 13/13.
>
> **Ficou de fora, para decidir:**
> - **Seeds de exemplo em produção (B21):** apagá-las por migração arrisca apagar dados reais com os mesmos nomes. Proposta: desativar à mão em Produtos e Fornecedores os que não forem do lar.
> - **Pasta `lookalike-screenshotter` (B19) e `.lovable/` (B20):** mudar o nome da pasta ou apagar `.lovable/` é decisão tua (o `.lovable/north-star` pede para perguntar antes).
> - **Contabilidade (D6):** combinado discutir agora, depois da R5.
>
> **Em produção** (R1 a R5, por ordem): cópia de segurança → `npx supabase@2 db push` → `bun run deploy` → configurar o JWT expiry → códigos provisórios para todos (R1). A R5 tira os PINs de 4–5 dígitos: os códigos provisórios da R1 têm de ser gerados e distribuídos **antes** ou no mesmo dia do deploy.


- **Sessão (M16).** Token de sessão de curta duração, renovado só com atividade, para que a inatividade de 5 minutos valha também no servidor.
- **Cabeçalhos (M17).** CSP, `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy` (só a câmara).
- **PIN (S10, M21).** `changeMyPin` pede o PIN atual (ou o código provisório). O login deixa de aceitar PINs de 4–5 dígitos.
- **Fila offline (M19).** Os erros de rede passam a ser identificados pelo tipo de falha e não pelo texto da mensagem; aviso quando o armazenamento local enche.
- **Utentes (M20).** Substituir `xlsx` 0.18.5; deduplicar a importação por nome e quarto.
- **Limpezas periódicas (B14).** `client_ops` com mais de 90 dias; `login_attempts` e contadores com mais de 30 dias.
- **Responsável sem telemóvel (M15).** Se for o único responsável, pode registar o próprio telemóvel confirmando com o seu PIN e um código enviado para esse número.
- **Auditoria (S12, B17).** `access_logs` regista o login, os códigos provisórios, a anulação de faturas, o fecho de inventário, as alterações a funcionários e os limites HACCP. Ecrã «Registo de atividade» na Gestão.
- **Limpeza (B2–B4, B15, B16, B19–B21).**
  - Retirar `over_stock` (coluna, filtro e CSV), os 39 componentes de interface e as dependências não usados e as seeds de exemplo em produção.
  - `types.ts` passa a ser gerado (G4).
  - Ligação «Alterar PIN» no cabeçalho.
  - Ecrã adequado para funcionários sem papéis.
  - Mudar o nome do pacote.
- **B1 (contabilidade):** não se mexe. Discute-se depois da R5 (D6).

## Confirmado depois

- Os códigos provisórios expiram ao fim de 72 horas.
- A cozinha vê as não conformidades de temperatura; o responsável vê todas.
- Leituras de faturas pelo Claude: no máximo 3 por fatura e 30 por hora.

---

## Depois da R5 (23/11/2026)

- **Dados de exemplo retirados** (B21, migração `20261123150000_remover_dados_exemplo.sql`): os 15 produtos e os 3 fornecedores da migração inicial são apagados; se já tiverem sido usados, ficam desativados. Categorias, zonas, equipamentos e tarefas de limpeza ficam. Os testes passam a criar os mesmos produtos com `supabase/tests/helpers/demo-data.psql`.
- **Exportação para a contabilidade** (D6, migração `20261123160000_exportacao_contabilidade.sql`, ecrã **Gestão → Contabilidade**):
  - **O que entra:** as faturas confirmadas de um período (pela data da fatura) que ainda não foram enviadas.
  - **Bloqueio:** essas faturas ficam marcadas como enviadas e deixam de poder ser anuladas ou alteradas.
  - **Ficheiro Excel:** tem quatro folhas.
    - Resumo;
    - Faturas: bases e IVA por escalão, oficiais do QR da AT ou estimados pelas linhas e pela taxa de IVA de cada produto;
    - Linhas;
    - Consumos: entradas, saídas, quebras e sobras ao custo médio.
  - **Histórico:** pode-se descarregar o ficheiro de novo; cada exportação fica no registo de atividade.
  - **Testes:** 412 pgTAP e E2E `e2e/r6.mjs` (13/13).
  - **O que não existe:** «desfazer» uma exportação. Correções a faturas já enviadas fazem-se com nota de crédito do fornecedor, como na contabilidade.
- **Pasta do projeto** (B19, B20): `.lovable/` apagada (a estrela-guia passou para o README) e a pasta renomeada de `lookalike-screenshotter` para `gestao-stocks`. O repositório no GitHub mantém o nome antigo até ser renomeado lá.
