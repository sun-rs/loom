// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/journal/agent-journal-creation-facts.ts

import type { AgentMessageSender } from './agent-session-message-source'

/** Display-only fact for a conversation created by this chat's agent. */
export type AgentJournalAgentHandoffItem = {
  kind: 'agent-handoff'
  launchId: string
  agent: AgentMessageSender
  task: string
}
