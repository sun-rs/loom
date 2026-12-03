// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/requests/agent-session-current-work-wire.ts

// Current work accompanies latestTurn on history pages and batches.

export type AgentSessionCurrentWorkFields = {
  /** Pending approvals/questions across the journal from the live agent only; ended agents cannot receive answers. Older hosts omit this and clients use loaded pending rows. */
  actionablePromptIds?: string[]
  /** Host-projected work: a running turn or eligible/handed-over unanswered send. Ended agents do not count; older hosts omit this and clients derive it from loaded rows. */
  working?: boolean
}
