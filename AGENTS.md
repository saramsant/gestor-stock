# Notas para agentes

- Esta app **não está ligada ao Lovable**. Corre na Cloudflare Workers com um projeto Supabase próprio (ver README).
- Não reescrever histórico já publicado (force push, rebase/amend de commits enviados).
- Alterações à base de dados: sempre por uma migração nova em `supabase/migrations/`. Nunca alterar uma migração já aplicada em produção.
- Testar contra o Supabase local (`npx supabase@2 start`), nunca contra a base de produção.
- `src/integrations/supabase/types.ts` tem de acompanhar as migrações (`npx supabase@2 gen types typescript --local`).
- Regras de negócio que mexem em stock, faturas ou HACCP ficam em funções SQL transacionais; o código TypeScript só as chama.
- Antes e depois de mudar migrações ou funções SQL: `bun run test:db --reset` (testes pgTAP em `supabase/tests/`). Uma correção do plano só está feita quando o `todo()` correspondente é retirado e o teste passa.
