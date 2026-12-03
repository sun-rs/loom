// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/sessions/session-launch-note.ts

import type {
  DaemonLaunchNote,
  DaemonLaunchNoteChange
} from '@loom/pty-holder-protocol/protocol/daemon-launch-note-protocol'

/** Main's live launch here, so a reattach after a main restart can re-arm it.
 * Why no output scan: a finish while main is down is caught by reattach's foreground check. */
export class SessionLaunchNote {
  current: DaemonLaunchNote | null = null

  change(change: DaemonLaunchNoteChange): void {
    if ('retire' in change) {
      if (change.retire === this.current?.launchToken) {
        this.current = null
      }
      return
    }
    this.current = change.arm
  }
}
