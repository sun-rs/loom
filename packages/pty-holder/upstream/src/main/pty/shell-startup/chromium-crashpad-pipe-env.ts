// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/shell-startup/chromium-crashpad-pipe-env.ts

/** Windows environment names are case-insensitive, so match every casing of Chromium's pipe key. */
export function isChromiumCrashpadPipeNameKey(key: string): boolean {
  return key.toUpperCase() === 'CHROME_CRASHPAD_PIPE_NAME'
}

/** Chromium children register with this pipe; a surviving pane outlives the main process owning it (#19792). */
export function removeChromiumCrashpadPipeName(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) {
    if (isChromiumCrashpadPipeNameKey(key)) {
      delete env[key]
    }
  }
}
