// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-launch/contracts/workspace-launch-kind.ts

/** Derive launch kind from the resolved workspace ID on renderer and host. Floating has no backing row, uses its own directory setting and stays local; never trust caller-supplied kind. */

import type { AgentLaunchTarget } from './agent-launch-intent'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'

export type WorkspaceLaunchKind = 'git-worktree' | 'folder' | 'floating'

export function workspaceKindForWorktreeId(worktreeId: string): WorkspaceLaunchKind {
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return 'floating'
  }
  return parseWorkspaceKey(worktreeId)?.type === 'folder' ? 'folder' : 'git-worktree'
}

/** Derive existing kind from the resolved ID, never a selector; create kind describes the workspace being created. */
export function workspaceKindForLaunchTarget(target: AgentLaunchTarget): WorkspaceLaunchKind {
  if (target.kind === 'existing') {
    return workspaceKindForWorktreeId(target.worktree)
  }
  return target.kind === 'create-folder-workspace' ? 'folder' : 'git-worktree'
}
