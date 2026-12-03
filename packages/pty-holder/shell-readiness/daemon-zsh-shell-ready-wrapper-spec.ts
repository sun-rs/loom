// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/shell-readiness/daemon-zsh-shell-ready-wrapper-spec.ts

import type { ZshStartupHookSpec } from '../upstream/src/main/pty/shell-startup/zsh-startup-wrapper-builder'
import { SHELL_READY_MARKER } from './daemon-shell-ready-marker'

export function getDaemonZshWrapperSpec(): ZshStartupHookSpec {
  return {
    headerLabel: 'Orca daemon zsh shell-ready wrapper',
    readyMarkerEscaped: SHELL_READY_MARKER,
    osc133CommandMarkers: true,
    startupCommandDelivery: false,
    overlayRestoreComment:
      "# Why: ~/.zshrc can export the user's default OpenCode config after spawn.",
    restores: {
      managedWslCli: false,
      agentTeamsPath: true,
      remoteCliBinDir: false,
      codexHome: true
    }
  }
}
