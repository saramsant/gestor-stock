#!/bin/sh
# Servidor de desenvolvimento para os testes (porta 5310), só contra o Supabase local e o simulador.
cd "$(dirname "$0")/.." || exit 1
. e2e/local-env.sh || exit 1
exec node_modules/.bin/vite dev --port 5310 --strictPort
