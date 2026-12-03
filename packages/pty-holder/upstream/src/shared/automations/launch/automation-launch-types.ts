// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/automations/launch/automation-launch-types.ts

import type { AgentChoicePatch } from '../../agent-launch/choices/agent-launch-choices'

export type AutomationLaunchPreferences = Omit<AgentChoicePatch, 'permissionMode'> & {
  permissionMode?: Exclude<AgentChoicePatch['permissionMode'], 'default'>
}
export type AutomationLaunchSetup = {
  surface?: 'chat' | 'terminal'
  extraAgentArgs?: string
  launchPreferences?: AutomationLaunchPreferences
  agentArgs?: string | null
}

export type AutomationArgumentEdit =
  | { kind: 'value'; value: string }
  | { kind: 'empty' }
  | { kind: 'inherit' }

export type AutomationLaunchSourceEdits = {
  arguments?: AutomationArgumentEdit
  legacyArguments?: string
  extraAgentArgs?: string
  retiredChoices?: string[]
}

export type AutomationLaunchSetupPatch = {
  surface?: 'chat' | 'terminal'
  choices?: AgentChoicePatch
  arguments?:
    | { kind: 'legacy-extras'; value: string }
    | { kind: 'value'; value: string }
    | { kind: 'empty' }
    | { kind: 'inherit' }
  sources?: AutomationLaunchSourceEdits
  /** Canonical copies travel inside the strict envelope old hosts reject. */
  copy?: AutomationLaunchSetup
}
