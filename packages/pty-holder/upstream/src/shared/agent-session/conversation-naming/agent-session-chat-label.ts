// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/conversation-naming/agent-session-chat-label.ts

import type { AgentType } from '@loom/pty-holder-protocol/upstream/src/shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'

/** Use the shared name table so unknown agents retain their own name instead of becoming Codex. */
export function defaultAgentChatLabel(agent: AgentType | null | undefined): string {
  return `${formatAgentTypeLabel(agent)} Chat`
}
