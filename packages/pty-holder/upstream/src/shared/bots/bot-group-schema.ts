// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/bots/bot-group-schema.ts

import * as z from 'zod'
import { BotAgentReadSchema } from '../bot-types'
import { BotAvatarColorSchema } from './bot-avatar-color'
import { BotStoredOutfitSchema } from './bot-avatar-outfit'
import { isAdmissibleAgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../native-chat/native-chat-types'
import { AutomationRunMessageSchema } from '../automations/automation-run-message'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { StoredBotFailureSchema } from './bot-group-record-schema'

export {
  BOT_GROUP_THREAD_TITLE_MAX_LENGTH,
  BotGroupLatestSchema,
  BotGroupPeerScopeSchema,
  BotGroupRemoteBotsSchema,
  BotGroupRemoteMemberSchema,
  BotGroupReplyMode,
  BotGroupSchema,
  BotGroupThreadName,
  LegacyBotGroupSchema,
  type BotGroup,
  type BotGroupLatest,
  type BotGroupMember,
  type BotGroupPeerScope,
  type BotGroupRemoteMember,
  type BotGroupThread,
  type LegacyBotGroup
} from './bot-group-record-schema'

/** One native operation a post started; the bot's name, avatar and agent as they were then. */
const BotGroupTurnSchema = lazyZodSchema(() =>
  z.object({
    operationId: z.string(),
    botId: z.string(),
    botName: z.string(),
    avatar: z.string().nullable(),
    avatarColor: BotAvatarColorSchema.nullable().optional().catch(undefined),
    avatarOutfit: BotStoredOutfitSchema.nullable().optional().catch(undefined),
    agent: BotAgentReadSchema,
    sessionId: z.string(),
    error: z.string().optional(),
    /** `error`'s code, so each client can say it in its reader's language. */
    failure: StoredBotFailureSchema,
    revoked: z.literal(true).optional(),
    /** The finished reply, saved when the turn ended; null when it ended without one. Absent while
     *  the turn runs, and on turns saved before replies were. */
    reply: z.string().nullable().optional(),
    frozenItems: z
      .array(z.custom<AgentJournalRenderItem>(isAdmissibleAgentJournalRenderItem))
      .optional()
  })
)

/** An image attached to a group post, committed in the host's chat-attachment store. */
export const BotGroupMessageImageSchema = lazyZodSchema(() =>
  z.object({
    path: z.string().min(1),
    name: z.string().min(1),
    bytes: z.number().int().nonnegative()
  })
)

export const BotGroupMessageSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    groupId: z.string().min(1),
    /** The thread it was posted in; absent in the original room. */
    threadId: z.string().min(1).optional(),
    sequence: z.number().int().nonnegative(),
    author: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('owner') }),
      z.object({ kind: z.literal('bot'), id: z.string(), name: z.string() })
    ]),
    text: z.string(),
    images: z.array(BotGroupMessageImageSchema).optional(),
    createdAt: z.number(),
    rootRequestId: z.string().optional(),
    rootSequence: z.number().optional(),
    /** Legacy, read only: the hand-off count older builds saved on a person's post. */
    handoffs: z.number().int().nonnegative().optional(),
    /** Woken by an `@Name` in the requester's reply. */
    mentioned: z.literal(true).optional(),
    /** Legacy: the paused line older builds saved after a hand-off cap; it starts no turn. */
    pausedAfter: z.number().int().positive().optional(),
    /** A member's line for a change to its items made outside the room, such as the owner's answer: a
     *  request of its own, like a person's post. */
    fromItems: z.literal(true).optional(),
    /** On a post an automation's run made, served as its owner's: the run, shown as its run row. */
    automationRun: AutomationRunMessageSchema.optional().catch(undefined),
    /** Beside `automationRun`: where the run's words came from and who did its event, so a hand-off
     *  or a replay of the post keeps them out of the owner's own words. */
    memorySource: z.string().min(1).optional().catch(undefined),
    triggeredBy: z
      .object({
        source: z.string(),
        event: z.string().optional(),
        actor: z.string().optional(),
        actorId: z.string().optional(),
        place: z.string().optional()
      })
      .optional()
      .catch(undefined),
    turns: z.array(BotGroupTurnSchema)
  })
)

export type BotGroupTurn = z.infer<typeof BotGroupTurnSchema>
export type BotGroupMessageImage = z.infer<typeof BotGroupMessageImageSchema>
export type BotGroupMessage = z.infer<typeof BotGroupMessageSchema>

/** A person's post or an item change made outside the room begins its own request. */
export function startsBotGroupRequest(
  message: Pick<BotGroupMessage, 'author' | 'fromItems'>
): boolean {
  return message.author.kind === 'owner' || message.fromItems === true
}

/** An owner post's transcript blocks for desktop and mobile message rows. */
export function botGroupOwnerMessageBlocks(
  message: Pick<BotGroupMessage, 'text' | 'images'>
): NativeChatBlock[] {
  return [
    ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
    ...(message.images?.map(({ path, name }) => ({
      type: 'image-ref' as const,
      path,
      alt: name
    })) ?? [])
  ]
}
