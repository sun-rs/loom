// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/journal/agent-session-journal-thread-goal-schema.ts

// The journal's thread-goal transition, validated as deeply as the rest of the render model.

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { openDiscriminatedUnion } from './agent-session-journal-open-union'

const ThreadGoal = lazyZodSchema(() =>
  z.object({
    objective: z.string(),
    status: z.string().min(1),
    tokenBudget: z.number().finite().nullable(),
    tokensUsed: z.number().finite(),
    timeUsedSeconds: z.number().finite(),
    createdAt: z.number().finite(),
    updatedAt: z.number().finite()
  })
)

/** Like blocks: an unknown `state` stays admissible, a known one with a broken payload does not. */
export const AgentJournalThreadGoalStateSchema = lazyZodSchema(() =>
  openDiscriminatedUnion(
    z.discriminatedUnion('state', [
      z.object({ state: z.literal('set'), goal: ThreadGoal }),
      z.object({ state: z.literal('cleared') })
    ])
  )
)
