// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/routing/daemon-legacy-adapters.ts

import { endpointIsProvenDead, probeSocketConnect } from '@loom/pty-holder-protocol/endpoint/publication/daemon-endpoint-probe'
import { getDaemonSocketPath, getMirrorTokenPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import { PREVIOUS_DAEMON_PROTOCOL_VERSIONS, PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import type { DaemonClientOptions } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { legacyDaemonMayStillRun } from '../../launch/daemon-legacy-process-liveness.ts'

export async function createLegacyDaemonAdapters(
  runtimeDir: string,
  access: 'observe' | 'manual'
): Promise<DaemonClientOptions[]> {
  const adapters = await Promise.all([PROTOCOL_VERSION, ...PREVIOUS_DAEMON_PROTOCOL_VERSIONS].map(async (protocolVersion) => {
    const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
    const tokenPath = getMirrorTokenPath(runtimeDir, access, protocolVersion)
    if (endpointIsProvenDead(await probeSocketConnect(socketPath))) {
      // A surviving or unreadable PID record leaves this generation unverified.
      if (!(await legacyDaemonMayStillRun(runtimeDir, protocolVersion))) return null
    }
    return { socketPath, tokenPath, protocolVersion }
  }))
  return adapters.filter((adapter) => adapter !== null)
}
