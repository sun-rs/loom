// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-replacement-preflight.ts

import type { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import type { DaemonEndpointIdentity } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'
import { cleanupDaemonForProtocol, waitForDaemonEndpointExit } from './daemon-protocol-cleanup'

export async function prepareDaemonReplacement(
  client: DaemonClient,
  expectedOwner: DaemonEndpointIdentity,
  entryPath: string,
  socketPath: string,
  releaseAdoptionClient: () => void,
  appVersion?: string
): Promise<boolean> {
  // Protocol health does not prove the launching app bundle still exists or matches.
  const identity = expectedOwner.entryPath
    ? expectedOwner.entryPath === entryPath ? 'match' : 'mismatch'
    : 'unknown'
  const stalePackagedBundle =
    appVersion !== undefined && expectedOwner.appVersion != null &&
    expectedOwner.appVersion !== appVersion
  if (identity === 'mismatch' || stalePackagedBundle) {
    // Code freshness must not cost live PTYs; release our own adoption probe connection first
    // so the incumbent sees only cleanupDaemonForProtocol's client during shutdownIfIdle.
    releaseAdoptionClient()
    const replacementLabel = stalePackagedBundle
      ? 'launched before the current app bundle was installed'
      : 'launched from a different app path'
    const cleaned = await cleanupDaemonForProtocol(client, expectedOwner)
    client.disconnect()
    if (!cleaned) {
      console.warn(
        `[daemon] Preserving daemon ${replacementLabel} because it is not idle or could not retire cleanly`
      )
      return false
    }
    if (!(await waitForDaemonEndpointExit(socketPath))) return false
    console.warn(
      stalePackagedBundle
        ? '[daemon] Replaced idle daemon launched before the current app bundle was installed'
        : '[daemon] Replaced idle daemon launched from a different app path'
    )
    return true
  }
  return false
}
