// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/journal/agent-session-harness-switch-schema.ts

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AgentJournalHarnessSwitchSchema = lazyZodSchema(() =>
  z.object({
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    toModel: z.string().min(1).optional()
  })
)
