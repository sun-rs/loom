// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/renderer/src/components/terminal-pane/snapshots/terminal-snapshot-replay-paint.ts

import {
  ABORT_TRUNCATED_CONTROL_STRING,
  buildSnapshotReplayPrologue
} from '../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts'

/** Shared snapshot paint ordering keeps reattach/hidden restore dimension and buffer-switch rules aligned. */

/** Reject nonfinite/nonpositive dimensions before malformed snapshots reach terminal.resize. */
export function hasPositiveTerminalDimensions(cols: unknown, rows: unknown): boolean {
  return (
    typeof cols === 'number' &&
    typeof rows === 'number' &&
    Number.isFinite(cols) &&
    Number.isFinite(rows) &&
    cols > 0 &&
    rows > 0
  )
}

/** Narrowing form of hasPositiveTerminalDimensions for optional-typed payloads. */
export function resolvePositiveTerminalDimensions(
  cols: unknown,
  rows: unknown
): { cols: number; rows: number } | null {
  return hasPositiveTerminalDimensions(cols, rows)
    ? { cols: cols as number, rows: rows as number }
    : null
}

/** First write of a snapshot replay; CAN aborts a control string the gap truncated. */
export function buildSnapshotReplayPreamble(
  args: Parameters<typeof buildSnapshotReplayPrologue>[0]
): string {
  return `${ABORT_TRUNCATED_CONTROL_STRING}${buildSnapshotReplayPrologue(args)}`
}

/** Rebuild normal history then paint clean alt: main strips split payloads’ alt entry. Write before mode/escape-tail restoration; skipAltFrame still preserves buffer transitions, clear, scrollback and modes for SIGWINCH repaint. */
export function buildMainModelSnapshotReplayWrites(
  snapshot: {
    data: string
    /** Live state that can be restored without an alternate-screen frame. */
    frameRestoreAnsi?: string
    alternateScreen?: boolean
    scrollbackAnsi?: string
    carriesNormalBuffer?: boolean
  },
  options: { skipAltFrame?: boolean; paneOnAlternateScreen: boolean }
): string[] {
  const { paneOnAlternateScreen } = options
  // The split branch paints alt only after rebuilding normal, so judge its switch from normal.
  const altPrologue = (fromAlternateScreen: boolean): string =>
    buildSnapshotReplayPrologue({
      targetAlternateScreen: true,
      paneOnAlternateScreen: fromAlternateScreen
    })
  // Missed exit can leave renderer on alt while model is normal; switch before replay so history is not trapped there. Folded normal-buffer images own their later alt entry.
  const normalPreamble = buildSnapshotReplayPreamble({
    targetAlternateScreen: false,
    paneOnAlternateScreen
  })
  if (!snapshot.alternateScreen || snapshot.carriesNormalBuffer) {
    return [normalPreamble, snapshot.data]
  }
  // Older producers lack a mode/frame boundary; retain composed data so skipping frame cannot discard modes.
  const altFrame =
    options.skipAltFrame && snapshot.frameRestoreAnsi !== undefined
      ? [snapshot.frameRestoreAnsi]
      : [snapshot.data]
  if (snapshot.scrollbackAnsi !== undefined) {
    // Reset each separately serialized buffer before its baseline-diffed payload can inherit gap state (STA-4042).
    return [normalPreamble, snapshot.scrollbackAnsi, altPrologue(false), ...altFrame]
  }
  // ?1049h does not clear alt; erase stale cells before painting snapshot blanks.
  return [
    buildSnapshotReplayPreamble({ targetAlternateScreen: true, paneOnAlternateScreen }),
    ...altFrame
  ]
}
