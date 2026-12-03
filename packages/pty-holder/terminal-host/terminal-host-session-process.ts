// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-session-process.ts

import {
  discardStagedStartupCommand,
  type StartupCommandStaging
} from '../upstream/src/shared/shell/launch/startup-command-staging'
import type { TerminalHostSessionCreateDependencies } from './terminal-host-session-create'
import { enumerateDirectoryOnce } from '../permissions/directory-enumeration-probe'
import type { InternalCreateOrAttachOptions } from './terminal-host-agent-session-claim'
import { TerminalAttachCanceledError } from '@loom/pty-holder-protocol/protocol/daemon-errors'
import { sharedPromiseSettlementWaiters } from '../upstream/src/shared/concurrency/promise-settlement-waiters'

export function createSessionExitHandler(
  onSessionExit: TerminalHostSessionCreateDependencies['onSessionExit'],
  sessionId: string,
  generation: string | undefined,
  staging: { current?: StartupCommandStaging }
): () => void {
  return () => {
    discardStagedStartupCommand(staging.current)
    onSessionExit(sessionId, generation)
  }
}

export async function isCwdReadableByThisProcess(
  cwd: string,
  opts: Pick<InternalCreateOrAttachOptions, 'sessionId' | 'cancelSignal'>
): Promise<boolean | null> {
  const outcome = await sharedPromiseSettlementWaiters(enumerateDirectoryOnce(cwd))
    .wait({
      timeoutMs: 1_000,
      signal: opts.cancelSignal,
      createAbortError: () => new TerminalAttachCanceledError(opts.sessionId)
    })
    .catch((error: unknown) => {
      if (error instanceof TerminalAttachCanceledError) {
        throw error
      }
      return null
    })
  return outcome === null ? null : outcome !== 'denied'
}
