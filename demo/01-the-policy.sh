#!/usr/bin/env bash
# Shot 1 — show the policy a human would read.
set -u   # not -e: `loophole check` exits 1 by design when it finds defects
cd "$(dirname "$0")/.."
echo '$ cat examples/retailer-returns/source/northwind-returns-policy.txt'
echo
cat examples/retailer-returns/source/northwind-returns-policy.txt
