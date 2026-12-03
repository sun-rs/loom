// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/main/antigravity/hook-events.ts

export const ANTIGRAVITY_EVENTS = [
  {
    eventName: 'PreInvocation',
    schema: 'direct',
    windowsWrapperFileName: 'antigravity-pre-invocation.cmd'
  },
  {
    eventName: 'PostInvocation',
    schema: 'direct',
    windowsWrapperFileName: 'antigravity-post-invocation.cmd'
  },
  { eventName: 'Stop', schema: 'direct', windowsWrapperFileName: 'antigravity-stop.cmd' },
  {
    eventName: 'PreToolUse',
    schema: 'tool',
    windowsWrapperFileName: 'antigravity-pre-tool-use.cmd'
  },
  {
    eventName: 'PostToolUse',
    schema: 'tool',
    windowsWrapperFileName: 'antigravity-post-tool-use.cmd'
  }
] as const

export type AntigravityEvent = (typeof ANTIGRAVITY_EVENTS)[number]

/** The no-op reply the managed script prints, for paths that skip the script. */
export function getAntigravityNoOpStdout(eventName: string): string | undefined {
  // Empty PreToolUse output leaves the decision to agy; any JSON, even {}, overrides its reviewer.
  if (eventName === 'PreToolUse') {
    return undefined
  }
  return eventName === 'Stop' ? '{"decision":""}' : '{}'
}
