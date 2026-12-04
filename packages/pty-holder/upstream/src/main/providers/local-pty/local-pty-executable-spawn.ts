// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/providers/local-pty/local-pty-executable-spawn.ts

import { basename, isAbsolute, join } from 'node:path'
import { existsSync, accessSync, statSync, chmodSync, constants as fsConstants } from 'node:fs'
let didEnsureSpawnHelperExecutable = false

const UNIX_SHELL_FALLBACKS = ['/bin/zsh', '/bin/bash', '/bin/sh'] as const

export function getNodePtySpawnHelperCandidates(): string[] {
  const unixTerminalPath = require.resolve('node-pty/lib/unixTerminal.js')
  const packageRoot =
    basename(unixTerminalPath) === 'unixTerminal.js'
      ? unixTerminalPath.replace(/[/\\]lib[/\\]unixTerminal\.js$/, '')
      : unixTerminalPath

  return [
    join(packageRoot, 'build', 'Release', 'spawn-helper'),
    join(packageRoot, 'build', 'Debug', 'spawn-helper'),
    join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
  ]
}

export function getShellValidationError(shellPath: string): string | null {
  if (!existsSync(shellPath)) {
    return (
      `Shell "${shellPath}" does not exist. ` +
      `Set a valid SHELL environment variable or install zsh/bash.`
    )
  }
  try {
    accessSync(shellPath, fsConstants.X_OK)
  } catch {
    return `Shell "${shellPath}" is not executable. Check file permissions.`
  }
  return null
}

/** Resolve absolute Unix paths before fork; leave bare/relative commands to execvp PATH/cwd lookup. */
export function resolveUnixShellPath(shellPath: string): string {
  if (!isAbsolute(shellPath)) {
    return shellPath
  }
  const candidates = [
    shellPath,
    ...UNIX_SHELL_FALLBACKS.filter((candidate) => candidate !== shellPath)
  ]
  const resolved = candidates.find((candidate) => getShellValidationError(candidate) === null)
  if (resolved) {
    return resolved
  }
  throw new Error(`No executable Unix shell found (tried: ${candidates.join(', ')})`)
}

/** macOS node-pty requires spawn-helper to be executable. */
export function ensureNodePtySpawnHelperExecutable(): void {
  if (didEnsureSpawnHelperExecutable || process.platform !== 'darwin') {
    return
  }
  didEnsureSpawnHelperExecutable = true

  try {
    for (const candidate of getNodePtySpawnHelperCandidates()) {
      if (!existsSync(candidate)) {
        continue
      }
      const mode = statSync(candidate).mode
      if ((mode & 0o111) !== 0) {
        return
      }
      chmodSync(candidate, mode | 0o755)
      return
    }
  } catch (error) {
    console.warn(
      `[pty] Failed to ensure node-pty spawn-helper is executable: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
