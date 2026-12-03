// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/options/permissions/agent-session-permission-modes-capability.ts

// Probe per-chat modes before start/send: older hosts ignore them and use Agent Permissions. Versions 1.4.225–1.4.226 apply unadvertised modes; recognize nativeChatPermissionMode in their settings.
export const AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY =
  'agent-session.permission-modes.v1' as const

// Host accepts own chat intent and reports the permission the agent selected.
export const AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY =
  'agent-session.permission-own.v1' as const
