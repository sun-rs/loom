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
 * Source: src/main/claude/transcripts/claude-transcript-prompt.ts
 */

import { isClaudeToolResultContent } from './claude-tool-content.ts'
import { isClaudeTaskNotificationTurnStart } from './claude-internal-message-content.ts'
import type { ClaudeMessageEnvelope } from './claude-structured-item-translation.ts'

export type DecodeRootPrompt = (envelope: ClaudeMessageEnvelope) => string | null

export function claudeTranscriptPrompt(
  row: Record<string, unknown>,
  envelope: ClaudeMessageEnvelope | null,
  decodeRootPrompt: DecodeRootPrompt
) {
  const candidate =
    envelope?.role === 'user' &&
    envelope.content.some((part) => !isClaudeToolResultContent(part))
  const prompt = candidate && !envelope.isInjectedUserTurn
  const decoded = prompt ? decodeRootPrompt(envelope) : null
  // A stop marker restates the chat's own interrupted turn, which its turn row already reads.
  return {
    decoded,
    ignored: prompt && !decoded,
    internalTurnStart: candidate && isClaudeTaskNotificationTurnStart(row)
  }
}
