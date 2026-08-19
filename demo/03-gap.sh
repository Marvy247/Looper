#!/usr/bin/env bash
# Shot 3 — the silence after day 30.
set -u   # not -e: `loophole check` exits 1 by design when it finds defects
cd "$(dirname "$0")/.."
echo '$ loophole check ... | sed -n "/^GAPS/,/Affects/p"'
echo
loophole check examples/retailer-returns/northwind-returns.loophole.json | sed -n '/^GAPS/,/Affects/p'
