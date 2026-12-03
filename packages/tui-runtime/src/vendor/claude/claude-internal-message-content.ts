/*
 * MIT License
 *
 * Copyright (c) 2026 Lovecast Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * StablyAI Orca commit 833d887e90db420292bc6613006c615cd7e9e9a1
 * Source: src/main/claude/structured/journal/claude-internal-message-content.ts
 */

import { asRecord } from './session-record-fields.ts'

export function isClaudeInjectedUserMessage(frame: Record<string, unknown>): boolean {
  return (
    frame.type === 'user' &&
    (frame.isMeta === true ||
      frame.isSynthetic === true ||
      frame.isCompactSummary === true ||
      asRecord(frame.origin)?.kind === 'task-notification')
  )
}

/** A delivered task notification: Claude resuming on its own, a turn no prompt opened. */
export function isClaudeTaskNotificationTurnStart(frame: Record<string, unknown>): boolean {
  return (
    frame.type === 'user' &&
    asRecord(frame.origin)?.kind === 'task-notification' &&
    frame.isMeta !== true &&
    frame.isSynthetic !== true &&
    frame.isCompactSummary !== true
  )
}

/** Resume repair text is not conversation; semantic siblings still take their normal paths. */
export function claudeMessageWithoutSyntheticText(
  frame: Record<string, unknown>
): Record<string, unknown> | null {
  const message = asRecord(frame.message)
  const usage = asRecord(message?.usage)
  const content = message?.content
  if (
    frame.type !== 'assistant' ||
    message?.role !== 'assistant' ||
    message.model !== '<synthetic>' ||
    message.stop_reason !== 'stop_sequence' ||
    message.stop_sequence !== '' ||
    frame.error !== undefined ||
    frame.isApiErrorMessage === true ||
    frame.apiErrorStatus !== undefined ||
    frame.is_api_error_message === true ||
    frame.api_error !== undefined ||
    !usage ||
    ![
      'input_tokens',
      'cache_creation_input_tokens',
      'cache_read_input_tokens',
      'output_tokens'
    ].every((key) => usage[key] === 0) ||
    !Array.isArray(content)
  ) {
    return frame
  }
  const text = content
    .flatMap((part) => {
      const block = asRecord(part)
      return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []
    })
    .join('\n')
    .trim()
  if (text !== 'No response requested.') {
    return frame
  }
  const remaining = content.filter((part) => asRecord(part)?.type !== 'text')
  return remaining.length ? { ...frame, message: { ...message, content: remaining } } : null
}
