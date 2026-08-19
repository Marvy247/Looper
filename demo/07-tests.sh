#!/usr/bin/env bash
# Shot 8 — the test suite.
set -u   # not -e: `loophole check` exits 1 by design when it finds defects
cd "$(dirname "$0")/.."
echo '$ npm test'
echo
npm test 2>&1 | tail -8
