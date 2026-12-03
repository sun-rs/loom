// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/observability/session-exit-log-fields.ts

import type { TerminalExitCause } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/terminal-exit-cause'

/** node-pty reports code 0 for signal deaths, so `session-exited` needs the cause to tell them from clean exits. */
export function sessionExitCauseLogFields(
  cause: TerminalExitCause | undefined
): Record<string, string | number> {
  if (!cause) {
    return {}
  }
  if (cause.kind === 'signaled') {
    return { cause: cause.kind, signal: cause.signal }
  }
  return cause.kind === 'unknown'
    ? { cause: cause.kind, reason: cause.reason }
    : { cause: cause.kind }
}
