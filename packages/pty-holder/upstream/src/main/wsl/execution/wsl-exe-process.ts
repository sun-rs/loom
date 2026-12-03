// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/wsl/execution/wsl-exe-process.ts

import { runProcess } from '../../../packages/process-host/src/run-process'
import type { ProcessResult, ProcessSpec } from '../../../packages/process-host/src/process-spec'
import { windowsSystem32Binary } from '../../../packages/process-host/src/windows-system-binary'
import { resolveWslInteropSpawnCwd } from './wsl-interop-spawn-directory'

export const WSL_PROBE_TIMEOUT_MS = 5000

export async function runWslExe(
  args: string[],
  env?: NodeJS.ProcessEnv,
  timeoutMs = WSL_PROBE_TIMEOUT_MS
): Promise<string> {
  return wslExeStdout(await runProcess(wslExeProcessSpec(args, timeoutMs, env)))
}

export function wslExeProcessSpec(
  args: readonly string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv
): ProcessSpec {
  // Deleted inherited worktree cwd also produces ENOENT, which must not mean WSL is absent.
  return {
    program: windowsSystem32Binary('wsl.exe'),
    args,
    env,
    timeoutMs,
    cwd: resolveWslInteropSpawnCwd()
  }
}

export function wslExeFailure(result: ProcessResult): string | null {
  if (result.code === 0) {
    return null
  }
  return result.timedOut
    ? 'wsl.exe timed out'
    : `wsl.exe exited with ${result.code ?? result.signal}`
}

export function wslExeStdout(result: ProcessResult): string {
  const failure = wslExeFailure(result)
  if (failure) {
    throw new Error(failure)
  }
  return result.stdout
}
