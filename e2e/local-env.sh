#!/bin/sh
# Variáveis do servidor para os testes: Supabase LOCAL (supabase status) + simulador.
# Nunca usa o .env do projeto (aponta para o Supabase remoto). Usar com:  . e2e/local-env.sh
# (Sem cd: a CLI do Supabase encontra o projeto a partir da pasta atual, dentro do repositório.)
eval "$(npx -y supabase@2 status -o env 2>/dev/null | grep -E '^(API_URL|PUBLISHABLE_KEY|SECRET_KEY)=')"
case "$API_URL" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo "Recusado: o Supabase local não está a correr (npx supabase@2 start)." >&2; exit 1 ;;
esac
export SUPABASE_URL="$API_URL" SUPABASE_PUBLISHABLE_KEY="$PUBLISHABLE_KEY" SUPABASE_SERVICE_ROLE_KEY="$SECRET_KEY"
export VITE_SUPABASE_URL="$API_URL" VITE_SUPABASE_PUBLISHABLE_KEY="$PUBLISHABLE_KEY" VITE_SUPABASE_PROJECT_ID=local
export ANTHROPIC_API_KEY=test-key ANTHROPIC_BASE_URL=http://127.0.0.1:5398
export WHATSAPP_TOKEN=test-wa-token WHATSAPP_PHONE_NUMBER_ID=123456 WHATSAPP_API_BASE=http://127.0.0.1:5398/wa
