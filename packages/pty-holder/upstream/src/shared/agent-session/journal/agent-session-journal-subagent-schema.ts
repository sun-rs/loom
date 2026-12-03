// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/journal/agent-session-journal-subagent-schema.ts

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Keep lifecycle strings open so newer states do not make persisted rows malformed. */
export const SubagentEntry = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    state: z.string().min(1),
    tokens: z.number().optional(),
    startedAt: z.number().optional(),
    settledAt: z.number().optional(),
    earlierRunsMs: z.number().optional(),
    agentType: z.string().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
    operation: z.object({ toolName: z.string(), input: z.string().optional() }).optional(),
    lastMessage: z.string().optional()
  })
)
