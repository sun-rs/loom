// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/protocol/daemon-checkpoint-file.ts

import type { TerminalOscLinkRange } from '../upstream/src/shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalModes } from './terminal-modes'
import type { TerminalOwner } from '../upstream/src/shared/terminal/pty/lifecycle/terminal-owner'

/** Shared checkpoint.json shape; generation pairs it with the matching output.log header. */
export type TerminalCheckpointFile = {
  snapshotAnsi: string
  scrollbackAnsi: string
  oscLinks?: TerminalOscLinkRange[]
  rehydrateSequences: string
  pendingEscapeTailAnsi?: string
  cwd: string | null
  cols: number
  rows: number
  modes: TerminalModes
  scrollbackLines: number
  lastTitle?: string
  terminalOwner?: TerminalOwner
  /** Matches output.log generation; absent on checkpoints predating incremental logs. */
  generation?: number
  /** Last daemon pending-output batch included in this checkpoint. */
  pendingOutputSeq?: number
  checkpointedAt: string
}
