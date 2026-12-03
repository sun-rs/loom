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
 * Source: src/main/runtime/terminal/wait/program-sign-in-screen.ts
 */

// agy's "Signing in..." spinner reports the same blocked:auth as its login menu (#44603); only the menu needs a human.
const SIGN_IN_WAIT_SCREEN_MARKERS = [
  // agy 1.5.x with no saved credential.
  'select login method',
  // agy 1.5.x with AGY_ADC_AUTH set and no usable Application Default Credentials.
  'no authentication methods available'
] as const

const SIGNING_IN_MARKER = 'signing in...'

/** Whether the tail ends at a screen that waits for a human to sign in, not at a sign-in still in progress. */
export function isProgramSignInWaitScreen(tail: string): boolean {
  const normalized = tail.toLowerCase()
  const signingInAt = normalized.lastIndexOf(SIGNING_IN_MARKER)
  return SIGN_IN_WAIT_SCREEN_MARKERS.some((marker) => normalized.lastIndexOf(marker) > signingInAt)
}
