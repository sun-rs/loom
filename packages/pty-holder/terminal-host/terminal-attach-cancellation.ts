// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-attach-cancellation.ts

import { TerminalAttachCanceledError } from '@loom/pty-holder-protocol/protocol/daemon-errors'
import { PromiseSettlementWaiters } from '../upstream/src/shared/concurrency/promise-settlement-waiters'

export function waitForTerminalAttachOperation<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
  sessionId: string
): Promise<T> {
  if (!signal) {
    return operation
  }
  return new PromiseSettlementWaiters(operation).wait({
    signal,
    abortInMicrotask: true,
    createAbortError: () => new TerminalAttachCanceledError(sessionId)
  })
}
