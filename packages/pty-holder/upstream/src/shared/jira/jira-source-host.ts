// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/jira/jira-source-host.ts

import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'

export function resolveJiraSourceHostId(args: {
  workspaceHostId?: string | null
  groupExecutionHostId?: string | null
  groupConnectionId?: string | null
}): ExecutionHostId {
  const groupHostId =
    normalizeExecutionHostId(args.groupExecutionHostId) ??
    getConnectionExecutionHostId(args.groupConnectionId)
  const hostId = normalizeExecutionHostId(args.workspaceHostId) ?? groupHostId
  return parseExecutionHostId(hostId)?.kind === 'ssh' ? LOCAL_EXECUTION_HOST_ID : hostId
}
