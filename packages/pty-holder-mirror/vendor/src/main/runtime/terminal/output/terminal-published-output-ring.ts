// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/output/terminal-published-output-ring.ts

export type PublishedTerminalOutput = {
  data: string
  /** PTY output seq after this chunk. */
  seq: number
  rawLength: number
  transformed: boolean
  /** Set when this chunk changed the working directory. */
  cwd?: string
}
