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
 * Source: src/main/claude/transcripts/claude-transcript-root-prompt.ts
 */

import { claudeTranscriptPrompt, type DecodeRootPrompt } from './claude-transcript-prompt.ts'
import { readClaudeMessageEnvelope } from './claude-structured-item-translation.ts'

/** Attachments/queued steer and tool results continue the existing root. */
export function claudeTranscriptRootPrompt(row: Record<string, unknown>, decodeRootPrompt: DecodeRootPrompt): string | null {
  if (row.type !== 'user' || row.isSidechain === true || row.parent_tool_use_id != null) {
    return null
  }
  const envelope = readClaudeMessageEnvelope({
    ...row,
    session_id: row.sessionId,
    parent_tool_use_id: null
  })
  const { decoded, ignored, internalTurnStart } = claudeTranscriptPrompt(
    row,
    envelope,
    decodeRootPrompt
  )
  return !ignored && !internalTurnStart ? decoded : null
}
