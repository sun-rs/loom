// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/pty-subprocess/shell-launch-plan.ts

import { seedStartupPromptSuppressionEnv } from '../upstream/src/main/pty/shell-startup/shell-startup-prompt-suppression-env'
import {
  resolveSafePtyDefaultCwd,
  assertSafeAgentStartupCwd
} from '../upstream/src/main/providers/working-directory/default-cwd'
import { resolveUnixShellPath } from '../upstream/src/main/providers/local-pty/local-pty-executable-spawn'
import { selectShellStartupFeatures, SHELL_STARTUP_FEATURE_ENV } from '../upstream/src/main/pty/shell-startup/shell-startup-features'
import {
  recognizeAgentProcessFromCommandLine,
  type RecognizedAgentProcess
} from '@loom/pty-holder-protocol/upstream/src/shared/agent-status/process/agent-process-recognition'
import { getShellLaunchConfig, resolvePtyShellPath } from '../shell-readiness/shell-ready'
import { finalizeDaemonPtyEnvironment, rescrubDaemonPtyEnvironment } from './spawn-environment'
import type { PtySubprocessOptions } from './pty-subprocess'

export type PtyShellLaunchPlan = {
  shellPath: string
  shellArgs: string[]
  spawnCwd: string
  validationCwd: string
  startupAgentRecognition: RecognizedAgentProcess | null
}

export function createPtyShellLaunchPlan(
  opts: PtySubprocessOptions,
  env: Record<string, string>
): PtyShellLaunchPlan {
  let shellPath = opts.shellOverride || resolvePtyShellPath(env)
  const startupAgentRecognition = recognizeAgentProcessFromCommandLine(opts.command)
  const requestedCwd = opts.cwd || resolveSafePtyDefaultCwd()
  if (opts.command && startupAgentRecognition) {
    assertSafeAgentStartupCwd(requestedCwd, opts.command)
  }
  rescrubDaemonPtyEnvironment(env, opts)
  const preferredShellPath = shellPath
  shellPath = resolveUnixShellPath(shellPath)
  if (shellPath !== preferredShellPath) {
    env.SHELL = shellPath
    console.warn(
      `[daemon/pty] Preferred shell "${preferredShellPath}" is unavailable, fell back to "${shellPath}"`
    )
  }
  const waitsForShellReady = Boolean(opts.command)
  delete env[SHELL_STARTUP_FEATURE_ENV]
  const userShellArgs = !opts.command && !opts.launchAgent ? opts.terminalShellArgs : undefined
  const shellLaunch = getShellLaunchConfig(
    shellPath,
    selectShellStartupFeatures({
      shellPath,
      env,
      hasStartupCommand: Boolean(opts.command),
      waitsForShellReady,
      emitsStartupIdentity: waitsForShellReady
    }),
    {
      hasStartupCommand: Boolean(opts.command),
      inheritedXdgDataDirs: env.XDG_DATA_DIRS,
      shellArgs: userShellArgs
    }
  )
  Object.assign(env, shellLaunch.env)
  const shellArgs = userShellArgs ?? shellLaunch.args ?? ['-l']

  seedStartupPromptSuppressionEnv(env, {
    hasStartupCommand: Boolean(opts.command),
    shellPath,
    envToDelete: opts.envToDelete
  })
  finalizeDaemonPtyEnvironment(env, opts.env, opts.envToDelete)

  return {
    shellPath,
    shellArgs,
    spawnCwd: requestedCwd,
    validationCwd: requestedCwd,
    startupAgentRecognition
  }
}
