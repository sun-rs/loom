// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/shared/agent-hook-listener/providers/antigravity/antigravity-event-rules.ts

import { readFirstString } from './interactive-tool'

export function isAntigravityStopStillBusy(hookPayload: Record<string, unknown>): boolean {
  return hookPayload.fullyIdle === false || hookPayload.fully_idle === false
}

/** agy ends a turn on a provider error (quota, auth) with terminationReason ERROR; callers check idle. */
export function isAntigravityStopFailed(hookPayload: Record<string, unknown>): boolean {
  return (
    readFirstString(hookPayload, ['terminationReason', 'termination_reason'])?.toLowerCase() ===
    'error'
  )
}

export function isAntigravityStopCanceled(hookPayload: Record<string, unknown>): boolean {
  return (
    readFirstString(hookPayload, ['terminationReason', 'termination_reason'])?.toLowerCase() ===
    'user_canceled'
  )
}
