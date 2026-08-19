#!/usr/bin/env bash
# Shot 2 — the first contradiction, with both clauses quoted.
set -u   # not -e: `loophole check` exits 1 by design when it finds defects
cd "$(dirname "$0")/.."
echo '$ loophole check examples/retailer-returns/northwind-returns.loophole.json'
echo
loophole check examples/retailer-returns/northwind-returns.loophole.json | head -20
