// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/remote-runtime/orcad-lifecycle/orcad-unexpected-exit.ts

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** The previous orcad on this data root died on this boot without releasing its instance lock. */
export const OrcadUnexpectedExitSchema = lazyZodSchema(() =>
  z.object({
    pid: z.number().int().positive(),
    version: z.string().max(255),
    /** When the exited run took the lock. */
    acquiredAt: z.iso.datetime({ offset: true })
  })
)

export type OrcadUnexpectedExit = z.infer<typeof OrcadUnexpectedExitSchema>
