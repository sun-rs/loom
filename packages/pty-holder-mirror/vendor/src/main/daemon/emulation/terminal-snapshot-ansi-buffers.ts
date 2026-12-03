// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/emulation/terminal-snapshot-ansi-buffers.ts

import type { TerminalModes } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/terminal-modes.ts'
import { splitAtAlternateScreenEntry } from '../../../shared/terminal/protocol/escape/terminal-alternate-screen-split.ts'

export function splitTerminalSnapshotAnsi(
  snapshotAnsi: string,
  modes: TerminalModes
): { snapshotAnsi: string; scrollbackAnsi: string } {
  const split = modes.alternateScreen ? splitAtAlternateScreenEntry(snapshotAnsi) : null
  if (!split) {
    return { snapshotAnsi, scrollbackAnsi: '' }
  }
  // Keep normal-buffer replay separate; rehydrateSequences owns the alternate-screen transition.
  return { scrollbackAnsi: split.normalAnsi, snapshotAnsi: split.alternateAnsi }
}
