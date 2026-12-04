#!/usr/bin/env bash
set -euo pipefail

fixture=$(cd "$(dirname "$0")" && pwd)
experiment=${1:?Pass the fixed Orca spike experiment directory}
tests=(
  db/messages/message-batch-atomicity.test.ts
  db/decision-gates/decision-gate-resolution.test.ts
  mailbox/questions/question-reconcile.invariant.test.ts
  mailbox/structured-pointer/structured-mail-one-turn.test.ts
  mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts
)
for suite in "${tests[@]}"; do
  path="src/main/runtime/orchestration/$suite"
  cmp "$fixture/$path" "$experiment/testsValue/$path"
done
exec "$experiment/run-tests" testsValue "${tests[@]}"
