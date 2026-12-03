// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-shutdown-requests.ts

import type { DaemonRequestRouterOptions } from './daemon-request-router'

type ShutdownOptions = Pick<
  DaemonRequestRouterOptions,
  'connections' | 'admission' | 'host' | 'lifecycle' | 'log' | 'ownerInput'
>

/** Idle retirement admits only the requesting connection and requires settled creation. */
export function daemonIdleExceptSessions(options: ShutdownOptions, clientId: string): boolean {
  const client = options.connections.get(clientId)
  return (
    options.lifecycle.isAcceptingWork() &&
    client !== undefined &&
    client.streamSocket !== null &&
    options.connections.size === 1 &&
    options.admission.inFlight === 0 &&
    options.ownerInput.inFlight === 0 &&
    !options.host.hasPendingCreations() &&
    options.connections.hasOnlyTransportsFor(client)
  )
}

/** A daemon still owning any terminal or chat agent never retires on request. */
export function answerShutdownIfIdle(
  options: ShutdownOptions,
  clientId: string,
  requestId: string
): { retiring: boolean } {
  const client = options.connections.get(clientId)
  const retiring =
    client !== undefined &&
    daemonIdleExceptSessions(options, clientId) &&
    options.host.listSessions().length === 0
  if (retiring) {
    options.lifecycle.retireAfterIdleReply(clientId, requestId, client.controlSocket)
  }
  return { retiring }
}
