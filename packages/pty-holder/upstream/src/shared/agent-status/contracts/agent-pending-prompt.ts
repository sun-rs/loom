// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-status/contracts/agent-pending-prompt.ts

export type PendingPromptOption = { id: string; label: string; description?: string }

/** Remote-answerable prompts; treat unknown future kinds as unsupported. */
export type PendingPrompt =
  | {
      kind: 'approval'
      promptId: string
      tool: string
      summary?: string
      options: PendingPromptOption[]
    }
  | {
      kind: 'question'
      promptId: string
      question: string
      header?: string
      options: PendingPromptOption[]
    }
  /** The agent is waiting on something only Orca's own views can answer. */
  | { kind: 'unsupported'; promptId: string; text?: string; byReply?: true }
