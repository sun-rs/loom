// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/process-observation/tables/ps-locale-environment.ts

/** macOS ps localizes lstart (%c) and vis-encodes non-ASCII argv, and lsof prints non-ASCII paths as \xNN; ps, lsof and netstat run with en_US.UTF-8 to get the parsed shape (simctl pbcopy reuses it to read stdin as UTF-8). */
export function psLocaleEnvironment(): NodeJS.ProcessEnv | undefined {
  return process.platform === 'darwin' ? { ...process.env, LC_ALL: 'en_US.UTF-8' } : undefined
}
