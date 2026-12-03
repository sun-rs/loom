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
 * Source: src/main/runtime/terminal/wait/antigravity-readiness-screen.ts
 */

const COMPOSER_RULE_RE = new RegExp(String.raw`^\u2500{8,}$`)
const IDLE_CARET_RE = /^>$|^>\s+[a-z][a-z-]*\s+mode:\s/i
const COMPOSER_CARET_RE = /^>(?:$|\s)/
const BRAILLE_SPINNER_RE = new RegExp(String.raw`^[\u2800-\u28ff]`)
const SIGNING_IN_LINE_RE = new RegExp(String.raw`^(?:[\u2800-\u28ff]\s*)?signing in\.\.\.$`, 'i')
// agy 1.4.x-1.5.x renders announcement cards with a left bar (`┃ esc to dismiss`); also match light/double/ASCII variants.
const ANNOUNCEMENT_DISMISS_LINE_RE = new RegExp(
  String.raw`^(?:[\u2503\u2502\u2551|]\s*)?(?:press\s+)?(?:enter\/)?esc to dismiss(?:\s*[\u2503\u2502\u2551|])?$`,
  'i'
)
const BOX_BOTTOM_BORDER_RE = new RegExp(
  String.raw`^[\u2570\u2514\u2500\u256f\u2518\u255a\u2550\u255d]+$`
)
const PICKER_FOOTER_RE = new RegExp(
  String.raw`\u2191\/\u2193|enter\s+(?:select|confirm)|tab\s+complete`,
  'i'
)
const NON_IDLE_FOOTER_RE = new RegExp(
  String.raw`esc to cancel|\u2191\/\u2193|enter\s+(?:select|confirm)|tab\s+complete`,
  'i'
)
const SIGN_IN_SUPERSEDED_RE = new RegExp(
  String.raw`\u2500{8,}|\? for shortcuts|select login method|no authentication methods available|do you trust`,
  'i'
)
const MAX_FOOTER_ROWS = 8
const MAX_COMPOSER_DRAFT_ROWS = 20
const SIGNING_IN_TAIL_LINES = 3

function nonBlankTrimmed(lines: readonly string[]): string[] {
  const result: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length > 0) {
      result.push(trimmed)
    }
  }
  return result
}

/** True while agy's sign-in splash (`Signing in...`) owns the visible screen with no composer or login menu below it. */
export function isAntigravitySigningInScreen(lines: readonly string[]): boolean {
  const rows = nonBlankTrimmed(lines)
  if (rows.length === 0) {
    return false
  }
  const scanStart = Math.max(0, rows.length - SIGNING_IN_TAIL_LINES)
  for (let i = rows.length - 1; i >= scanStart; i -= 1) {
    const row = rows[i]
    if (SIGN_IN_SUPERSEDED_RE.test(row)) {
      return false
    }
    if (SIGNING_IN_LINE_RE.test(row)) {
      return true
    }
  }
  return false
}

/** Row index of the announcement dismiss line immediately above an idle agy composer, or -1 if none. */
function findAnnouncementLineInRows(rows: readonly string[]): number {
  const start = Math.max(0, rows.length - (MAX_FOOTER_ROWS + 6))
  const rules: number[] = []
  for (let i = start; i < rows.length; i += 1) {
    if (COMPOSER_RULE_RE.test(rows[i])) {
      rules.push(i)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    // Idle composer has exactly one caret row (`>` or `> <mode> mode: ...`) between its rules.
    if (bottom - top !== 2 || rows.length - 1 - bottom > MAX_FOOTER_ROWS) {
      continue
    }
    if (!IDLE_CARET_RE.test(rows[top + 1])) {
      continue
    }
    if (
      rows
        .slice(bottom + 1)
        .some((line) => NON_IDLE_FOOTER_RE.test(line) || BRAILLE_SPINNER_RE.test(line))
    ) {
      return -1
    }
    if (top === 0) {
      return -1
    }
    const candidate = BOX_BOTTOM_BORDER_RE.test(rows[top - 1]) ? top - 2 : top - 1
    if (candidate >= 0 && ANNOUNCEMENT_DISMISS_LINE_RE.test(rows[candidate])) {
      return candidate
    }
    return -1
  }
  return -1
}

/** True when an idle Antigravity composer has a dismissible announcement card (`┃ esc to dismiss`) sitting directly above it. */
export function hasAntigravityAnnouncementBanner(lines: readonly string[]): boolean {
  return findAnnouncementLineInRows(nonBlankTrimmed(lines)) !== -1
}

/** True when Antigravity's bordered composer box (`─` / `> ...` / `─`) owns the screen without a picker. */
export function hasAntigravityComposerBox(lines: readonly string[]): boolean {
  const rows = nonBlankTrimmed(lines)
  if (rows.length < 3 || isAntigravitySigningInScreen(rows)) {
    return false
  }
  const start = Math.max(0, rows.length - (MAX_FOOTER_ROWS + MAX_COMPOSER_DRAFT_ROWS + 10))
  const rules: number[] = []
  for (let i = start; i < rows.length; i += 1) {
    if (COMPOSER_RULE_RE.test(rows[i])) {
      rules.push(i)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    const innerRows = bottom - top - 1
    if (innerRows < 1 || innerRows > MAX_COMPOSER_DRAFT_ROWS) {
      continue
    }
    if (rows.length - 1 - bottom > MAX_FOOTER_ROWS + 8) {
      break
    }
    if (!COMPOSER_CARET_RE.test(rows[top + 1])) {
      continue
    }
    if (rows.slice(bottom + 1).some((line) => PICKER_FOOTER_RE.test(line))) {
      return false
    }
    return true
  }
  return false
}
