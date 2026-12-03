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
 * Source: src/main/claude/transcripts/claude-transcript-turn-end.ts
 */

import { claudeRecord } from './claude-structured-item-translation.ts'
import { claudeMessageWithoutSyntheticText } from './claude-internal-message-content.ts'

/** An assistant row Claude wrote to report an auth or API failure rather than a completed reply. */
export function isClaudeTranscriptErrorRow(row: Record<string, unknown>): boolean {
  return (
    row.isApiErrorMessage === true ||
    row.is_api_error_message === true ||
    (row.error !== undefined && row.error !== null && row.error !== false && row.error !== '') ||
    (row.api_error !== undefined &&
      row.api_error !== null &&
      row.api_error !== false &&
      row.api_error !== '') ||
    (row.apiErrorStatus !== undefined && row.apiErrorStatus !== null) ||
    (row.api_error_status !== undefined && row.api_error_status !== null)
  )
}

/** A final reply's text, which ends a turn where Claude wrote no turn-duration row (most of its
 *  transcripts); a thinking line with the same stop reason can still be followed by more, and an
 *  auth/API error or synthetic repair frame never finishes a turn as a success. */
export function isClaudeTranscriptFinalReply(row: Record<string, unknown>): boolean {
  if (row.type !== 'assistant' || isClaudeTranscriptErrorRow(row)) {
    return false
  }
  const stripped = claudeMessageWithoutSyntheticText(row)
  if (!stripped) {
    return false
  }
  const message = claudeRecord(stripped.message)
  const content = Array.isArray(message?.content) ? message.content : []
  return (
    ['end_turn', 'stop_sequence'].includes(String(message?.stop_reason)) &&
    content.some((part) => claudeRecord(part)?.type === 'text') &&
    !content.some((part) => claudeRecord(part)?.type === 'tool_use')
  )
}
