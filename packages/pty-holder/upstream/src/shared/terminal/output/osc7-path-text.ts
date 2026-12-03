// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/output/osc7-path-text.ts

// Rules both OSC 7 parsers (the daemon's and the renderer's) share, so they agree on a folder.

/** A `%` not followed by two hex digits is a literal `%` (nushell sends folder names unencoded). */
export function escapeLiteralPercent(text: string): string {
  return text.replace(/%(?![0-9A-Fa-f]{2})/g, '%25')
}

/**
 * No path can contain NUL, and node-pty silently truncates a cwd at one while execFile can throw;
 * refusing keeps the last good folder. Other control characters are legal in folder names.
 */
export function hasNulCharacter(path: string): boolean {
  return path.includes('\0')
}
