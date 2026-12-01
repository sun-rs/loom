#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf '%s\n' 'Usage: scripts/verify-cli-launch-1.sh /absolute/project' >&2
  exit 2
fi
case "$1" in
  /*) ;;
  *) printf '%s\n' 'Pass an absolute Loom project path.' >&2; exit 2 ;;
esac

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
loom="$root/bin/loom"
project=$1
cd "$project"

printf '%s\n' 'Use a project with a configured agy account and signed-in Codex and Claude.'
if [ -n "${HC_TERMINAL_ID:-}" ]; then
  printf '%s\n' 'Each CLI should open in this pane. Exit each normally to run the next check.'
else
  printf '%s\n' 'Each CLI should create one pane in 用户. Record the three terminal addresses.'
fi

"$loom" --project "$project" codex --no-alt-screen
"$loom" --project "$project" claude --prompt-suggestions off
"$loom" --project "$project" agy --sandbox

cat <<'EOF'
Verify Codex started with --no-alt-screen, Claude with --prompt-suggestions off
through CCP, and agy with --sandbox. The agy account report should show the
observed and configured accounts when present, and leave the session running.
Confirm the three sessions are absent from the project's Loom role listing.
Exit each test CLI normally. For newly created panes, use hc get ADDRESS to
check state, then hc rm ADDRESS for each finished test pane. If a test pane is
still live and can't exit normally, use hc kill ADDRESS before removing it.
EOF
