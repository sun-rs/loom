// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/bots/bot-item-owner.ts

// Owning-bot attribution for item notes.
import * as z from 'zod'
import { normalizeAgentSessionConversationName } from '../agent-session/conversation-naming/agent-session-conversation-name'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BOT_ITEM_OWNER_ID_MAX_LENGTH = 200

export type BotItemOwner = Readonly<{
  botId: string
  name: string
}>

/** Normalized owning-bot descriptor, or null when either id or display name is empty. */
export function normalizeBotItemOwner(
  botId: string | null | undefined,
  name: unknown
): BotItemOwner | null {
  const id = typeof botId === 'string' ? botId.trim() : ''
  if (!id || id.length > BOT_ITEM_OWNER_ID_MAX_LENGTH) {
    return null
  }
  const normalizedName = normalizeAgentSessionConversationName(name)
  return normalizedName ? { botId: id, name: normalizedName } : null
}

export const botItemOwnerSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().trim().min(1).max(BOT_ITEM_OWNER_ID_MAX_LENGTH),
    name: z.string().transform(normalizeAgentSessionConversationName).pipe(z.string())
  })
)

/** Prefer the live catalog name on the owning host when available; fall back to the saved snapshot name. */
export function resolveBotItemOwnerName(
  owner: BotItemOwner | null | undefined,
  liveBotName?: string | null
): string | null {
  return (
    normalizeAgentSessionConversationName(liveBotName) ??
    normalizeAgentSessionConversationName(owner?.name) ??
    null
  )
}

/** Validate an unknown value as a normalized owning-bot descriptor, or null when absent/invalid. */
export function readBotItemOwner(value: unknown): BotItemOwner | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return 'botId' in value && typeof value.botId === 'string' && 'name' in value
    ? normalizeBotItemOwner(value.botId, value.name)
    : null
}
