// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/lifecycle/resume/provider-session-live-settings.ts

// Why a shape, not Claude's mode list: a mode a newer Claude adds must still round-trip.
const CLAUDE_PERMISSION_MODE = /^[A-Za-z]{1,32}$/

export function readClaudePermissionMode(value: unknown): string | undefined {
  return typeof value === 'string' && CLAUDE_PERMISSION_MODE.test(value) ? value : undefined
}
