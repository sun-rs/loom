// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-spawner.ts

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { resolveDaemonUnixSocketPath } from './publication/daemon-socket-endpoint-path'

export function getDaemonSocketPath(
  runtimeDir: string,
  protocolVersion = PROTOCOL_VERSION
): string {
  // Version the Windows pipe to exclude daemons with incompatible protocols.
  if (process.platform === 'win32') {
    const suffix = createHash('sha256').update(runtimeDir).digest('hex').slice(0, 12)
    return `\\\\?\\pipe\\orca-terminal-host-v${protocolVersion}-${suffix}`
  }
  return resolveDaemonUnixSocketPath(runtimeDir, `daemon-v${protocolVersion}.sock`)
}

export function getDaemonTokenPath(runtimeDir: string, protocolVersion = PROTOCOL_VERSION): string {
  return join(runtimeDir, `daemon-v${protocolVersion}.token`)
}

/** Use distinct private credentials on the same v68 socket for observer and manual mirror roles. */
export function getMirrorTokenPath(
  runtimeDir: string,
  access: 'observe' | 'manual',
  protocolVersion = PROTOCOL_VERSION
): string {
  return join(runtimeDir, `daemon-v${protocolVersion}.${access}.token`)
}

export function getDaemonPidPath(runtimeDir: string, protocolVersion = PROTOCOL_VERSION): string {
  return join(runtimeDir, `daemon-v${protocolVersion}.pid`)
}
