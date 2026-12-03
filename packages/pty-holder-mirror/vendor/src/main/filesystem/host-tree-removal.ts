// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/filesystem/host-tree-removal.ts

// Host deletion needs bounded Windows lock retries and unpatched fs for Electron’s .asar handling.

import { win32 } from 'node:path'
import { rm } from './asar-transparent-fs.ts'
import { isWindowsAbsolutePathLike } from '../../shared/file-access/cross-platform-path.ts'
import { isWslUncPath } from '../../shared/file-access/wsl-paths.ts'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal.ts'
import { describeRemovalFailure } from './host-tree-removal-failure.ts'

/** Convert a native host filesystem path to the Win32 long-path namespace. */
export function toHostFilesystemPath(targetPath: string): string {
  // WSL callers supply POSIX paths even on Windows; do not interpret them as drive-relative paths.
  return process.platform === 'win32' &&
    isWindowsAbsolutePathLike(targetPath) &&
    !isWslUncPath(targetPath)
    ? win32.toNamespacedPath(targetPath)
    : targetPath
}

export function toHostRemovalPath(targetPath: string): string {
  // Node deletion uses Win32 long paths even after Git has verified the target.
  return toHostFilesystemPath(targetPath)
}

/** Recursively remove a host directory tree, retrying transient Windows locks as whole passes. */
export async function removeHostTree(
  targetPath: string,
  options: { signal?: AbortSignal; beforeAttempt?: () => Promise<boolean> } = {}
): Promise<void> {
  const { signal, beforeAttempt } = options
  try {
    await removeTree(toHostRemovalPath(targetPath), {
      signal,
      rm: beforeAttempt
        ? async (path, rmOptions) => {
            if (!(await beforeAttempt())) {
              return
            }
            signal?.throwIfAborted()
            await rm(path, rmOptions)
          }
        : rm
    })
  } catch (error) {
    throw describeRemovalFailure(error)
  }
}
