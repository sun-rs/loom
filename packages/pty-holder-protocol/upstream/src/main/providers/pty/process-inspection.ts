// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/providers/pty/process-inspection.ts

import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'

/** scanChildProcesses requests decision-time evidence; steady polls may rely on the next tick to correct stale reads. */
export type PtyProcessInspectionOptions = {
  foregroundOnly?: boolean
  expectedIncarnationId?: PtyIncarnationId
  scanChildProcesses?: boolean
  /** Workspace cleanup requests a process capture from after the user clicked. */
  runningWorkSinceMs?: number
  signal?: AbortSignal
  /** Adoption only: ignore members outside both shell ancestry and console; close still reaches the whole job. */
  ignoreDetached?: boolean
  /** Name-only cadence polls may use cheap captures and omit evidence; evidence consumers must never set this. */
  steadyState?: boolean
  /** With steadyState: the caller tracks no agent, so Windows judges children by PTY job membership alone. */
  jobMembershipOnly?: boolean
  /** Also reach a session the daemon still runs that no window has reattached since a relaunch.
   *  The WSL move gate and the cleanup runner, which must see what teardown would stop; others read it as gone. */
  includeUnattached?: boolean
}
