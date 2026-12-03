// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/text/owned-utf16-suffix.ts

const COPY_BLOCK_CODE_UNITS = 4 * 1024

export function copyUtf16SuffixToOwnedString(value: string, suffixCodeUnits: number): string {
  const suffixLength = Math.max(0, Math.min(value.length, suffixCodeUnits))
  const start = value.length - suffixLength
  const blocks: string[] = []
  const codeUnits: number[] = []
  codeUnits.length = Math.min(COPY_BLOCK_CODE_UNITS, suffixLength)

  // Why: slice can retain an arbitrarily large V8 backing string.
  for (let offset = start; offset < value.length; offset += COPY_BLOCK_CODE_UNITS) {
    const blockLength = Math.min(COPY_BLOCK_CODE_UNITS, value.length - offset)
    codeUnits.length = blockLength
    for (let index = 0; index < blockLength; index += 1) {
      codeUnits[index] = value.charCodeAt(offset + index)
    }
    blocks.push(String.fromCharCode(...codeUnits))
  }
  return blocks.join('')
}
