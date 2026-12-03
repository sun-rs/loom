// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-accounts/antigravity/antigravity-account-switch-settings.ts

import type { ClaudeAccountSwitchRunningSessions } from '../claude/claude-account-switch-settings'

export type AntigravityAccountSwitchSettings = {
  /** What a switch of agy's login does with agy running in terminals; absent means 'ask'. */
  antigravityAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
}
