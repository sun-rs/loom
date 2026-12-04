// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/wait/antigravity-permission-prompt-context.ts

// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
export const HORIZONTAL_RULE_RE = new RegExp(String.raw`^\u2500{8,}$`)
const REASON_LINE_RE = /^Reason:\s*(.+)$/i
const LEAD_IN_LINE_RE =
  /^(?:Requesting permission for:|Requested Permission(?:\s*\(Editable\))?:)$/i
const OPENING_BODY_LINE_RE =
  /^(?:Requesting permission for:|Requested Permission(?:\s*\(Editable\))?:|(?:Edit|New file):\s+\S)/i
const TOOL_HEADER_SKIP_RE = new RegExp(String.raw`^[\u25CF\u25CB\u2514\u23BF>\u276F]`)

const MAX_SCAN_LINES = 40
const MAX_DETAIL_CHARS = 2_000

function isUnindented(rawLine: string | undefined): boolean {
  return rawLine !== undefined && !/^\s/.test(rawLine)
}

export function nonBlankPromptRows(lines: readonly string[]): { raw: string[]; trimmed: string[] } {
  const raw = lines.filter((line) => line.trim().length > 0)
  return { raw, trimmed: raw.map((line) => line.trim()) }
}

/** Check the prompt boundary and body length without returning command or reason text. */
export function hasCompletePromptBody(
  rows: readonly string[],
  rawRows: readonly string[],
  questionIndex: number
): boolean {
  const lastRuleIndex = rows
    .slice(0, questionIndex)
    .findLastIndex((line) => HORIZONTAL_RULE_RE.test(line))
  // A requested command can print a rule of its own, hiding the lines above it from the summary.
  const openingIndex = rows.findIndex(
    (line, index) =>
      index < lastRuleIndex &&
      HORIZONTAL_RULE_RE.test(line) &&
      LEAD_IN_LINE_RE.test(rows[index + 1])
  )
  if (openingIndex !== -1) {
    return false
  }
  const ruleIndex = lastRuleIndex
  const overScanWindow = ruleIndex !== -1 && questionIndex - ruleIndex > MAX_SCAN_LINES
  const headerCandidate = ruleIndex > 0 && !overScanWindow ? rows[ruleIndex - 1] : undefined
  const tool =
    headerCandidate &&
    headerCandidate.length <= 40 &&
    !TOOL_HEADER_SKIP_RE.test(headerCandidate) &&
    !HORIZONTAL_RULE_RE.test(headerCandidate)
      ? headerCandidate
      : undefined
  // An embedded rule inside a clipped command cannot establish where the prompt began.
  const hasVerifiedOpening =
    ruleIndex > 0 &&
    !overScanWindow &&
    tool !== undefined &&
    ruleIndex + 1 < questionIndex &&
    OPENING_BODY_LINE_RE.test(rows[ruleIndex + 1]) &&
    isUnindented(rawRows[ruleIndex - 1]) &&
    isUnindented(rawRows[ruleIndex]) &&
    isUnindented(rawRows[ruleIndex + 1])
  return hasVerifiedOpening &&
    rows.slice(ruleIndex + 1, questionIndex)
      .filter((line) => !REASON_LINE_RE.test(line) && !LEAD_IN_LINE_RE.test(line))
      .join('\n').length <= MAX_DETAIL_CHARS
}
