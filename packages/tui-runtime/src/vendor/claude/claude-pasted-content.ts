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
 * Source: src/shared/agent-hook-listener/providers/claude/transcripts/claude-pasted-content.ts
 */

// Claude wraps a whole pasted text block; prose around it is still literal user text.
export function unwrapClaudePastedContent(text: string): string {
  const trimmed = text.trim()
  const open = /^<pasted_content(?: id="([^"<>\r\n]{1,64})")?>\r?\n/.exec(trimmed)
  if (!open) {
    return text
  }
  const close = open[1] ? `</pasted_content id="${open[1]}">` : '</pasted_content>'
  if (!trimmed.endsWith(close)) {
    return text
  }
  const body = trimmed.slice(open[0].length, -close.length)
  // Why: the id is what lets pasted text carry literal tags; only a same-id tag is ambiguous.
  const ambiguous = open[1]
    ? body.includes(close) || body.includes(`<pasted_content id="${open[1]}">`)
    : body.includes('<pasted_content') || body.includes('</pasted_content')
  if (!body.endsWith('\n') || ambiguous) {
    return text
  }
  return body.slice(0, body.endsWith('\r\n') ? -2 : -1)
}
