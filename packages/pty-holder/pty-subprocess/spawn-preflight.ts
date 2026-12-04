// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/pty-subprocess/spawn-preflight.ts

import type * as pty from 'node-pty'
import { statSync } from 'node:fs'
import { release } from 'node:os'
import {
  ensureNodePtySpawnHelperExecutable,
  getNodePtySpawnHelperCandidates
} from '../upstream/src/main/providers/local-pty/local-pty-executable-spawn'
import {
  validateWorkingDirectoryAsync,
  WorkingDirectoryValidationAbortedError
} from '../upstream/src/main/providers/working-directory/validation'
import { resolveSafePtyDefaultCwd } from '../upstream/src/main/providers/working-directory/default-cwd'
import { TerminalAttachCanceledError, DaemonProtocolError } from '@loom/pty-holder-protocol/protocol/daemon-errors'

import { checkDaemonAsyncIo } from '../health/daemon-async-io-probe'

export const PTY_SPAWN_HEALTH_TIMEOUT_MS = 4_000

async function loadNodePty(): Promise<typeof pty> {
  return import('node-pty')
}

function daemonEnvironmentDiagSuffix(): string {
  const version = process.env.CUBE_PTY_APP_VERSION?.trim() || '0.0.0-dev'
  const systemVersion =
    (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion?.() ||
    release()
  return ` (holder: ${version}, arch: ${process.arch}, platform: ${process.platform} ${systemVersion})`
}

function formatMissingDaemonPathError(kind: 'helper' | 'cwd', path: string): DaemonProtocolError {
  const detailName = kind === 'helper' ? 'helper' : 'cwd'
  const step = kind === 'helper' ? 'posix_spawn' : 'daemon_cwd'
  const missingTarget = kind === 'helper' ? 'node-pty install' : 'working directory'
  return new DaemonProtocolError(
    `Daemon's ${missingTarget} is gone (worktree deleted?). Restart the terminal holder. node-pty: ${step} failed: ENOENT (errno 2, No such file or directory) - ${detailName}='${path}'${daemonEnvironmentDiagSuffix()}`
  )
}

function isExistingDirectory(path: string | undefined): path is string {
  if (!path) {
    return false
  }
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function repairDaemonCwd(): string | null {
  const candidates = [process.env.CUBE_PTY_USER_DATA_PATH]
  try {
    candidates.push(resolveSafePtyDefaultCwd())
  } catch {
    // Keep daemon cwd repair best-effort even when no user terminal cwd is safe.
  }
  candidates.push('/')
  for (const candidate of candidates) {
    if (isExistingDirectory(candidate)) {
      try {
        process.chdir(candidate)
        return candidate
      } catch {}
    }
  }
  return null
}

function preflightDaemonCwd(): void {
  let daemonCwd = '<unavailable>'
  try {
    daemonCwd = process.cwd()
    if (isExistingDirectory(daemonCwd)) {
      return
    }
  } catch {
    // Recover below; process.cwd() throws after the original cwd is deleted.
  }
  if (repairDaemonCwd()) {
    return
  }
  throw formatMissingDaemonPathError('cwd', daemonCwd)
}

function preflightMacNodePtySpawnEnvironment(): void {
  if (process.platform !== 'darwin') {
    return
  }
  let candidates: string[]
  try {
    candidates = getNodePtySpawnHelperCandidates()
  } catch {
    throw formatMissingDaemonPathError('helper', '<unresolved>')
  }
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) {
        return
      }
    } catch {}
  }
  throw formatMissingDaemonPathError('helper', candidates[0] ?? '<unresolved>')
}

function preflightUnixPtySpawnEnvironment(): void {
  // Detached daemons can outlive their launch cwd; repair before spawning.
  preflightDaemonCwd()
  preflightMacNodePtySpawnEnvironment()
}

export async function preflightPtySpawn(args: {
  validationCwd: string
  sessionId: string
  signal?: AbortSignal
}): Promise<void> {
  ensureNodePtySpawnHelperExecutable()
  preflightUnixPtySpawnEnvironment()
  try {
    await validateWorkingDirectoryAsync(
      args.validationCwd,
      args.signal ? { signal: args.signal } : {}
    )
  } catch (error) {
    if (error instanceof WorkingDirectoryValidationAbortedError) {
      throw new TerminalAttachCanceledError(args.sessionId)
    }
    throw error
  }
}

export class PtySpawnHealthTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`PTY spawn health check timed out after ${timeoutMs}ms`)
    this.name = 'PtySpawnHealthTimeoutError'
  }
}

export function formatPtySpawnError(err: unknown, shellPath: string, spawnCwd: string): Error {
  const message = err instanceof Error ? err.message : String(err)
  const formatted = new DaemonProtocolError(
    `Daemon failed to spawn shell "${shellPath}" with cwd "${spawnCwd}": ${message}${daemonEnvironmentDiagSuffix()}`
  )
  if (err instanceof Error && err.stack) {
    formatted.stack = err.stack
  }
  return formatted
}

export async function runPtySpawnHealthProbe(
  timeoutMs = PTY_SPAWN_HEALTH_TIMEOUT_MS
): Promise<void> {
  if ((await checkDaemonAsyncIo()).state === 'stalled') {
    throw new DaemonProtocolError(
      'Terminal daemon asynchronous I/O is stalled; restart the terminal daemon.'
    )
  }
  const cwd = isExistingDirectory(process.env.CUBE_PTY_USER_DATA_PATH)
    ? process.env.CUBE_PTY_USER_DATA_PATH
    : resolveSafePtyDefaultCwd()
  const command = { file: '/bin/sh', args: ['-c', 'exit 0'] }
  let proc: pty.IPty
  try {
    const env: Record<string, string> = { TERM: 'xterm-256color' }
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        env[key] = value
      }
    }
    const nodePty = await loadNodePty()
    proc = nodePty.spawn(command.file, command.args, {
      name: 'xterm-256color', cols: 2, rows: 1, cwd, env
    })
  } catch (err) {
    throw formatPtySpawnError(err, command.file, cwd)
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false
    let exitDisposable: { dispose(): void } | undefined
    const finish = (error?: Error, opts?: { kill?: boolean }): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      exitDisposable?.dispose()
      if (opts?.kill) {
        try {
          proc.kill()
        } catch {}
      }
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const timer = setTimeout(() => {
      finish(new PtySpawnHealthTimeoutError(timeoutMs), { kill: true })
    }, timeoutMs)
    exitDisposable = proc.onExit(({ exitCode }) => {
      if (exitCode === 0) {
        finish()
      } else {
        finish(new Error(`PTY spawn health check exited with code ${exitCode}`))
      }
    })
  })
}

export function preflightPtySpawnHealth(): boolean {
  ensureNodePtySpawnHelperExecutable()
  preflightUnixPtySpawnEnvironment()
  return true
}
