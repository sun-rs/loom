// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/shell-startup/terminal-color-env.ts

export function removeInheritedNoColor(env: Record<string, string>): void {
  // Parent log settings must not disable terminal color; user startup files may still override.
  delete env.NO_COLOR
  if (env.FORCE_COLOR === '0') {
    delete env.FORCE_COLOR
  }
  if (env.CLICOLOR === '0') {
    delete env.CLICOLOR
  }
}
