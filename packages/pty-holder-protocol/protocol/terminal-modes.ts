// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/protocol/terminal-modes.ts

export type TerminalModes = {
  bracketedPaste: boolean
  mouseTracking: boolean
  mouseTrackingMode?: 'none' | 'x10' | 'vt200' | 'drag' | 'any'
  sgrMouseMode?: boolean
  sgrMousePixelsMode?: boolean
  applicationCursor: boolean
  alternateScreen: boolean
  /** Kitty flags are restored separately after snapshot screen switches. */
  kittyKeyboardFlags?: number
  /** XTMODKEYS level; absent until first set, including an explicit disable. */
  modifyOtherKeys?: number
}
