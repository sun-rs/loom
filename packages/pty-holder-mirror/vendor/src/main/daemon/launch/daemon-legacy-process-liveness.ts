// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/launch/daemon-legacy-process-liveness.ts

import { readFile } from 'node:fs/promises'
import { getDaemonPidPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import { errnoCodeOrUnknown } from '@loom/pty-holder-protocol/upstream/src/shared/errors/errno-code'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse.ts'

/**
 * The strict, non-blocking form, for callers that read false as "no daemon here": exit proof, and
 * discovery deciding whether a record may be deleted. Only a missing pid file (ENOENT) or a whole
 * record's positive pid naming no process (ESRCH) proves the daemon gone; an unreadable or torn
 * record, or one naming no positive pid, may still stand for a live daemon.
 */
export async function legacyDaemonMayStillRun(
  runtimeDir: string,
  protocolVersion: number
): Promise<boolean> {
  try {
    const content = await readFile(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
    // Only a whole record proves which process it names: a torn one's integer prefix (of `12.5`, `12e3`,
    // or a cut-off pid) may name another process, whose ESRCH says nothing about this daemon. Nor does
    // signal 0 to zero or a negative pid, which probes a process group.
    const trimmed = content.trim()
    // A bare record proves a pid only as plain digits; `1e3`, `0x10` or a zero-padded token is not one.
    const pid = trimmed.startsWith('{')
      ? (parseDaemonPidFile(trimmed)?.pid ?? null)
      : /^[1-9]\d*$/.test(trimmed)
        ? Number(trimmed)
        : null
    if (pid === null || !Number.isSafeInteger(pid) || pid <= 0) {
      return true
    }
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !['ENOENT', 'ESRCH'].includes(errnoCodeOrUnknown(error))
  }
}
