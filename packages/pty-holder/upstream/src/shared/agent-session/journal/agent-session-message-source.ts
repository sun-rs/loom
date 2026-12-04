// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/journal/agent-session-message-source.ts

// Agent-origin messages carry from outside fingerprints; absence identifies the person at the composer.

import * as z from 'zod'
import { normalizeAgentSessionConversationName } from '../conversation-naming/agent-session-conversation-name'
import { isOrcaSessionId, type OrcaSessionId } from '../identity/orca-session-address'
import type { AgentType } from '@loom/pty-holder-protocol/upstream/src/shared/agent-status/contracts/agent-status-types'
import { AGENT_TYPE_MAX_LENGTH } from '../../agent-status/contracts/agent-status-field-normalization'
import {
  openEnum,
  salvagedField,
  salvagedOptional,
  salvagingArray
} from '../../validation/zod-salvage'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export type AgentMessageSender = Readonly<{
  party: Readonly<{
    address: string
    terminalHandle: string | null
    orcaSessionId: OrcaSessionId | null
  }>
  /** What Orca called the sender when it wrote, kept for when it is gone; null when it had none. */
  name: string | null
  /** Its agent when Orca wrote, so the card keeps its icon once the agent is gone; absent when unknown. */
  agent?: AgentType
  /** `name` is the bot whose home the sender's chat is in; it outranks the chat's own live name. */
  bot?: true
  /** The paired computer the message came from, when available. */
  host?: string
  /** That bot's avatar as its own Orca stores it, for a bot this Orca's catalog doesn't hold. */
  botAvatar?: string
}>

export type AgentMessageSource = Readonly<{
  kind: 'agent'
  senders: readonly AgentMessageSender[]
}>

/** Persist only the source kind so restart/close retains human unsent cards; sender identities stay on the message body. */
export type AgentSessionMessageSource = Readonly<{ kind: 'user' | 'agent' }>

export const USER_MESSAGE_SOURCE: AgentSessionMessageSource = { kind: 'user' }

export const AGENT_MESSAGE_SOURCE: AgentSessionMessageSource = { kind: 'agent' }

/** A sender name as stored: bounded and flattened like a conversation name, never raw. */
export function agentMessageSenderName(value: unknown): string | null {
  return normalizeAgentSessionConversationName(value)
}

const orcaSessionIdSchema = lazyZodSchema(() =>
  z.custom<OrcaSessionId>((value) => typeof value === 'string' && isOrcaSessionId(value))
)

const senderSchema = lazyZodSchema(() =>
  z.object({
    party: z.object({
      address: z.string().min(1),
      terminalHandle: z.string().nullable(),
      orcaSessionId: orcaSessionIdSchema.nullable()
    }),
    // Any bounded string: a kind a newer build knows still draws as its first letter.
    agent: salvagedOptional('agent', z.string().min(1).max(AGENT_TYPE_MAX_LENGTH)),
    bot: salvagedOptional('bot', z.literal(true)),
    host: salvagedOptional('host', z.string().transform(agentMessageSenderName).pipe(z.string())),
    botAvatar: salvagedOptional('botAvatar', z.string().min(1).max(200)),
    name: z.unknown().transform(agentMessageSenderName)
  })
)

// Keep agent attribution even when individual sender records are malformed.
const sourceSchema = lazyZodSchema(() =>
  z.object({
    kind: openEnum(['agent'], 'agent'),
    senders: salvagedField('senders', salvagingArray(senderSchema), () => [])
  })
)

/** The one reader of a stored or published `from`: undefined (the person's) when it is absent
 *  or not an agent's at all. */
export function readAgentMessageSource(value: unknown): AgentMessageSource | undefined {
  if (value === undefined) {
    return undefined
  }
  const parsed = sourceSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/** The senders a label names, and how many more it counts; one notice can carry many. */
export function agentMessageSendersShown(
  source: AgentMessageSource,
  limit = 3
): { shown: readonly AgentMessageSender[]; more: number } {
  return {
    shown: source.senders.slice(0, limit),
    more: Math.max(0, source.senders.length - limit)
  }
}
