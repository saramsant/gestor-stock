#!/bin/sh
# Corre os testes E2E: arranca o simulador e o servidor (se não estiverem a correr),
# recria a base local antes de cada ficheiro e pára no fim o que arrancou.
#   sh e2e/run.sh            — todos
#   sh e2e/run.sh r4         — só e2e/r4.mjs
cd "$(dirname "$0")" || exit 1
[ -d node_modules ] || bun install >/dev/null || exit 1
LOG=$(mktemp -d)
STARTED=""
trap 'for p in $STARTED; do pkill -P $p 2>/dev/null; kill $p 2>/dev/null; done' EXIT
if ! curl -s -m 2 http://127.0.0.1:5398/log >/dev/null; then
  node mock-server.mjs >"$LOG/mock.log" 2>&1 & STARTED="$STARTED $!"
fi
if ! curl -s -m 2 -o /dev/null http://localhost:5310/login; then
  sh dev.sh >"$LOG/dev.log" 2>&1 & STARTED="$STARTED $!"
  curl -s -o /dev/null --retry 60 --retry-delay 2 --retry-connrefused http://localhost:5310/login || { echo "servidor não arrancou (ver $LOG/dev.log)"; exit 1; }
fi
TESTS=${1:-"r1 r2 r3 r4 r5 r6 r7"}
FAIL=0
for t in $TESTS; do
  echo "=== $t"
  sh seed.sh >/dev/null || exit 1
  node "$t.mjs" || FAIL=1
done
exit $FAIL
