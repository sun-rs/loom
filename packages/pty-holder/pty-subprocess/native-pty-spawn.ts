// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/pty-subprocess/native-pty-spawn.ts

import type { PtyCreationDisposition } from '../upstream/src/shared/terminal/pty/lifecycle/pty-creation-disposition'
import type { TerminalCreationWork } from '../terminal-host/terminal-creation-work'
import { createDaemonPtyPhysicalOwner } from './daemon-pty-physical-owner'
import type { DaemonPtyPhysicalOwner } from './subprocess-handle'
import { dropInheritedNiceBoost } from '../upstream/src/packages/process-host/src/native-process-spawn'
import type * as pty from 'node-pty'
import {
  hostReportsChildExitStatus,
  wrapShellSpawnForMacosTccAttribution
} from '../upstream/src/main/providers/shell-launch/macos/tcc-login-shell'
import { wrapPtySpawnInTerminalScope } from '../process-scopes/terminal-scopes-runtime'

async function loadNodePty(): Promise<typeof pty> {
  return import('node-pty')
}

export type DisposableNativePty = pty.IPty & {
  destroy?: () => void
  signalProcess?: (signal: string) => void
  // node-pty emits these when its master stream retires; writes then become silent no-ops.
  on?: (event: 'close' | 'error', listener: (error?: unknown) => void) => void
  // False once node-pty's _close() retired the master; Windows never emits 'close' for that.
  _writable?: boolean
}

export type SpawnedDaemonPty = {
  process: pty.IPty
  physicalOwner?: DaemonPtyPhysicalOwner
  shellPath: string
  spawnCwd: string
  /** False when a wrapper owns the reported status, so no exit code may be read from it. */
  reportsChildExitStatus: boolean
}

export async function spawnNativeDaemonPty(args: {
  creationWork?: TerminalCreationWork
  shellPath: string
  shellArgs: string[]
  spawnCwd: string
  env: Record<string, string>
  cols: number
  rows: number
  signal?: AbortSignal
  assertCreateAllowed?: () => void
  onMacosTccSpawnStrategy?: (strategy: 'wrapped' | 'direct') => void
}): Promise<SpawnedDaemonPty> {
  let reportsChildExitStatus = true
  let unpublishedOwner: DaemonPtyPhysicalOwner | undefined
  const spawnOnce = async (
    shellPath: string,
    shellArgs: string[],
    cwd: string
  ): Promise<{ proc: pty.IPty; physicalOwner: DaemonPtyPhysicalOwner }> => {
    args.signal?.throwIfAborted()
    const tcc = wrapShellSpawnForMacosTccAttribution(shellPath, shellArgs, args.env)
    const wrapped = wrapPtySpawnInTerminalScope(tcc.file, tcc.args, args.env)
    const nodePty = await loadNodePty()
    args.signal?.throwIfAborted()
    args.assertCreateAllowed?.()
    const attempt = Promise.withResolvers<PtyCreationDisposition>()
    args.creationWork?.join(attempt.promise)
    let proc: pty.IPty
    try {
      proc = nodePty.spawn(wrapped.file, wrapped.args, {
        name: args.env.TERM ?? 'xterm-256color',
        cols: args.cols,
        rows: args.rows,
        cwd,
        env: wrapped.env
      })
      // Linux-only, and an older process-host left by a partial update lacks it (#51055).
      if (process.platform === 'linux') {
        dropInheritedNiceBoost(proc.pid)
      }
    } catch (error) {
      attempt.resolve({ kind: 'failed', completion: Promise.resolve() })
      throw error
    }
    const physical = createDaemonPtyPhysicalOwner(proc)
    unpublishedOwner = physical
    attempt.resolve({
      kind: 'physical',
      completion: physical.completion,
      exitCode: physical.exitCode,
      recover: physical.recover
    })
    physical.observeExit()
    reportsChildExitStatus = hostReportsChildExitStatus(tcc.file)
    try {
      args.onMacosTccSpawnStrategy?.(tcc.file === shellPath ? 'direct' : 'wrapped')
    } catch {
      /* Diagnostics cannot revoke an owned child. */
    }
    return { proc, physicalOwner: physical }
  }
  try {
    const spawned = await spawnOnce(args.shellPath, args.shellArgs, args.spawnCwd)
    return {
      process: spawned.proc,
      physicalOwner: spawned.physicalOwner,
      shellPath: args.shellPath,
      spawnCwd: args.spawnCwd,
      reportsChildExitStatus
    }
  } catch (primaryErr) {
    // A returned predecessor stays owned until exit, including failed observer/startup setup.
    await unpublishedOwner?.recover()
    args.signal?.throwIfAborted()
    throw primaryErr
  }
}
