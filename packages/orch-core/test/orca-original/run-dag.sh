#!/usr/bin/env bash
set -euo pipefail

fixture=$(cd "$(dirname "$0")" && pwd)
experiment=$(cd "${1:?Pass the fixed Orca spike experiment directory}" && pwd)
suite=src/main/runtime/orchestration/db/orchestration-db-perf-contracts.performance.test.ts
pin=665ee162a15a52f8238d81194b4689cdb9895ab6
git --git-dir="$experiment/upstream.git" show "$pin:$suite" | cmp - "$fixture/$suite"

scratch=$(mktemp -d "${TMPDIR:-/tmp}/orch-dag-orca.XXXXXX")
scratch=$(cd "$scratch" && pwd -P)
trap 'rm -rf "$scratch"' EXIT
cp -cR "$experiment/source" "$scratch/source"
cp -cR "$experiment/tooling" "$scratch/tooling"
mkdir -p "$scratch/node24/bin" "$scratch/home" "$scratch/tmp"
cp -c "$experiment/node24/bin/node" "$scratch/node24/bin/node"
ln -s "$scratch/tooling/node_modules" "$scratch/source/node_modules"
sed "s|$experiment/testsValue|$scratch/source|g" "$experiment/testsValue/vitest.config.mts" > "$scratch/source/vitest.config.mts"
cp "$fixture/$suite" "$scratch/source/$suite"

cd "$scratch/source"
env -i PATH=/usr/bin:/bin HOME="$scratch/home" TMPDIR="$scratch/tmp" LANG=en_US.UTF-8 CI=1 \
  ORCA_VITEST_RUNTIME=node GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
  /usr/bin/sandbox-exec -D "SPIKE=$scratch" -f "$experiment/test.sb" \
  "$scratch/node24/bin/node" node_modules/vitest/vitest.mjs run --config vitest.config.mts "$suite"
