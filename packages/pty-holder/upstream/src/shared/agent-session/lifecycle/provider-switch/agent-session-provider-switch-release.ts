// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release.ts

// Release gate for in-chat agent switching. Off hides every switch surface and the host refuses switches.
const PROVIDER_SWITCH_RELEASED = false

export function isAgentSessionProviderSwitchReleased(): boolean {
  return PROVIDER_SWITCH_RELEASED
}
