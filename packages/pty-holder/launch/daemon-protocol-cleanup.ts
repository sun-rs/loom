// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-protocol-cleanup.ts

import { endpointIsProvenDead, probeSocketConnect } from '@loom/pty-holder-protocol/endpoint/publication/daemon-endpoint-probe'
import type { DaemonEndpointIdentity } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'
import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'

/** Atomically retire via the authenticated idle fence. The endpoint belongs to its publisher. */
export async function cleanupDaemonForProtocol(
  client: DaemonClient,
  expectedOwner: DaemonEndpointIdentity
): Promise<boolean> {
  try {
    await client.ensureConnected()
    const identity = client.getDaemonIdentity()
    if (!identity || !sameEndpointIdentity(identity, expectedOwner)) {
      return false
    }
    const result = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
    return result?.retiring === true
  } catch {
    return false
  }
}

const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000

export async function waitForDaemonEndpointExit(socketPath: string): Promise<boolean> {
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    if (endpointIsProvenDead(await probeSocketConnect(socketPath))) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return endpointIsProvenDead(await probeSocketConnect(socketPath))
}
