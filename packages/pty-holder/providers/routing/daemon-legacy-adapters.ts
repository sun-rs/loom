// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/routing/daemon-legacy-adapters.ts

import { probeSocketConnect as probeSocket } from '@loom/pty-holder-protocol/endpoint/publication/daemon-endpoint-probe'
import { ensureDaemonSocketDir } from '@loom/pty-holder-protocol/endpoint/publication/daemon-socket-endpoint-path'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { getDaemonSocketPath, getDaemonTokenPath } from '../../launch/daemon-spawner'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
} from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'

/** Keep each legacy owner on its original protocol and endpoint. */
export async function createLegacyDaemonAdapters(
  runtimeDir: string
): Promise<{ protocolVersion: number; client: DaemonClient }[]> {
  const adapters: { protocolVersion: number; client: DaemonClient }[] = []
  for (const protocolVersion of PREVIOUS_DAEMON_PROTOCOL_VERSIONS) {
    // Do not route attachOnly through a protocol that could treat it as permission to spawn.
    if (protocolVersion < STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION) continue
    const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
    const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
    ensureDaemonSocketDir(socketPath)
    if ((await probeSocket(socketPath)) !== 'connected') {
      // Discovery has no authority to mutate another generation's endpoint or artifacts.
      continue
    }
    adapters.push({ protocolVersion, client: new DaemonClient({ socketPath, tokenPath, protocolVersion }) })
  }
  return adapters
}
