// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/sessions/session-initial-output.ts

import {
  resolveUnreportedExitCause,
  type TerminalExitCause
} from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { SessionOptions } from './session-options'

export function createSessionInitialOutput({
  sessionId,
  reportReadinessEvent
}: Pick<SessionOptions, 'sessionId' | 'reportReadinessEvent'>) {
  return {
    resolveExit(
      code: number,
      cause: TerminalExitCause | undefined,
      incarnationId: string
    ): TerminalExitCause {
      const resolved = cause ?? resolveUnreportedExitCause(code)
      if (resolved.kind === 'exited' && resolved.initialOutputDiagnostic) {
        try {
          reportReadinessEvent?.('session-initial-output-diagnostic', {
            sessionId,
            incarnationId,
            code,
            diagnostic: resolved.initialOutputDiagnostic
          })
        } catch {
          // A diagnostic sink cannot change process settlement.
        }
      }
      return resolved
    }
  }
}
