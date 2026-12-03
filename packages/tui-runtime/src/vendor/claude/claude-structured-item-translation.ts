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
 * Source: src/main/claude/structured/journal/claude-structured-item-translation.ts
 */

import { isClaudeInjectedUserMessage } from './claude-internal-message-content.ts'

export type ClaudeMessageEnvelope = {
  sessionId: string
  uuid: string
  role: 'assistant' | 'user'
  content: unknown[]
  /** Messages API id shared by every frame of one streamed assistant message. */
  messageId: string | null
  parentToolUseId: string | null
  isInjectedUserTurn?: boolean
}

export function claudeRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function claudeText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function readClaudeMessageEnvelope(
  frame: Record<string, unknown>
): ClaudeMessageEnvelope | null {
  if (frame.type !== 'assistant' && frame.type !== 'user') {
    return null
  }
  const message = claudeRecord(frame.message)
  const sessionId = claudeText(frame.session_id)
  const uuid = claudeText(frame.uuid)
  const role = message?.role
  const isInjectedUserTurn = isClaudeInjectedUserMessage(frame)
  return sessionId && uuid && (role === 'assistant' || role === 'user')
    ? {
        sessionId,
        uuid,
        role,
        content: messageContent(message?.content),
        isInjectedUserTurn,
        messageId: claudeText(message?.id),
        parentToolUseId: claudeText(frame.parent_tool_use_id)
      }
    : null
}

// A user replay may carry its text as a bare string (MessageParam), not blocks.
function messageContent(content: unknown): unknown[] {
  if (Array.isArray(content)) {
    return content
  }
  const text = claudeText(content)
  return text ? [{ type: 'text', text }] : []
}
