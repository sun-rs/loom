// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-launched-child-spawn.ts

import { forkProcess, type ForkSpec } from '../upstream/src/packages/process-host/src/fork-process'
import type { ChildProcess } from 'node:child_process'

// Idle terminal polling churns short-lived strings; uncapped, V8 grows the young generation to 64 MB semispaces (~120 MB resident).
export const DAEMON_V8_FLAGS = ['--max-semi-space-size=4'] as const

export type DaemonChildSpawnOptions = {
  entryPath: string
  userDataPath: string
  socketPath: string
  tokenPath: string
  pidPath: string
  launchNonce: string
  appVersion?: string
  startupTimeoutMs?: number
}

export function buildDaemonScriptArgs(
  options: DaemonChildSpawnOptions,
  spawnerExecPath = process.execPath
): string[] {
  const { socketPath, tokenPath, pidPath, launchNonce, entryPath, appVersion } = options
  return [
    '--socket', socketPath,
    '--token', tokenPath,
    '--pid-record', pidPath,
    '--launch-nonce', launchNonce,
    '--entry-path', entryPath,
    ...(appVersion ? ['--app-version', appVersion] : []),
    '--spawner-exec-path', spawnerExecPath
  ]
}

/** Launch the versioned Node entry independently of the caller, with temporary readiness IPC. */
export function spawnDaemonChildProcess(options: DaemonChildSpawnOptions): ChildProcess {
  const scriptArgs = buildDaemonScriptArgs(options)
  const childOptions: Pick<ForkSpec, 'cwd' | 'detached' | 'stdio'> = {
    cwd: options.userDataPath,
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  }
  return forkProcess({
    ...childOptions,
    modulePath: options.entryPath,
    args: scriptArgs,
    execArgv: [...DAEMON_V8_FLAGS],
    env: { ...process.env, CUBE_PTY_USER_DATA_PATH: options.userDataPath }
  })
}
