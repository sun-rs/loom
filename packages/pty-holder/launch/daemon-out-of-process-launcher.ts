// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-out-of-process-launcher.ts

import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { DaemonEndpointOwnershipError, holdDaemonAdoptionLease } from './daemon-endpoint-adoption'
import { DaemonEndpointUnavailableError, launchDaemonChild } from './daemon-launched-child'
import { DAEMON_RECOVERY_BUDGET_MS, daemonRecoveryProbeTimeoutMs } from './daemon-recovery-budget'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import { getDaemonPidPath, type DaemonLauncher, type DaemonProcessHandle } from './daemon-spawner'
import { PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import { prepareDaemonReplacement } from './daemon-replacement-preflight'
import { ensureDaemonSocketDir, ensureOwnedPrivateDir } from '@loom/pty-holder-protocol/endpoint/publication/daemon-socket-endpoint-path'
import { endpointIsProvenDead, probeSocketConnect } from '@loom/pty-holder-protocol/endpoint/publication/daemon-endpoint-probe'
import type { DaemonEndpointIdentity } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'

export type DaemonLaunchPolicy = {
  entryPath: string
  appVersion?: string
  startupTimeoutMs?: number
  protocolVersion?: number
}

export function createOutOfProcessLauncher(
  runtimeDir: string,
  policy: DaemonLaunchPolicy
): DaemonLauncher {
  const { entryPath, appVersion, startupTimeoutMs, protocolVersion = PROTOCOL_VERSION } = policy
  if (!isAbsolute(runtimeDir) || !isAbsolute(entryPath) || process.getuid === undefined) {
    throw new Error('Unix holder requires absolute installation and state paths')
  }
  return async (socketPath, tokenPath, suppliedPidPath, suppliedLaunchNonce) => {
    // Adoption and preflight share one absolute recovery budget.
    const recoveryDeadlineMs = Date.now() + DAEMON_RECOVERY_BUDGET_MS
    const pidPath = suppliedPidPath ?? getDaemonPidPath(runtimeDir, protocolVersion)
    const launchNonce = suppliedLaunchNonce ?? randomUUID()
    // Prove endpoint directories private and ours before adoption or health probes.
    ensureOwnedPrivateDir(runtimeDir, process.getuid!())
    ensureDaemonSocketDir(socketPath)
    const clientOptions = { socketPath, tokenPath, protocolVersion }
    let adoptionClient: DaemonClient | null = null
    const releaseAdoptionClient = (): void => {
      adoptionClient?.disconnect()
      adoptionClient = null
    }
    const preserveDaemon = async (
      expectedIdentity: DaemonEndpointIdentity,
      adopted: boolean
    ): Promise<DaemonProcessHandle> => {
      const connectedClient = adoptionClient ?? undefined
      adoptionClient = null
      return holdDaemonAdoptionLease({
        ...(adopted ? { adopted: true as const } : {}),
        shutdown: async () => {
          const client = new DaemonClient(clientOptions)
          try {
            await cleanupDaemonForProtocol(client, expectedIdentity)
          } finally {
            client.disconnect()
          }
        }
      }, {
        ...clientOptions,
        pidPath,
        connectedClient,
        expectedIdentity
      })
    }
    const adopt = async (): Promise<DaemonEndpointIdentity> => {
      adoptionClient = new DaemonClient(clientOptions)
      await adoptionClient.ensureConnectedWithin(daemonRecoveryProbeTimeoutMs(recoveryDeadlineMs))
      const identity = adoptionClient.getDaemonIdentity()
      if (!identity) throw new DaemonEndpointOwnershipError('Holder did not report its launch identity')
      return identity
    }

    try {
      const probe = await probeSocketConnect(socketPath)
      if (probe === 'connected') {
        const identity = await adopt()
        if (!(await prepareDaemonReplacement(
          adoptionClient!, identity, entryPath, socketPath, releaseAdoptionClient, appVersion
        ))) {
          return await preserveDaemon(identity, true)
        }
      } else if (!endpointIsProvenDead(probe)) {
        throw new DaemonEndpointOwnershipError('Holder endpoint liveness is unverified')
      }

      let launched
      try {
        launched = await launchDaemonChild({
          entryPath,
          appVersion,
          userDataPath: runtimeDir,
          socketPath,
          tokenPath,
          pidPath,
          launchNonce,
          startupTimeoutMs
        })
      } catch (error) {
        if (!(error instanceof DaemonEndpointUnavailableError) || error.reason !== 'occupied') {
          throw error
        }
        // Adopt the endpoint winner; retrying launch loses the same race.
        return await preserveDaemon(await adopt(), true)
      }
      return await preserveDaemon(launched.identity, false)
    } catch (error) {
      releaseAdoptionClient()
      // A publisher refuses unverified endpoints. Rescue adoption must authenticate the incumbent.
      if ((await probeSocketConnect(socketPath)) === 'connected') {
        try {
          return await preserveDaemon(await adopt(), true)
        } catch {
          releaseAdoptionClient()
        }
      }
      throw error
    }
  }
}
