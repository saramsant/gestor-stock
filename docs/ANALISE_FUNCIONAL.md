# Análise técnico-funcional — Gestão de Stocks e HACCP do Lar

> **Nota (23/11/2026):** a maior parte dos problemas da secção 10 foi corrigida nas fases R0–R5 — ver [PLANO-CORRECOES.md](PLANO-CORRECOES.md). Este documento descreve o estado de 18/11/2026.
>
> Documento gerado por leitura integral do código-fonte em 18/11/2026. Descreve **apenas** o que está implementado. Sempre que algo está incompleto, é contraditório ou parece um erro, está assinalado com **⚠️**. As referências indicam o ficheiro e, quando possível, a função e a linha.

## Índice

1. [Visão geral](#1-visão-geral)
   1. [Objetivo](#11-objetivo)
   2. [Stack tecnológica](#12-stack-tecnológica)
   3. [Arquitetura](#13-arquitetura)
   4. [Organização das pastas](#14-organização-das-pastas)
   5. [Diagrama de módulos](#15-diagrama-de-módulos)
   6. [Convenção de referências](#16-convenção-de-referências)
   7. [Variáveis de ambiente](#17-variáveis-de-ambiente)
2. [Perfis de utilizador / papéis](#2-perfis-de-utilizador--papéis)
3. [Funcionalidades por módulo](#3-funcionalidades-por-módulo)
4. [Funcionalidades por pessoa](#4-funcionalidades-por-pessoa)
5. [Matriz de permissões](#5-matriz-de-permissões)
6. [Regras de negócio](#6-regras-de-negócio)
7. [Modelo de dados](#7-modelo-de-dados)
8. [Autenticação e segurança](#8-autenticação-e-segurança)
9. [Integrações externas](#9-integrações-externas)
10. [Problemas e lacunas encontrados](#10-problemas-e-lacunas-encontrados)
11. [Glossário](#11-glossário)

---

## 1. Visão geral

### 1.1 Objetivo

Aplicação web para um **lar de idosos** que gere:

- **stock de três armazéns** (Alimentar, Higiene e Consumíveis, Limpeza), com entradas, saídas, ajustes e inventário físico;
- **saídas** por utente (higiene), pela cozinha (alimentar) e por zona (limpeza), mesmo sem rede;
- **faturas de fornecedores** (PDF ou fotografia), lidas pelo código QR da AT e por IA (Claude) e convertidas em entradas de stock;
- **registos HACCP**: receção de mercadoria (com assinatura por PIN), temperaturas de equipamentos, registos de limpeza e não conformidades;
- **relatórios** de consumo, preços, validades e stock mínimo, com exportação CSV.

Fontes: `README.md` (linhas 1–9), `.lovable/north-star/north-star.md` («Os utentes da instituição têm sempre os alimentos seguros e os produtos de cuidado de que precisam»).

### 1.2 Stack tecnológica

| Camada | Tecnologia | Onde se vê |
| --- | --- | --- |
| Frontend | React 19, TanStack Router (rotas por ficheiro), TanStack Query, Tailwind CSS 4, componentes shadcn/ui (Radix), `sonner` (toasts) | `package.json`, `src/routes/`, `src/components/ui/` |
| Servidor | TanStack Start 1.168 (server functions `createServerFn`), build Nitro com o preset `cloudflare-module` | `vite.config.ts`, `src/start.ts`, `src/server.ts` |
| Alojamento | Cloudflare Workers (worker «gestao-stocks»), publicado com `wrangler` | `vite.config.ts` (linhas 24–33), `package.json` (script `deploy`) |
| Base de dados | Supabase (PostgreSQL), com Row Level Security (RLS) e funções PL/pgSQL transacionais | `supabase/migrations/*.sql` |
| Autenticação | Supabase Auth (sessão JWT), com login por PIN feito pelo servidor através de *magic link* gerado com a chave de serviço | `src/lib/auth.functions.ts` |
| Ficheiros | Supabase Storage, buckets privados `invoices` e `product-photos` | `20261118090000_buckets_armazenamento.sql` |
| IA | API da Anthropic (`@anthropic-ai/sdk`), modelo por omissão `claude-opus-5-5`, saída estruturada (Zod) | `src/lib/invoice-ai.ts` |
| Mensagens | WhatsApp Business Cloud API (Meta), para os códigos de confirmação | `src/lib/server/otp-delivery.ts` |
| Leitura de códigos | `jsqr` (QR), `BarcodeDetector` nativo ou `@zxing/library` (códigos de barras), `pdfjs-dist` (QR dentro de PDF) | `src/lib/qr-scan.ts`, `src/lib/barcode-scan.ts` |
| Importação/exportação | `papaparse` (CSV), `xlsx` 0.18.5 (Excel, só importação de utentes), CSV próprio (`downloadCsv`) | `src/routes/_authenticated/gestao/utentes.tsx`, `src/lib/format.ts` |
| Validação | `zod` nas server functions | `src/lib/*.functions.ts` |
| Testes | **Nenhum teste automático no repositório.** ⚠️ O `docs/PLANO-MELHORIAS.md` (Fase G1) refere testes E2E (Playwright) e simuladores que «passam para `e2e/`», mas essa pasta não existe e o `package.json` não tem script de testes. | — |

### 1.3 Arquitetura

A aplicação tem **dois caminhos para os dados**:

1. **Browser → Supabase (PostgREST/Storage), direto**, com o JWT do utilizador. É usado para quase todas as leituras (`src/lib/queries.ts`) e para os CRUD simples de catálogo: produtos, fornecedores, utentes, categorias, zonas, equipamentos e tarefas de limpeza. Também chama algumas funções SQL diretamente (`update_haccp_settings`, `find_duplicate_invoice`). **A única barreira de segurança neste caminho é a RLS.**
2. **Browser → server function (Cloudflare Worker) → Supabase.** As server functions validam a entrada com Zod e chamam funções SQL transacionais (`register_exits`, `confirm_invoice`, …) com o JWT do utilizador, ou usam a chave de serviço (`supabaseAdmin`, que ignora a RLS) para o login por PIN, a gestão de funcionários, os códigos de confirmação e os URLs assinados.

O token é anexado a cada chamada de server function pelo middleware global `attachSupabaseAuth` (`src/integrations/supabase/auth-attacher.ts`, registado em `src/start.ts:29`). No servidor é validado por `requireSupabaseAuth` (`src/integrations/supabase/auth-middleware.ts:33-109`, com `supabase.auth.getClaims`).

Segundo `AGENTS.md`, «regras de negócio que mexem em stock, faturas ou HACCP ficam em funções SQL transacionais; o código TypeScript só as chama». Na prática isto vale para stock, faturas, HACCP e inventário. As exceções são o arranque e a contagem de inventário, os funcionários e as fotografias (ver §10).

### 1.4 Organização das pastas

O projeto está em `gestor_stock_nh/lookalike-screenshotter/`. ⚠️ O nome da pasta não corresponde ao conteúdo.

```
lookalike-screenshotter/
├── AGENTS.md, README.md          Notas e instruções de instalação
├── .env.example                  Variáveis de ambiente (modelo)
├── .lovable/                     Planos antigos gerados pelo Lovable (já não usado)
├── .output/                      Resultado do build (gerado; ignorado pelo git)
├── docs/PLANO-MELHORIAS.md       Fases G–K planeadas (não implementadas)
├── scripts/definir-pin-administrador.mjs   PIN aleatório para o Administrador
├── supabase/
│   ├── config.toml               Só project_id
│   └── migrations/               20 migrações SQL (esquema, RLS, funções)
├── public/                       manifest.webmanifest, robots.txt, ícones
└── src/
    ├── start.ts, server.ts, router.tsx, routeTree.gen.ts
    ├── integrations/supabase/    client.ts (browser), client.server.ts (service role),
    │                             auth-middleware.ts, auth-attacher.ts, types.ts (gerado)
    ├── lib/
    │   ├── *.functions.ts        Server functions (auth, stock, invoice, inventory,
    │   │                         purchases, staff, stepup, haccp, product-photos)
    │   ├── server/otp-delivery.ts  Envio WhatsApp (só servidor)
    │   ├── invoice-ai.ts         Chamada ao Claude
    │   ├── at-qr.ts, nif.ts      QR da AT e NIF
    │   ├── haccp.ts              Regras HACCP (pré-visualização) e assinatura
    │   ├── offline.ts            Fila offline
    │   ├── queries.ts            Leituras (TanStack Query)
    │   ├── auth-client.ts        Papéis, inatividade, deviceId
    │   ├── units.ts, format.ts, phone.ts, qr-scan.ts, barcode-scan.ts, …
    ├── components/app/           AppShell, NumPad, StepUpDialog, HaccpBlock, exit-ui,
    │                             QrScanner, BarcodeButton, UnitSelect, form
    ├── components/ui/            46 componentes shadcn (a maioria não é usada, §10)
    └── routes/
        ├── __root.tsx, index.tsx, login.tsx
        └── _authenticated/       route.tsx (guarda), inicio, saida, cozinha, limpeza,
            │                     limpezas, temperaturas, alterar-pin
            └── gestao/           route.tsx (guarda responsável) + 14 páginas
```

### 1.5 Diagrama de módulos

```mermaid
flowchart LR
  subgraph B["Browser (tablet / PC)"]
    UI["Páginas React<br/>(src/routes)"]
    Q["Leituras<br/>src/lib/queries.ts"]
    OFF["Fila offline<br/>localStorage"]
    SC["Câmara: QR / código de barras"]
  end
  subgraph W["Cloudflare Worker"]
    MW["requireSupabaseAuth<br/>+ CSRF"]
    SF["Server functions<br/>src/lib/*.functions.ts"]
    ADM["supabaseAdmin<br/>(chave de serviço)"]
  end
  subgraph S["Supabase"]
    AUTH["Auth (JWT)"]
    PG[("Postgres<br/>RLS + funções SQL")]
    ST[("Storage<br/>invoices · product-photos")]
  end
  CL["API Anthropic<br/>(Claude)"]
  WA["WhatsApp Cloud API"]

  UI --> Q --> PG
  UI -- "CRUD catálogo / RPC" --> PG
  UI --> ST
  UI --> SF
  OFF --> SF
  SC --> UI
  SF --> MW
  SF -- "JWT do utilizador" --> PG
  SF -- "JWT do utilizador" --> ST
  SF --> ADM --> PG
  ADM --> AUTH
  ADM --> ST
  SF --> CL
  SF --> WA
```

Módulos funcionais e as suas dependências:

```mermaid
flowchart TB
  AUTHM["Autenticação / PIN / sessão"] --> ALL["Todos os módulos"]
  STEP["Confirmação por código (WhatsApp)"] --> FAT["Faturas"]
  STEP --> INV["Inventário"]
  STEP --> FUNC["Funcionários"]
  STEP --> DEF["Definições HACCP"]
  CAT["Catálogo: produtos, categorias,<br/>fornecedores, utentes, zonas"] --> SAI["Saídas"]
  CAT --> ENT["Entradas manuais"]
  CAT --> FAT
  FAT -- "entradas + receções" --> MOV[("Movimentos de stock")]
  ENT --> MOV
  SAI --> MOV
  INV -- "ajustes" --> MOV
  FAT --> HACCP["HACCP: receções e NC"]
  ENT --> HACCP
  TEMP["Temperaturas"] --> HACCP
  LIMP["Limpezas"]
  MOV --> REL["Painel, Movimentos,<br/>Relatórios, Compras"]
  HACCP --> REL
```

### 1.6 Convenção de referências

As migrações aparecem abreviadas:

| Abreviatura | Ficheiro em `supabase/migrations/` | Conteúdo |
| --- | --- | --- |
| **M00** | `20260903134229_fe2b06b3-…sql` | Esquema base, enums, RLS, seeds, Administrador |
| **M01** | `20260903134243_c8410aea-…sql` | Revoga funções auxiliares a `anon` |
| **M02** | `20260903145227_6166ab24-…sql` | `invoices`, `invoice_items` |
| **M03** | `20260903145252_17a78bfa-…sql` | Políticas de Storage das faturas |
| **M04** | `20260906095409_43c15a06-…sql` | `haccp_receptions`, `haccp_non_conformities`, lote/validade nos movimentos |
| **M05** | `20260906103112_20b6462b-…sql` | Equipamentos, temperaturas, tarefas e registos de limpeza |
| **M06** | `20260906132937_618e1541-…sql` | `accounting_exports`, bloqueio pós-exportação, `vat_rate` |
| **M07** | `20260906145559_64c3e44d-…sql` | Inventário, `barcode`, `photo_path` |
| **M08** | `20260906150809_97f0c420-…sql` | Políticas de Storage das fotografias |
| **MA** | `20261117120000_fase_a_integridade_seguranca.sql` | Stock correto, movimentos imutáveis, PIN obrigatório |
| **MB** | `20261117150000_fase_b_transacoes_offline.sql` | Idempotência, funções transacionais |
| **MC** | `20261117180000_fase_c_faturas.sql` | NIF, duplicados, memória de correspondências |
| **MC2** | `20261117200000_fase_c2_qr_at.sql` | QR da AT |
| **MBK** | `20261118090000_buckets_armazenamento.sql` | Criação dos buckets |
| **MRO** | `20261118091000_leitura_so_funcionarios.sql` | Leitura só por funcionários ativos |
| **MD** | `20261118120000_fase_d_haccp.sql` | Assinatura PIN, imutabilidade HACCP, limites |
| **ME** | `20261118150000_fase_e_codigos_barras.sql` | Código de barras único |
| **MF** | `20261118170000_fase_f_confirmacao_whatsapp.sql` | Step-up por WhatsApp, guardas de estado |
| **MFB** | `20261118190000_faturas_codigo_barras.sql` | Código de barras nas linhas de fatura |
| **MSX** | `20261118200000_saidas_sem_exceder_stock.sql` | Saídas recusadas acima do stock |

Quando uma função SQL foi redefinida em várias migrações, **vale a última** (ex.: `confirm_invoice` → MF; `apply_invoice_extraction` → MFB; `register_exits` → MSX; `register_entry`/`haccp_create_reception`/`haccp_findings` → MD; `cancel_invoice`/`close_inventory` → MF).

### 1.7 Variáveis de ambiente

Só se indicam os nomes (fonte: `.env.example`, `README.md`). Nenhum valor secreto foi copiado.

| Variável | Onde é usada | Para quê |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` | build (browser) — `src/integrations/supabase/client.ts:32-33` | Cliente Supabase do browser (valores públicos) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | servidor — `auth-middleware.ts:36-37`, `auth.functions.ts:45-46` | Cliente com o JWT do utilizador |
| `SUPABASE_SERVICE_ROLE_KEY` | servidor — `client.server.ts:33` | Cliente administrativo (ignora a RLS) |
| `ANTHROPIC_API_KEY` | `invoice-ai.ts:59` | Leitura de faturas |
| `INVOICE_AI_MODEL` (opc.) | `invoice-ai.ts:85` | Modelo (por omissão `claude-opus-5-5`) |
| `ANTHROPIC_WORKSPACE_ID`, `ANTHROPIC_BASE_URL` (opc.) | `invoice-ai.ts:61-67` | Workspace / testes |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | `otp-delivery.ts:33-34` | Envio dos códigos |
| `WHATSAPP_TEMPLATE`, `WHATSAPP_TEMPLATE_LANG`, `WHATSAPP_API_BASE` (opc.) | `otp-delivery.ts:38-40` | Modelo de mensagem / testes |
| `OTP_CHANNEL` (opc.) | `otp-delivery.ts:23-30` | `log` escreve o código nos registos (recusado se `NODE_ENV=production`) |
| `NODE_ENV` | `otp-delivery.ts:26` | Bloqueio do canal `log` |
| `ADMIN_PHONE` (só no script) | `scripts/definir-pin-administrador.mjs:27` | Telemóvel do Administrador |

Existe um `.env` na raiz e um `.output/server/.dev.vars` (artefacto de build). Os dois estão no `.gitignore` e o conteúdo não foi lido.

---

## 2. Perfis de utilizador / papéis

### 2.1 Papéis existentes

O enum da base de dados tem **três papéis**: `CREATE TYPE public.app_role AS ENUM ('auxiliar', 'cozinha', 'responsavel')` (M00:3). Um funcionário pode ter **vários** papéis: a tabela `user_roles` tem uma linha por papel, com `UNIQUE (staff_id, role)` (M00:107-112). Além destes, o código distingue estados e atores que não são papéis do enum:

| Perfil | Tipo | Definição no código | O que pode fazer (resumo) |
| --- | --- | --- | --- |
| **Visitante não autenticado** | estado | sem sessão Supabase | Só a página `/login` e a server function `loginWithPin` (`src/routes/login.tsx`, `src/lib/auth.functions.ts:62`) |
| **Funcionário com PIN por mudar** | estado | `staff.must_change_pin = true` | Só `/alterar-pin`. Na base de dados **não tem papéis efetivos**: `current_staff_id()` e `has_role()` exigem `must_change_pin = false` (MA:107-122), por isso não lê nem escreve dados de negócio |
| **Auxiliar** (`auxiliar`) | papel | `user_roles.role = 'auxiliar'` | Armazéns `higiene` e `limpeza` (`can_access_warehouse`, M00:180-190): saídas para utente e de limpeza, registo de limpezas |
| **Cozinha** (`cozinha`) | papel | `user_roles.role = 'cozinha'` | Armazém `alimentar`: saídas da cozinha, temperaturas, registo de limpezas |
| **Responsável** (`responsavel`) | papel | `user_roles.role = 'responsavel'` | Acesso total: todos os armazéns, área `/gestao`, faturas, entradas, inventário, funcionários e definições |
| **Administrador** | registo, não papel | `staff.id = '00000000-0000-0000-0000-000000000001'`, nome «Administrador», papel `responsavel`, PIN inicial `1234` (M00:323-326) | Igual ao responsável. O script `scripts/definir-pin-administrador.mjs` só lhe redefine o PIN (e opcionalmente o telemóvel) |
| **Responsável assinante HACCP** | papel em contexto | quem introduz o PIN em `haccp_sign` (MD:89-119) | Assina a receção; pode não ser quem tem a sessão aberta |
| **Funcionário inativo** | estado | `staff.active = false` | Não entra: `verify_pin` só procura ativos (M00:193-198); `current_staff_id`/`has_role` exigem `active = true` |
| **Conta Supabase sem funcionário** | anomalia | utilizador Auth sem linha em `staff` (possível se o registo público não estiver desligado) | Desde a MRO não lê nada (`current_staff_id() IS NOT NULL` nas políticas SELECT). ⚠️ Pode chamar RPCs como `has_role(_user_id, _role)`, com qualquer `_user_id` |
| **Servidor (service role)** | técnico | `SUPABASE_SERVICE_ROLE_KEY` | Ignora a RLS: login, gestão de funcionários, step-up, URLs assinados |

### 2.2 Como cada papel é atribuído, criado e alterado

| Operação | Quem pode | Como | Onde |
| --- | --- | --- | --- |
| Primeiro responsável (arranque) | — (migração) | Seed do Administrador com papel `responsavel` e PIN `1234`, `must_change_pin = true` | M00:323-326 |
| Recuperar o acesso do Administrador | Quem tiver a chave de serviço | `bun run admin:pin`: gera um PIN aleatório de 6 dígitos sem colisão (`pin_in_use`), põe `must_change_pin = true`, `active = true` e opcionalmente o telemóvel | `scripts/definir-pin-administrador.mjs:50-81` |
| Criar funcionário com papéis | Responsável + código WhatsApp (`staff_admin`) | Server function `createStaff`: nome (2–80), PIN de 6 dígitos, ≥ 1 papel, telemóvel opcional | `src/lib/staff.functions.ts:36-73` |
| Alterar papéis / nome / telemóvel / ativo | Responsável + código WhatsApp | `updateStaff`: acrescenta os papéis novos primeiro (upsert) e só depois remove os outros; recusa deixar a instituição sem responsáveis ativos | `staff.functions.ts:75-143` |
| Redefinir PIN de outra pessoa | Responsável + código WhatsApp | `resetStaffPin`: novo PIN e `must_change_pin = true` | `staff.functions.ts:145-170` |
| Mudar o próprio PIN | O próprio (qualquer sessão válida) | `changeMyPin`: PIN de 6 dígitos, que não pode coincidir com o de outra pessoa | `auth.functions.ts:200-245` |
| Criar a conta Supabase Auth | Servidor, no primeiro login | `auth.admin.createUser` com o email técnico `staff-<id>@stocks.internal` e uma password aleatória nunca usada | `auth.functions.ts:118-134` |

Nas tabelas `staff` e `user_roles` o utilizador autenticado só tem `GRANT SELECT` (M00:102, 113). Todas as escritas passam pelo servidor com a chave de serviço.

⚠️ Os papéis do responsável que tem a sessão não ficam bloqueados contra auto-alteração. Um responsável pode retirar-se o papel `responsavel` ou desativar-se, desde que exista outro responsável ativo (`staff.functions.ts:93-113`).

---

## 3. Funcionalidades por módulo

**Notação dos endpoints.** As *server functions* do TanStack Start são chamadas pelo browser num endpoint interno (`/_serverFn/<id>`, com o id gerado no build). Aqui aparecem pelo nome da função exportada e pelo método declarado (`createServerFn({ method })`). As chamadas diretas ao Supabase aparecem como pedidos PostgREST: `GET/POST/PATCH/DELETE /rest/v1/<tabela>` ou `POST /rest/v1/rpc/<função>`.

**Índice do módulo**

- 3.1 Autenticação e sessão: [F01](#f01--login-por-pin) · [F02](#f02--alterar-pin) · [F03](#f03--terminar-sessão-e-inatividade) · [F04](#f04--encaminhamento-inicial-por-papel)
- 3.2 Confirmação por código: [F05](#f05--confirmação-por-código-whatsapp-step-up)
- 3.3 Saídas de stock: [F06](#f06--saída-para-utente-higiene) · [F07](#f07--saída-da-cozinha-alimentar) · [F08](#f08--saída-de-limpeza) · [F09](#f09--fila-offline)
- 3.4 Entradas: [F10](#f10--entrada-manual-de-stock) · [F11](#f11--assinatura-haccp-com-pin-de-responsável)
- 3.5 Faturas: [F12](#f12--criar-fatura-qr--pdf--fotografia) · [F13](#f13--leitura-das-linhas-pelo-claude) · [F14](#f14--rever-e-editar-a-fatura) · [F15](#f15--confirmar-fatura) · [F16](#f16--anular-ou-descartar-fatura) · [F17](#f17--deteção-de-faturas-duplicadas)
- 3.6 HACCP: [F18](#f18--registo-de-temperaturas) · [F19](#f19--registo-de-limpeza) · [F20](#f20--consulta-de-receções-e-não-conformidades) · [F21](#f21--resolver-não-conformidade) · [F22](#f22--exportações-haccp) · [F23](#f23--gestão-de-equipamentos) · [F24](#f24--gestão-de-tarefas-de-limpeza) · [F25](#f25--limites-haccp)
- 3.7 Inventário: [F26](#f26--iniciar-contagem) · [F27](#f27--registar-contagem) · [F28](#f28--fechar-inventário)
- 3.8 Catálogo: [F29](#f29--produtos) · [F30](#f30--categorias) · [F31](#f31--zonas) · [F32](#f32--fornecedores) · [F33](#f33--utentes)
- 3.9 Funcionários: [F34](#f34--criar-funcionário) · [F35](#f35--editar-funcionário) · [F36](#f36--redefinir-pin)
- 3.10 Consultas: [F37](#f37--painel) · [F38](#f38--movimentos) · [F39](#f39--relatórios) · [F40](#f40--compras-histórico) · [F41](#f41--registo-de-acessos-access_logs)

---

### 3.1 Autenticação e sessão

#### F01 — Login por PIN

- **Descrição:** o funcionário entra só com um PIN numérico, sem nome de utilizador.
- **Quem:** visitante não autenticado.
- **Ecrã:** `/login` (`src/routes/login.tsx`). Tem um teclado numérico (`NumPad`) e aceita também o teclado físico (linhas 71–79).
- **Fluxo:**
  1. O utilizador marca 4 a 6 dígitos. O botão «Entrar» fica ativo a partir de 4 dígitos (`canSubmit={pin.length >= 4}`, linha 106).
  2. O browser chama `loginWithPin({ pin, deviceId })`. O `deviceId` é um UUID guardado em `localStorage` (`getDeviceId`, `src/lib/auth-client.ts:85-92`).
  3. O servidor conta as falhas dos últimos 15 minutos por aparelho, por IP (`cf-connecting-ip`) e no total (`auth.functions.ts:70-92`). Se algum limite for atingido devolve «Demasiadas tentativas. Aguarde 15 minutos e tente de novo.».
  4. Chama `verify_pin(_pin)` com a chave de serviço, que procura um funcionário **ativo** cujo `pin_hash` (bcrypt) corresponda (M00:193-198, `LIMIT 1`).
  5. PIN errado: grava `login_attempts(success=false)` e devolve «PIN incorreto.».
  6. PIN certo: lê o funcionário. Se não tiver conta Auth, cria-a (`staff-<id>@stocks.internal`) e grava o `auth_user_id`.
  7. Gera um *magic link* (`auth.admin.generateLink`) e troca-o de imediato por uma sessão (`verifyOtp`) com a chave pública (linhas 136–153).
  8. Lê os papéis, grava a tentativa bem-sucedida e **apaga as tentativas com mais de 7 dias** (linhas 160–165).
  9. Devolve `access_token`, `refresh_token`, o funcionário (`mustChangePin`) e os papéis.
  10. O browser chama `markActivity()` e `supabase.auth.setSession`, limpa a cache e mostra «Olá, <nome>!». Se `mustChangePin` for verdadeiro vai para `/alterar-pin`; senão, para `homeFor(roles)`.
- **Endpoint:** `loginWithPin` — POST. Entrada `{ pin: string (4–6 dígitos), deviceId?: string ≤ 64 }`. Resposta `{ ok: true, session, staff, roles }` ou `{ ok: false, error }`.
- **Dados:** lê `login_attempts`, `staff`, `user_roles` e `auth.users`; escreve `login_attempts`, `staff.auth_user_id` e `auth.users`.
- **Validações e mensagens:**
  - PIN fora do formato → erro Zod «O PIN deve ter entre 4 e 6 dígitos» (`loginPinSchema`, linha 17).
  - Limites: 8 falhas por aparelho, 20 por IP, 60 no total, numa janela de 15 minutos (linhas 22–28).
  - Erros: «PIN incorreto.», «Utilizador inativo.», «Não foi possível validar o PIN. Tente novamente.», «Erro ao preparar a conta. Contacte o responsável.», «Erro ao iniciar sessão. Tente novamente.». No browser, uma exceção mostra «Não foi possível iniciar sessão. Tente novamente.».
- **Casos-limite:**
  - ⚠️ Se dois funcionários tiverem o mesmo PIN, `verify_pin` devolve o primeiro que encontrar (`LIMIT 1`). A unicidade só é verificada em TypeScript ao criar ou mudar o PIN (`pin_in_use`), sem restrição na base de dados.
  - ⚠️ O `deviceId` é gerado e guardado pelo próprio browser, por isso um atacante pode mudá-lo a cada tentativa e contornar o limite por aparelho. Só os limites por IP e global o travam.
  - ⚠️ O limite **global** de 60 falhas em 15 minutos bloqueia o login de **toda** a instituição: quem errar PINs de propósito impede toda a gente de entrar (negação de serviço).
  - ⚠️ PINs de 4–5 dígitos continuam a ser aceites no login, incluindo o `1234` do Administrador inicial até se correr o script.
  - A verificação faz um `crypt()` bcrypt por funcionário a cada tentativa (`verify_pin` percorre a tabela `staff`). O custo cresce com o número de funcionários.

#### F02 — Alterar PIN

- **Descrição:** o funcionário define um PIN pessoal de 6 dígitos. É obrigatório no primeiro acesso e depois de um reset; nos outros casos é voluntário.
- **Quem:** qualquer funcionário autenticado, incluindo o que tem `must_change_pin = true`.
- **Ecrã:** `/alterar-pin` (`src/routes/_authenticated/alterar-pin.tsx`). Pede o PIN novo e a sua repetição. ⚠️ Não existe nenhuma ligação visível para este ecrã nas páginas: o funcionário só lá chega por redireccionamento obrigatório ou escrevendo o URL.
- **Fluxo:**
  1. O utilizador escreve 6 dígitos e carrega em «Seguinte».
  2. Repete-os. Se forem diferentes aparece «Os PINs não coincidem. Tente de novo.».
  3. O browser chama `changeMyPin({ newPin })`.
  4. O servidor identifica o funcionário pelo `auth_user_id` e conta as colisões (`kind = 'pin_conflict'`) da última hora. Com 3 ou mais devolve «Demasiadas tentativas. Peça ao responsável para redefinir o seu PIN.».
  5. Se `pin_in_use(newPin, me)` for verdadeiro, grava a colisão e devolve «Esse PIN não pode ser usado. Escolha outro.».
  6. Senão, calcula o hash com `hash_pin` e grava `pin_hash` e `must_change_pin = false`.
  7. O browser remove a cache de `me` e navega para `/`.
- **Endpoint:** `changeMyPin` — POST, `{ newPin }` (`pinSchema`: `^\d{6}$`). Resposta `{ ok: true }` ou `{ ok: false, error }`.
- **Dados:** lê `staff` e `login_attempts`; escreve `staff.pin_hash`, `staff.must_change_pin` e `login_attempts`.
- **Casos-limite:**
  - ⚠️ Não pede o PIN atual. Quem encontrar uma sessão aberta (dentro dos 5 minutos de inatividade) pode mudar o PIN do colega.
  - A mensagem de colisão revela que esse PIN pertence a outra pessoa, que fica exposta a quem tentar entrar com ele. O limite de 3 por hora (`MAX_PIN_CONFLICTS_PER_HOUR`) só reduz o risco.
  - A sessão Supabase mantém-se depois da mudança: não há revogação nem renovação do token.

#### F03 — Terminar sessão e inatividade

- **Descrição:** a sessão termina com o botão «Sair» ou após **5 minutos sem atividade** (`IDLE_TIMEOUT_MS`, `auth-client.ts:35`).
- **Quem:** todos os autenticados.
- **Fluxo:**
  - Toques, teclas e scroll gravam `stocks.lastActivity` em `localStorage`, no máximo uma vez a cada 5 segundos (`AppShell.tsx:88-99`).
  - De 15 em 15 segundos, e sempre que o separador volta a ficar visível, se `isSessionStale()` for verdadeiro corre `signOutEverywhere`: cancela as queries, limpa a cache, apaga a atividade, faz `supabase.auth.signOut()` e navega para `/login` (`AppShell.tsx:101-107`, `auth-client.ts:28-33`).
  - A guarda `/_authenticated` (`route.tsx:10-14`) e a página `/` também terminam sessões antigas, por exemplo quando o browser foi fechado e reaberto.
  - Um `SIGNED_OUT` noutro separador fecha a sessão em todos (`AppShell.tsx:110-116`).
- **Casos-limite:**
  - ⚠️ A inatividade só é controlada no browser. O JWT e o *refresh token* ficam em `localStorage` (`client.ts:50-52`) e continuam válidos no servidor até expirarem segundo as definições do Supabase, que não estão no repositório (`supabase/config.toml` só tem `project_id`).
  - Registos offline de outra pessoa ficam no aparelho e só são enviados quando essa pessoa voltar a entrar (ver F09).

#### F04 — Encaminhamento inicial por papel

- **Descrição:** depois do login, ou ao abrir `/`, o utilizador é enviado para o ecrã adequado.
- **Regra** (`homeFor`, `auth-client.ts:21-26`):
  - responsável → `/inicio`;
  - mais de um papel → `/inicio`;
  - só cozinha → `/cozinha`;
  - outros casos → `/saida`.
  - ⚠️ Um funcionário **sem papéis** (lista vazia) vai para `/saida`, cuja guarda o devolve a `/inicio` (`saida.tsx:25-29`). No `/inicio` vê apenas o cartão «Registo de limpeza», mas a guarda de `/limpezas` também exige um papel (`limpezas.tsx:19-23`). O resultado é um ecrã praticamente vazio.
- **Ecrãs:**
  - `/` (`src/routes/index.tsx`) e `/inicio` (`src/routes/_authenticated/inicio.tsx`).
  - Cartões de `/inicio`:
    - «Saída para utente» e «Saída de limpeza» — auxiliar ou responsável;
    - «Saída da cozinha» e «Temperaturas» — cozinha ou responsável;
    - «Registo de limpeza» — sempre visível;
    - «Gestão» — só responsável.

---

### 3.2 Confirmação por código

#### F05 — Confirmação por código WhatsApp (step-up)

- **Descrição:** quatro ações sensíveis exigem, além da sessão, um código de 6 dígitos enviado por WhatsApp ao responsável que tem a sessão aberta: `cancel_invoice`, `close_inventory`, `staff_admin` e `haccp_settings` (MF:16, `stepup.functions.ts:9`).
- **Quem:** responsável com telemóvel registado.
- **Componente:** `useStepUp` / `StepUpDialog` (`src/components/app/StepUpDialog.tsx`).
- **Fluxo:**
  1. A ação chama `confirmWithCode(action)`. Abre-se a caixa de diálogo, que pede logo o código com `requestStepUp`.
  2. O servidor (`stepup.functions.ts:28-48`) valida a sessão com a chave de serviço (funcionário ativo, sem `must_change_pin`, `has_role` responsável) e exige `staff.phone`.
  3. Chama `step_up_create(staff, action, 180)` (MF:29-46): no máximo **10 códigos por 10 minutos**; código aleatório de 6 dígitos com hash bcrypt; validade de 180 segundos.
  4. `deliverOtp` envia o código pelo modelo de mensagem do WhatsApp (ou escreve-o no log, se `OTP_CHANNEL=log`). Devolve `challengeId`, o número mascarado (`+351 ••• ••• 678`), o canal e a validade.
  5. O utilizador escreve o código e o browser chama `verifyStepUp({ challengeId, code })`, que corre `step_up_verify` (MF:51-66). Resultados possíveis: `ok`, `invalid`, `expired`, `blocked` (5 tentativas) ou `used`.
  6. Com `ok`, a caixa devolve o `challengeId` à ação, que o envia como `stepUpId`/`_step_up`.
  7. A função SQL da ação chama `step_up_consume(id, action)` (MF:71-82). Este exige o mesmo funcionário, a mesma ação, verificação feita há **5 minutos ou menos** e nenhum uso anterior; depois marca `used_at`.
  8. O botão «Enviar novo código» fica disponível ao fim de 30 segundos (`RESEND_AFTER_SECONDS`).
- **Endpoints:**
  - `requestStepUp` — POST `{ action }` → `{ challengeId, sentTo, channel, expiresInSeconds }`;
  - `verifyStepUp` — POST `{ challengeId: uuid, code: ^\d{6}$ }` → `{ ok }` ou `{ ok: false, error }`.
- **Dados:** `step_up_challenges` (sem políticas RLS; só funções `SECURITY DEFINER`) e `staff.phone`.
- **Mensagens:**
  - «Código incorreto.», «O código expirou. Peça um novo.», «Demasiadas tentativas erradas. Peça um código novo.», «Este código já foi usado. Peça um novo.»;
  - «Não tem telemóvel registado. Peça a outro responsável para o acrescentar na sua ficha (Funcionários).»;
  - «Demasiados códigos pedidos. Aguarde 10 minutos.»;
  - «Esta ação precisa de confirmação com o código enviado por WhatsApp. Peça um código novo.»;
  - erros do WhatsApp («O WhatsApp recusou o envio do código (<status>). Confirme o número de telemóvel.»).
- **Casos-limite:**
  - ⚠️ Um responsável sem telemóvel não consegue acrescentar o seu próprio telemóvel, porque `updateStaff` também exige step-up. Se for o único responsável, só o script `admin:pin` com `ADMIN_PHONE` desbloqueia a situação, e só para o Administrador seed.
  - ⚠️ Um responsável pode alterar o telemóvel de **outro** responsável (com o seu próprio código). Assim desvia ou bloqueia os códigos desse colega.
  - O código nunca passa pelo browser antes de chegar ao WhatsApp. O hash fica na base de dados e o valor em claro só circula no servidor (MF:7-8).

---

### 3.3 Saídas de stock

Todas as saídas usam a função SQL **`register_exits`** (versão final em MSX), através da server function `registerExits` (`src/lib/stock.functions.ts:31-44`) e da fila offline (`submitOrQueue`, F09).

**Contrato comum de `registerExits`** (POST):

- Entrada: `items: [{ productId: uuid, quantity: number > 0 ≤ 100000 }]` (1 a 50 linhas), `residentId?`, `zoneId?`, `note? ≤ 300` e `clientOpId?: uuid`.
- Resposta: `{ ok, batchId, count, overStock, duplicate }`.

**Regras de `register_exits`** (MSX:6-68):

1. Exige sessão de funcionário (`current_staff_id`); sem ela: «Sessão inválida».
2. Recusa uma lista vazia: «Sem produtos para dar saída».
3. Idempotência: com `client_op_begin(_client_op_id, me, 'exit')`, um envio repetido devolve o resultado anterior com `duplicate: true`.
4. Em cada linha:
   - quantidade > 0 («Quantidade inválida»);
   - produto visível pela RLS («Produto não encontrado ou sem acesso»);
   - produto ativo («O produto % está inativo»);
   - armazém `higiene` exige utente («As saídas de higiene têm de indicar o utente»);
   - trinco por produto (`pg_advisory_xact_lock`);
   - conversão para a unidade de stock: `qty_stock = qty / stock_to_consumption`;
   - recusa se `qty_stock > stock + 0,0001`: «Stock insuficiente de <produto>: há <n> <unidade> disponíveis.» (`HINT = 'stock_insuficiente'`).
5. Grava `stock_movements` com `type = 'saida'`, `quantity = -qty_stock`, `input_quantity = qty`, `input_unit = consumption_unit`, o mesmo `batch_id` para todas as linhas e `over_stock = false`.
6. A RLS `movements_insert_exit` (M00:267-272) garante ainda `staff_id = current_staff_id()` e acesso ao armazém.

#### F06 — Saída para utente (higiene)

- **Quem:** auxiliar ou responsável (guarda da rota `saida.tsx:25-29`; no servidor, `can_access_warehouse`).
- **Ecrã:** `/saida`, assistente em 4 passos (`ResidentExitPage`).
- **Fluxo:**
  1. **Utente:** pesquisa por nome ou quarto entre os utentes ativos (`residentsQuery()`).
  2. **Produto:** grelha do armazém `higiene` (`ProductGrid`) com pesquisa, filtros por categoria e leitura de código de barras (câmara ou leitor USB/Bluetooth). Produtos sem stock aparecem desativados («<produto> está sem stock. Fale com o responsável.»).
  3. **Quantidade:** escolhida na unidade de consumo (`QuantityStepper`). `StockWarning` bloqueia quantidades acima do disponível (`exceedsStock`, `exit-ui.tsx:47-49`).
  4. **Confirmar:** mostra utente, produto, quantidade e «Registado por». Chama `submitOrQueue` com o tipo `exit`.
  5. Ecrã de sucesso, com o botão «Registar outra saída».
- **Dados:** lê `residents`, `products`, `product_stock` e fotografias; escreve `stock_movements` (e `client_ops`).
- **Casos-limite:**
  - Sem rede: «Sem rede — a saída ficou guardada e será enviada automaticamente.» O stock só é verificado quando a saída é enviada; se faltar, o registo é rejeitado e aparece no aviso «Registo não aceite».
  - Cada saída tem uma única linha (um produto por confirmação).

#### F07 — Saída da cozinha (alimentar)

- **Quem:** cozinha ou responsável (`cozinha.tsx:23-27`).
- **Ecrã:** `/cozinha`. É um carrinho com vários produtos: «Escolha os produtos» seguido de «Confirmar saída».
- **Fluxo:**
  1. Toca num produto do armazém `alimentar`.
  2. Escolhe a quantidade. Há atalhos `0,5 / 1 / 2 / 5 / 10`, e quantidade 0 retira o produto.
  3. Revê a lista, onde pode editar ou remover linhas.
  4. Confirma. Faz **uma só chamada** com todas as linhas, sem utente nem zona.
- **Casos-limite:**
  - A verificação de stock no browser é feita linha a linha, sobre a cache.
  - No servidor a transação é única: se uma linha falhar (por exemplo, stock insuficiente), **nenhuma** é gravada.

#### F08 — Saída de limpeza

- **Quem:** auxiliar ou responsável (`limpeza.tsx:24-28`).
- **Ecrã:** `/limpeza`, em 4 passos: produto, quantidade, zona (opcional, com o botão «Sem zona») e confirmação.
- **Dados:** escreve `stock_movements.zone_id` (opcional).
- **Casos-limite:** a zona nunca é obrigatória, nem no browser nem no servidor.

#### F09 — Fila offline

- **Descrição:** saídas, temperaturas e limpezas feitas sem rede ficam guardadas no aparelho e são enviadas mais tarde (`src/lib/offline.ts`).
- **Regras:**
  - Cada operação recebe um `id` (UUID) **antes** da primeira tentativa. É enviado como `clientOpId`, e o servidor não a repete (`client_ops`, MB:12-49).
  - A fila (`stocks.offline.queue.v1`) guarda o `staffId`. Só se envia na sessão dessa pessoa (`belongsTo`). Operações antigas com `staffId = null` são enviadas por quem estiver com a sessão aberta.
  - Sincroniza ao voltar a rede, de 30 em 30 segundos e com o botão «Enviar agora» (`AppShell.tsx:42-46`).
  - Um erro de rede (expressão regular `fetch|network|offline|Load failed|timeout|ECONN|Failed to fetch`, ou `navigator.onLine = false`) para a sincronização. Qualquer outro erro **descarta** a operação e passa-a para a lista de rejeitadas (`stocks.offline.rejected.v1`, últimas 50). Essa lista aparece a quem fez o registo, com o botão «Visto».
- **Casos-limite:**
  - ⚠️ Uma mensagem de erro do servidor que contenha «timeout» ou «fetch» é tratada como falha de rede. A operação nunca é descartada e bloqueia as seguintes, porque o ciclo pára (`break`).
  - ⚠️ A fila e as rejeitadas vivem só em `localStorage`. Se se limpar o browser ou o espaço encher (o erro é ignorado em `write`), os registos perdem-se sem aviso.
  - ⚠️ No ecrã de temperaturas, a mensagem «fora dos limites. Não conformidade registada» é calculada no browser (`temperaturas.tsx:96,115`) e aparece também quando o registo ficou apenas em fila.
  - A variável `syncing` impede duas sincronizações em simultâneo no mesmo separador, mas não entre separadores.

---

### 3.4 Entradas

#### F10 — Entrada manual de stock

- **Descrição:** dar entrada de um produto sem fatura, com receção HACCP obrigatória e assinatura.
- **Quem:** responsável (guarda `/gestao`; no servidor, `register_entry` exige `has_role responsavel`).
- **Ecrã:** `/gestao/entrada` (`src/routes/_authenticated/gestao/entrada.tsx`).
- **Fluxo:**
  1. Escolhe o produto por lista ou código de barras («<produto> selecionado» / «O código <x> não corresponde a nenhum produto. Pode associá-lo em Produtos.»).
  2. Indica a unidade (compra ou stock), a quantidade, o preço unitário, o fornecedor, o lote, a validade e uma nota. O ecrã mostra o resultado em unidades de stock (`qty × purchase_to_stock`).
  3. Preenche o bloco HACCP (`HaccpBlock`): temperatura de transporte ou «Sem informação», embalagem, ação corretiva (se houver não conformidades previstas) e o **PIN do responsável que assina**.
  4. O botão fica ativo só se houver produto, quantidade > 0, lote e validade quando o produto os exige, temperatura se for refrigerado e PIN com 4–6 dígitos (`canSubmit`, linha 66).
  5. `registerEntry`: troca o PIN por uma assinatura (`haccpForDb` → `haccp_sign`, F11) e chama `register_entry`.
  6. Toast «Entrada registada: +<n> <unidade> de <produto>» e, se for o caso, «<n> não conformidade(s) registada(s) em HACCP».
- **Endpoint:** `registerEntry` — POST.
  - Entrada: `productId`, `quantity (0–100000]`, `unit ∈ {purchase, stock}`, `unitPrice? ≥ 0 ≤ 1000000`, `supplierId?`, `note? ≤ 300`, `lot? ≤ 60`, `expiryDate?`, `haccp` (`haccpSchema`).
  - Resposta: `{ ok, quantityStock, findings[] }`.
- **Regras SQL** (`register_entry`, MD:243-296):
  - permissão («Sem permissão para registar entradas»);
  - quantidade > 0;
  - HACCP obrigatório («Falta a verificação HACCP da receção»);
  - produto existe;
  - lote ou validade obrigatórios quando o produto os exige («Este produto exige lote» / «… data de validade»);
  - temperatura obrigatória em refrigerados, salvo «sem informação»;
  - `factor = purchase_to_stock` se a unidade for de compra, 1 se for de stock;
  - movimento `entrada` com `unit_price = preço / factor`;
  - `products.last_price` atualizado;
  - cria a receção HACCP e as não conformidades (F11).
- **Dados:** escreve `stock_movements`, `products.last_price`, `haccp_receptions`, `haccp_non_conformities`, `haccp_signatures` e (em falhas de PIN) `login_attempts`.
- **Casos-limite:**
  - ⚠️ Sem idempotência: dois cliques rápidos ou uma repetição após falha de rede criam **duas entradas**. Só o estado `busy` do botão protege.
  - ⚠️ O servidor não impede entradas em **produtos inativos**. Só a lista do ecrã os esconde (`productsQuery()` filtra `active = true`).
  - ⚠️ `expiryDate` não é validado como data na server function (`z.string()`). Um valor inválido falha no `::date` do Postgres com um erro técnico.

#### F11 — Assinatura HACCP com PIN de responsável

- **Descrição:** cada receção (entrada manual ou fatura) fica assinada por um responsável identificado pelo PIN. O PIN nunca é guardado.
- **Fluxo:**
  1. `haccpForDb` retira o `signaturePin` e chama `haccp_sign(pin)` (`src/lib/haccp.ts:90-101`).
  2. `haccp_sign` (MD:89-119, `SECURITY DEFINER`):
     - exige uma sessão de responsável;
     - bloqueia com 5 PIN errados em 15 minutos por sessão («Demasiados PIN errados na assinatura. Aguarde 15 minutos.»);
     - procura um funcionário ativo **com papel responsável** cujo PIN corresponda;
     - se não encontrar, regista a falha e devolve NULL, que no TypeScript dá «PIN incorreto: a receção tem de ser assinada com o PIN de um responsável.»;
     - se encontrar, cria `haccp_signatures(signer, session)`.
  3. A transação da entrada ou fatura chama `haccp_consume_signature` (MD:124-146):
     - a assinatura tem de ser da mesma sessão;
     - ainda não usada, ou usada na **mesma transação** (o que permite várias linhas da mesma fatura);
     - criada há **10 minutos ou menos**.
  4. A receção grava `signed_by_staff_id`, `signed_by_name` e `signature_id`.
- **Casos-limite:**
  - ⚠️ `haccp_sign` aceita PINs de 4–6 dígitos (`^\d{4,6}$`) e não verifica `must_change_pin` do assinante. Um responsável que ainda não mudou o PIN pode assinar.
  - Quem assina pode ser a mesma pessoa que tem a sessão aberta.
  - Num erro de PIN ou assinatura, o ecrã apaga o campo PIN (`entrada.tsx`, `faturas.tsx`: `/PIN|assinatura/i`).

---

### 3.5 Faturas

Ecrã: `/gestao/faturas` (`src/routes/_authenticated/gestao/faturas.tsx`, cerca de 1000 linhas). Tem uma lista de faturas e um painel de detalhe (`InvoiceDetail`). Estados possíveis: `rascunho`, `confirmada` e `anulada` (M02:13).

#### F12 — Criar fatura (QR / PDF / fotografia)

- **Quem:** responsável. A guarda é a rota; no servidor, a RLS de Storage (`Responsáveis fazem upload de faturas`, M03:2-6) e `create_invoice_draft`.
- **Entradas possíveis:**
  1. **Carregar PDF ou imagem.** O browser procura o QR da AT no ficheiro (`decodeQrFromPdf`, primeiras 3 páginas, ou `decodeQrFromFile`).
  2. **Ler o QR com a câmara** (`QrScanner` com `accept={isAtQr}`). Depois aparece uma caixa com o tipo de documento, o n.º, o NIF, a data e o total, onde se escolhe «Fotografar a fatura», «Escolher o PDF» ou «Continuar sem fotografia».
  3. **Fotografar a fatura** (`capture="environment"`). A imagem é reduzida no browser para JPEG com 2400 px de lado máximo e qualidade 0,85 (`shrinkImage`).
- **Fluxo no servidor** (`createInvoice`, `invoice.functions.ts:49-114`):
  1. Exige um ficheiro ou um QR («Leia o código QR ou carregue o PDF/fotografia da fatura»).
  2. QR: `parseAtQr`; se não for da AT, devolve «O código lido não é um QR da AT».
  3. Ficheiro:
     - máximo 10 MB;
     - tipos PDF, PNG, JPEG ou WebP;
     - assinatura `%PDF` nos PDFs («O ficheiro não é um PDF válido»);
     - calcula o SHA-256 e, se já existir uma fatura **não anulada** com o mesmo hash, devolve essa fatura (`existing.reason = 'ficheiro'`);
     - senão, envia o ficheiro para o bucket `invoices` com um nome aleatório.
  4. Chama `create_invoice_draft` (MC2:18-65):
     - exige responsável;
     - com QR, normaliza o NIF, procura o fornecedor pelo NIF (`match_supplier`) e, com trinco por n.º, procura um duplicado;
     - se encontrar um rascunho sem ficheiro, junta-lhe o ficheiro e o QR e devolve o existente;
     - senão, insere `invoices` em `rascunho` com os dados do QR (n.º, data, total, ATCUD, tipo de documento).
  5. Se a fatura já existia e o ficheiro não foi associado, apaga o ficheiro órfão.
- **Endpoint:** `createInvoice` — POST.
  - Entrada: `{ file?: { fileName ≤ 255, contentType, fileBase64 }, qrRaw?: string 3–2000 }`.
  - Resposta: `{ ok, invoiceId, shouldExtract, existing }`.
- **Mensagens no ecrã:**
  - «Este ficheiro já foi carregado («…»). A abrir essa fatura.»;
  - «Esta fatura já foi confirmada («…»). A abrir a fatura existente.»;
  - «Esta fatura já estava em rascunho. A abrir.»;
  - «Código QR lido: dados oficiais da fatura preenchidos.»;
  - «Não foi encontrado o código QR da AT. Os dados serão lidos pelo Claude — confirme NIF, n.º, data e total.»;
  - «PDF demasiado grande (máx. 10 MB)» (só para PDF; as imagens são reduzidas).
- **Casos-limite:**
  - ⚠️ O tipo de imagem vem do browser (`contentType`). Só os PDFs são verificados pelos primeiros bytes.
  - ⚠️ O ficheiro chega em Base64 no corpo do pedido, o que aumenta o pedido em cerca de 33 %.
  - ⚠️ A mesma fotografia tirada duas vezes dá hashes diferentes, por isso só o QR deteta o duplicado.

#### F13 — Leitura das linhas pelo Claude

- **Quem:** responsável. ⚠️ A server function não verifica o papel (ver §10, problema A5).
- **Fluxo** (`extractInvoice`, `invoice.functions.ts:133-168`):
  1. Lê a fatura; tem de estar em `rascunho` e ter ficheiro.
  2. Descarrega o ficheiro do Storage com o JWT do utilizador.
  3. Determina o MIME pela extensão.
  4. `readInvoiceWithClaude` (`invoice-ai.ts:58-116`):
     - `client.beta.messages.parse`, modelo `INVOICE_AI_MODEL` ou `claude-opus-5-5`, `max_tokens` 16000;
     - beta `server-side-fallback-2026-07-01` com `fallbacks: "default"`;
     - `output_config: { effort: "medium", format: zod }`;
     - instruções de sistema em português: o fornecedor é o emitente, preços sem IVA, preço unitário líquido, código de barras, excluir portes e descontos, não inventar lote nem validade.
  5. `apply_invoice_extraction` (MFB:13-108):
     - exige responsável e estado `rascunho`;
     - com QR, o NIF, o n.º, a data e o total do QR **prevalecem**;
     - associa só a fornecedores existentes (`match_supplier`);
     - **apaga todas as linhas** e insere as novas;
     - associa o produto por esta ordem: (a) código de barras normalizado → `codigo_barras`; (b) memória `supplier_product_aliases` do mesmo fornecedor → `memoria`; (c) nome do produto (≥ 4 caracteres) contido na descrição, ganhando o mais longo → `nome`;
     - quantidade inválida passa a 1 e unidade em falta passa a `unidade`;
     - devolve o primeiro duplicado encontrado.
- **Endpoint:** `extractInvoice` — POST `{ invoiceId }` → `{ ok, invoiceId, itemCount, supplierMatched, duplicateOf }`.
- **Mensagens:**
  - erros do Claude convertidos em `InvoiceAiError`: «ANTHROPIC_API_KEY não configurada no servidor», «A chave da API do Claude não é válida», «A conta do Claude não tem acesso a este modelo», «Muitos pedidos ao Claude. Tente daqui a um minuto.», «O Claude não aceitou o ficheiro (verifique se o PDF abre e não tem palavra-passe)», «Sem ligação ao Claude. Tente novamente.», «A fatura é demasiado longa para ler de uma vez», «O Claude não conseguiu processar este documento»;
  - no ecrã: «A leitura das linhas falhou: … Pode tentar «Reler linhas» ou adicioná-las à mão.»
- **Casos-limite:**
  - «Reler linhas» substitui as linhas e as alterações locais, depois de um `window.confirm` (`faturas.tsx:456`).
  - O total das linhas não é comparado com o total no servidor; os avisos só aparecem no ecrã (F14).

#### F14 — Rever e editar a fatura

- **Ecrã:** `InvoiceDetail`.
  - Cabeçalho: fornecedor (existente ou «Novo fornecedor…»), n.º, data e total. Com QR, n.º, data, total e NIF do fornecedor novo ficam bloqueados.
  - Caixa «Dados oficiais do código QR da AT», com erros e avisos.
  - Tabela de linhas: produto, quantidade, unidade, preço unitário, total, lote, validade e estado (`pendente` / `ignorado` / `confirmado`).
  - Bloco HACCP.
- **Validações no browser** (`at-qr.ts`):
  - `validateAtQr`. **Erros:** NIF do emitente inválido, falta de n.º, data ou total, documento anulado (`E = A`), NC/ND. **Avisos:** tipo de documento pouco habitual; bases + impostos ≠ total (tolerância 0,05 €); IVA que não corresponde às taxas de PT, PT-AC e PT-MA.
  - `crossCheck`: soma das linhas ≠ base sem IVA do QR; total lido pelo Claude ≠ total do QR.
  - NIF do fornecedor novo inválido (`isValidNif`); NIF do fornecedor escolhido diferente do do QR.
  - Duplicados, pela RPC `find_duplicate_invoice` (F17).
- **Ações:**
  - «Adicionar linha»: `POST /rest/v1/invoice_items`, com a descrição vazia e quantidade 1 (`faturas.tsx:474-478`).
  - «Criar produto» a partir de uma linha (`CreateProductDialog`, linha 281 e seguintes): insere `products` diretamente e marca a linha como `confirmado`. Trata o erro de código de barras duplicado.
  - Sugestões de «Produtos que este fornecedor costuma vender» (`supplier_product_aliases`, ordenados por `times_used`).
  - A unidade enviada (`lineUnit`, linhas 435–443) é a do produto, de compra ou de stock: se o texto da fatura corresponde à unidade de compra (`canonicalUnit`) usa essa; **na dúvida, a de stock**.
- **Casos-limite:**
  - ⚠️ As alterações às linhas ficam só no estado React (`editedItems`). Fechar o painel antes de confirmar perde-as. As linhas novas são gravadas logo, vazias.
  - ⚠️ Se a fatura disser «CX» e o produto tiver a unidade de compra «caixa 12 pacotes», `canonicalUnit` usa a primeira palavra e reconhece-a. Já «pack 6» contra «palete 6 pacotes» não corresponde, e a quantidade entra como unidade de stock (fator 1), o que pode subavaliar o stock.

#### F15 — Confirmar fatura

- **Quem:** responsável.
- **Condições para ativar o botão** (`faturas.tsx`, cerca da linha 815). O botão «Confirmar entradas» fica desativado se se verificar alguma destas condições:
  - há uma linha confirmada sem produto;
  - existe um duplicado já confirmado;
  - há erros no QR;
  - o NIF do fornecedor não corresponde ao do QR;
  - o NIF do fornecedor novo é inválido;
  - falta o nome do fornecedor novo;
  - **nenhuma linha está confirmada**;
  - falta o PIN de assinatura;
  - falta a temperatura num produto refrigerado.
- **Fluxo:**
  - `confirmInvoice` (`invoice.functions.ts:204-235`) troca o PIN por uma assinatura (se houver HACCP) e chama `confirm_invoice` (MF:199-386).
  - Regras SQL, por ordem:
    1. exige responsável;
    2. trinco da fatura (`FOR UPDATE`): recusa `confirmada` e `anulada`;
    3. exige HACCP se houver linhas confirmadas;
    4. com QR: recusa NC/ND («Notas de crédito e de débito não dão entrada de stock») e documento anulado («O documento está anulado pelo emitente»); n.º, data e total do QR prevalecem;
    5. fornecedor novo: nome obrigatório, NIF válido (`nif_is_valid`), reutiliza um existente com o mesmo NIF ou nome (`match_supplier`, preenchendo o NIF em falta) ou cria um novo;
    6. com o NIF do QR, o fornecedor tem de ter esse NIF (preenche-o se estiver vazio; recusa se for diferente);
    7. duplicado: trinco `invoice:<n.º>` e recusa se já existir outra **confirmada** com o mesmo n.º e fornecedor;
    8. valida **todas** as linhas confirmadas antes de escrever (produto, quantidade > 0, lote, validade, temperatura);
    9. grava o cabeçalho e o estado `confirmada`;
    10. em cada linha: atualiza `invoice_items`; se estiver confirmada, calcula `factor` (se `normalize_unit(unidade) = normalize_unit(purchase_unit)`, `purchase_to_stock`; senão 1), `unit_price` (ou `total_price / qty`) e `price_stock = unit_price / factor`; insere a `entrada`; atualiza `last_price`; faz upsert da memória `supplier_product_aliases`; cria a receção HACCP.
- **Endpoint:** `confirmInvoice` — POST, com `confirmSchema` (`invoice.functions.ts:170-196`). Resposta `{ ok, movementCount, findings, supplierCreated }`.
- **Dados:** escreve `invoices`, `invoice_items`, `suppliers`, `stock_movements`, `products.last_price`, `supplier_product_aliases`, `haccp_receptions`, `haccp_non_conformities` e `haccp_signatures`.
- **Mensagens:**
  - sucesso: «Fatura confirmada e entradas de stock registadas» / «Fatura confirmada. Fornecedor «…» criado.»;
  - erros: «Fatura duplicada: a fatura % de % já foi confirmada (ficheiro «%»).», «O fornecedor escolhido tem o NIF %, mas o código QR da fatura indica %», «Indique o fornecedor da fatura (NIF % no código QR)», «A linha «%» está confirmada mas não tem produto associado», ««%» exige lote», …
- **Casos-limite:**
  - ⚠️ As validações deterministas do QR (NIF inválido, falta de data ou total) e a exigência de pelo menos uma linha confirmada **só existem no browser**. Pela API é possível confirmar uma fatura sem linhas confirmadas.
  - ⚠️ As linhas `pendente` ficam `pendente` numa fatura confirmada, sem estado final.
  - Uma única assinatura HACCP (as mesmas temperatura, embalagem e ação corretiva) serve para todas as linhas. Por isso as não conformidades podem ficar duplicadas por linha; no ecrã são deduplicadas apenas na pré-visualização.

#### F16 — Anular ou descartar fatura

- **Quem:** responsável. Anular uma fatura **confirmada** exige step-up `cancel_invoice`.
- **Fluxo:**
  1. `window.confirm`: «Tem a certeza que pretende anular esta fatura? As entradas de stock serão estornadas…» ou «Descartar este rascunho de fatura?».
  2. Se estava confirmada, `confirmWithCode('cancel_invoice')`.
  3. `cancelInvoice` chama `cancel_invoice(_invoice_id, _reason, _step_up)` (MF:121-160):
     - exige responsável;
     - trinco da fatura;
     - recusa se já foi exportada para a contabilidade ou já está anulada;
     - se `confirmada`, consome o step-up;
     - insere `ajuste` com `-quantity` e `reverses_movement_id` para cada `entrada` ainda não estornada;
     - põe `status = 'anulada'` (através de `app.invoice_status_change`).
- **Endpoint:** `cancelInvoice` — POST `{ invoiceId, reason? ≤ 300, stepUpId? }` → `{ ok, reversed }`.
- **Casos-limite:**
  - ⚠️ O estorno não verifica o stock atual e pode deixá-lo **negativo** (se já houve saídas).
  - ⚠️ As receções HACCP e as não conformidades ficam ativas e associadas a uma fatura anulada (é intencional, segundo `invoice.functions.ts:244-248`).
  - ⚠️ O ecrã não pede motivo: `_reason` vai sempre vazio (`doCancel({ data: { invoiceId, stepUpId } })`, linha 546).
  - «Descartar» um rascunho não apaga nada: fica `anulada`, o ficheiro continua no Storage e as linhas mantêm-se.
  - O bloqueio pós-contabilidade (`accounting_export_id`) é verificado, mas **nenhuma parte da app preenche esse campo** (ver §10).

#### F17 — Deteção de faturas duplicadas

- **Regra** (`find_duplicate_invoice`, MC:101-124): outra fatura **não anulada** com o mesmo n.º normalizado (sem espaços, em maiúsculas) **e** com o mesmo fornecedor, ou o mesmo NIF normalizado, ou sem fornecedor e sem NIF dos dois lados. As confirmadas aparecem primeiro.
- **Onde atua:**
  - na criação, com QR, abre a existente;
  - na extração, devolve o aviso `duplicateOf`;
  - no ecrã, avisos «Fatura duplicada…» (confirmada) ou de rascunho duplicado;
  - na confirmação, bloqueia só se existir outra **confirmada**.
- **Duplicado por ficheiro:** o mesmo SHA-256 numa fatura não anulada (`createInvoice`).

---

### 3.6 HACCP

#### F18 — Registo de temperaturas

- **Quem:** cozinha ou responsável. Esta restrição só existe na guarda da rota (`temperaturas.tsx:17-21`). ⚠️ A função `record_temperature` aceita qualquer funcionário ativo (MB:429-461).
- **Ecrã:** `/temperaturas`. Mostra a lista de equipamentos ativos com o contador «Hoje: X de Y equipamentos verificados». Cada equipamento abre um cartão com:
  - valor inicial igual ao ponto médio entre o mínimo e o máximo;
  - botões ±;
  - nota opcional;
  - última leitura do dia.
- **Fluxo:**
  1. `submitOrQueue({ kind: "temperature" })` chama `recordTemperature`, que chama `record_temperature`.
  2. A função valida a sessão («Sessão inválida») e trata a idempotência (`client_op_begin`).
  3. O equipamento tem de existir e estar ativo («Equipamento não encontrado»).
  4. Calcula `in_range = temperatura BETWEEN min_temp AND max_temp`.
  5. Insere em `equipment_temperatures`.
  6. Se a leitura estiver fora dos limites, cria uma não conformidade com `source = 'temperatura'` e `type = 'temperatura'`. A descrição fica como «<equipamento>: X°C fora dos limites (min°C a max°C)» e a nota é gravada como ação corretiva.
- **Endpoint:** `recordTemperature` — POST.
  - Entrada: `{ equipmentId, temperature ∈ [-60, 150], note? ≤ 300, clientOpId? }`.
  - Resposta: `{ ok, inRange, min, max, duplicate }`.
- **Casos-limite:**
  - ⚠️ A nota escrita no momento da leitura é gravada como `corrective_action` da não conformidade. Como o trigger `haccp_nc_guard` só deixa resolver uma NC com ação corretiva, a nota pode parecer uma resolução sem o ser.
  - O resultado `inRange` devolvido pelo servidor não é usado no ecrã: a mensagem baseia-se no cálculo feito no browser.
  - Não existe frequência obrigatória de leitura, nem alerta automático. A falta de leituras só aparece na página de gestão (F20).

#### F19 — Registo de limpeza

- **Quem:** auxiliar, cozinha ou responsável (guarda em `limpezas.tsx:19-23`). No servidor, `record_cleaning` aceita qualquer funcionário ativo (MB:463-483).
- **Ecrã:** `/limpezas`, em dois passos.
  1. **Zona:** para cada zona mostra «N tarefa(s) registada(s) hoje».
  2. **Tarefas:** lista as tarefas ativas sem zona ou da zona escolhida, indicando «feito hoje às HH:MM por <nome>». Seleção múltipla, nota opcional e botão «Registar (N)».
- **Endpoint:** `recordCleaning` — POST.
  - Entrada: `{ taskIds: uuid[1..50], zoneId?, note? ≤ 300, clientOpId? }`.
  - Resposta: `{ ok, count, duplicate }`.
- **Dados:** escreve uma linha em `cleaning_logs` por tarefa.
- **Casos-limite:**
  - ⚠️ O servidor não verifica se a tarefa está ativa nem se pertence à zona indicada.
  - ⚠️ A frequência (`diaria` / `semanal` / `mensal`) é apenas uma etiqueta. Não há cálculo de tarefas em atraso.

#### F20 — Consulta de receções e não conformidades

- **Quem:** responsável, pelo ecrã. ⚠️ A RLS deixa **qualquer funcionário** ler `haccp_receptions` e `haccp_non_conformities` (M04:26,53, alteradas pela MRO).
- **Ecrãs:**
  - `/gestao/haccp`: estatísticas, NC abertas ou todas («Mostrar resolvidas»), tabela das últimas 200 receções e exportação.
  - `/gestao/temperaturas`: leituras dos últimos N dias (máximo 2000), equipamentos sem leitura hoje e gestão de equipamentos.
  - `/gestao/limpezas`: registos dos últimos N dias (máximo 2000) e gestão de tarefas.
- **Leituras:** `receptionsQuery`, `nonConformitiesQuery` (máximo 300), `temperaturesQuery` e `cleaningLogsQuery` (`src/lib/queries.ts`).

#### F21 — Resolver não conformidade

- **Quem:** responsável. A RLS `haccp_nc_update` exige o papel responsável (M04:56-57).
- **Fluxo:**
  1. O responsável escreve a ação corretiva, com pelo menos 2 caracteres («Indique a ação corretiva»), e carrega em «Resolver».
  2. `resolveNonConformity` faz `UPDATE … SET resolved_at, resolved_by_staff_id, corrective_action` (`haccp.functions.ts:11-25`).
  3. O trigger `haccp_nc_guard` (MD:204-228):
     - impede apagar;
     - impede resolver uma NC já resolvida;
     - só deixa alterar as três colunas de resolução;
     - exige ação corretiva;
     - exige que o resolvente seja quem tem a sessão aberta;
     - fixa `resolved_at = now()`.
- **Endpoint:** `resolveNonConformity` — POST `{ id, correctiveAction: 2–500 }`.
- **Casos-limite:** se não houver linha afetada (NC inexistente ou bloqueada pela RLS), a função devolve `ok` na mesma, porque o `update` sem linhas não dá erro.

#### F22 — Exportações HACCP

- Receções em CSV: `haccp-rececoes-AAAA-MM-DD.csv` (`haccp.tsx:32`).
- Não conformidades de um período e estado em CSV: `nao-conformidades-<de>-a-<até>.csv` (`NcExport`, `haccp.tsx:231` e seguintes, `fetchNonConformities` com máximo de 5000 linhas).
- Temperaturas e limpezas em CSV, nas respetivas páginas de gestão.
- Formato (`downloadCsv`, `format.ts:34-49`): separador `;`, BOM UTF-8 e proteção contra fórmulas (prefixo `'` em textos que comecem por `= + - @`, tabulação ou CR).

#### F23 — Gestão de equipamentos

- **Quem:** responsável (RLS `equipment_admin`, M05:16-17).
- **Ecrã:** `/gestao/temperaturas` → `EquipmentSettings`. Permite criar um equipamento (nome, local, mínimo e máximo) e ativar, desativar ou editar os limites.
- **Pedidos:**
  - `POST /rest/v1/equipment`;
  - `PATCH /rest/v1/equipment?id=eq.<id>`.
- **Validações:** só no browser, com nome obrigatório e mínimo < máximo («Limites inválidos (mínimo deve ser inferior ao máximo)»). ⚠️ A tabela não tem `CHECK (min_temp < max_temp)`.
- Não existe opção para apagar equipamentos.

#### F24 — Gestão de tarefas de limpeza

- **Quem:** responsável (RLS `cleaning_tasks_admin`).
- **Ecrã:** `/gestao/limpezas` → `TaskSettings`. Permite criar uma tarefa (nome, frequência e zona opcional) e ativá-la ou desativá-la.
- ⚠️ `frequency` é texto livre na base de dados (sem CHECK). O ecrã só oferece `diaria`, `semanal` e `mensal`.

#### F25 — Limites HACCP

- **Quem:** responsável, com step-up `haccp_settings`.
- **Ecrã:** `/gestao/definicoes` → `HaccpSettings`. Tem dois campos: temperatura máxima de transporte dos refrigerados (°C) e número de dias abaixo do qual a validade é considerada curta.
- **Fluxo:**
  1. O ecrã valida os valores (-5 a 15 °C; 0 a 365 dias).
  2. Pede o código com `confirmWithCode`.
  3. Chama a RPC `update_haccp_settings(_max_temp, _short_days, _step_up)` (MF:392-404, `SECURITY DEFINER`).
  4. A função consome o step-up e faz `UPDATE app_settings`.
  5. A tabela tem `CHECK` para os mesmos intervalos (MD:14-15).
- **Pedido:** `POST /rest/v1/rpc/update_haccp_settings`.
- **Efeito:** `haccp_findings` lê os limites em cada receção (MD:31-66). O ecrã usa `appSettingsQuery` para a pré-visualização.

---

### 3.7 Inventário

Ecrã: `/gestao/inventario`, com a lista de contagens e o ecrã de contagem `CountScreen`.

#### F26 — Iniciar contagem

- **Quem:** responsável. A RLS «Responsável gere inventários» (M07:13-15) é a única barreira; a server function não verifica o papel.
- **Fluxo** (`startInventoryCount`, `inventory.functions.ts:12-54`):
  1. Se já existir uma contagem aberta no armazém, reutiliza-a («Já existia uma contagem aberta neste armazém — a continuar essa.»).
  2. Lê os produtos ativos do armazém. Se não houver: «Este armazém não tem produtos ativos».
  3. Lê o stock de **todos** os produtos (`product_stock`).
  4. Insere em `inventory_counts`.
  5. Insere em `inventory_count_lines` o stock teórico congelado de cada produto.
- **Endpoint:** `startInventoryCount` — POST `{ warehouseId, note? ≤ 300 }` → `{ ok, countId, reused }`.
- **Casos-limite:**
  - ⚠️ A operação não é transacional. Se a inserção das linhas falhar, fica uma contagem aberta sem linhas.
  - ⚠️ Pode haver condição de corrida: dois pedidos simultâneos criam duas contagens abertas, porque não há índice único parcial. Com duas abertas, `maybeSingle()` dá erro, `open` fica nulo e cria-se **uma terceira**.
  - ⚠️ Os produtos criados depois do início não entram na contagem.

#### F27 — Registar contagem

- **Fluxo:**
  1. O responsável escreve a quantidade contada (em unidades de stock), ou limpa o campo.
  2. `saveCountLine` (`inventory.functions.ts:57-79`) verifica se a contagem está fechada («Este inventário já está fechado»).
  3. Calcula `difference = contado − teórico` no servidor e grava.
- **Endpoint:** `saveCountLine` — POST `{ lineId, counted: number 0–1 000 000 | null }` → `{ ok, difference }`.
- **Filtros no ecrã:** «Todos», «Por contar» e «Com diferença». O ecrã permite também exportar em CSV.
- **Casos-limite:**
  - ⚠️ O stock teórico fica congelado no início. Se houver saídas durante a contagem, a diferença calculada inclui essas saídas e o fecho «repõe» stock que já foi consumido.
  - ⚠️ A RLS deixa o responsável alterar `counted` e `difference` diretamente, mesmo numa contagem fechada, porque não há trigger de proteção nas linhas.

#### F28 — Fechar inventário

- **Quem:** responsável, com step-up `close_inventory`.
- **Fluxo:** `closeInventoryCount` chama `close_inventory(_count_id, _step_up)` (MF:165-197):
  1. permissão;
  2. consome o step-up **antes** de validar a contagem;
  3. trinco;
  4. recusa uma contagem já fechada;
  5. cria um `ajuste` com `quantity = difference` por cada linha contada com diferença ≠ 0, nota «Inventário físico — acerto de sobra/quebra» e `batch_id = id da contagem`;
  6. preenche `closed_at` (através de `app.inventory_close`).
- **Endpoint:** `closeInventoryCount` — POST `{ countId, stepUpId }` → `{ ok, counted, adjusted }`. Mensagem de sucesso: «Inventário fechado: X produtos contados, Y acertos de stock.».
- **Casos-limite:**
  - As linhas não contadas são ignoradas, sem acerto.
  - ⚠️ O step-up é gasto mesmo quando o inventário já estava fechado ou não existe, porque a transação falha toda e o consumo é revertido. Na prática o código continua válido, mas por menos de 5 minutos.
  - ⚠️ O ajuste usa o `difference` gravado, sem o recalcular face ao stock no momento do fecho.

---

### 3.8 Catálogo

#### F29 — Produtos

- **Quem:** responsável, para escrita (RLS `products_admin`, M00:245-246). A leitura está disponível para quem tem acesso ao armazém (`products_select`).
- **Ecrã:** `/gestao/produtos`. Lista com filtro por armazém e pesquisa, e um formulário com:
  - nome, armazém e categoria;
  - unidades de compra, de stock e de consumo, escolhidas de uma lista (`UnitSelect` / `units.ts`);
  - fatores `purchase_to_stock` e `stock_to_consumption`;
  - stock mínimo;
  - opções «exige lote», «exige validade» e «refrigerado»;
  - último preço e taxa de IVA (6, 13, 23 ou 0);
  - ativo;
  - código de barras (escrito ou lido pela câmara);
  - fotografia.
- **Pedidos:** `POST /rest/v1/products` e `PATCH /rest/v1/products?id=eq.<id>` (`produtos.tsx:84-118`).
- **Validações no browser:**
  - nome obrigatório («Indique o nome do produto»);
  - fatores ≥ 0,0001;
  - stock mínimo ≥ 0;
  - IVA entre 0 e 100.
- **Validações na base de dados:**
  - `purchase_to_stock > 0` e `stock_to_consumption > 0` (M00:38-39);
  - código de barras único depois de normalizado (`products_barcode_unique`, ME:13-15), com a mensagem «Este código de barras já pertence a outro produto.».
- **Fotografia** (`product-photos.functions.ts`):
  - `uploadProductPhoto`: PNG, JPEG ou WebP até 5 MB; nome `<produto>/<uuid>.<ext>`; substitui a anterior.
  - `removeProductPhoto`.
  - `getProductPhotoUrl`: URL assinado válido 1 hora.
  - No ecrã a imagem é reduzida antes do envio (`shrinkImage`).
- **Casos-limite:**
  - ⚠️ Alterar `stock_to_consumption` ou `purchase_to_stock` depois de haver movimentos muda a interpretação do histórico (`input_quantity`) e os valores disponíveis. Não há aviso nem bloqueio.
  - ⚠️ Mudar o **armazém** de um produto deixa os movimentos antigos com o `warehouse_id` anterior, e o acesso por papel passa a seguir o armazém novo.
  - ⚠️ Não há unicidade de nome.
  - Não é possível apagar produtos pela interface; a FK dos movimentos também o impediria. A desativação esconde-os nas saídas e nas contagens.

#### F30 — Categorias

- **Ecrã:** `/gestao/definicoes`. Permite criar uma categoria (nome e armazém) e removê-la.
- **Pedidos:** `POST` e `DELETE /rest/v1/categories` (RLS `categories_admin`).
- **Efeito de apagar:** os produtos ficam sem categoria (`ON DELETE SET NULL`, M00:33).
- ⚠️ Não há unicidade de nome por armazém. A remoção não pede confirmação.

#### F31 — Zonas

- **Ecrã:** `/gestao/definicoes`. Permite criar e ativar ou desativar zonas (`POST`/`PATCH /rest/v1/zones`).
- São usadas nas saídas de limpeza (F08) e nos registos de limpeza (F19). A seed cria 8 zonas (M00:293-295).

#### F32 — Fornecedores

- **Ecrã:** `/gestao/fornecedores`. Formulário com nome, NIF, telefone, email, notas e ativo.
- **Pedidos:** `POST`/`PATCH /rest/v1/suppliers` (RLS `suppliers_admin`: só o responsável lê e escreve).
- **Validações:** só no browser.
  - Nome obrigatório.
  - NIF com **exatamente 9 dígitos** («O NIF deve ter 9 dígitos»).
- ⚠️ Esta regra é inconsistente com o resto da aplicação:
  - o formulário não verifica o dígito de controlo e recusa NIFs estrangeiros e o prefixo «PT»;
  - a confirmação de faturas aceita NIFs estrangeiros e valida o dígito de controlo (`nif_is_valid`, MC:31-47);
  - não há unicidade de NIF (o índice `suppliers_nif_norm_idx` não é único).
- Os fornecedores também podem ser criados automaticamente ao confirmar uma fatura (F15).

#### F33 — Utentes

- **Ecrã:** `/gestao/utentes`.
  - CRUD com nome, quarto, ala e ativo (`POST`/`PATCH /rest/v1/residents`).
  - **Importação** de CSV ou Excel: deteta as colunas Nome, Quarto e Ala (`pick(r, KEYS…)`), mostra uma pré-visualização e envia com `importResidents`.
- **Endpoint:** `importResidents` — POST `{ rows: [{ name 1–120, room? ≤ 30, wing? ≤ 60 }] (1–500) }` → `{ ok, count }` (`stock.functions.ts:96-112`). A permissão vem só da RLS `residents_admin`.
- **Casos-limite:**
  - ⚠️ A importação não deteta duplicados: importar o mesmo ficheiro duas vezes duplica os utentes.
  - ⚠️ O ficheiro Excel é lido com `xlsx` 0.18.5, versão com vulnerabilidades públicas conhecidas no tratamento de ficheiros maliciosos.
  - ⚠️ A RLS deixa **qualquer funcionário** ler os utentes (dados pessoais; ver §8).
  - Não é possível apagar utentes, só desativá-los.

---

### 3.9 Funcionários

Ecrã: `/gestao/funcionarios`. A lista vem de `staffQuery` (nome, ativo, `must_change_pin`, telemóvel e papéis). Todas as ações pedem o código WhatsApp `staff_admin` **antes** de chamar o servidor.

#### F34 — Criar funcionário

- **Endpoint:** `createStaff` — POST `{ name 2–80, pin ^\d{6}$, roles ≥ 1, phone?, stepUpId }` (`staff.functions.ts:36-73`).
- **Fluxo:**
  1. `assertResponsavel`.
  2. `pin_in_use`: se o PIN já existe, «Esse PIN já está em uso. Escolha outro.».
  3. `hash_pin`.
  4. Consome o step-up.
  5. Insere em `staff` com `must_change_pin = true`.
  6. Insere os papéis em `user_roles`.
- No ecrã aparece «Funcionário criado. PIN inicial: <pin>». Se se criar um responsável sem telemóvel, aparece o aviso «Sem telemóvel, este responsável não poderá confirmar ações sensíveis…».
- **Casos-limite:**
  - ⚠️ A operação não é transacional. Se a inserção dos papéis falhar, o funcionário fica criado sem papéis.
  - ⚠️ Há uma condição de corrida entre `pin_in_use` e o `insert`.

#### F35 — Editar funcionário

- **Endpoint:** `updateStaff` — POST `{ staffId, name?, active?, roles?, phone?, stepUpId }`.
- **Regras:**
  1. Recusa se a alteração deixar a instituição sem nenhum responsável ativo («Tem de existir pelo menos um responsável ativo.»).
  2. Grava o nome, o estado ativo e o telemóvel (em formato E.164; `normalizePhone` aceita «912 345 678», «00351…» e «+351…»).
  3. Altera os papéis: acrescenta primeiro e só depois remove.
- **Casos-limite:**
  - ⚠️ Não é transacional.
  - Desativar um funcionário não termina a sessão dele, mas a RLS bloqueia-o de imediato porque `current_staff_id` exige `active`.

#### F36 — Redefinir PIN

- **Endpoint:** `resetStaffPin` — POST `{ staffId, pin, stepUpId }`. Verifica se o PIN está em uso, calcula o hash e grava com `must_change_pin = true`.
- O ecrã mostra o PIN novo ao responsável («PIN de X redefinido para N…»).

---

### 3.10 Consultas e relatórios

#### F37 — Painel

- **Ecrã:** `/gestao` (`gestao/index.tsx`).
- Mostra, por armazém, o número de produtos e quantos estão abaixo do mínimo.
- Tem a lista «Stock abaixo do mínimo». A regra é `stock <= min_stock`, e a sugestão de compra é `(2 × mínimo − stock)` arredondada para cima em unidades de compra.
- Mostra os últimos 10 movimentos.
- ⚠️ A regra do painel (`<=`) inclui produtos com mínimo 0 e stock 0. O relatório F39 usa outra regra (`min_stock > 0 && stock < min_stock`).

#### F38 — Movimentos

- **Ecrã:** `/gestao/movimentos`.
- Filtros: armazém, produto, funcionário, utente, tipo, período e «Acima do stock».
- Mostra no máximo 500 linhas.
- Exportação para `movimentos.csv`. Grava em `access_logs` (`export_movements_with_residents`) quando há dados de utentes.
- ⚠️ O filtro «Acima do stock» e a coluna respetiva estão **mortos** desde a MSX: `over_stock` é sempre `false` nos registos novos.
- ⚠️ A data «Até» é convertida com `new Date(to + "T23:59:59")` na hora local do browser e a data «De» com `new Date(from)` (UTC). Os limites do período ficam deslocados até 1 hora (ou mais, conforme a hora de verão).

#### F39 — Relatórios

- **Ecrã:** `/gestao/relatorios`. Lê no máximo 5000 movimentos do período (por omissão, os últimos 30 dias).

| Relatório | Cálculo | Observações |
| --- | --- | --- |
| Consumo por utente | Saídas com utente, agrupadas por utente e produto; quantidade = Σ|quantity|; custo = Σ|quantity| × `unit_price` | ⚠️ **O custo é sempre 0**: `register_exits` nunca preenche `unit_price` nas saídas (MSX:57-62). A exportação grava `export_report_residents` em `access_logs` |
| Consumo por produto | Saídas por produto, com o destino (utente, zona ou cozinha) | ⚠️ O mesmo problema de custo |
| Preços por fornecedor | Entradas com preço > 0, por fornecedor e produto: último, mínimo, máximo e média simples | ⚠️ Inclui as entradas de faturas **anuladas**, porque não exclui movimentos estornados |
| Validades (FEFO) | Entradas com validade dentro do horizonte escolhido; cores para expiradas e < 15 dias | ⚠️ Lista as entradas, não o stock existente: lotes já consumidos ou estornados continuam a aparecer. As saídas não registam lote |
| Stock abaixo do mínimo | `min_stock > 0 && stock < min_stock`; em falta = mínimo − stock; valor = em falta × último preço | Exportação CSV |

#### F40 — Compras (histórico)

- **Ecrã:** `/gestao/contabilidade`, com o título «Compras».
- **Endpoints:**
  - `getPurchaseHistory` — POST `{ productId?, supplierId?, warehouseId?, from?, to? }` (`purchases.functions.ts:27-82`). Exige responsável. Lê as entradas (máximo 2000), exclui as de faturas não confirmadas e calcula o total = preço × quantidade.
  - `getInvoiceDownloadUrl` — POST `{ invoiceId }`. Gera um URL assinado de 5 minutos com a chave de serviço («Esta fatura foi registada só pelo código QR, sem fotografia»).
- **Ecrã:** «Total gasto (s/ IVA)», resumo por produto (último preço, mínimo, média simples, melhor fornecedor) e exportação CSV.
- **Casos-limite:**
  - ⚠️ O filtro por fornecedor é aplicado **depois** do limite de 2000 linhas e em memória, por isso pode faltar histórico.
  - ⚠️ As datas são convertidas no servidor (UTC), com o mesmo desvio descrito em F38.
  - ⚠️ A «média» não é ponderada pela quantidade.
  - ⚠️ O nome do ficheiro sugere contabilidade, mas não há exportação para contabilidade: a tabela `accounting_exports` nunca é usada (§10).

#### F41 — Registo de acessos (`access_logs`)

- Só são registadas **exportações com dados de utentes** (`movimentos.tsx:53`, `relatorios.tsx:59`). Os logins, os fechos de inventário, as anulações e outras ações não ficam neste registo (algumas têm rasto próprio: `login_attempts`, `step_up_challenges`, movimentos).
- ⚠️ Não existe nenhum ecrã para consultar `access_logs`. A RLS só deixa ler o responsável, por API (M00:276-277).

---

## 4. Funcionalidades por pessoa

### 4.1 Visitante não autenticado

- Abre a aplicação. A rota `/` (`index.tsx:16-30`) não encontra sessão e envia-o para `/login`.
- Vê apenas o teclado do PIN e a mensagem «Sessão termina automaticamente após 5 minutos sem atividade.».
- Pode tentar o PIN dentro dos limites de tentativas (F01).
- Não tem acesso a dados. Todas as políticas de leitura exigem `current_staff_id()` (MRO) e as server functions exigem um Bearer token (`requireSupabaseAuth`).

### 4.2 Funcionário com PIN por mudar (primeiro acesso ou PIN redefinido)

- Entra com o PIN inicial, que lhe foi dado pelo responsável. É redirecionado para `/alterar-pin` e não sai de lá: a guarda `/_authenticated` (`route.tsx:23-25`) redireciona sempre.
- Escolhe e repete um PIN de 6 dígitos (F02).
- Até concluir, a base de dados trata-o como alguém **sem papéis** (MA:107-122): qualquer pedido direto devolve vazio ou é recusado.

### 4.3 Auxiliar — um dia na vida

1. **Manhã:** entra com o PIN no tablet do piso e cai em `/saida` (se só tiver este papel) ou em `/inicio`.
2. **Higiene dos utentes:** em «Saída para utente» escolhe o utente (por nome ou quarto), o produto (fraldas, cremes…; pode ler o código de barras) e a quantidade, e confirma. Repete para cada utente. Se não houver stock, o produto aparece «Sem stock» e o ecrã sugere falar com o responsável.
3. **Limpeza:** em «Saída de limpeza» tira detergente para uma zona (zona opcional).
4. **Registo de limpeza:** em «Registo de limpeza» escolhe a zona, marca as tarefas feitas e acrescenta uma nota se quiser.
5. **Sem rede:** as saídas e os registos ficam em fila, com a faixa vermelha «Sem ligação à rede…». Quando a rede volta, são enviados. Se algum for recusado (por exemplo, por stock insuficiente), aparece «Registo não aceite: …», com o botão «Visto».
6. **Pausa:** ao fim de 5 minutos sem tocar no ecrã, a sessão termina. A colega seguinte entra com o seu PIN e vê a mensagem «N registo(s) de outro funcionário neste aparelho».
7. **Não vê:** a área Gestão, a cozinha nem as temperaturas (pelas guardas das rotas). ⚠️ Com o token da sessão pode, pela API, ler faturas (com preços), linhas e ficheiros de faturas, receções e não conformidades HACCP, utentes, temperaturas, limpezas e equipamentos. Pode também registar temperaturas e inserir movimentos de saída diretamente (§10, A1).

### 4.4 Cozinha — um dia na vida

1. **Início do turno:** entra e cai em `/cozinha` (se só tiver este papel).
2. **Temperaturas:** vai a «Temperaturas» e regista a leitura de cada frigorífico, câmara e arca. Uma leitura fora dos limites cria automaticamente uma não conformidade e mostra o aviso «avise o responsável».
3. **Confeção:** em «Saída da cozinha» junta ao carrinho os ingredientes do dia (por exemplo, arroz 2 kg e azeite 1 garrafa) e confirma tudo de uma vez.
4. **Registo de limpeza:** marca as tarefas da cozinha.
5. **Não vê:** saídas de higiene e de limpeza (`can_access_warehouse` só lhe dá o armazém `alimentar`). Também não vê a Gestão.

### 4.5 Responsável — um dia na vida

1. **Entrada:** cai em `/inicio`, com todos os cartões, incluindo «Gestão».
2. **Painel** (`/gestao`): vê os produtos abaixo do mínimo, com sugestão de compra, e os últimos movimentos.
3. **Receção de mercadoria:**
   - Com fatura: em «Faturas» lê o QR com a câmara ou carrega o PDF; o Claude lê as linhas. Confere o fornecedor (cria-o se for novo), associa os produtos às linhas (ou cria produtos), marca as linhas a «Confirmar», preenche a temperatura de transporte e a embalagem, introduz o seu PIN (ou o de outro responsável) e confirma. O stock entra e ficam registadas as receções HACCP e, se for o caso, as não conformidades.
   - Sem fatura: em «Entrada de stock» faz a mesma verificação HACCP para um só produto.
4. **HACCP:** em «Receção HACCP» trata as não conformidades abertas (escreve a ação corretiva e carrega em «Resolver»). Em «Temperaturas» confirma que nenhum equipamento ficou sem leitura hoje e ajusta limites ou equipamentos. Em «Limpezas» revê os registos e as tarefas.
5. **Correções:** anula uma fatura errada (com código WhatsApp); as entradas são estornadas.
6. **Fim do mês:** em «Inventário» inicia a contagem de um armazém, regista as quantidades e fecha (com código WhatsApp); as diferenças viram ajustes.
7. **Análise:** em «Relatórios» consulta o consumo por utente ou produto, os preços, as validades e o stock mínimo. Em «Compras» vê o histórico e abre os PDFs das faturas. Em «Movimentos» filtra e exporta.
8. **Administração:** cria funcionários, muda papéis, desativa pessoas e redefine PINs (sempre com código WhatsApp). Mantém produtos (unidades, fatores, código de barras, fotografia), fornecedores, utentes (incluindo a importação em Excel), categorias e zonas. Ajusta os limites HACCP (com código).
9. **Também pode** fazer tudo o que fazem o auxiliar e a cozinha, porque tem acesso a todos os armazéns.

### 4.6 Administrador (registo seed)

- É um responsável. Na instalação tem o PIN `1234`. O README manda correr `bun run admin:pin` logo a seguir para gerar um PIN aleatório e registar o telemóvel. Só depois disso pode usar ações com step-up.

---

## 5. Matriz de permissões

Legenda: ✅ permitido · ❌ negado · ⚠️ condicional ou divergente (ver nota). As colunas «PIN por mudar» e «Visitante» são ❌ em tudo exceto onde se indica.

Na coluna **Onde** usa-se: **F** = só frontend (guarda de rota ou ecrã); **B** = backend (RLS, função SQL ou server function); **F+B** = ambos. 🔴 assinala uma restrição que **só existe no frontend** (risco de segurança) ou uma divergência em que o backend permite mais do que o ecrã.

| # | Funcionalidade / ação | Auxiliar | Cozinha | Responsável | Onde | Notas |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Login por PIN | ✅ | ✅ | ✅ | B | Visitante ✅. `loginWithPin`; inativos recusados |
| 2 | Alterar o próprio PIN | ✅ | ✅ | ✅ | B | Também com PIN por mudar. Não pede o PIN atual |
| 3 | Saída para utente (higiene) | ✅ | ❌ | ✅ | F+B | Rota `saida.tsx`; RLS `can_access_warehouse` + `register_exits` |
| 4 | Saída da cozinha (alimentar) | ❌ | ✅ | ✅ | F+B | Idem |
| 5 | Saída de limpeza | ✅ | ❌ | ✅ | F+B | Idem |
| 6 | Saída acima do stock | ❌ | ❌ | ❌ | F+B 🔴 | `register_exits` recusa; ⚠️ um INSERT direto em `stock_movements` contorna a regra (A1) |
| 7 | Registar temperaturas | ⚠️ | ✅ | ✅ | F 🔴 | Rota só cozinha/resp.; `record_temperature` aceita qualquer funcionário |
| 8 | Registar limpeza | ✅ | ✅ | ✅ | F+B | O backend não restringe o papel |
| 9 | Ver stock dos produtos | ⚠️ | ⚠️ | ✅ | B | Só dos armazéns acessíveis (`get_product_stock`) |
| 10 | Ver o histórico de movimentos | ⚠️ | ⚠️ | ✅ | F+B | RLS: os próprios movimentos (aux/cozinha). Ecrã só na Gestão |
| 11 | Entrada manual de stock | ❌ | ❌ | ✅ | F+B | `register_entry`; ⚠️ um INSERT direto de `entrada` é possível para o responsável, sem HACCP (A1) |
| 12 | Assinar a receção HACCP (PIN) | ❌ | ❌ | ✅ | B | `haccp_sign` exige assinante responsável |
| 13 | Ver faturas, linhas e ficheiros | ⚠️ | ⚠️ | ✅ | F 🔴 | O ecrã está na Gestão, mas a RLS deixa ler a qualquer funcionário (M02:32-36, M03:8-12, MRO) |
| 14 | Criar fatura / carregar ficheiro | ❌ | ❌ | ✅ | F+B | Storage INSERT + `create_invoice_draft` |
| 15 | Leitura pelo Claude (`extractInvoice`) | ⚠️ | ⚠️ | ✅ | F 🔴 | Sem verificação de papel antes de chamar a API (custo); a gravação final é recusada (A5) |
| 16 | Editar linhas / acrescentar linha | ❌ | ❌ | ✅ | F+B | RLS `invoice_items` (responsável). ⚠️ Também em faturas confirmadas (A3) |
| 17 | Confirmar fatura | ❌ | ❌ | ✅ | F+B | `confirm_invoice`; ⚠️ as regras do QR e o mínimo de uma linha só existem no frontend |
| 18 | Anular fatura confirmada | ❌ | ❌ | ⚠️ | F+B | Exige step-up `cancel_invoice` |
| 19 | Descartar rascunho | ❌ | ❌ | ✅ | F+B | Sem step-up |
| 20 | Ver receções e NC HACCP | ⚠️ | ⚠️ | ✅ | F 🔴 | A RLS deixa ler a qualquer funcionário |
| 21 | Criar não conformidade | ⚠️ | ⚠️ | ✅ | B | Automática; ⚠️ a RLS `haccp_nc_insert` permite a qualquer funcionário inserir diretamente |
| 22 | Resolver não conformidade | ❌ | ❌ | ✅ | B | RLS `haccp_nc_update` + trigger |
| 23 | Gerir equipamentos e tarefas de limpeza | ❌ | ❌ | ✅ | F+B | RLS de administração; validação mínimo < máximo só no frontend |
| 24 | Alterar limites HACCP | ❌ | ❌ | ⚠️ | F+B | `update_haccp_settings` + step-up |
| 25 | Iniciar / registar contagem de inventário | ❌ | ❌ | ✅ | F+B | Só RLS (a server function não verifica o papel) |
| 26 | Fechar inventário | ❌ | ❌ | ⚠️ | F+B | Step-up `close_inventory` |
| 27 | Produtos — escrever | ❌ | ❌ | ✅ | F+B | RLS `products_admin`; validações de valores só no frontend |
| 28 | Fotografias — carregar e remover | ❌ | ❌ | ✅ | B | RLS do Storage |
| 29 | Fotografias — ver | ✅ | ✅ | ✅ | B | Qualquer funcionário |
| 30 | Categorias / zonas — escrever | ❌ | ❌ | ✅ | F+B | RLS |
| 31 | Fornecedores — ler e escrever | ❌ | ❌ | ✅ | F+B | `suppliers_admin` (FOR ALL); validação do NIF só no frontend |
| 32 | Utentes — ler | ⚠️ | ⚠️ | ✅ | B | Qualquer funcionário lê todos os utentes (dados pessoais) |
| 33 | Utentes — escrever / importar | ❌ | ❌ | ✅ | F+B | RLS `residents_admin` |
| 34 | Funcionários — criar, editar, papéis, reset | ❌ | ❌ | ⚠️ | F+B | `assertResponsavel` + step-up `staff_admin` |
| 35 | Ver funcionários (incl. `pin_hash`) | ⚠️ | ⚠️ | ⚠️ | B 🔴 | RLS: o próprio ou o responsável; **sem restrição de colunas** — o `pin_hash` pode ser lido (A2) |
| 36 | Relatórios / compras / movimentos (ecrã) | ❌ | ❌ | ✅ | F+B | `getPurchaseHistory` verifica o papel; os relatórios assentam na RLS dos movimentos |
| 37 | URL assinado do PDF da fatura | ❌ | ❌ | ✅ | B | `getInvoiceDownloadUrl` (⚠️ mas ver #13: o download direto do Storage é possível) |
| 38 | Ler `access_logs` | ❌ | ❌ | ✅ | B | Só por API; não há ecrã |
| 39 | Ler `app_settings` | ✅ | ✅ | ✅ | B | Qualquer funcionário |

**Restrições que só existem no frontend** (resumo):

- (#7) Temperaturas restritas à cozinha.
- (#13, #20, #32) Visibilidade de faturas, HACCP e utentes, que a RLS deixa a qualquer funcionário.
- (#15) A leitura pelo Claude, sem verificação de papel.
- (#17) As validações do QR e o mínimo de uma linha confirmada.
- (#23, #27, #31) As validações de valores: mínimo < máximo, stock mínimo ≥ 0, IVA, formato do NIF.
- (#6, #11) As regras de saída e entrada, contornáveis pelo INSERT direto permitido pela RLS antiga.

---

## 6. Regras de negócio

> **Testes:** o repositório **não tem testes automáticos**. Por isso nenhuma das regras abaixo tem teste. A coluna «Testes» indica sempre ❌; não se repete regra a regra.

### 6.1 Stock e unidades

| ID | Regra | Implementação |
| --- | --- | --- |
| RN01 | O stock de um produto é a **soma de todas as quantidades** dos seus movimentos (`entrada` > 0, `saida` < 0, `ajuste` ±), sempre em **unidades de stock**. Não há tabela de saldo. | `get_product_stock` (MA:13-23), `stock_of` (MB:61-70), vista `product_stock` (MA:26-28) |
| RN02 | Cada produto tem três unidades (compra, stock, consumo) e dois fatores > 0: `1 compra = purchase_to_stock stock`; `1 stock = stock_to_consumption consumo`. | M00:35-39 (CHECK > 0) |
| RN03 | As saídas são registadas na unidade de **consumo** e convertidas: `qty_stock = qty / stock_to_consumption`. | `register_exits` (MSX:46) |
| RN04 | As entradas manuais podem ser em unidade de compra (`× purchase_to_stock`) ou de stock (×1). | `register_entry` (MD:273-274) |
| RN05 | Nas linhas de fatura, o fator de compra só se aplica se a unidade da linha for igual à unidade de compra do produto, sem distinguir maiúsculas nem acentos (`normalize_unit`). Caso contrário, a quantidade é tratada como unidade de stock. | `confirm_invoice` (MF:349-350), `normalize_unit` (MB:72-76) |
| RN06 | O preço guardado no movimento e em `products.last_price` é sempre o preço por **unidade de stock**: `preço / fator`. Sem preço unitário, usa-se `total_price / quantidade`. | MD:282,287; MF:351-353 |
| RN07 | **Não se dá saída de mais do que existe** (tolerância de 0,0001). | `register_exits` (MSX:49-55); no ecrã, `exceedsStock` (`exit-ui.tsx:47`) |
| RN08 | As saídas do mesmo produto são serializadas com um trinco consultivo (`pg_advisory_xact_lock(hashtext(product_id))`), para que duas pessoas não gastem o mesmo stock. | MSX:45 |
| RN09 | Saídas do armazém **higiene** exigem utente. | MSX:40-42 |
| RN10 | Não se dá saída de produtos inativos. | MSX:39 |
| RN11 | Uma saída tem de 1 a 50 linhas, quantidade > 0 e ≤ 100 000 e nota ≤ 300 caracteres. | `exitSchema` (`stock.functions.ts:6-21`) |
| RN12 | Os movimentos de stock são **imutáveis**: não se apagam nem se alteram, exceto o campo `accounting_export_id`. As correções fazem-se com movimentos de estorno ou de ajuste. | trigger `forbid_movement_change` (MA:40-53) |
| RN13 | Um movimento só pode ser estornado uma vez (índice único `reverses_movement_id`). | MA:35-38 |
| RN14 | Um produto está «abaixo do mínimo» se `stock <= min_stock` (painel) ou se `min_stock > 0 && stock < min_stock` (relatório). ⚠️ As duas regras são diferentes. | `gestao/index.tsx:20`, `relatorios.tsx` (`MinStock`) |
| RN15 | A sugestão de compra no painel é `ceil((2 × mínimo − stock) / purchase_to_stock)` unidades de compra. | `gestao/index.tsx:55-56` |

### 6.2 Faturas

| ID | Regra | Implementação |
| --- | --- | --- |
| RN16 | Estados da fatura: `rascunho`, `confirmada`, `anulada` (CHECK). O estado só muda pelas funções `confirm_invoice` e `cancel_invoice`. | M02:13; trigger `invoice_status_guard` (MF:91-102) |
| RN17 | Só se confirma uma fatura em `rascunho`. | MF:235-236 |
| RN18 | Só se extraem dados de uma fatura em `rascunho`. A extração substitui todas as linhas. | MFB:32,49 |
| RN19 | Se existe QR da AT, o NIF, o n.º, a data e o total do QR **prevalecem** sobre o que foi escrito ou lido pela IA. | MFB:39-44, MF:252-254 |
| RN20 | Notas de crédito e de débito (`NC`, `ND`) e documentos anulados pelo emitente (`E = A`) não dão entrada de stock. | MF:243-249 (backend); `validateAtQr` (frontend) |
| RN21 | O fornecedor da fatura tem de ter o NIF do QR. Se não tiver NIF, recebe o do QR. | MF:275-285 |
| RN22 | Uma fatura não pode ser confirmada se outra **confirmada** tiver o mesmo n.º normalizado e o mesmo fornecedor ou NIF. Há um trinco por n.º contra confirmações simultâneas. | MF:288-296, `find_duplicate_invoice` (MC:101-124) |
| RN23 | O mesmo ficheiro (SHA-256) numa fatura não anulada abre a fatura existente. O mesmo QR abre o rascunho existente e junta-lhe o ficheiro, se ainda não tiver um. | `createInvoice` (`invoice.functions.ts:70-80`), `create_invoice_draft` (MC2:34-53) |
| RN24 | Um fornecedor novo é criado só na confirmação: reutiliza um existente com o mesmo NIF; sem NIF, procura pelo mesmo nome normalizado. Um NIF indicado tem de ser válido. | MF:258-272, `match_supplier` (MC:129-139), `nif_is_valid` (MC:31-47) |
| RN25 | NIF válido = 9 dígitos com dígito de controlo módulo 11 (pesos 9…2; resto ≥ 10 → 0) **ou** prefixo de país com 2 letras + 2–13 alfanuméricos. Na normalização retiram-se separadores e o prefixo «PT». | MC:22-47; `src/lib/nif.ts` |
| RN26 | Cada linha confirmada tem de ter produto, quantidade > 0, lote se o produto o exige e validade se a exige. Tudo é validado **antes** de escrever. | MF:299-319 |
| RN27 | Correspondência automática linha → produto, por esta ordem: código de barras → memória do fornecedor (`supplier_product_aliases`) → nome do produto (≥ 4 caracteres) contido na descrição (ganha o mais longo). | MFB:58-81 |
| RN28 | Ao confirmar, a correspondência descrição → produto fica memorizada por fornecedor (`times_used + 1`). | MF:368-376 |
| RN29 | Anular uma fatura confirmada exige código WhatsApp e cria um `ajuste` de estorno por cada entrada ainda não estornada. Um rascunho é anulado sem código. | MF:121-160 |
| RN30 | Uma fatura marcada como enviada para a contabilidade (`accounting_export_id`) não pode ser anulada nem ver alterados o estado, o total, o fornecedor, o n.º ou a data. ⚠️ A aplicação nunca preenche esse campo. | `protect_exported_invoice` (M06:27-43), MF:135-137 |
| RN31 | Ficheiro de fatura: PDF (com assinatura `%PDF`), PNG, JPEG ou WebP; máximo 10 MB. | `invoice.functions.ts:8-11,64-69` |
| RN32 | Validações do QR (só no frontend): erros por NIF do emitente inválido e por falta de n.º, data ou total; avisos quando bases + IVA ≠ total (± 0,05 €), quando a taxa de IVA não corresponde (PT 6/13/23; Açores 4/9/16; Madeira 4-5/12/22) e quando a soma das linhas ≠ base. | `src/lib/at-qr.ts:139-196` |

**Diagrama de estados — Fatura (`invoices.status`)**

```mermaid
stateDiagram-v2
  [*] --> rascunho: createInvoice / create_invoice_draft
  rascunho --> rascunho: extractInvoice (substitui linhas)<br/>mesmo QR/ficheiro reabre
  rascunho --> confirmada: confirm_invoice<br/>(entradas + receções HACCP)
  rascunho --> anulada: cancel_invoice (sem código)
  confirmada --> anulada: cancel_invoice + código WhatsApp<br/>(estornos) — se não exportada
  anulada --> [*]
  confirmada --> [*]
```

**Diagrama de estados — Linha de fatura (`invoice_items.status`)**

```mermaid
stateDiagram-v2
  [*] --> pendente: extração / linha manual
  pendente --> confirmado: escolha no ecrã (gravado na confirmação)
  pendente --> ignorado: escolha no ecrã
  confirmado --> pendente: (antes de confirmar a fatura)
  ignorado --> pendente: (antes de confirmar a fatura)
  note right of pendente: ⚠️ Após a fatura confirmada,<br/>linhas «pendente» ficam assim.<br/>Não há guarda que impeça<br/>alterações diretas pela API.
```

### 6.3 HACCP

| ID | Regra | Implementação |
| --- | --- | --- |
| RN33 | Todas as entradas (manuais e por fatura com linhas confirmadas) exigem uma receção HACCP. | MD:260; MF:237-239 |
| RN34 | A receção é assinada pelo PIN de um **responsável** ativo, trocado por uma assinatura de uso único válida durante 10 minutos, consumida pela transação (pode servir várias linhas da mesma transação). | `haccp_sign` / `haccp_consume_signature` (MD:89-146) |
| RN35 | São permitidas 5 falhas de PIN de assinatura por sessão em 15 minutos. | MD:100-104 |
| RN36 | Não conformidades automáticas na receção: refrigerado sem temperatura (salvo «sem informação»); temperatura > limite (5 °C por omissão); embalagem danificada; validade expirada; validade a menos de N dias (30 por omissão). | `haccp_findings` (MD:31-66); `evaluateHaccp` (`haccp.ts:47-78`, pré-visualização) |
| RN37 | Produto refrigerado exige temperatura de transporte ou a declaração «sem informação», que fica acrescentada à nota. | MD:268-271, 174-176 |
| RN38 | A receção é conforme se não houver nenhuma não conformidade. | MD:184 |
| RN39 | As receções HACCP são **imutáveis**: não podem ser alteradas nem apagadas. | trigger `haccp_reception_guard` (MD:231-238) |
| RN40 | Uma não conformidade não se apaga. Só se resolve uma vez, com ação corretiva, em nome de quem tem a sessão aberta. | `haccp_nc_guard` (MD:204-228) |
| RN41 | Uma temperatura de equipamento fora de `[min_temp, max_temp]` cria uma não conformidade do tipo `temperatura`. | `record_temperature` (MB:444-455) |
| RN42 | Limites configuráveis: temperatura máxima entre -5 e 15 °C; validade curta entre 0 e 365 dias. Há uma única linha de definições. Alteração com código WhatsApp. | `app_settings` (MD:12-19), `update_haccp_settings` (MF:392-404) |
| RN43 | Leitura de temperatura aceite entre -60 e 150 °C; temperatura de transporte entre -50 e 80 °C. | `tempSchema` (`haccp.functions.ts:27-32`), `haccpSchema` (`haccp.ts:13`) |
| RN44 | ⚠️ O limite de temperatura de receção é **único** para todos os refrigerados, sem distinguir congelados (-18 °C). Só existe limite superior. | `haccp_findings` |

**Diagrama de estados — Não conformidade**

```mermaid
stateDiagram-v2
  [*] --> aberta: receção (haccp_create_reception)<br/>ou temperatura fora dos limites<br/>ou INSERT direto (RLS)
  aberta --> resolvida: resolveNonConformity<br/>(ação corretiva + resolved_by = sessão)
  resolvida --> [*]
  note right of resolvida: imutável (trigger haccp_nc_guard)
```

**Diagrama de estados — Assinatura HACCP (`haccp_signatures`)**

```mermaid
stateDiagram-v2
  [*] --> emitida: haccp_sign (PIN de responsável)
  emitida --> usada: haccp_consume_signature<br/>(≤ 10 min, mesma sessão)
  emitida --> expirada: > 10 min sem uso
  usada --> usada: reutilização na mesma transação
  usada --> [*]
  expirada --> [*]
```

### 6.4 Inventário

| ID | Regra | Implementação |
| --- | --- | --- |
| RN45 | Uma contagem congela o stock teórico dos produtos **ativos** do armazém no momento em que começa. | `startInventoryCount` (`inventory.functions.ts:29-50`) |
| RN46 | Cada armazém só tem uma contagem aberta. ⚠️ A regra existe só no TypeScript e não é atómica. | idem, linhas 21–27 |
| RN47 | `difference = contado − teórico`, calculada no servidor. Contado entre 0 e 1 000 000 ou vazio. | `saveCountLine` (linhas 57–79) |
| RN48 | O fecho (com código WhatsApp) cria um `ajuste` por linha contada com diferença ≠ 0 e marca `closed_at`. Uma contagem fechada não pode ser fechada outra vez. | `close_inventory` (MF:165-197), `inventory_close_guard` (MF:104-115) |
| RN49 | Uma linha de contagem é única por produto (`UNIQUE (count_id, product_id)`). | M07:25 |

**Diagrama de estados — Contagem de inventário**

```mermaid
stateDiagram-v2
  [*] --> em_curso: startInventoryCount<br/>(reutiliza se já houver aberta)
  em_curso --> em_curso: saveCountLine
  em_curso --> fechada: close_inventory + código WhatsApp<br/>(ajustes de stock)
  fechada --> [*]
  note right of fechada: ⚠️ RLS ainda permite<br/>apagar a contagem ou editar linhas
```

### 6.5 Autenticação, funcionários e step-up

| ID | Regra | Implementação |
| --- | --- | --- |
| RN50 | Um PIN novo tem exatamente 6 dígitos. No login aceitam-se 4 a 6 dígitos (PINs antigos). | `pinSchema` / `loginPinSchema` (`auth.functions.ts:11-20`) |
| RN51 | Um PIN não pode coincidir com o de outro funcionário (verificado ao criar, redefinir e mudar). ⚠️ Não há restrição na base de dados. | `pin_in_use` (M00:210-219) |
| RN52 | No primeiro acesso, e depois de um reset, o PIN tem de ser mudado. Até lá o funcionário não tem papéis efetivos. | MA:107-126 |
| RN53 | Limites de login: 8 falhas por aparelho, 20 por IP e 60 globais, em 15 minutos. Histórico de tentativas apagado ao fim de 7 dias. | `auth.functions.ts:22-28, 160-165` |
| RN54 | Colisões de PIN ao mudar: no máximo 3 por hora por funcionário. | `auth.functions.ts:30, 213-223` |
| RN55 | Sessão terminada ao fim de 5 minutos de inatividade (só no browser). | `auth-client.ts:35` |
| RN56 | Tem de existir sempre pelo menos um responsável ativo. | `updateStaff` (`staff.functions.ts:93-113`) |
| RN57 | O nome do funcionário tem 2 a 80 caracteres; pelo menos um papel; telemóvel em formato E.164 (CHECK na base de dados). | `staff.functions.ts:39-47`, MF:10-11 |
| RN58 | Código de confirmação: 6 dígitos, válido 180 segundos, 5 tentativas, 10 pedidos por 10 minutos; depois de verificado, tem de ser usado em 5 minutos, uma só vez, na ação para que foi pedido e pela mesma pessoa. | MF:29-82, `stepup.functions.ts:12` |
| RN59 | Ações que exigem código: anular fatura confirmada, fechar inventário, gerir funcionários e alterar limites HACCP. | MF:16 |

**Diagrama de estados — Código de confirmação (`step_up_challenges`)**

```mermaid
stateDiagram-v2
  [*] --> pendente: step_up_create (WhatsApp)
  pendente --> pendente: código errado (attempts+1 < 5)
  pendente --> bloqueado: 5.ª tentativa errada
  pendente --> expirado: > 180 s
  pendente --> verificado: step_up_verify = ok
  verificado --> usado: step_up_consume (≤ 5 min, mesma ação/pessoa)
  verificado --> caducado: > 5 min sem uso
  usado --> [*]
  bloqueado --> [*]
  expirado --> [*]
  caducado --> [*]
```

**Diagrama de estados — Funcionário**

```mermaid
stateDiagram-v2
  [*] --> pin_por_mudar: createStaff / seed
  pin_por_mudar --> ativo: changeMyPin
  ativo --> pin_por_mudar: resetStaffPin / admin:pin
  ativo --> inativo: updateStaff(active=false)
  inativo --> ativo: updateStaff(active=true)
  pin_por_mudar --> inativo: updateStaff(active=false)
```

### 6.6 Operações offline, concorrência e falhas

| ID | Regra | Implementação |
| --- | --- | --- |
| RN60 | Cada operação feita no aparelho tem um id próprio. Um reenvio devolve o resultado da primeira execução (`duplicate: true`), sem a repetir. Só se aplica a saídas, temperaturas e limpezas. | `client_op_begin` / `client_op_finish` (MB:27-49); `offline.ts` |
| RN61 | Uma operação offline só é enviada na sessão de quem a fez. | `offline.ts:95-97` |
| RN62 | Uma operação recusada pelo servidor (erro que não seja de rede) é descartada e mostrada a quem a fez. | `offline.ts:127-139` |
| RN63 | Confirmar e anular uma fatura, fechar um inventário e registar entradas e saídas são **transações únicas**: se algo falha, nada fica gravado. | funções PL/pgSQL (`SECURITY INVOKER`) |
| RN64 | ⚠️ As entradas manuais e a criação de faturas não têm idempotência; um duplo envio cria duplicados (no caso das faturas, o hash e o QR mitigam). | — |
| RN65 | ⚠️ Iniciar uma contagem, criar ou editar funcionários e carregar fotografias são operações não atómicas, feitas em vários pedidos. | `inventory.functions.ts`, `staff.functions.ts`, `product-photos.functions.ts` |

### 6.7 Unicidade, obrigatoriedade e formatos

| ID | Regra | Implementação |
| --- | --- | --- |
| RN66 | O código de barras é único por produto, depois de normalizado (sem espaços nem zeros à esquerda: UPC-A = EAN-13). | `normalize_barcode` + índice único (ME:6-15); `normalizeBarcode` (`barcode-scan.ts:70`) |
| RN67 | Um código lido por leitor = 8 a 14 dígitos. Num leitor USB sem Enter, escrever o código completo escolhe logo o produto. | `looksLikeBarcode` (`barcode-scan.ts:81`), `ProductGrid` |
| RN68 | O código do armazém é único (`alimentar`, `higiene`, `limpeza`) e determina os acessos. | M00:9, M00:180-190 |
| RN69 | A memória de correspondências é única por (fornecedor ou «nenhum», descrição normalizada). | MC:89-90 |
| RN70 | Fotografia de produto: PNG, JPEG ou WebP, até 5 MB. | `product-photos.functions.ts:5,15-17` |
| RN71 | Importação de utentes: 1 a 500 linhas; nome 1–120, quarto ≤ 30, ala ≤ 60. | `importSchema` (`stock.functions.ts:83-94`) |
| RN72 | Telemóvel português sem indicativo (9 dígitos começados por 9) recebe `+351`. | `normalizePhone` (`phone.ts:5-11`) |
| RN73 | Unidades escolhidas de uma lista fechada; abreviaturas das faturas mapeadas pela primeira palavra (ex.: «cx» → caixa). | `units.ts` |
| RN74 | NIF de fornecedor no formulário: exatamente 9 dígitos (⚠️ diferente de RN25). | `fornecedores.tsx:39` |

---

## 7. Modelo de dados

Esquema `public` do PostgreSQL (Supabase). As chaves primárias são `uuid DEFAULT gen_random_uuid()`, salvo indicação em contrário. Todas as tabelas têm RLS ativa.

⚠️ `src/integrations/supabase/types.ts` **não inclui** as tabelas `haccp_signatures` e `step_up_challenges` (MD, MF), mas inclui as funções que as usam. Isto indica que o ficheiro foi atualizado à mão e não gerado, ao contrário do que pede o `AGENTS.md`.

### 7.1 Enums

| Enum | Valores | Origem |
| --- | --- | --- |
| `app_role` | `auxiliar`, `cozinha`, `responsavel` | M00:3 |
| `movement_type` | `entrada`, `saida`, `ajuste` | M00:4 |

### 7.2 Tabelas

**Legenda:** «Obr.» = NOT NULL; «Omissão» = DEFAULT.

#### `warehouses` — armazéns (M00:7-13)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | gen_random_uuid() | PK |
| code | text | ✅ | — | UNIQUE; `alimentar` / `higiene` / `limpeza` (seed) |
| name | text | ✅ | — | |
| color | text | ✅ | `'olive'` | |
| sort_order | int | ✅ | 0 | |

Só tem `GRANT SELECT` para utilizadores autenticados: não há gestão de armazéns na aplicação.

#### `categories` — categorias (M00:19-24)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | PK |
| warehouse_id | uuid | ✅ | | FK → warehouses, ON DELETE CASCADE |
| name | text | ✅ | | sem unicidade |
| created_at | timestamptz | ✅ | now() | |

#### `products` — produtos (M00:30-48; M06:21; M07:34-35; ME)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | PK |
| warehouse_id | uuid | ✅ | | FK → warehouses |
| category_id | uuid | | | FK → categories, ON DELETE SET NULL |
| name | text | ✅ | | |
| purchase_unit | text | ✅ | `'caixa'` | |
| stock_unit | text | ✅ | `'unidade'` | |
| consumption_unit | text | ✅ | `'unidade'` | |
| purchase_to_stock | numeric(12,4) | ✅ | 1 | CHECK > 0 |
| stock_to_consumption | numeric(12,4) | ✅ | 1 | CHECK > 0 |
| min_stock | numeric(12,3) | ✅ | 0 | ⚠️ sem CHECK ≥ 0 |
| requires_lot | boolean | ✅ | false | |
| requires_expiry | boolean | ✅ | false | |
| refrigerated | boolean | ✅ | false | |
| last_price | numeric(12,4) | | | preço por unidade de stock |
| vat_rate | numeric | ✅ | 23 | ⚠️ não é usada em nenhum cálculo |
| barcode | text | | | índice único sobre `normalize_barcode(barcode)` |
| photo_path | text | | | caminho no bucket `product-photos` |
| active | boolean | ✅ | true | |
| created_at / updated_at | timestamptz | ✅ | now() | trigger `update_products_updated_at` |

#### `suppliers` — fornecedores (M00:54-63)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | PK |
| name | text | ✅ | | |
| nif | text | | | índice (não único) sobre `normalize_nif(nif)` (MC:63) |
| phone, email, notes | text | | | sem validação na base de dados |
| active | boolean | ✅ | true | |
| created_at | timestamptz | ✅ | now() | |

#### `residents` — utentes (M00:69-76)

| Campo | Tipo | Obr. | Omissão |
| --- | --- | --- | --- |
| id | uuid | ✅ | |
| name | text | ✅ | |
| room | text | | |
| wing | text | | |
| active | boolean | ✅ | true |
| created_at | timestamptz | ✅ | now() |

#### `zones` — zonas (M00:82-87)

`id`, `name` (obr.), `active` (true), `created_at`.

#### `staff` — funcionários (M00:93-101; MF:10-11)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | PK |
| auth_user_id | uuid | | | UNIQUE; liga a `auth.users` (sem FK declarada) |
| name | text | ✅ | | |
| pin_hash | text | ✅ | | bcrypt (`crypt`/`gen_salt('bf')`) |
| phone | text | | | CHECK E.164 `^\+[1-9][0-9]{7,14}$` |
| active | boolean | ✅ | true | |
| must_change_pin | boolean | ✅ | true | |
| created_at | timestamptz | ✅ | now() | |

#### `user_roles` — papéis (M00:107-112)

`id`, `staff_id` (FK → staff, ON DELETE CASCADE), `role app_role`. Restrição `UNIQUE (staff_id, role)`.

#### `stock_movements` — movimentos (M00:118-134; M02:2; M04:1-3; M06:20; MA:35-36; MB:51-53)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | PK |
| product_id | uuid | ✅ | | FK → products |
| warehouse_id | uuid | ✅ | | FK → warehouses (cópia do armazém do produto no momento) |
| type | movement_type | ✅ | | |
| quantity | numeric(14,4) | ✅ | | em unidades de stock, com sinal ⚠️ sem CHECK de sinal por tipo |
| input_quantity | numeric(14,4) | ✅ | | quantidade escrita pelo utilizador |
| input_unit | text | ✅ | | unidade escrita |
| staff_id | uuid | ✅ | | FK → staff |
| resident_id | uuid | | | FK → residents |
| zone_id | uuid | | | FK → zones |
| supplier_id | uuid | | | FK → suppliers |
| invoice_id | uuid | | | FK → invoices, ON DELETE SET NULL |
| batch_id | uuid | | | agrupa uma saída com várias linhas ou o id da contagem de inventário (sem FK) |
| unit_price | numeric(12,4) | | | por unidade de stock; ⚠️ nunca preenchido nas saídas |
| lot | text | | | |
| expiry_date | date | | | |
| note | text | | | |
| reverses_movement_id | uuid | | | FK → stock_movements; índice único parcial |
| client_op_id | uuid | | | operação do aparelho (sem FK) |
| over_stock | boolean | ✅ | false | ⚠️ obsoleto desde a MSX |
| accounting_export_id | uuid | | | FK → accounting_exports ⚠️ nunca preenchido |
| created_at | timestamptz | ✅ | now() | |

Índices: `product_id`, `created_at DESC`, `resident_id`, `invoice_id`, `accounting_export_id`, `over_stock` parcial e `reverses_movement_id` único. Triggers: `forbid_movement_change`, `protect_exported_movement_del` e `protect_exported_movement_upd`.

#### `invoices` — faturas (M02:5-18; M06:19; MC:68; MC2:8-12)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | PK |
| supplier_id | uuid | | | FK → suppliers, ON DELETE SET NULL |
| invoice_number | text | | | índice sobre `normalize_invoice_number` |
| invoice_date | date | | | |
| total_amount | numeric | | | total com IVA |
| file_path | text | | | caminho no bucket `invoices` |
| file_name | text | ✅ | | |
| file_sha256 | text | | | índice parcial |
| status | text | ✅ | `'rascunho'` | CHECK `rascunho`/`confirmada`/`anulada` |
| extracted_json | jsonb | | | resposta do Claude |
| qr_raw | text | | | texto do QR |
| qr_data | jsonb | | | QR interpretado (`AtQrData`) |
| atcud | text | | | |
| document_type | text | | | FT, FS, FR, NC, ND, GR, … |
| created_by_staff_id | uuid | ✅ | | FK → staff, ON DELETE RESTRICT |
| accounting_export_id | uuid | | | FK → accounting_exports ⚠️ nunca preenchido |
| created_at / updated_at | timestamptz | ✅ | now() | |

Triggers: `update_invoices_updated_at`, `protect_exported_invoice` e `invoice_status_guard`.

#### `invoice_items` — linhas de fatura (M02:39-52; MC:73-74; MFB:7-11)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | PK |
| invoice_id | uuid | ✅ | | FK → invoices, ON DELETE CASCADE |
| product_id | uuid | | | FK → products, ON DELETE SET NULL |
| description | text | ✅ | | |
| quantity | numeric | ✅ | 1 | |
| unit | text | ✅ | `'unidade'` | |
| unit_price, total_price | numeric | | | sem IVA |
| lot | text | | | |
| expiry_date | date | | | |
| barcode | text | | | |
| match_source | text | | | CHECK `codigo_barras`/`memoria`/`nome` |
| status | text | ✅ | `'pendente'` | CHECK `pendente`/`ignorado`/`confirmado` |
| created_at | timestamptz | ✅ | now() | usado para a ordem (`clock_timestamp()`) |

#### `supplier_product_aliases` — memória de correspondências (MC:79-96)

`id`, `supplier_id` (FK, CASCADE, pode ser nulo), `description_norm` (obr., CHECK ≠ ''), `product_id` (obr., FK, CASCADE), `unit`, `times_used` (1), `last_used_at` (now()), `created_at`. Índice único `(COALESCE(supplier_id, 0…0), description_norm)`.

#### `haccp_receptions` — receções HACCP (M04:5-22; MD:84-86)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | |
| movement_id | uuid | | | FK → stock_movements, ON DELETE RESTRICT (MA:56-59) |
| invoice_id | uuid | | | FK → invoices, SET NULL |
| product_id | uuid | ✅ | | FK → products |
| supplier_id | uuid | | | FK → suppliers |
| staff_id | uuid | ✅ | | quem tinha a sessão aberta |
| lot, expiry_date | text, date | | | |
| transport_temperature | numeric | | | |
| packaging_status | text | ✅ | `'boa'` | CHECK `boa`/`danificada` |
| conform | boolean | ✅ | true | |
| corrective_action, note | text | | | |
| signed_by_name | text | ✅ | | |
| signed_by_staff_id | uuid | | | FK → staff |
| signature_id | uuid | | | FK → haccp_signatures |
| signed_at, created_at | timestamptz | ✅ | now() | |

Trigger `haccp_reception_guard`: sem UPDATE nem DELETE.

#### `haccp_non_conformities` — não conformidades (M04:36-49; M05:87)

| Campo | Tipo | Obr. | Omissão | Notas |
| --- | --- | --- | --- | --- |
| id | uuid | ✅ | | |
| reception_id | uuid | | | FK → haccp_receptions, CASCADE |
| equipment_id | uuid | | | FK → equipment, SET NULL |
| product_id | uuid | | | FK → products |
| source | text | ✅ | `'rececao'` | `rececao` / `temperatura` (sem CHECK) |
| type | text | ✅ | | CHECK `temperatura`/`embalagem`/`validade`/`outro` |
| description | text | ✅ | | |
| corrective_action | text | | | |
| staff_id | uuid | ✅ | | |
| resolved_at | timestamptz | | | |
| resolved_by_staff_id | uuid | | | FK → staff |
| created_at / updated_at | timestamptz | ✅ | now() | |

Trigger `haccp_nc_guard`.

#### `haccp_signatures` — assinaturas (MD:73-82)

`id`, `signer_staff_id` (obr., FK), `session_staff_id` (obr., FK), `created_at`, `used_at`, `used_txid bigint`. Não tem políticas: só é acessível por funções `SECURITY DEFINER`.

#### `equipment` — equipamentos (M05:2-11)

`id`, `name` (obr.), `location`, `min_temp numeric` (0), `max_temp numeric` (5), `active` (true), `sort_order` (0), `created_at`. ⚠️ Sem CHECK `min_temp < max_temp`. A seed cria 4 equipamentos.

#### `equipment_temperatures` — leituras (M05:26-34)

`id`, `equipment_id` (obr., FK, CASCADE ⚠️ apagar um equipamento apagaria o histórico HACCP), `staff_id` (obr.), `temperature numeric` (obr.), `in_range` (true), `note`, `created_at`. ⚠️ A RLS `temps_delete` permite ao responsável apagar leituras (M05:41): a imutabilidade HACCP não abrange as temperaturas.

#### `cleaning_tasks` — tarefas de limpeza (M05:44-52)

`id`, `zone_id` (FK, SET NULL), `name` (obr.), `frequency text` (`'diaria'`), `active`, `sort_order`, `created_at`.

#### `cleaning_logs` — registos de limpeza (M05:70-77)

`id`, `task_id` (obr., FK, CASCADE), `zone_id` (FK, SET NULL), `staff_id` (obr.), `note`, `created_at`. ⚠️ A RLS `cleaning_logs_delete` permite ao responsável apagar registos.

#### `inventory_counts` / `inventory_count_lines` — inventário (M07)

- `inventory_counts`: `id`, `warehouse_id` (obr.), `staff_id` (obr.), `note`, `started_at` (now()), `closed_at`, `created_at`.
- `inventory_count_lines`: `id`, `count_id` (obr., FK, CASCADE), `product_id` (obr.), `theoretical numeric` (obr.), `counted numeric`, `difference numeric`, `created_at`. Restrição `UNIQUE (count_id, product_id)`.

#### `app_settings` — definições (MD:12-18)

`id boolean PK DEFAULT true CHECK (id)` (garante uma só linha), `refrigerated_max_temp numeric(4,1)` (5, CHECK -5..15), `short_expiry_days int` (30, CHECK 0..365), `updated_at`, `updated_by_staff_id`.

#### `step_up_challenges` — códigos de confirmação (MF:13-23)

`id`, `staff_id` (obr., FK), `action` (CHECK com as 4 ações), `code_hash` (obr.), `expires_at` (obr.), `attempts` (0), `verified_at`, `used_at`, `created_at`. Não tem políticas.

#### `client_ops` — idempotência (MB:12-24)

`id uuid PK` (gerado no aparelho), `staff_id` (obr.), `kind` (obr.), `result jsonb`, `created_at`. RLS: só o próprio. ⚠️ Não há limpeza periódica.

#### `login_attempts` — tentativas (M00:155-163; MA:132-138)

`id`, `ip` (obr.), `success` (false), `device_id`, `kind` (`'login'`, `pin_conflict` ou `haccp_signature`), `staff_id` (FK, CASCADE), `created_at`. Só acessível ao servidor (RLS sem políticas). As linhas com mais de 7 dias são apagadas a cada login bem-sucedido.

#### `access_logs` — auditoria (M00:143-149)

`id`, `staff_id` (FK), `action` (obr.), `details jsonb`, `created_at`.

#### `accounting_exports` — exportações para a contabilidade (M06:1-10)

`id`, `exported_by_staff_id` (obr.), `period_from`, `period_to`, `row_count` (0), `total_amount` (0), `note`, `created_at`. ⚠️ **A aplicação nunca usa esta tabela** (código morto).

### 7.3 Vistas e funções principais

| Objeto | Tipo | Segurança | Papel |
| --- | --- | --- | --- |
| `product_stock` | vista (`security_invoker`) | sobre `get_product_stock()` | Stock por produto |
| `current_staff_id()`, `has_role()`, `can_access_warehouse()` | função | DEFINER | Base de toda a RLS |
| `verify_pin`, `hash_pin`, `pin_in_use` | função | DEFINER, só service_role | PIN |
| `register_exits`, `register_entry`, `confirm_invoice`, `cancel_invoice`, `close_inventory`, `record_temperature`, `record_cleaning`, `create_invoice_draft`, `apply_invoice_extraction` | função | INVOKER (RLS do utilizador) | Transações de negócio |
| `haccp_sign`, `haccp_consume_signature`, `update_haccp_settings`, `step_up_consume` | função | DEFINER | Operações que precisam de tabelas sem políticas |
| `step_up_create`, `step_up_verify` | função | DEFINER, só service_role | Códigos |
| `haccp_findings`, `haccp_create_reception` | função | INVOKER | Regras HACCP |
| `find_duplicate_invoice`, `match_supplier`, `normalize_*`, `nif_is_valid`, `safe_date` | função | INVOKER / IMMUTABLE | Auxiliares |

### 7.4 Diagrama ER

```mermaid
erDiagram
  warehouses ||--o{ categories : tem
  warehouses ||--o{ products : contem
  categories |o--o{ products : classifica
  products ||--o{ stock_movements : movimenta
  warehouses ||--o{ stock_movements : regista
  staff ||--o{ stock_movements : faz
  residents |o--o{ stock_movements : destino
  zones |o--o{ stock_movements : destino
  suppliers |o--o{ stock_movements : origem
  invoices |o--o{ stock_movements : origina
  stock_movements |o--o| stock_movements : estorna
  accounting_exports |o--o{ stock_movements : exportado
  accounting_exports |o--o{ invoices : exportada
  staff ||--o{ user_roles : tem
  suppliers |o--o{ invoices : emite
  staff ||--o{ invoices : cria
  invoices ||--o{ invoice_items : linhas
  products |o--o{ invoice_items : corresponde
  suppliers |o--o{ supplier_product_aliases : memoria
  products ||--o{ supplier_product_aliases : alvo
  stock_movements |o--o{ haccp_receptions : rececao
  invoices |o--o{ haccp_receptions : fatura
  products ||--o{ haccp_receptions : produto
  haccp_signatures |o--o{ haccp_receptions : assina
  staff ||--o{ haccp_signatures : assinante
  haccp_receptions |o--o{ haccp_non_conformities : gera
  equipment |o--o{ haccp_non_conformities : gera
  products |o--o{ haccp_non_conformities : refere
  staff ||--o{ haccp_non_conformities : regista
  equipment ||--o{ equipment_temperatures : leituras
  staff ||--o{ equipment_temperatures : regista
  zones |o--o{ cleaning_tasks : zona
  cleaning_tasks ||--o{ cleaning_logs : registos
  zones |o--o{ cleaning_logs : zona
  staff ||--o{ cleaning_logs : faz
  warehouses ||--o{ inventory_counts : contagem
  inventory_counts ||--o{ inventory_count_lines : linhas
  products ||--o{ inventory_count_lines : produto
  staff ||--o{ step_up_challenges : pede
  staff ||--o{ client_ops : envia
  staff |o--o{ login_attempts : tentativas
  staff |o--o{ access_logs : acoes
  staff |o--o{ app_settings : altera
```

### 7.5 Dados iniciais (seeds)

Todos em M00:280-326, M05:19-23 e M05:60-67:

- 3 armazéns;
- 11 categorias;
- 8 zonas;
- 15 produtos de exemplo, com preços;
- 3 fornecedores (um com NIF `500000000`);
- Administrador com PIN `1234`;
- 4 equipamentos;
- 7 tarefas de limpeza.

⚠️ Os produtos e fornecedores de exemplo ficam também na base de produção.

---

## 8. Autenticação e segurança

### 8.1 Login, registo e recuperação

| Aspeto | Implementação |
| --- | --- |
| Login | Só por PIN (F01). Cada funcionário tem uma conta Supabase Auth técnica (`staff-<uuid>@stocks.internal`, password aleatória com 2 UUIDs que nunca é usada). O servidor gera um *magic link* e troca-o por uma sessão (`auth.functions.ts:118-153`) |
| Registo | Não existe registo público. As contas são criadas pelo servidor. O README manda desligar «Allow new users to sign up» no Supabase. A MRO protege os dados mesmo que o registo fique ligado |
| Recuperação de password/PIN | Não há «esqueci o PIN». Um responsável redefine o PIN (`resetStaffPin`, com step-up). Para o Administrador há o script `admin:pin` com a chave de serviço |
| Hash | PIN com bcrypt (`extensions.crypt` + `gen_salt('bf')`, custo por omissão 6, M00:202-205). Códigos de confirmação com bcrypt de custo 6 (MF:43) |
| Sessão | JWT do Supabase com *refresh token*, guardado em `localStorage` (`client.ts:49-53`, `persistSession`, `autoRefreshToken`). A expiração depende da configuração do projeto Supabase, que não está no repositório |
| Inatividade | 5 minutos, só no browser (F03) |
| Validação no servidor | `requireSupabaseAuth`: exige `Authorization: Bearer <jwt>` com 3 partes e valida-o com `getClaims` (`auth-middleware.ts:56-100`) |
| Mudança obrigatória do PIN | Aplicada na base de dados: sem papéis efetivos enquanto `must_change_pin = true` (MA) |

### 8.2 Proteções existentes

| Proteção | Onde |
| --- | --- |
| **RLS** em todas as tabelas; leitura limitada a funcionários ativos (MRO); escrita de catálogo só pelo responsável | migrações |
| **Funções transacionais** com validações e trincos (`FOR UPDATE`, `pg_advisory_xact_lock`) | MB, MC, MF, MSX |
| **Imutabilidade** dos movimentos, receções HACCP e não conformidades resolvidas | MA, MD |
| **Guardas de estado** (fatura, inventário) com `set_config` local à transação | MF:91-115 |
| **Step-up por WhatsApp** em 4 ações sensíveis | MF |
| **Limites de tentativas**: login (aparelho, IP, global), colisões de PIN, assinatura HACCP, pedidos de código, tentativas por código | `auth.functions.ts`, MD, MF |
| **CSRF**: `createCsrfMiddleware` para as server functions | `src/start.ts:24-26` |
| **Validação de entrada** com Zod em todas as server functions | `src/lib/*.functions.ts` |
| **Proteção do código de servidor**: `importProtection` impede que `**/server/**` chegue ao browser | `vite.config.ts:20-21` |
| **IP real** por `cf-connecting-ip` (ignora `X-Forwarded-For`) | `auth.functions.ts:36-38` |
| **CSV seguro**: neutraliza fórmulas na exportação | `format.ts:37-38` |
| **Buckets privados** + URLs assinados (5 min para faturas, 1 h para fotografias) | MBK, `purchases.functions.ts:94`, `product-photos.functions.ts:52` |
| **Canal `log` dos códigos** recusado em produção | `otp-delivery.ts:25-28` |
| **PIN de assinatura** nunca guardado (só o id da assinatura) | `haccp.ts:97-101` |

### 8.3 O que falta ou é fraco

| # | Lacuna | Detalhe |
| --- | --- | --- |
| S1 | **INSERT direto em `stock_movements`** | A política `movements_insert_exit` (M00:267-272) continua em vigor. Qualquer funcionário pode inserir uma `saida` nos seus armazéns sem verificação de stock, de utente ou do sinal da quantidade (ex.: `quantity` positivo aumenta o stock). O responsável pode inserir qualquer tipo, incluindo `entrada` sem HACCP |
| S2 | **`pin_hash` legível** | `GRANT SELECT ON staff` sem restrição de colunas. A RLS deixa o próprio funcionário ler o seu hash e o responsável ler o de **todos**. Um PIN de 6 dígitos tem 10⁶ combinações: o bcrypt de custo 6 cede a força bruta offline em pouco tempo, o que permite assinar receções HACCP e entrar como outra pessoa |
| S3 | Inserções e edições diretas que contornam as funções | `haccp_receptions_insert` (sem assinatura), `invoices` INSERT com estado final, `invoice_items` de faturas confirmadas, `inventory_counts`/`lines` (apagar contagens fechadas, editar diferenças), `haccp_nc_insert` |
| S4 | Leitura alargada | Qualquer funcionário lê faturas (preços), ficheiros de faturas, receções e NC HACCP, utentes (dados pessoais), temperaturas, limpezas e definições |
| S5 | Força bruta do PIN online | 6 dígitos e 60 falhas globais por 15 minutos: com N funcionários, cada tentativa acerta com probabilidade N/10⁶. Cerca de 5 760 tentativas/dia → com 30 funcionários, cerca de 16 % de probabilidade por dia de entrar numa conta. O limite global permite ainda bloquear a instituição inteira |
| S6 | Inatividade só no cliente | Tokens válidos no servidor depois dos 5 minutos; *refresh token* em `localStorage` (exposto a XSS) |
| S7 | Sem cabeçalhos de segurança | `.output/public/_headers` só define cache. Não há CSP, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy` nem `Permissions-Policy` |
| S8 | Sem limite de custos nas chamadas ao Claude | `extractInvoice` não tem limite de frequência nem verificação de papel |
| S9 | Validações só no frontend nas escritas diretas | Produtos, fornecedores, equipamentos, utentes e tarefas |
| S10 | `changeMyPin` não pede o PIN atual | — |
| S11 | Dependência `xlsx` 0.18.5 | Vulnerabilidades conhecidas ao ler ficheiros maliciosos; só na importação de utentes por responsáveis |
| S12 | Sem auditoria das ações sensíveis | `access_logs` só regista exportações |
| S13 | Retenção de dados pessoais | Não há limpeza nem anonimização (planeado na «Fase K — RGPD» do `docs/PLANO-MELHORIAS.md`) |
| S14 | `has_role(_user_id, …)` aceita qualquer `_user_id` | Qualquer autenticado pode descobrir os papéis de outro utilizador Auth (se souber o seu id) |

---

## 9. Integrações externas

| Integração | Para que serve | Como é chamada | Configuração | Falhas tratadas |
| --- | --- | --- | --- | --- |
| **Supabase Postgres (PostgREST)** | Dados e regras de negócio | `@supabase/supabase-js`: no browser (`client.ts`, JWT do utilizador); no servidor com o JWT (`auth-middleware.ts`) ou com a chave de serviço (`client.server.ts`) | `VITE_SUPABASE_*`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Variáveis em falta → erro explícito (`client.ts:35-43`). Erros SQL propagados como mensagem |
| **Supabase Auth** | Sessões | `auth.admin.createUser`, `auth.admin.generateLink` (magic link), `auth.verifyOtp`, `auth.setSession`, `auth.getClaims`, `auth.signOut` | Registo público deve estar desligado (README) | Mensagens genéricas ao utilizador; detalhe em `console.error` |
| **Supabase Storage** | PDFs e fotografias de faturas (`invoices`); fotografias de produtos (`product-photos`) | Upload com o JWT (RLS); download no servidor para enviar ao Claude; URLs assinados (`createSignedUrl(s)`) | Buckets criados na MBK | Remove ficheiros órfãos em `createInvoice` (linhas 96, 106) |
| **API da Anthropic (Claude)** | Ler as linhas, o fornecedor e o cabeçalho das faturas | `client.beta.messages.parse` com o documento ou imagem em Base64, `betaZodOutputFormat(extractedInvoiceSchema)`, `effort: "medium"`, `max_tokens: 16000`, *fallback* no servidor (beta `server-side-fallback-2026-07-01`), timeout de 120 s, 2 repetições (`invoice-ai.ts:58-116`) | `ANTHROPIC_API_KEY`, `INVOICE_AI_MODEL` (por omissão `claude-opus-5-5`), `ANTHROPIC_WORKSPACE_ID`, `ANTHROPIC_BASE_URL` | Autenticação, permissão, limite de pedidos, pedido inválido, ligação, recusa, `max_tokens` e resposta ilegível → `InvoiceAiError` com mensagem em português |
| **WhatsApp Business Cloud API (Meta)** | Enviar os códigos de confirmação | `POST {WHATSAPP_API_BASE}/{PHONE_NUMBER_ID}/messages` com um modelo de autenticação (código no corpo e no botão «Copiar código») (`otp-delivery.ts:42-71`) | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE` (`codigo_verificacao`), `WHATSAPP_TEMPLATE_LANG` (`pt_PT`), `WHATSAPP_API_BASE` (`https://graph.facebook.com/v21.0`) | Sem ligação, resposta ≠ 2xx ou configuração em falta → `OtpDeliveryError`. ⚠️ Se o envio falhar, o desafio já foi criado e conta para o limite de 10 por 10 minutos |
| **Cloudflare Workers** | Alojamento e execução das server functions e do SSR | `wrangler deploy` (`package.json`), preset Nitro `cloudflare-module` com `nodeCompat` | Segredos via `wrangler secret put` (README) | `src/server.ts` converte erros de SSR numa página de erro HTML |
| **Código QR da AT** (norma, não serviço) | Dados oficiais da fatura | Leitura local com `jsqr` (câmara, imagem, PDF via `pdfjs-dist`); interpretação com `parseAtQr` (`at-qr.ts:51-95`) | — | Um QR que não seja da AT é recusado (`isAtQr`, «O código lido não é um QR da AT») |
| **Leitura de códigos de barras** | Escolher produtos | `BarcodeDetector` nativo ou `@zxing/library` (`barcode-scan.ts:17-67`), `getUserMedia` (`QrScanner.tsx`) | — | Sem câmara: mensagem no componente |
| **Google Fonts** | Tipo de letra Atkinson Hyperlegible | `<link>` em `__root.tsx:89-95` | — | — |

---

## 10. Problemas e lacunas encontrados

Ordenados por gravidade. Cada entrada indica a localização e a consequência.

### 10.1 Gravidade ALTA

| # | Problema | Onde | Consequência |
| --- | --- | --- | --- |
| A1 | **A política RLS antiga permite INSERT direto em `stock_movements`**, contornando `register_exits` e `register_entry` | M00:267-272 (nunca revogada); `GRANT SELECT, INSERT` M00:138 | Um auxiliar ou funcionário da cozinha, com o seu token, pode inserir «saídas» com quantidade **positiva** (aumentar stock), sem utente nas saídas de higiene, acima do stock ou em produtos inativos. O responsável pode inserir entradas sem receção HACCP nem assinatura. Anula as regras RN07, RN09, RN10 e RN33 |
| A2 | **`staff.pin_hash` legível** pelo próprio e, no caso do responsável, para todos os funcionários | M00:102 (`GRANT SELECT`), política `staff_select` M00:259-260 | Força bruta offline trivial (10⁶ PINs, bcrypt de custo 6). Um responsável obtém o PIN de qualquer colega: falsifica assinaturas HACCP, faz-se passar por outro e entra como ele |
| A3 | **Edições diretas que contornam as funções transacionais** | Políticas `FOR ALL` em `invoices`, `invoice_items` (M02), `inventory_counts`/`inventory_count_lines` (M07); `haccp_receptions_insert` (M04:27-28) | O responsável pode, pela API: inserir faturas já `confirmada`/`anulada` (o guarda só cobre UPDATE, MF:91-102); alterar o fornecedor, o n.º ou o total de faturas confirmadas; editar ou apagar linhas de faturas confirmadas; apagar contagens fechadas ou alterar `difference`; inserir receções HACCP sem assinatura nem PIN (`signed_by_name` livre). Compromete a rastreabilidade HACCP e a auditoria |
| A4 | **Qualquer funcionário lê faturas, ficheiros de faturas, HACCP e utentes** | Políticas `USING (current_staff_id() IS NOT NULL)` (MRO), `Funcionários consultam faturas` (M02:32-36), Storage (M03:8-12) | Auxiliares e cozinha acedem a preços, fornecedores, PDFs e dados pessoais dos utentes. A restrição só existe no frontend (§5). Tem implicações no RGPD |
| A5 | **`extractInvoice` chama o Claude sem verificar o papel** | `invoice.functions.ts:133-168` | Qualquer funcionário pode provocar chamadas pagas à API da Anthropic, repetidamente, para faturas em rascunho. Só a gravação final é recusada (`apply_invoice_extraction`). Não há limite de frequência |
| A6 | **Bloqueio global do login e força bruta** | `auth.functions.ts:28,87` | 60 PINs errados em 15 minutos bloqueiam toda a instituição (negação de serviço). Sem isso, a força bruta online tem uma probabilidade real de sucesso (§8.3 S5). O limite por aparelho contorna-se com um `deviceId` novo |

### 10.2 Gravidade MÉDIA

| # | Problema | Onde | Consequência |
| --- | --- | --- | --- |
| M1 | O custo das saídas é sempre 0 nos relatórios | `relatorios.tsx` (`ResidentConsumption`, `ProductConsumption`) usam `m.unit_price`; `register_exits` nunca o preenche (MSX:57-62) | Os relatórios «Consumo por utente/produto» mostram e exportam custos errados (0 €) |
| M2 | Os relatórios incluem entradas de faturas anuladas | `SupplierPrices`, `ExpiryReport` (`relatorios.tsx`) | Preços e validades distorcidos: lotes estornados continuam a aparecer |
| M3 | O relatório de validades não reflete o stock existente | `ExpiryReport` | Lotes já consumidos aparecem como «a expirar» (as saídas não registam lote; FEFO não implementado, ver `PLANO-MELHORIAS.md`) |
| M4 | A anulação de faturas pode deixar o stock negativo | `cancel_invoice` (MF:144-155) | Contradiz a regra de não ter stock negativo; as saídas seguintes ficam bloqueadas |
| M5 | Inventário com teórico congelado | `startInventoryCount` + `close_inventory` | Movimentos feitos durante a contagem são «desfeitos» no fecho (ajustes errados) |
| M6 | Iniciar a contagem não é atómico e tem condição de corrida | `inventory.functions.ts:21-53` | Contagens vazias ou várias contagens abertas no mesmo armazém (e `maybeSingle` falha, criando outra) |
| M7 | `createStaff` / `updateStaff` não são transacionais; corrida no PIN único | `staff.functions.ts` | Funcionário sem papéis; PINs repetidos possíveis; `verify_pin` com `LIMIT 1` escolhe um ao acaso |
| M8 | Entrada manual sem idempotência | `register_entry` | Entradas duplicadas após um duplo clique ou um reenvio |
| M9 | Fator de conversão nas faturas | `confirm_invoice` (MF:349-350), `lineUnit` (`faturas.tsx:435-443`) | Se a unidade da linha não corresponder exatamente à unidade de compra, a quantidade entra como unidade de stock: stock e preço por unidade errados, sem aviso no servidor |
| M10 | As regras do QR e o mínimo de uma linha confirmada só existem no frontend | `validateAtQr` (`at-qr.ts`); `faturas.tsx` (botão) | Pela API é possível confirmar uma fatura com QR sem data ou total, ou sem linhas |
| M11 | Alterar os fatores ou o armazém de um produto com histórico | `produtos.tsx:84-108` | Reinterpreta o stock e o histórico; os movimentos antigos ficam com o armazém anterior |
| M12 | As temperaturas só estão restritas à cozinha no frontend | `temperaturas.tsx:17-21` vs `record_temperature` | Qualquer funcionário pode registar temperaturas pela API |
| M13 | Temperaturas e registos de limpeza podem ser apagados pelo responsável | `temps_delete` (M05:41), `cleaning_logs_delete` (M05:84); `equipment_temperatures` com ON DELETE CASCADE do equipamento | Registos HACCP apagáveis, ao contrário das receções e NC (imutáveis) |
| M14 | Limite HACCP único, só superior | `haccp_findings` (MD:31-66) | Congelados recebidos a 0 °C são «conformes» com o limite de 5 °C |
| M15 | Responsável sem telemóvel não se consegue desbloquear | `updateStaff` exige step-up; `requestStepUp` exige telemóvel | Bloqueio quando há um só responsável; um responsável pode também alterar o telemóvel de outro |
| M16 | Inatividade só no cliente; tokens em `localStorage` | `auth-client.ts`, `client.ts:49-53` | Sessões roubadas continuam válidas; exposição a XSS |
| M17 | Sem cabeçalhos de segurança (CSP, frame-ancestors…) | `.output/public/_headers` | Clickjacking; mitigação de XSS inexistente |
| M18 | Filtro por fornecedor depois do limite e desvio de fuso horário nos períodos | `purchases.functions.ts:49-80`; `movimentos.tsx:37-38`, `relatorios.tsx` | Histórico de compras incompleto; limites de datas deslocados |
| M19 | Fila offline: erros com «timeout/fetch» bloqueiam a fila; perda silenciosa se o `localStorage` encher | `offline.ts:106-110, 77-84` | Registos presos ou perdidos |
| M20 | Importação de utentes sem deduplicação; `xlsx` vulnerável | `importResidents`, `utentes.tsx:72-75` | Utentes duplicados; risco ao abrir ficheiros não confiáveis |
| M21 | Login aceita PINs de 4–5 dígitos; o seed tem PIN `1234` | `loginPinSchema`; M00:325 | Antes de correr `admin:pin`, quem chegar primeiro fica com a conta de responsável (o README avisa) |
| M22 | `close_inventory` consome o step-up antes de validar | MF:176-179 | Pouco impacto (a transação reverte), mas a ordem é inconsistente com `staff.functions.ts`, que valida primeiro |

### 10.3 Gravidade BAIXA

| # | Problema | Onde |
| --- | --- | --- |
| B1 | **Código morto — contabilidade:** `accounting_exports`, `accounting_export_id` (faturas e movimentos), triggers `protect_exported_*`, `products.vat_rate` (editável, mas nunca usado) | M06; `produtos.tsx:289` |
| B2 | **Código morto — `over_stock`:** coluna, índice, filtro «Acima do stock», coluna no CSV, `overStock` no resultado (sempre 0) e comentário «Saídas acima do stock ficam assinaladas» em `stock.functions.ts:28-29` (desatualizado) | MB:51-55, MSX, `movimentos.tsx`, `queries.ts:150-173` |
| B3 | **Código morto — UI:** 39 dos 46 componentes em `src/components/ui/` não são importados (accordion, alert-dialog, calendar, card, chart, select, table, tabs, tooltip, …); `recentMyMovementsQuery` (`queries.ts:180`) não é usada; dependências associadas (`recharts`, `embla-carousel-react`, `cmdk`, `vaul`, `react-day-picker`, `input-otp`, `react-resizable-panels`, `react-hook-form`) | `src/components/ui/`, `package.json` |
| B4 | `types.ts` não tem as tabelas `haccp_signatures` e `step_up_challenges` (atualizado à mão, contra o `AGENTS.md`) | `src/integrations/supabase/types.ts` |
| B5 | Sem testes automáticos, apesar das referências no plano | `docs/PLANO-MELHORIAS.md` (G1) |
| B6 | Regras de «abaixo do mínimo» diferentes entre o painel e o relatório | `gestao/index.tsx:20` vs `relatorios.tsx` (`MinStock`) |
| B7 | NIF do fornecedor: o formulário exige 9 dígitos sem dígito de controlo; as faturas aceitam NIFs estrangeiros com dígito de controlo; não há unicidade de NIF | `fornecedores.tsx:39`, MC:31-47, MC:63 |
| B8 | Validações de valores só no browser (mínimo < máximo, stock mínimo ≥ 0, IVA, frequência das tarefas) | §3.6, §3.8 |
| B9 | O motivo da anulação nunca é pedido (`_reason` vazio) | `faturas.tsx:546` |
| B10 | A mensagem do ecrã de temperaturas usa o cálculo do browser, mesmo quando a leitura ficou em fila | `temperaturas.tsx:96,115` |
| B11 | A nota da leitura de temperatura é gravada como «ação corretiva» da NC | `record_temperature` (MB:450-454) |
| B12 | `resolveNonConformity` devolve `ok` mesmo quando nenhuma linha é alterada | `haccp.functions.ts:19-24` |
| B13 | Linhas `pendente` ficam assim em faturas confirmadas; «Descartar» não apaga ficheiros (Storage cresce) | `confirm_invoice`, `cancel_invoice` |
| B14 | `client_ops` cresce sem limite; `login_attempts` só é limpa quando há logins bem-sucedidos | MB:12-24; `auth.functions.ts:162-165` |
| B15 | Não há ligação visível para «Alterar PIN» | `inicio.tsx`, `AppShell.tsx` |
| B16 | Um funcionário sem papéis fica num ecrã praticamente vazio | `homeFor`, `limpezas.tsx:19-23` |
| B17 | `access_logs` sem ecrã e só com exportações | §3.10 F41 |
| B18 | `expiryDate`/`invoiceDate` validadas só como `string` nas server functions; datas inválidas dão erros técnicos do Postgres | `stock.functions.ts:54`, `invoice.functions.ts:179,191` |
| B19 | O nome da pasta (`lookalike-screenshotter`) e o nome do pacote (`tanstack_start_ts`) não correspondem à aplicação | raiz, `package.json:2` |
| B20 | `.lovable/` contém planos antigos de uma plataforma já não usada | `.lovable/plan/*` |
| B21 | Os produtos e fornecedores de exemplo das seeds também vão para produção | M00:296-321 |
| B22 | Médias de preço em «Compras» não ponderadas pela quantidade | `contabilidade.tsx:43-46` |
| B23 | `haccp_sign` aceita PINs de 4–6 dígitos e não exclui assinantes com `must_change_pin` | MD:106-109 |

### 10.4 Inconsistências frontend ↔ backend (resumo)

| Tema | Frontend | Backend |
| --- | --- | --- |
| Visibilidade de faturas, HACCP e utentes | Só responsável (rota `/gestao`) | Qualquer funcionário (RLS) |
| Temperaturas | Cozinha ou responsável | Qualquer funcionário |
| Regras do QR (NIF, n.º, data, total) | Bloqueiam a confirmação | Não verificadas (só NC/ND, anulado, NIF ≠ fornecedor) |
| Linhas confirmadas ≥ 1 | Obrigatório | Não verificado |
| NIF do fornecedor | 9 dígitos | Dígito de controlo + estrangeiro |
| Unidade da linha | Escolhe a de stock «na dúvida» | Fator 1 se não corresponder |
| Custo das saídas | Calculado com `unit_price` | Nunca preenchido |
| «Acima do stock» | Filtro e coluna | Sempre falso |

---

## 11. Glossário

| Termo | Significado no código |
| --- | --- |
| **Armazém** (`warehouses`) | Agrupamento de produtos com código fixo: `alimentar` (cozinha), `higiene` (higiene e consumíveis dos utentes), `limpeza`. Define quem tem acesso |
| **Utente** (`residents`) | Pessoa residente no lar; destino das saídas de higiene |
| **Zona** (`zones`) | Espaço do lar (refeitório, quartos…); destino das saídas de limpeza e local dos registos de limpeza |
| **Funcionário** (`staff`) | Pessoa que usa a app, com PIN pessoal |
| **Auxiliar / Cozinha / Responsável** | Papéis (`app_role`) |
| **Administrador** | Funcionário seed com papel responsável (id `…0001`) |
| **PIN** | Código numérico pessoal (6 dígitos) usado no login e na assinatura HACCP |
| **Movimento** (`stock_movements`) | Registo imutável de variação de stock: **entrada**, **saída** ou **ajuste** |
| **Estorno** | Movimento `ajuste` simétrico ligado ao original por `reverses_movement_id` (ex.: anulação de fatura) |
| **Acerto / quebra / sobra** | Ajuste de inventário: diferença negativa (quebra) ou positiva (sobra) entre o contado e o teórico |
| **Unidade de compra / stock / consumo** | Unidades de um produto (ex.: caixa → pacote → fralda), ligadas por `purchase_to_stock` e `stock_to_consumption` |
| **Stock teórico** | Stock calculado pelos movimentos e congelado no início da contagem |
| **Stock mínimo** (`min_stock`) | Limiar abaixo do qual o produto aparece para reposição |
| **Fatura (rascunho / confirmada / anulada)** | Documento de fornecedor; só uma fatura confirmada gera entradas |
| **Linha de fatura (pendente / confirmado / ignorado)** | Artigo da fatura; só as linhas confirmadas geram entradas |
| **QR da AT** | Código QR obrigatório nas faturas certificadas portuguesas (Portaria n.º 195/2020), com NIF, n.º, data, ATCUD e totais |
| **ATCUD** | Código único do documento atribuído pela AT |
| **NIF** | Número de identificação fiscal (9 dígitos com dígito de controlo) |
| **NC / ND** | Nota de crédito / nota de débito: não dão entrada de stock |
| **FT, FS, FR, VD, GR, GT, GA** | Fatura, fatura simplificada, fatura-recibo, venda a dinheiro, guia de remessa, guia de transporte e guia de movimentação de ativos: documentos aceites |
| **Extração** | Leitura do documento pelo Claude (`extractInvoice` / `apply_invoice_extraction`) |
| **Memória (correspondências)** (`supplier_product_aliases`) | Associação aprendida entre a descrição de um fornecedor e um produto |
| **`match_source`** | Como a linha foi associada: `codigo_barras`, `memoria` ou `nome` |
| **HACCP** | Sistema de segurança alimentar (Hazard Analysis and Critical Control Points) |
| **Receção HACCP** (`haccp_receptions`) | Verificação da mercadoria à entrada: temperatura de transporte, embalagem, validade, assinatura |
| **Não conformidade (NC)** | Desvio HACCP (temperatura, embalagem, validade, outro), com ação corretiva e resolução |
| **Ação corretiva** | Texto que descreve o que foi feito perante uma NC |
| **Assinatura HACCP** (`haccp_signatures`) | Comprovativo de uso único obtido com o PIN de um responsável |
| **Refrigerado** | Produto que exige temperatura de transporte na receção |
| **Validade curta** | Validade a menos de N dias (por omissão 30) |
| **FEFO** | *First Expired, First Out*: só existe um relatório de validades; não há gestão de lotes nas saídas |
| **Equipamento** (`equipment`) | Frigorífico, câmara ou arca com limites de temperatura |
| **Tarefa de limpeza** (`cleaning_tasks`) | Atividade com frequência (diária, semanal, mensal) e zona opcional |
| **Contagem / inventário físico** (`inventory_counts`) | Contagem real do stock de um armazém |
| **Step-up / confirmação por código** (`step_up_challenges`) | Código de 6 dígitos por WhatsApp exigido em ações sensíveis |
| **Operação do cliente** (`client_ops`, `clientOpId`) | Identificador gerado no aparelho para não duplicar registos reenviados |
| **Fila offline** | Registos guardados no `localStorage` quando não há rede |
| **`batch_id`** | Agrupa as linhas de uma saída ou os ajustes de uma contagem |
| **RLS** | *Row Level Security*: políticas do PostgreSQL que limitam linhas por utilizador |
| **Service role / chave de serviço** | Chave do Supabase que ignora a RLS; só no servidor |
| **Server function** | Função TypeScript executada no Cloudflare Worker e chamada pelo browser (`createServerFn`) |
| **`current_staff_id()`** | Id do funcionário ativo, com PIN já mudado, associado ao JWT |
| **`can_access_warehouse()`** | Regra de acesso por papel ao armazém |
| **Painel** | Página inicial da Gestão (`/gestao`) |
| **Compras** | Página de histórico de entradas (`/gestao/contabilidade`) |

---

*Fim do documento.*
