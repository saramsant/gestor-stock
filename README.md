# Gestão de Stocks e HACCP

App de gestão de stocks (3 armazéns), saídas, faturas e registos HACCP (receções, temperaturas, limpezas) para o lar.

- **Frontend e servidor:** TanStack Start (React), publicado na **Cloudflare Workers**.
- **Base de dados, login e ficheiros:** **Supabase** (Postgres), num projeto próprio.
- **Faturas:** PDF ou fotografia. O código QR da AT (lido no aparelho, também dentro do PDF) dá os dados oficiais; o **Claude** (API da Anthropic, conta da empresa) lê as linhas de produtos.

Não depende do Lovable.

**Objetivo:** os utentes da instituição têm sempre os alimentos seguros e os produtos de cuidado de que precisam. **Métrica:** saídas de stock confirmadas por dia.

## Começar a usar com dados reais

A base de dados nasce **sem produtos nem fornecedores** (só armazéns, categorias, zonas, equipamentos de frio e tarefas de limpeza genéricos, editáveis na Gestão). Depois da instalação:

1. `bun run admin:pin` (ver «Instalação», passo 1.4) — PIN provisório e telemóvel do Administrador.
2. O Administrador entra, escolhe o PIN e, em **Gestão → Funcionários**, cria as pessoas (cada uma recebe um código provisório para imprimir e entregar).
3. Em **Gestão**: ajustar categorias, zonas, equipamentos e tarefas; criar os **produtos** (ou deixá-los nascer das primeiras faturas) e os **fornecedores** (criados automaticamente ao confirmar faturas).
4. Registar o stock inicial com **Entrada de stock** (ou com as primeiras faturas) e, se for preciso, acertar com um **Inventário**.
5. No fim de cada mês, **Gestão → Contabilidade** exporta as faturas e os consumos para o gabinete de contabilidade.

## Variáveis de ambiente

Ver [.env.example](.env.example).

| Variável | Onde | Para quê |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` | `.env` no momento do build | Ligação do browser ao Supabase (valores públicos) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | segredo na Cloudflare | Ligação do servidor ao Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | segredo na Cloudflare | Login por PIN e tarefas de administração. **Nunca no browser nem no git.** |
| `ANTHROPIC_API_KEY` | segredo na Cloudflare | Leitura das faturas pelo Claude (conta da empresa) |
| `INVOICE_AI_MODEL` | segredo/variável na Cloudflare (opcional) | Modelo do Claude; por omissão `claude-opus-5-5` |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | segredo na Cloudflare | Envio dos códigos de confirmação por WhatsApp |
| `WHATSAPP_TEMPLATE`, `WHATSAPP_TEMPLATE_LANG` | variável na Cloudflare (opcional) | Modelo de mensagem aprovado; por omissão `codigo_verificacao` / `pt_PT` |

## Instalação em produção (uma vez)

### 1. Supabase

1. Criar conta em [supabase.com](https://supabase.com) e um projeto novo na região **Frankfurt (eu-central-1)**. Guardar a password da base de dados.
2. **Desligar o registo público de contas:** Authentication → Sign In / Providers → **Allow new users to sign up = off**. O login por PIN continua a funcionar (as contas são criadas pelo servidor).
3. Aplicar as migrações a partir desta pasta:

   ```sh
   npx supabase@2 login
   npx supabase@2 link --project-ref <projeto>
   npx supabase@2 db push
   ```

4. Definir um PIN para o Administrador (a base nasce com o PIN 1234):

   ```sh
   SUPABASE_URL=https://<projeto>.supabase.co SUPABASE_SERVICE_ROLE_KEY=sb_secret_... ADMIN_PHONE=912345678 bun run admin:pin
   ```

   Guardar o PIN mostrado. No primeiro acesso a app pede um PIN novo. O `ADMIN_PHONE` (telemóvel com WhatsApp) é necessário para o Administrador receber os códigos de confirmação; os restantes responsáveis têm o telemóvel na ficha em Funcionários.

### 2. Cloudflare

1. Criar conta em [cloudflare.com](https://dash.cloudflare.com) (o plano gratuito chega).
2. Na pasta do projeto:

   ```sh
   bun install
   cp .env.example .env        # preencher com os valores do Supabase
   bunx wrangler login
   bun run deploy              # primeira publicação (cria o Worker «gestao-stocks»)
   ```

3. Definir os segredos do servidor (uma vez; ficam guardados na Cloudflare):

   ```sh
   bunx wrangler secret put SUPABASE_URL --name gestao-stocks
   bunx wrangler secret put SUPABASE_PUBLISHABLE_KEY --name gestao-stocks
   bunx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --name gestao-stocks
   bunx wrangler secret put ANTHROPIC_API_KEY --name gestao-stocks
   bunx wrangler secret put WHATSAPP_TOKEN --name gestao-stocks
   bunx wrangler secret put WHATSAPP_PHONE_NUMBER_ID --name gestao-stocks
   ```

4. A app fica em `https://gestao-stocks.<conta>.workers.dev`. Para um domínio próprio: Workers → gestao-stocks → Settings → Domains & Routes.

### 3. Claude (leitura das faturas)

Na consola da conta da empresa em [platform.claude.com](https://platform.claude.com), criar uma chave de API (de preferência num *workspace* só para esta app, com limite de gastos) e guardá-la com `wrangler secret put ANTHROPIC_API_KEY`. Pela API, a Anthropic não usa os documentos enviados para treinar modelos.

### 4. WhatsApp (códigos de confirmação)

Anular faturas, fechar inventários, gerir funcionários e alterar os limites HACCP pedem um código de 6 dígitos enviado por WhatsApp ao responsável (válido 3 minutos).

1. Em [business.facebook.com](https://business.facebook.com) criar (ou usar) a conta Meta Business do lar e, em [developers.facebook.com](https://developers.facebook.com), uma app do tipo *Business* com o produto **WhatsApp**.
2. Registar um número de telefone para envio (não pode estar a ser usado na app WhatsApp normal).
3. Criar um modelo de mensagem da categoria **Autenticação**, idioma Português (Portugal), com o botão «Copiar código», chamado `codigo_verificacao` (ou outro nome, definido em `WHATSAPP_TEMPLATE`), e esperar pela aprovação.
4. Criar um utilizador de sistema com token permanente (permissões `whatsapp_business_messaging`) e guardar o token e o *Phone number ID* como segredos (passo 2.3).

As mensagens de autenticação são cobradas pela Meta por mensagem (ver a tabela de preços do WhatsApp Business para Portugal).

## Atualizar

```sh
npx supabase@2 db push     # se houver migrações novas em supabase/migrations
bun run deploy
```

## Desenvolvimento local

Precisa de [Bun](https://bun.sh) e Docker.

```sh
bun install
npx supabase@2 start                     # Supabase local (aplica as migrações)
# .env com os valores que o comando acima mostra (API URL, publishable e secret key)
bun run dev                              # http://localhost:8080
```

Para testar no mesmo motor da produção: `bun run build`, criar `.output/server/.dev.vars` com as variáveis do servidor e correr `bunx wrangler dev --config .output/server/wrangler.json`.

## Sessões (produção)

A sessão termina no browser ao fim de 5 minutos sem atividade e o token só é renovado com atividade. Para que também expire **no servidor**, configure no painel do Supabase (Authentication → Sessions / JWT):

- **JWT expiry**: `600` segundos (10 minutos), igual ao `supabase/config.toml` local;
- no plano Pro, **Inactivity timeout**: 15 minutos (opcional, reforça o anterior).

## Tarefas automáticas

A limpeza dos dados técnicos (tentativas de login e contadores com mais de 30 dias, operações offline com mais de 90 dias, códigos de confirmação e assinaturas não usadas) corre todos os dias às 03:30 UTC com o **pg_cron**, agendada pela migração da Fase R5. Se o pg_cron não estiver disponível no projeto, a migração continua e avisa; nesse caso, ative-o em Database → Extensions e volte a agendar `select public.purge_technical_data()`.

## Testes da base de dados

As regras de permissões (RLS) e as funções de negócio têm testes pgTAP em `supabase/tests/`. Correm contra o Supabase local, cada ficheiro dentro de uma transação que é desfeita no fim (não deixam dados).

```sh
npx supabase@2 start          # se ainda não estiver a correr
bun run test:db               # corre os testes
bun run test:db --reset       # recria a base local com as migrações e corre os testes
```

Os testes marcados com `todo()` descrevem correções ainda por fazer ([docs/PLANO-CORRECOES.md](docs/PLANO-CORRECOES.md)). Não fazem falhar a execução, mas são listados no fim. Quando uma correção é feita, retira-se o `todo()` correspondente.

- `supabase/tests/helpers/fixtures.psql`: funcionários de teste (responsável, auxiliar, cozinha, PIN por mudar, conta sem funcionário), stock inicial, fatura, receção e inventário; utilitários `tests.as_user()`, `tests.try()`, `tests.count()`.
- `supabase/tests/database/*.test.sql`: leitura por papel, escritas diretas, saídas, entradas e HACCP, faturas, inventário e códigos de confirmação.

## Testes E2E (browser)

Percorrem a aplicação num browser (Playwright) contra o **Supabase local** e um **simulador** do WhatsApp e do Claude (`e2e/mock-server.mjs`, porta 5398). Nunca usam o `.env` (que aponta para o Supabase remoto): as variáveis vêm de `npx supabase@2 status`, e os scripts recusam correr se a API não for local.

```sh
npx supabase@2 start                     # se ainda não estiver a correr
bun run test:e2e                         # todos (recria a base local antes de cada ficheiro)
sh e2e/run.sh r4                         # só um
```

- `e2e/run.sh` arranca o simulador e o servidor de desenvolvimento na porta 5310 (`e2e/dev.sh`), se não estiverem a correr, e pára-os no fim.
- `e2e/seed.sh` recria a base local com as migrações e cria os dados de teste: Administrador (PIN 135790), Ana Auxiliar (246802), Carlos Cozinha (369258), uma utente e stock com preço.
- `e2e/r1.mjs` … `r4.mjs`: um ficheiro por fase do plano de correções. Os utilitários comuns estão em `e2e/lib.mjs`.
- O browser é o Chromium do Playwright já instalado (`npx playwright install chromium-headless-shell`) ou o indicado em `E2E_CHROMIUM`.

## Cópias de segurança

O plano gratuito do Supabase **não inclui cópias de segurança automáticas**; o plano Pro inclui 7 dias. Para dados reais do lar, recomenda-se o Pro ou um `pg_dump` periódico:

```sh
npx supabase@2 db dump --data-only -f backup-$(date +%F).sql
```
