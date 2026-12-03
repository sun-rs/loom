// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/history/restoration/terminal-history-cold-restore-info.ts

import type { TerminalOscLinkRange } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/links/terminal-osc-link-ranges'
import type { SessionMeta } from '../storage/terminal-history-metadata.ts'
import type { TerminalModes } from '@loom/pty-holder-protocol/protocol/terminal-modes'
import type { TerminalOwner } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/terminal-owner'

export type ColdRestoreInfo = {
  snapshotAnsi: string
  scrollbackAnsi: string
  oscLinks?: TerminalOscLinkRange[]
  rehydrateSequences: string
  cwd: string
  cols: number
  rows: number
  scrollbackLines?: number
  pendingOutputSeq?: number
  modes: TerminalModes
  pendingEscapeTailAnsi?: string
  lastTitle?: string
  terminalOwner?: TerminalOwner
}

export type ColdRestoreDetection =
  | { status: 'none' }
  | {
      status: 'restored'
      sessionId: string
      restoreInfo: ColdRestoreInfo
      hasUnreadableRecovery: boolean
      /** No snapshot recorded a folder, so `restoreInfo.cwd` is where the session started. */
      cwdFromSpawn?: true
    }
  | { status: 'unreadable'; sessionId: string }

export type IncrementalLogRestore = {
  restoreInfo: ColdRestoreInfo | null
  readFailed: boolean
  cwdFromSpawn?: true
}

type RestoredSnapshot = {
  snapshotAnsi: string
  scrollbackAnsi: string
  oscLinks?: TerminalOscLinkRange[]
  rehydrateSequences: string
  cols: number
  rows: number
  scrollbackLines?: number
  pendingOutputSeq?: number
  modes: TerminalModes
  pendingEscapeTailAnsi?: string
  lastTitle?: string
  terminalOwner?: TerminalOwner
}

export function coldRestoreInfoFromSnapshot(
  snapshot: RestoredSnapshot,
  cwd: string | null,
  meta: SessionMeta
): ColdRestoreInfo {
  // Older normal-buffer snapshots stored scrollback only in snapshotAnsi.
  const scrollbackAnsi =
    snapshot.scrollbackAnsi || (snapshot.modes?.alternateScreen ? '' : snapshot.snapshotAnsi)
  return {
    snapshotAnsi: snapshot.snapshotAnsi,
    scrollbackAnsi,
    oscLinks: snapshot.oscLinks,
    rehydrateSequences: snapshot.rehydrateSequences,
    cwd: cwd ?? meta.cwd,
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollbackLines: snapshot.scrollbackLines,
    pendingOutputSeq: snapshot.pendingOutputSeq,
    modes: snapshot.modes,
    ...(snapshot.pendingEscapeTailAnsi
      ? { pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi }
      : {}),
    ...(snapshot.lastTitle ? { lastTitle: snapshot.lastTitle } : {}),
    ...(snapshot.terminalOwner ? { terminalOwner: snapshot.terminalOwner } : {})
  }
}
