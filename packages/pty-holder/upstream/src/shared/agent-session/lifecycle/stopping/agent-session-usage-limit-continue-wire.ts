// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire.ts

/** A usage-limited chat's automatic continue, as the host publishes it on the status summary. */
export type AgentSessionUsageLimitContinue = {
  turnItemId: string
  resetsAt: number
  /** When Orca continues instead of `resetsAt`: later while the account still shows spent,
   *  earlier once the chat would continue on another account. Absent: `resetsAt`. */
  continueAt?: number
  /** The account the chat moved to, itself out of quota until `continueAt`; absent from older
   *  hosts and when the chat moved to an account with room; '' when that account has no name. */
  limitedAccount?: string
  state: 'scheduled' | 'cancelled' | 'failed' | 'off'
}
