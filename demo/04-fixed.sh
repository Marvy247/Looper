#!/usr/bin/env bash
# Shot 4 — the same policy, amended. THE most important shot.
set -u   # not -e: `loophole check` exits 1 by design when it finds defects
cd "$(dirname "$0")/.."

echo '--- the amended clauses ---'
grep -nE '^(2\.4|3\.2|4\.1|5\.1|6\.1) ' examples/retailer-returns/source/northwind-returns-policy-amended.txt
echo
echo '$ loophole check examples/retailer-returns/northwind-returns-amended.loophole.json'
echo
loophole check examples/retailer-returns/northwind-returns-amended.loophole.json | head -12
set +e
loophole check examples/retailer-returns/northwind-returns-amended.loophole.json >/dev/null 2>&1
after=$?
loophole check examples/retailer-returns/northwind-returns.loophole.json >/dev/null 2>&1
before=$?
set -e
echo
echo "exit code before the fix: $before        exit code after the fix: $after"
