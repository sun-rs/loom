// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/orchestration/mailbox/orchestration-party-identity.ts

import type { OrcaSessionId } from '../../agent-session/identity/orca-session-address'

/** PTY parties use terminal handle/pane, structured parties use Orca session identity (orca_session_id:<id>).
 * Structured workers also have handles/panes; ordinary chats do not. Build identity at lookup boundaries and pass it whole. */
export type OrchestrationPartyIdentity = Readonly<{
  /** Mailbox address the party sends from and reads: its terminal handle, else its session address. */
  address: string
  terminalHandle: string | null
  paneKey: string | null
  /** The bare Orca session id the party is addressed by; mail spells it `orca_session_id:<id>`. */
  orcaSessionId: OrcaSessionId | null
}>
