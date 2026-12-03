// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/background-tasks/agent-session-background-task-child-views-capability.ts

// Only advertised clients receive host child-record views; older clients retain derived legacy task rows.
export const AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY =
  'agent-session.background-task-child-views.v1' as const
