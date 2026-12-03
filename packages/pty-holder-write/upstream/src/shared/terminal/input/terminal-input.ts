// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/input/terminal-input.ts

import { measureUtf8ByteLength } from '../../text/utf8-byte-limits.ts'

export const TERMINAL_INPUT_MAX_BYTES = 16 * 1024 * 1024

export function isTerminalInputTooLarge(
  text: string,
  maxBytes = TERMINAL_INPUT_MAX_BYTES
): boolean {
  return (
    text.length > maxBytes ||
    measureUtf8ByteLength(text, { stopAfterBytes: maxBytes }).exceededLimit
  )
}
