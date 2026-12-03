// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-client-frame-guards.ts

// Validate parsed JSON before socket handlers access it; malformed frames must not crash the daemon.
import type { DaemonRequest } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { HelloMessage } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Field types only; the caller still checks version, token and role values for its replies. */
export function isHelloFrame(value: unknown): value is HelloMessage {
  return (
    isRecord(value) &&
    value.type === 'hello' &&
    typeof value.version === 'number' &&
    typeof value.token === 'string' &&
    typeof value.clientId === 'string' &&
    typeof value.role === 'string' &&
    (value.frontConnectionId === undefined || typeof value.frontConnectionId === 'string')
  )
}

/** Check only routing fields; payload validation failures become router error replies. */
export function isDaemonRequestFrame(value: unknown): value is DaemonRequest {
  return isRecord(value) && typeof value.id === 'string' && typeof value.type === 'string'
}
