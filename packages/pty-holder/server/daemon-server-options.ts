// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-server-options.ts

import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { TerminalHostOptions } from '../terminal-host/terminal-host-options'
import type { OwnerPromptAccess } from '../owner-input-port'
import type { OwnerWriteFactory } from '@loom/pty-holder-protocol/write-port'
import type { createManagedState } from '../managed/state'

export type DaemonServerOptions = {
  socketPath: string
  tokenPath: string
  pidPath?: string
  launchNonce?: string
  startedAtMs?: number
  publishEndpointOwnership?: () => void
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
  protocolVersion?: number
  onIdleShutdown?: () => void
  onShutdownRequested?: () => void
  ptySpawnHealthCheck?: () => Promise<void>
  preparePtySpawn?: () => Promise<void>
  onPtySessionExit?: (sessionId: string) => void
  onAuthenticatedClientPair?: () => void
  log?: DaemonFileLog
  mirrorTokens?: { observe: string; manual: string }
  ownerInputFactory?: OwnerWriteFactory
  readAgent?: ReturnType<typeof createManagedState>
  ownerPrompt?: OwnerPromptAccess
  disposeOwnerInput?: () => void
  spawnSubprocess: TerminalHostOptions['spawnSubprocess']
}
