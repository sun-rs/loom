// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/main/native-chat/agent-session-journal/history-import/adopted-transcript-source.ts

import { basename, dirname } from 'node:path'
import { encodeClaudeProjectPaths, isClaudeProjectOwnBucketName } from './claude-project-dir-encoding'

// Windows file systems resolve bucket names without case, as the agents' own lookups do.
export function isWorkspaceCwdBucket(filePath: string, cwd: string): boolean {
  const fold = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name)
  return (
    encodeClaudeProjectPaths(cwd).some((encoded) =>
      isClaudeProjectOwnBucketName(fold(basename(dirname(filePath))), fold(encoded))
    )
  )
}
