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
 * Source: src/shared/agent-hook-listener/transcript-lines.ts
 */

export function extractAntigravityUserRequest(content: string): string | undefined {
  const opener = '<USER_REQUEST>'
  const closer = '</USER_REQUEST>'
  // Strip the outer record separator only so the attribution digest still sees the typed bytes.
  const end = content.lastIndexOf(closer)
  const suffix = /^(?:\r?\n<ADDITIONAL_METADATA>\r?\n[\s\S]*?\r?\n<\/ADDITIONAL_METADATA>)?(?:\r?\n<USER_SETTINGS_CHANGE>\r?\n[\s\S]*?\r?\n<\/USER_SETTINGS_CHANGE>)?$/u
  const wrapped = content.startsWith(opener) && end >= opener.length && suffix.test(content.slice(end + closer.length))
  const text =
    wrapped ? content.slice(opener.length, end).replace(/^\r?\n/, '').replace(/\r?\n$/, '') : content
  return text.trim().length > 0 ? text : undefined
}
