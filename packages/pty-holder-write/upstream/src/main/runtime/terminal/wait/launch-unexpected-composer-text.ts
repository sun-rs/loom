// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/wait/launch-unexpected-composer-text.ts

// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const COMPOSER_RULE_RE = new RegExp(String.raw`^\u2500{8,}$`)
const ANTIGRAVITY_CARET_RE = /^>(?:\s|$)/
const ANTIGRAVITY_CARET_TEXT_RE = /^>\s+\S/
const ANTIGRAVITY_MODE_HINT_RE = /^>\s+[a-z][a-z-]*\s+mode:\s/i
const BRAILLE_SPINNER_RE = new RegExp(String.raw`^[\u2800-\u28ff]`)
const ANTIGRAVITY_NON_IDLE_FOOTER_RE = new RegExp(
  String.raw`esc to cancel|\u2191\/\u2193|enter\s+(?:select|confirm)|tab\s+complete`,
  'i'
)
const MAX_COMPOSER_LINES = 12
const MAX_FOOTER_ROWS = 8

/** True when a quiet Antigravity screen rests at its framed composer with unexpected text instead of an empty or mode-hint prompt. */
export function hasAntigravityUnexpectedComposerText(lines: readonly string[]): boolean {
  const start = Math.max(0, lines.length - (MAX_COMPOSER_LINES + MAX_FOOTER_ROWS + 4))
  const rules: number[] = []
  for (let index = start; index < lines.length; index += 1) {
    if (COMPOSER_RULE_RE.test(lines[index])) {
      rules.push(index)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    const bodyCount = bottom - top - 1
    if (
      bodyCount < 1 ||
      bodyCount > MAX_COMPOSER_LINES ||
      lines.length - 1 - bottom > MAX_FOOTER_ROWS
    ) {
      continue
    }
    const first = lines[top + 1]
    // Skip non-composer trays (e.g. background tasks) below the composer, but stop at the composer itself.
    if (!ANTIGRAVITY_CARET_RE.test(first)) {
      continue
    }
    if (!ANTIGRAVITY_CARET_TEXT_RE.test(first) || ANTIGRAVITY_MODE_HINT_RE.test(first)) {
      return false
    }
    if (top > 0 && BRAILLE_SPINNER_RE.test(lines[top - 1])) {
      return false
    }
    return !lines
      .slice(bottom + 1)
      .some((line) => ANTIGRAVITY_NON_IDLE_FOOTER_RE.test(line) || BRAILLE_SPINNER_RE.test(line))
  }
  return false
}
