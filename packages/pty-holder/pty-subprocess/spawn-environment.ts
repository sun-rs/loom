// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/pty-subprocess/spawn-environment.ts

import { stripInheritedBuildModeEnv } from '../upstream/src/main/pty/shell-startup/build-mode-env'
import { dropIncoherentCondaActivationEnv } from '../upstream/src/main/pty/shell-startup/conda-activation-env'
import { removeInheritedNoColor } from '../upstream/src/main/pty/shell-startup/terminal-color-env'
import {
  gitCredentialPromptGuardEnv,
  mergeGitConfigEnvProtocol
} from '../upstream/src/shared/git/commands/git-credential-prompt-env'
import { expandWindowsPathEnvironmentVariables } from '../upstream/src/shared/shell/launch/windows-environment-expansion'
import type { TuiAgent } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/catalog/tui-agent'
import { applyScrubSafeAgentEnvAliases } from '../upstream/src/shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import type { PtySubprocessOptions } from './pty-subprocess'
import { stripInheritedAgentSessionEnv } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/startup/parent-agent-session-env'

const WINDOWS_PATH_ENV_KEY_RE = /^path$/i

function composeGuardedDaemonGitConfigEnv(
  env: Record<string, string>,
  launchAgent: TuiAgent | undefined
): void {
  if (launchAgent === undefined) {
    return
  }
  // Apply the guard after the inherited-env merge so it reflects the pane's final askpass values.
  Object.assign(env, gitCredentialPromptGuardEnv(env, process.platform))
}

function deleteRequestedDaemonEnvKeys(
  env: Record<string, string>,
  keys: readonly string[] | undefined
): void {
  for (const key of keys ?? []) {
    delete env[key]
  }
}

/** Removes the second PATH key only when the daemon's env merge created it. */
function collapseWindowsPathEnvKeys(
  env: Record<string, string>,
  requestedEnv: Record<string, string> | undefined
): void {
  if (process.platform !== 'win32') {
    return
  }
  const pathKeys = Object.keys(env).filter((key) => WINDOWS_PATH_ENV_KEY_RE.test(key))
  if (pathKeys.length < 2) {
    return
  }
  // A single explicit PATH spelling is authoritative; otherwise preserve inherited keys.
  const requestedKeys = requestedEnv
    ? Object.keys(requestedEnv).filter((key) => WINDOWS_PATH_ENV_KEY_RE.test(key))
    : []
  if (requestedKeys.length !== 1) {
    return
  }
  const survivingKey = requestedKeys[0]
  if (!survivingKey || env[survivingKey] === undefined) {
    return
  }
  for (const key of pathKeys) {
    if (key !== survivingKey) {
      delete env[key]
    }
  }
}

/** A persistent daemon's inherited environment cannot supply ownership for a new pane. */
export function createDaemonPtyEnvironment(opts: PtySubprocessOptions): Record<string, string> {
  const inheritedEnv = stripInheritedBuildModeEnv(process.env)
  const env: Record<string, string> = {
    ...mergeGitConfigEnvProtocol(inheritedEnv, opts.env),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_HYPERLINK: '1'
  } satisfies Record<string, string>
  stripInheritedAgentSessionEnv(env, { launchEnv: opts.env, envToDelete: opts.envToDelete })
  composeGuardedDaemonGitConfigEnv(env, opts.launchAgent)
  for (const key of ['CUBE_PTY_PANE_KEY', 'CUBE_PTY_AGENT_HOOK_ENDPOINT', 'CUBE_PTY_AGENT_LAUNCH_TOKEN', 'CUBE_PTY_HISTFILE']) {
    if (opts.env?.[key] === undefined) {
      delete env[key]
    }
  }
  deleteRequestedDaemonEnvKeys(env, opts.envToDelete)
  applyScrubSafeAgentEnvAliases(env)
  if (opts.env?.TERM) {
    env.TERM = opts.env.TERM
  }
  removeInheritedNoColor(env)
  env.LANG ??= 'en_US.UTF-8'
  return env
}

/** Platform launch preparation must not undo the caller's explicit environment deletions. */
export function rescrubDaemonPtyEnvironment(
  env: Record<string, string>,
  opts: PtySubprocessOptions
): void {
  deleteRequestedDaemonEnvKeys(env, opts.envToDelete)
  if (opts.env?.TERM) {
    env.TERM = opts.env.TERM
  }
}

/** Shell preparation can restore ambient state, so pane isolation is enforced again here. */
export function finalizeDaemonPtyEnvironment(
  env: Record<string, string>,
  requestedEnv: Record<string, string> | undefined,
  envToDelete?: readonly string[]
): void {
  stripInheritedAgentSessionEnv(env, { launchEnv: requestedEnv, envToDelete })
  expandWindowsPathEnvironmentVariables(env)
  collapseWindowsPathEnvKeys(env, requestedEnv)
  dropIncoherentCondaActivationEnv(env, process.platform)
}
