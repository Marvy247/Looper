#!/usr/bin/env bash
# Shot 5 — the same engine on real law.
set -u   # not -e: `loophole check` exits 1 by design when it finds defects
cd "$(dirname "$0")/.."
echo '$ loophole check examples/uk-consumer-refunds/ccr-reg-30.loophole.json'
echo
loophole check examples/uk-consumer-refunds/ccr-reg-30.loophole.json \
  | sed -n '/2\. Clauses 30(4) and 30(6)/,/Affects/p'
