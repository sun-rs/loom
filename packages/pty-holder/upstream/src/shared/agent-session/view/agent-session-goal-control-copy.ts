// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/view/agent-session-goal-control-copy.ts

export const AGENT_SESSION_GOAL_CONTROL_COPY = {
  settingsRejected:
    'Codex could not apply the selected model and effort. This goal change was not sent. Check the selection and try again.',
  settingsUnconfirmed:
    'Codex did not confirm the selected model and effort. This goal change was not sent. Check the chat and try again.',
  pauseUnconfirmed:
    'Codex stopped running, but its goal pause was not confirmed. Check the goal before continuing.',
  stopUnconfirmed: 'Codex could not confirm Stop. Check the chat before continuing.',
  noGoal: 'Codex has no goal to change in this chat. Set one with /goal followed by the objective.'
} as const
