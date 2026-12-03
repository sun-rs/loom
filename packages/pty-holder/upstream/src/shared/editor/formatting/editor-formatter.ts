// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/editor/formatting/editor-formatter.ts

import { z } from 'zod'
import { tokenizeCustomCommandTemplate } from '@loom/pty-holder-protocol/upstream/src/shared/source-control/ai/generation/commit-message-prompt'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const editorFormatterSchema = lazyZodSchema(() =>
  z.object({
    command: z.string().max(4096),
    include: z.array(z.string().min(1).max(512)).max(32)
  })
)

export type EditorFormatter = z.infer<typeof editorFormatterSchema>

export type EditorFormatResult = { kind: 'skipped' } | { kind: 'formatted'; text: string }

export const DEFAULT_FORMATTER_INCLUDE = '**/*.{ts,tsx,js,jsx,json,css,scss,html,md,yaml,yml}'

export function editorFormatterArgv(
  command: string,
  filePath: string,
  relativePath: string,
  platform: NodeJS.Platform
): string[] {
  const parsed = tokenizeCustomCommandTemplate(command, platform === 'win32' ? 'literal' : 'escape')
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  if (!parsed.tokens[0]) {
    throw new Error('Configure a formatter command in project settings.')
  }
  if (parsed.tokens.some((token) => token === '--write' || token === '-w')) {
    throw new Error('Use a stdin/stdout formatter command, without --write or -w.')
  }
  // Substitute after tokenization: paths are arguments, never shell syntax or another template.
  return parsed.tokens.map((token) =>
    token.replace(/\$\{(file|relativeFile)\}/g, (_, name: string) =>
      name === 'file' ? filePath : relativePath
    )
  )
}
