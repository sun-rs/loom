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
 * Source: src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts
 */

import { sameFence, type PtyHost, type PtySnapshot } from '../pty-host.ts'

/** Checks a prompt write runs before it types or submits. */
export function createAgentPromptWritabilityGuard(
  host: PtyHost,
  expected: PtySnapshot,
  guard: () => boolean
) {
  const assertWritable = (): void => {
    if (!guard()) throw new Error('terminal_not_writable')
  }
  const beforeWrite = async (pastedText?: string): Promise<boolean> => {
    assertWritable()
    const before = await host.status()
    if (!sameFence(expected, before)) return false
    const draft = await host.inspectDraft(before, pastedText)
    const after = await host.status()
    assertWritable()
    return sameFence(before, after) && draft === (pastedText === undefined ? 'empty' : 'exact')
  }
  return { assertWritable, beforeWrite }
}

/** Runs the async submit gate before Enter: a worker brief (`withholdSubmitOnDialog`) first reads
 *  what Enter would reach in the host's draft check, then returns `checkNow`
 *  for the caller to run synchronously after the last await, right before Enter. */
export async function guardAgentPromptSubmit(
  beforeWrite: () => Promise<boolean>,
  checkNow: () => 'enter_withheld' | null
): Promise<{
  held: 'enter_withheld' | null
  checkNow: (() => 'enter_withheld' | null) | null
}> {
  const writable = await beforeWrite().catch(() => false)
  const held = writable ? null : 'enter_withheld'
  if (held) {
    return { held, checkNow: null }
  }
  return {
    held: null,
    checkNow
  }
}
