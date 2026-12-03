// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/bots/bot-cancelled-waits.ts

// Waits cancelled before they ended, kept on the bot so a wait's chat card can say so after a reload.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotCancelledWaitSchema = lazyZodSchema(() =>
  z.object({
    automationId: z.string().min(1).max(512),
    at: z.number()
  })
)

export type BotCancelledWait = z.infer<typeof BotCancelledWaitSchema>

/** Never trimmed: a cancelled wait's card would read Waiting again. One small entry per cancelled wait. */
export function withBotCancelledWait(
  cancelled: readonly BotCancelledWait[] | undefined,
  wait: BotCancelledWait
): BotCancelledWait[] {
  return [...(cancelled ?? []).filter((entry) => entry.automationId !== wait.automationId), wait]
}
