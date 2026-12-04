#!/usr/bin/env bash
set -euo pipefail

fixture=$(cd "$(dirname "$0")" && pwd)
experiment=${1:?Pass the fixed Orca spike experiment directory}
tests=(
  db/dispatch-context/db-task-dispatch-invariant.test.ts
  db/dispatch-context/db-task-dispatch-races.test.ts
  workers/turn-stops/worker-turn-stop-report.test.ts
)
for suite in "${tests[@]}"; do
  path="src/main/runtime/orchestration/$suite"
  cmp "$fixture/$path" "$experiment/testsValue/$path"
done
exec "$experiment/run-tests" testsValue "${tests[@]}"
