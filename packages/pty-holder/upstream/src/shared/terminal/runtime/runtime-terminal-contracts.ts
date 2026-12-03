// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/runtime/runtime-terminal-contracts.ts

export type RuntimeTerminalRowMetadata = {
  wrapped: boolean
  trailingSpaces: number
}

export type RuntimeTerminalProjection = {
  lines: string[]
  draft?: string
  tailRows?: RuntimeTerminalRowMetadata[]
}

export type RuntimeTerminalPresentation = 'background' | 'focused'
