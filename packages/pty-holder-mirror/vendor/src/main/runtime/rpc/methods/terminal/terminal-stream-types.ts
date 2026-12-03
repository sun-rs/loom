// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/rpc/methods/terminal/terminal-stream-types.ts

import type { TerminalOutputMeta } from '../../terminal/terminal-output-frame-chunks.ts'

export type TerminalOutputChunk = {
  data: string
  bytes: number
  meta?: TerminalOutputMeta
}

export type TerminalMultiplexStream = {
  pendingOutput: TerminalOutputChunk[]
  pendingOutputBytes: number
  pendingOutputOverflowed: boolean
}
