#!/usr/bin/env bash
# Run once before recording. Builds the project, puts `loophole` on PATH, and prepares the
# tampered file used in shot 6.
# No pipefail: `loophole check` exits 1 by design when it finds defects, so a pipeline like
# `loophole check ... | grep -q ...` must be judged by grep's result, not loophole's.
set -eu
cd "$(dirname "$0")/.."

echo "Installing and building..."
npm install --silent
npm run build --silent

echo "Linking the loophole command..."
npm link --silent

echo "Preparing the tampered model for shot 6..."
cp examples/retailer-returns/northwind-returns.loophole.json /tmp/tampered.json
sed -i 's/2.2 Refunds are issued to the original payment method./2.2 Refunds are issued to store credit only./' /tmp/tampered.json

echo
echo "Checking every shot works..."
fail=0
check() { if eval "$1" >/dev/null 2>&1; then echo "  ok   $2"; else echo "  FAIL $2"; fail=1; fi; }

check "command -v loophole" "loophole is on PATH"
check "loophole check examples/retailer-returns/northwind-returns.loophole.json | grep -q 'CONTRADICTIONS (5)'" "shot 2: five contradictions"
check "loophole check examples/retailer-returns/northwind-returns.loophole.json | grep -q 'Nothing determines'" "shot 3: the gap"
check "loophole check examples/retailer-returns/northwind-returns-amended.loophole.json | grep -q 'RESOLVED OVERLAPS (5)'" "shot 4: five resolved overlaps"
check "loophole check examples/uk-consumer-refunds/ccr-reg-30.loophole.json | grep -q 'the first of the goods'" "shot 5: the statutory contradiction"
check "loophole check /tmp/tampered.json 2>&1 | grep -q quoteMismatch" "shot 6: tamper detection"
check "test -f .kiro/agents/loophole.json" "shot 7: the Kiro agent config"

echo
if [ "$fail" -eq 0 ]; then
  echo "All shots ready. Clear your terminal and start recording."
else
  echo "Something is not ready. Fix the FAIL lines above before recording."
  exit 1
fi
