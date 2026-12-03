// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-status/contracts/agent-status-types.ts

import type { TerminalAgent } from '../identity/terminal-agent'

export const AGENT_STATUS_STATES = ['working', 'blocked', 'waiting', 'done'] as const
export type AgentStatusState = (typeof AGENT_STATUS_STATES)[number]
export type AgentWorkingMode = 'monitoring'

// Accept custom nonempty agent names; the well-known TerminalAgent/unknown union is only a pattern-matching convenience.
export type WellKnownAgentType = TerminalAgent | 'unknown'
export type AgentType = WellKnownAgentType | (string & {})

export const AGENT_STATUS_TOOL_NAME_MAX_LENGTH = 60
export const AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH = 8000
export const AGENT_STATUS_INTERACTIVE_PROMPT_MAX_LENGTH = 16000

export type TurnEndDisposition = 'identified' | 'ambiguous'

export type HostTurnEndFacts = { turnEndedAt?: number; turnEndDisposition?: TurnEndDisposition }

export function isTurnEndDisposition(value: unknown): value is TurnEndDisposition {
  return value === 'identified' || value === 'ambiguous'
}

/** The host's turn-end facts of a row, for the copies that carry them. */
export function pickHostTurnEnd(row: HostTurnEndFacts): HostTurnEndFacts {
  return {
    ...(row.turnEndedAt !== undefined ? { turnEndedAt: row.turnEndedAt } : {}),
    ...(row.turnEndDisposition !== undefined ? { turnEndDisposition: row.turnEndDisposition } : {})
  }
}

const VALID_STATES: ReadonlySet<string> = new Set<string>(AGENT_STATUS_STATES)

export function isAgentStatusState(value: unknown): value is AgentStatusState {
  return typeof value === 'string' && VALID_STATES.has(value)
}
