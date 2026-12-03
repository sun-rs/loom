// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-launch/startup/agent-draft-platform-limit.ts

const WIN32_INLINE_DRAFT_LIMIT_CHARS = 24_000

export function inlineAgentDraftFitsPlatform(args: {
  command: string
  env?: Record<string, string>
  platform: NodeJS.Platform
}): boolean {
  if (args.platform !== 'win32') {
    return true
  }
  const envChars = Object.entries(args.env ?? {}).reduce(
    (total, [key, value]) => total + key.length + value.length,
    0
  )
  // Windows argv/env ceilings require large drafts to use post-ready paste.
  return args.command.length + envChars <= WIN32_INLINE_DRAFT_LIMIT_CHARS
}
