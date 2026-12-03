// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-launch/permissions/agent-workspace-trust-spawn-request.ts

/** Optional fresh-launch pretrust: the relay derives the preset from launchAgent and writes its own disk. Older relays ignore it, leaving the agent to ask. */
export type AgentWorkspaceTrustSpawnRequest = {
  workspacePath: string
}
