// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/worktree/card-display-settings-types.ts

export type WorktreeCardDisplaySettings = {
  /** Experimental card: draw the details row (Card display items) under each name unless explicitly disabled. */
  worktreeCardDetailsRow?: boolean
  /** Experimental v2 worktree card layout (when experimentalNewWorktreeCardStyle is on). */
  experimentalWorktreeCardV2?: boolean
  /** Main-owned cohort flag: existing profiles keep the Card style switcher; new profiles stay on v2. */
  worktreeCardStyleInSettings?: boolean
}
