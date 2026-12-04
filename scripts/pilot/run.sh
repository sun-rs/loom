#!/bin/sh
set -eu
exec /opt/homebrew/bin/node "$(dirname "$0")/pilot.mjs" "${1:-start}"
