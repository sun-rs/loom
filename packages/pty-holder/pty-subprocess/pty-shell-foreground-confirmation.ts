// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/pty-subprocess/pty-shell-foreground-confirmation.ts

import type * as pty from 'node-pty'
import { ptyShellProcessId } from '../upstream/src/main/windows/windows-pty-job'
import { confirmShellForegroundProcess } from '../upstream/src/main/providers/foreground/agent-process'
import { readWindowsPtyJobProcessIds } from '../upstream/src/main/providers/foreground/windows/pty-job-membership'

/** Require fresh execution-host inspection; cached foreground state is insufficient. */
export async function confirmPtyShellForeground(args: {
  process: pty.IPty
  shellPath: string | undefined
  isDead: () => boolean
}): Promise<boolean> {
  if (args.isDead() || !args.process.pid) {
    return false
  }
  const confirmed = await confirmShellForegroundProcess(
    ptyShellProcessId(args.process),
    args.shellPath,
    process.platform === 'win32'
      ? { readWindowsPtyJobProcessIds: () => readWindowsPtyJobProcessIds(args.process) }
      : {}
  )
  return !args.isDead() && confirmed
}
