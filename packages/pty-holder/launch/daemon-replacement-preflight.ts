// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-replacement-preflight.ts

import type { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import type { DaemonEndpointIdentity } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'
import { cleanupDaemonForProtocol, waitForDaemonEndpointExit } from './daemon-protocol-cleanup'

/** Preserve a same-protocol holder unless its launch metadata is stale and retirement is proved. */
export async function prepareDaemonReplacement(
  client: DaemonClient,
  expectedOwner: DaemonEndpointIdentity,
  entryPath: string,
  socketPath: string,
  appVersion?: string
): Promise<boolean> {
  const stalePath = expectedOwner.entryPath && expectedOwner.entryPath !== entryPath
  const staleBundle = appVersion && expectedOwner.appVersion && expectedOwner.appVersion !== appVersion
  if (!stalePath && !staleBundle) return false
  // Code freshness must not cost live PTYs. The incumbent alone can fence idle retirement.
  if (!(await cleanupDaemonForProtocol(client, expectedOwner))) return false
  client.disconnect()
  return waitForDaemonEndpointExit(socketPath)
}
