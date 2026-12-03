// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-status/presentation/agent-turn-lifecycle-text.ts

import type { AgentJournalTurnLifecycleState } from '../../agent-session/journal/agent-session-journal-types'

/** Legacy raw status text must not call an unobserved end completed. */
export function agentTurnLifecycleText(
  agent: string,
  state: AgentJournalTurnLifecycleState
): string {
  switch (state) {
    case 'running':
      return `${agent} is working…`
    case 'completed':
      return `${agent} turn completed`
    case 'interrupted':
      return `${agent} turn interrupted`
    case 'unverifiable':
      return `${agent} turn outcome unverifiable`
  }
}
