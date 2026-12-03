// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-agent-session-generations.ts

import type { AgentSessionOwnerBinding } from '@loom/pty-holder-protocol/upstream/src/shared/agent-session/lifecycle/operations/agent-session-host-authority'

export class TerminalHostAgentSessionGenerations {
  private readonly byPtyId = new Map<string, string>()

  isCurrent(owner: AgentSessionOwnerBinding, isPtyLive: boolean): boolean {
    return isPtyLive && this.byPtyId.get(owner.ptyId) === owner.generation
  }

  remember(ptyId: string, generation: string | undefined, isPtyLive: boolean): void {
    if (generation && isPtyLive) {
      this.byPtyId.set(ptyId, generation)
    }
  }

  forget(ptyId: string, generation?: string): void {
    if (generation === undefined || this.byPtyId.get(ptyId) === generation) {
      this.byPtyId.delete(ptyId)
    }
  }
}
