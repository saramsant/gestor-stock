#!/bin/sh
# Testes da base de dados (pgTAP) contra o Supabase local.
#   Pré-requisito: npx supabase@2 start   (ver README)
#   Uso: bun run test:db          — corre todos os testes
#        bun run test:db --reset  — recria a base local com as migrações antes de testar
# Os testes marcados com todo() descrevem correções ainda por fazer (docs/PLANO-CORRECOES.md):
# não fazem falhar a execução, mas são listados no fim, por fase.
set -e
cd "$(dirname "$0")/.."

if [ "$1" = "--reset" ]; then
  npx -y supabase@2 db reset --no-seed >/dev/null
fi

OUT=$(mktemp)
trap 'rm -f "$OUT"' EXIT
STATUS=0
npx -y supabase@2 test db >"$OUT" 2>&1 || STATUS=$?

grep -v -E "new version of Supabase CLI|recommend updating" "$OUT" | grep -v -E "^# Failed \(TODO\)|^#\s+(have|want|caught|wanted):" || true

TODOS=$(grep -c "^# Failed (TODO)" "$OUT" || true)
if [ "${TODOS:-0}" -gt 0 ]; then
  echo
  echo "Correções pendentes (todo que ainda falham): $TODOS"
  grep "^# Failed (TODO)" "$OUT" | sed -E 's/^# Failed \(TODO\) test [0-9]+: "(.*)"$/  - \1/'
fi
exit $STATUS
