#!/bin/sh
set -eu
target=/Users/sun/Code/solars
metadata=$(/usr/bin/git --no-optional-locks -C "$target" rev-parse --path-format=absolute --git-common-dir)
# The Solars pilot deliberately admits only this clone with local Git metadata.
test "$metadata" = "$target/.git"
script="$(dirname "$0")/pilot.mjs"
profile="(version 1) (allow default) (deny file-write* (subpath \"$target\"))"
exec /usr/bin/sandbox-exec -p "$profile" /opt/homebrew/bin/node "$script" "${1:-start}"
