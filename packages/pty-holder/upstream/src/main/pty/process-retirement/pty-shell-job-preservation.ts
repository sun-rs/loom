// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/process-retirement/pty-shell-job-preservation.ts

import type { DescendantSnapshot } from './pty-descendant-termination'

/** Let SIGHUP decide shell-owned background jobs on graceful close; still sweep agent-created groups. */
export function excludeShellBackgroundJobs(
  snapshot: DescendantSnapshot,
  shellIsRootChild: boolean
): DescendantSnapshot {
  const rootPid = snapshot.root?.pid
  let shell = { pid: rootPid, pgid: snapshot.rootPgid }
  if (shellIsRootChild) {
    const children = snapshot.descendants.filter((row) => row.ppid === rootPid)
    // Without one unambiguous shell, sweep everything rather than guess.
    if (children.length !== 1) {
      return snapshot
    }
    shell = children[0]
  }
  const shellJobPgids = new Set(
    snapshot.descendants
      .filter(
        (row) =>
          row.pid === row.pgid &&
          row.ppid === shell.pid &&
          row.pgid !== shell.pgid &&
          row.pgid !== snapshot.rootPgid &&
          (row.tpgid ?? 0) > 0 &&
          row.pgid !== row.tpgid
      )
      .map((row) => row.pgid)
  )
  if (shellJobPgids.size === 0) {
    return snapshot
  }
  return {
    ...snapshot,
    descendants: snapshot.descendants.filter((row) => !shellJobPgids.has(row.pgid))
  }
}
