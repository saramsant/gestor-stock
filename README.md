# Gestão de Stocks e HACCP

App de gestão de stocks (3 armazéns), saídas, faturas e registos HACCP (receções, temperaturas, limpezas) para o lar.

- **Frontend e servidor:** TanStack Start (React), publicado na **Cloudflare Workers**.
- **Base de dados, login e ficheiros:** **Supabase** (Postgres), num projeto próprio.
- **Faturas:** PDF ou fotografia. O código QR da AT (lido no aparelho, também dentro do PDF) dá os dados oficiais; o **Claude** (API da Anthropic, conta da empresa) lê as linhas de produtos.

Não depende do Lovable.

## Variáveis de ambiente

Ver [.env.example](.env.example).

| Variável | Onde | Para quê |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` | `.env` no momento do build | Ligação do browser ao Supabase (valores públicos) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | segredo na Cloudflare | Ligação do servidor ao Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | segredo na Cloudflare | Login por PIN e tarefas de administração. **Nunca no browser nem no git.** |
| `ANTHROPIC_API_KEY` | segredo na Cloudflare | Leitura das faturas pelo Claude (conta da empresa) |
| `INVOICE_AI_MODEL` | segredo/variável na Cloudflare (opcional) | Modelo do Claude; por omissão `claude-opus-5-5` |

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
   SUPABASE_URL=https://<projeto>.supabase.co SUPABASE_SERVICE_ROLE_KEY=sb_secret_... bun run admin:pin
   ```

   Guardar o PIN mostrado. No primeiro acesso a app pede um PIN novo.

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
   ```

4. A app fica em `https://gestao-stocks.<conta>.workers.dev`. Para um domínio próprio: Workers → gestao-stocks → Settings → Domains & Routes.

### 3. Claude (leitura das faturas)

Na consola da conta da empresa em [platform.claude.com](https://platform.claude.com), criar uma chave de API (de preferência num *workspace* só para esta app, com limite de gastos) e guardá-la com `wrangler secret put ANTHROPIC_API_KEY`. Pela API, a Anthropic não usa os documentos enviados para treinar modelos.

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

## Cópias de segurança

O plano gratuito do Supabase **não inclui cópias de segurança automáticas**; o plano Pro inclui 7 dias. Para dados reais do lar, recomenda-se o Pro ou um `pg_dump` periódico:

```sh
npx supabase@2 db dump --data-only -f backup-$(date +%F).sql
```
