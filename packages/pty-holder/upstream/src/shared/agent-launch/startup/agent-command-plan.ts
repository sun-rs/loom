// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-launch/startup/agent-command-plan.ts

import { extractLeadingEnvAssignments } from '@loom/pty-holder-protocol/upstream/src/shared/shell/launch/command-environment'
import {
  tokenizeCustomCommandTemplate,
  type CommandTemplateBackslash
} from '@loom/pty-holder-protocol/upstream/src/shared/source-control/ai/generation/commit-message-prompt'

export function parseAgentCommand(
  defaultBinary: string,
  commandOverride: string | undefined,
  backslash: CommandTemplateBackslash = 'escape'
):
  | {
      ok: true
      binary: string
      prefixArgs: string[]
      env?: Record<string, string>
      divergesFromShell: boolean
    }
  | { ok: false; error: string } {
  const command = commandOverride?.trim()
  if (!command) {
    return { ok: true, binary: defaultBinary, prefixArgs: [], divergesFromShell: false }
  }

  const tokenized = tokenizeCustomCommandTemplate(command, backslash)
  if (!tokenized.ok) {
    return { ok: false, error: `Agent command override is invalid: ${tokenized.error}` }
  }
  const { env, rest } = extractLeadingEnvAssignments(tokenized.tokens)
  const [binary, ...prefixArgs] = rest
  if (!binary) {
    return { ok: false, error: 'Agent command override must start with a binary name.' }
  }
  return {
    ok: true,
    binary,
    prefixArgs,
    ...(env ? { env } : {}),
    divergesFromShell: tokenized.spans.some((span) => span.divergesFromShell)
  }
}

export function planAgentBinary(...args: Parameters<typeof parseAgentCommand>) {
  const parsed = parseAgentCommand(...args)
  if (!parsed.ok) {
    return parsed
  }
  const { divergesFromShell: _divergesFromShell, ...plan } = parsed
  return plan
}
