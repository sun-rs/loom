#!/bin/sh
set -eu
target=/Users/sun/Code/solars
metadata=$(/usr/bin/git --no-optional-locks -C "$target" rev-parse --path-format=absolute --git-common-dir)
# The Solars pilot deliberately admits only this clone with local Git metadata.
test "$metadata" = "$target/.git"
script="$(dirname "$0")/pilot.mjs"
# Role processes apply their own narrower profiles. A parent Seatbelt
# profile prevents the role launchers from installing those profiles on macOS.
exec /opt/homebrew/bin/node "$script" "${1:-start}"
