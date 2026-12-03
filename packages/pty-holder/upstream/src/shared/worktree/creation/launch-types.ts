// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/worktree/creation/launch-types.ts

import type { StartupCommandDelivery } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/startup/codex-startup-delivery'
import type {
  AgentKind,
  LaunchSource,
  RequestKind
} from '../../telemetry/schemas/telemetry-property-schemas'
import type { SleepingAgentLaunchConfig } from '@loom/pty-holder-protocol/upstream/src/shared/agent-session/lifecycle/agent-session-resume'
import type { SetupRunnerShell } from '../../agent-launch/startup/setup-runner-command'
import type { OrcaDefaultTabTemplate } from '../../workspace-setup/orca-yaml-hook-types'
import type { TuiAgent } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/catalog/tui-agent'

export type WorktreeSetupLaunch = {
  cwd?: string
  runnerScriptPath: string
  envVars: Record<string, string>
  shell?: SetupRunnerShell
  command?: string
  waitForAgentStartup?: boolean
}

export type WorktreeStartupLaunch = {
  command: string
  env?: Record<string, string>
  launchConfig?: SleepingAgentLaunchConfig
  launchToken?: string
  launchAgent?: TuiAgent
  viewMode?: 'terminal' | 'chat'
  startupCommandDelivery?: StartupCommandDelivery
  telemetry?: { agent_kind: AgentKind; launch_source: LaunchSource; request_kind: RequestKind }
}

export type WorktreeDefaultTabsLaunch = {
  tabs: OrcaDefaultTabTemplate[]
  runCommands: boolean
}
