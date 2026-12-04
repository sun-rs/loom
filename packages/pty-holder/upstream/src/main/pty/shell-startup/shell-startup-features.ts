// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/shell-startup/shell-startup-features.ts


// Wrappers consume the feature env before user config so children cannot inherit the selection.

export const SHELL_STARTUP_FEATURE_ENV = 'CUBE_PTY_SHELL_FEATURES'

export const SHELL_STARTUP_FEATURES = [
  'history',
  'markers',
  'ready',
  'identity',
  'startup'
] as const

export type ShellStartupFeature = (typeof SHELL_STARTUP_FEATURES)[number]

export type ShellStartupFeatureInput = {
  shellPath: string
  /** Use the spawn environment, never process.env. */
  env: Record<string, string | undefined>
  hasStartupCommand: boolean
  /** Delivery waits for the wrapper's OSC 777 marker. */
  waitsForShellReady: boolean
  emitsStartupIdentity: boolean
}

function shellName(shellPath: string): string {
  return shellPath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
}

// Ignore inherited feature selections; derive this launch from its own intent.
export function selectShellStartupFeatures(input: ShellStartupFeatureInput): ShellStartupFeature[] {
  const wrappedBefore = input.hasStartupCommand
  const ready = input.waitsForShellReady
  // System zshrc overwrites HISTFILE; bash needs no wrapper for history alone.
  const history =
    shellName(input.shellPath) === 'zsh' && (Boolean(input.env.CUBE_PTY_HISTFILE) || wrappedBefore)

  const features: ShellStartupFeature[] = []
  if (history) {
    features.push('history')
  }
  // History-only panes must not gain command-marker output.
  if (wrappedBefore) {
    features.push('markers')
  }
  if (ready) {
    features.push('ready')
  }
  if (input.emitsStartupIdentity) {
    features.push('identity')
  }
  return features
}

export function encodeShellStartupFeatures(features: readonly ShellStartupFeature[]): string {
  return features.join(',')
}
