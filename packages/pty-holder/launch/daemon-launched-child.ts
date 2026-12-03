// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-launched-child.ts

import type { ChildProcess } from 'node:child_process'
import { DAEMON_EXIT_ENDPOINT_OCCUPIED } from '../endpoint/publication/daemon-endpoint-ownership'
import type { DaemonEndpointIdentity } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'
import {
  spawnDaemonChildProcess,
  type DaemonChildSpawnOptions
} from './daemon-launched-child-spawn'
import { parseDaemonReadyIdentity } from '../endpoint/identity/daemon-ready-identity'

/** Default readiness IPC budget; callers may allow longer. */
export const DAEMON_CHILD_STARTUP_TIMEOUT_MS = 10_000
const STARTUP_STDERR_MAX_BYTES = 8192

export class DaemonEndpointUnavailableError extends Error {
  constructor(
    readonly reason: string,
    options?: ErrorOptions
  ) {
    super(`Daemon could not take the endpoint: ${reason}`, options)
  }
}

export type LaunchedDaemonChild = {
  child: ChildProcess
  identity: DaemonEndpointIdentity
}

export async function launchDaemonChild(
  options: DaemonChildSpawnOptions
): Promise<LaunchedDaemonChild> {
  const { launchNonce } = options
  const child = spawnDaemonChildProcess(options)

  // Bound startup stderr while retaining the crash tail.
  let startupStderr = ''
  let collectingStderr = true
  const onStartupStderr = (chunk: Buffer): void => {
    if (!collectingStderr) {
      return
    }
    startupStderr += chunk.toString('utf8')
    if (startupStderr.length > STARTUP_STDERR_MAX_BYTES) {
      startupStderr = startupStderr.slice(-STARTUP_STDERR_MAX_BYTES)
    }
  }
  child.stderr?.on('data', onStartupStderr)
  // A live stderr pipe retains the parent event loop and blocks Electron exit.
  const releaseStderr = (): void => {
    collectingStderr = false
    child.stderr?.off('data', onStartupStderr)
    child.stderr?.destroy()
  }

  let launchedIdentity: DaemonEndpointIdentity | null = null
  let endpointOccupied = false
  const startupSignal = new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    function cleanupStartupListeners(): void {
      if (timer) {
        clearTimeout(timer)
      }
      child.off('message', onReadyMessage)
      child.off('error', onStartupError)
      child.off('exit', onStartupExit)
    }
    async function fail(error: Error): Promise<void> {
      if (settled) {
        return
      }
      settled = true
      cleanupStartupListeners()
      const stderrTail = startupStderr.trim()
      if (stderrTail) {
        console.warn(`[daemon] startup failed; captured stderr tail:\n${stderrTail}`)
      }
      releaseStderr()
      const startupError = stderrTail
        ? new Error(`${error.message}\nDaemon stderr (tail):\n${stderrTail}`)
        : error
      // A late readiness reply can follow publication and client adoption. Release this launch
      // channel without signaling a process that could already own a session.
      if (child.connected) child.disconnect()
      child.unref()
      reject(startupError)
    }
    function onReadyMessage(msg: unknown): void {
      if (!msg || typeof msg !== 'object') {
        return
      }
      const type = 'type' in msg ? msg.type : undefined
      if (type === 'endpoint-unavailable') {
        // Preserve the endpoint-race outcome so the launcher can adopt the winner.
        const reason = 'reason' in msg && typeof msg.reason === 'string' ? msg.reason : 'occupied'
        endpointOccupied = reason === 'occupied'
        void fail(new Error(`Daemon could not take the endpoint: ${reason}`))
        return
      }
      if (type === 'ready') {
        if (settled) {
          return
        }
        // Match hello against the daemon's own identity; child.pid may still identify a wrapper.
        const readyIdentity = parseDaemonReadyIdentity(msg)
        if (!readyIdentity) {
          void fail(new Error('Daemon readiness identity is incomplete'))
          return
        }
        launchedIdentity = {
          ...readyIdentity,
          launchNonce
        }
        settled = true
        // Release listeners so they do not retain the launch closure.
        cleanupStartupListeners()
        // Release parent event-loop references while the detached daemon keeps running.
        releaseStderr()
        if (child.connected) child.disconnect()
        child.unref()
        resolve()
      }
    }

    function onStartupError(err: Error): void {
      void fail(err)
    }

    function onStartupExit(code: number | null): void {
      if (code === DAEMON_EXIT_ENDPOINT_OCCUPIED) {
        // Exit may settle this wait before the occupied-endpoint IPC notification arrives.
        endpointOccupied = true
      }
      void fail(new Error(`Daemon exited during startup with code ${code}`))
    }

    timer = setTimeout(() => {
      void fail(new Error('Daemon startup timed out'))
    }, options.startupTimeoutMs ?? DAEMON_CHILD_STARTUP_TIMEOUT_MS)

    child.on('message', onReadyMessage)
    child.on('error', onStartupError)
    child.on('exit', onStartupExit)
  })

  try {
    await startupSignal
  } catch (error) {
    if (endpointOccupied) {
      throw new DaemonEndpointUnavailableError('occupied', { cause: error })
    }
    throw error
  }
  if (!launchedIdentity) {
    throw new Error('Daemon readiness identity is incomplete')
  }
  return { child, identity: launchedIdentity }
}
