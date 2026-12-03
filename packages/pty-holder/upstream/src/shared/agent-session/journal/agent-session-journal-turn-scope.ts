// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/journal/agent-session-journal-turn-scope.ts

// turn names its owning journal turn key; thread has no owning turn and includes turn records themselves.
export type AgentJournalTurnScope =
  | { kind: 'turn'; turnItemId: string }
  | { kind: 'thread' }
  /** The available source cannot identify the owning native turn. */
  | { kind: 'unknown' }
