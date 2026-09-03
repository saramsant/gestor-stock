# Gestão de Stocks e HACCP — Fase 1 + 2

App para o lar (50 utentes, 27 funcionários) com login por PIN, modelo de dados base e ecrãs de saída de stock simples para os três perfis. Interface em português, otimizada por igual para computador e telemóvel/tablet (botões grandes, poucos passos por ecrã).

## O que vai ser construído

### 1. Backend (Lovable Cloud)
Ativar o Lovable Cloud e criar as tabelas base:
- **Armazéns** (3 fixos: Alimentar, Higiene/Consumíveis, Limpeza)
- **Categorias** e **Produtos** — cada produto tem armazém, categoria, unidade de compra, unidade de stock, unidade de consumo, fatores de conversão (ex.: 1 caixa = 500 pacotes = 5000 unidades), stock mínimo, e flags "exige lote/validade" e "refrigerado"
- **Fornecedores** (nome, NIF, contactos)
- **Utentes** (nome, quarto/ala, ativo)
- **Zonas** do edifício (para saídas de limpeza)
- **Funcionários** (nome, PIN encriptado, ativo) + tabela separada de **perfis** (auxiliar / cozinha / responsável)
- **Movimentos de stock** — registo imutável de cada entrada, saída e ajuste (quem, quando, produto, quantidade em unidade de stock, utente ou zona quando aplicável). O stock atual é sempre calculado a partir dos movimentos.
- **Log de acessos** a dados por utente (preparação RGPD)

Regras de acesso na base de dados por perfil: auxiliares só leem produtos do armazém de higiene e só inserem saídas; cozinha idem para o alimentar; responsáveis têm acesso total.

Dados iniciais: 3 armazéns, categorias de exemplo, 1 responsável pré-criado com PIN de exemplo (a alterar no primeiro acesso), e ~15 produtos de exemplo para testar.

### 2. Login por PIN
- Ecrã de entrada com teclado numérico grande (4–6 dígitos), usável com toque ou teclado físico
- O PIN é validado no servidor; nunca se guarda em claro
- Sessão automática com fim de sessão por inatividade (configurável, por defeito 5 min) — importante em computadores partilhados
- Botão "Sair" sempre visível, e mostra o nome de quem está ligado

### 3. Ecrãs de saída de stock (o coração desta fase)
- **Auxiliares**: Utente → Produto → Quantidade → Confirmar. Lista de utentes com pesquisa por nome/quarto, produtos em cartões grandes com imagem/ícone, quantidade com botões +/−. Feedback de sucesso claro e volta ao início.
- **Cozinha**: escolher vários produtos e quantidades num só "carrinho" de saída, confirmar tudo de uma vez.
- **Limpeza**: Produto → Quantidade → Zona (opcional) → Confirmar.
- Cada perfil entra diretamente no seu ecrã após o PIN; responsáveis podem usar qualquer um dos três.
- Aviso quando a quantidade a sair excede o stock disponível (permite continuar, mas regista).

### 4. Área do responsável (gestão)
- **Produtos**: lista por armazém com stock atual e alerta de stock mínimo; criar/editar com conversão de unidades explicada visualmente ("1 caixa = 500 pacotes = 5000 unidades")
- **Fornecedores, Categorias, Zonas**: CRUD simples
- **Utentes**: CRUD + **importação por CSV/Excel** (colunas: nome, quarto, ala; pré-visualização antes de confirmar)
- **Funcionários**: criar, definir perfil, gerar/redefinir PIN, desativar
- **Histórico de movimentos**: filtrável por armazém, produto, funcionário, utente, período; exportação CSV
- Entrada manual de stock (para carregar o stock inicial antes de existir importação de faturas)

### 5. Design
Direção visual própria: fundo claro e quente, cor de destaque verde-azeitona/terracota (ambiente de cuidado, não "app tech"), tipografia legível de tamanho grande, alto contraste, alvos de toque mínimos de 48px. Cada armazém tem a sua cor de identificação consistente em toda a app.

## Fora desta fase (fases seguintes)
Importação de faturas com OCR, HACCP na receção, temperaturas de equipamentos, relatórios, exportação contabilística, inventário físico, modo offline, fotos por QR code.

## Detalhes técnicos
- TanStack Start + Lovable Cloud (Postgres, RLS, Storage)
- PIN: hash bcrypt na tabela `staff`; função de servidor valida o PIN com o cliente admin e emite uma sessão normal de autenticação para o utilizador correspondente, para que todas as permissões sejam aplicadas pela base de dados (RLS) e não só no frontend
- Perfis em tabela `user_roles` separada + função `has_role` (security definer) usada nas políticas RLS
- Stock atual via view `product_stock` (soma de movimentos por produto); saídas inseridas por função de servidor que converte unidade de consumo → unidade de stock
- Importação CSV/Excel de utentes feita no browser (parsing com `papaparse`/`xlsx`) e gravada via função de servidor com validação Zod
- Rotas: `/login`, `/saida` (auxiliar), `/cozinha`, `/limpeza`, `/gestao/*` (produtos, fornecedores, utentes, funcionarios, movimentos)
