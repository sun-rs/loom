// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/providers/foreground/context-paths.ts

import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'

export function getAgentForegroundContextPaths(options: {
  cwd?: string
  worktreeId?: string | null
}): string[] {
  const worktreePath = options.worktreeId
    ? splitWorktreeIdForFilesystem(options.worktreeId)?.worktreePath
    : undefined
  return [...new Set([options.cwd, worktreePath].filter((path): path is string => Boolean(path)))]
}
