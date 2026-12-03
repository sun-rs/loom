// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/shared/agent-hook-listener/providers/antigravity/antigravity-events.ts

import { readAntigravityToolCall } from './antigravity-tool-fields'

/** agy sends a backgrounded run_command's PostToolUse only when the command ends; daemons are never expected to. */
export function trackAntigravityBackgroundCommand(
  state: { antigravityChildWorkByPaneKey: Map<string, { commands?: Set<string> }> },
  paneKey: string,
  eventName: unknown,
  conversationId: string | undefined,
  hookPayload: Record<string, unknown>
): void {
  const { toolName, toolInputSource } = readAntigravityToolCall(hookPayload)
  const stepIdx = hookPayload.stepIdx
  if (
    toolName !== 'run_command' ||
    !conversationId ||
    typeof stepIdx !== 'number' ||
    (eventName !== 'PreToolUse' && eventName !== 'PostToolUse')
  ) {
    return
  }
  const key = `${conversationId}:${stepIdx}`
  if (eventName === 'PostToolUse') {
    state.antigravityChildWorkByPaneKey.get(paneKey)?.commands?.delete(key)
    return
  }
  const args =
    typeof toolInputSource === 'object' && toolInputSource !== null ? toolInputSource : {}
  if ('IsDaemon' in args && args.IsDaemon === true) {
    return
  }
  const work = antigravityChildWork(state, paneKey)
  work.commands = (work.commands ?? new Set()).add(key)
}

function antigravityChildWork(state: { antigravityChildWorkByPaneKey: Map<string, { commands?: Set<string> }> }, paneKey: string): { commands?: Set<string> } {
  let work = state.antigravityChildWorkByPaneKey.get(paneKey)
  if (!work) {
    work = {}
    state.antigravityChildWorkByPaneKey.set(paneKey, work)
  }
  return work
}
