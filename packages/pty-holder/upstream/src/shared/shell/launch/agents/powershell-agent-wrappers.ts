// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/shell/launch/agents/powershell-agent-wrappers.ts

import { getPowerShellClaudeShellFunction } from './claude-shell-function'
import { getPowerShellCodexShellLaunchPreflight } from './codex-shell-function'
import { getPowerShellEscapeNativeArgsFunction } from '@loom/pty-holder-protocol/upstream/src/shared/shell/launch/powershell-native-argument'

/** Orca's PowerShell `codex` and `claude` wrappers, after the argument escaping both call. */
export function getPowerShellAgentWrappers(): string {
  return [
    getPowerShellEscapeNativeArgsFunction(),
    getPowerShellCodexShellLaunchPreflight(),
    getPowerShellClaudeShellFunction()
  ].join('\n')
}
