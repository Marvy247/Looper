#!/usr/bin/env bash
# Shot 6 — why the quotes can be trusted.
set -u   # not -e: `loophole check` exits 1 by design when it finds defects
cd "$(dirname "$0")/.."
echo 'One word of one quoted clause was changed in this copy of the model.'
echo
echo '$ loophole check /tmp/tampered.json'
echo
set +e
loophole check /tmp/tampered.json
echo
echo "exit code: $?"
