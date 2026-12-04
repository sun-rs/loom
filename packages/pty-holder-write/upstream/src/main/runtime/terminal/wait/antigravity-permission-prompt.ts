// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/wait/antigravity-permission-prompt.ts

/** Parses Antigravity CLI's interactive tool confirmation dialog from a caught-up terminal screen. */
import {
  hasCompletePromptBody,
  HORIZONTAL_RULE_RE,
  nonBlankPromptRows
} from './antigravity-permission-prompt-context.ts'

// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const OPTION_LINE_RE = new RegExp(String.raw`^([>\u276F]\s+)?([1-9])\.\s+(.+)$`)
const FOOTER_HINT_RE = new RegExp(String.raw`\u2191\/\u2193|esc to cancel|enter\s+confirm`, 'i')
const IDLE_COMPOSER_HINT_RE = /^\? for shortcuts|^>$/i
const LEADING_NON_ASCII_RE = /^[^\x20-\x7e]+\s*/
const DECLINED_LINE_RE = /User declined the tool call/i

const MAX_FOOTER_LINES = 5
const MAX_WRAP_LINES_PER_OPTION = 4
const DECLINED_TAIL_LINES = 10

const PERMISSION_QUESTION_RE =
  /^(?:Run this command\?|Allow sandbox bypass for command execution\?|Allow access to this URL\?|Allow access to this file\?|Allow creation of this file\?|Allow calling this tool\?|Accept this file edit\?|Grant requested permission\?|Allow administrator elevation\?|Allow remote debugging\?)$/i

// Exact single-use labels emitted by agy's ToolConfirmationModel. Never match standing ("always")
// rules, Auto mode switches, or free-form follow-up ("and tell ...") choices.
// Elevation outlives the request it was asked for, so only a person grants it, whatever its label.
const ELEVATION_QUESTION_RE = /^Allow administrator elevation\?$/i

const ALLOW_ONCE_LABELS = new Set([
  'yes, run command',
  'yes, allow access',
  'yes, allow creation',
  'yes, allow tool call',
  'yes, accept this change',
  'yes, grant permission',
  'yes, approve',
  'yes, proceed'
])

const REFUSE_ONCE_LABELS = new Set([
  'no, cancel',
  'no, deny',
  'no, deny access',
  'no, deny creation',
  'no, deny permission',
  'no, deny tool call',
  'no, reject this change'
])

function uniqueOption(options: readonly string[], labels: ReadonlySet<string>): boolean {
  return options.filter((label) => labels.has(label.toLowerCase())).length === 1
}

function parseOptionBlock(
  rows: readonly string[],
  lastOptionIndex: number,
  footerStartIndex: number
): { firstOptionIndex: number; options: string[] } | null {
  const entries: { index: number; number: number; cursored: boolean; text: string }[] = []
  let cursor = lastOptionIndex
  let wrapCount = 0
  while (cursor >= 0) {
    const row = rows[cursor]
    const match = OPTION_LINE_RE.exec(row)
    if (match) {
      const number = Number(match[2])
      entries.push({
        index: cursor,
        number,
        cursored: Boolean(match[1]),
        text: match[3].trim()
      })
      wrapCount = 0
      if (number === 1) {
        break
      }
      cursor -= 1
      continue
    }
    if (
      entries.length === 0 ||
      HORIZONTAL_RULE_RE.test(row) ||
      wrapCount >= MAX_WRAP_LINES_PER_OPTION
    ) {
      return null
    }
    wrapCount += 1
    cursor -= 1
  }
  if (entries.length < 2) {
    return null
  }
  entries.reverse()
  // Require contiguous numbering 1..N with exactly one cursored row so scrollback never matches.
  let cursoredCount = 0
  const options: string[] = []
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry.number !== i + 1) {
      return null
    }
    if (entry.cursored) {
      cursoredCount += 1
    }
    const nextStart = i + 1 < entries.length ? entries[i + 1].index : footerStartIndex
    const wrapped = rows.slice(entry.index + 1, nextStart)
    const label = [entry.text, ...wrapped].join(' ').replace(/\s+/g, ' ').trim()
    options.push(label)
  }
  if (cursoredCount !== 1) {
    return null
  }
  return { firstOptionIndex: entries[0].index, options }
}

/** Recognize an active Antigravity permission prompt without exposing its contents. */
export function showsAntigravityPermissionPrompt(lines: readonly string[]): boolean {
  const { raw: rawRows, trimmed: rows } = nonBlankPromptRows(lines)
  if (rows.length < 4) {
    return false
  }
  // Find the last numbered option near the bottom, leaving room only for agy's confirmation footer.
  let lastOptionIndex = -1
  const minOptionIndex = Math.max(0, rows.length - 1 - MAX_FOOTER_LINES)
  for (let i = rows.length - 1; i >= minOptionIndex; i -= 1) {
    if (OPTION_LINE_RE.test(rows[i])) {
      lastOptionIndex = i
      break
    }
  }
  if (lastOptionIndex < 2) {
    return false
  }
  const tail = rows.slice(lastOptionIndex + 1)
  const footerOffset = tail.findIndex((line) => FOOTER_HINT_RE.test(line))
  if (
    tail.length === 0 ||
    footerOffset === -1 ||
    footerOffset > MAX_WRAP_LINES_PER_OPTION ||
    tail.some((line) => IDLE_COMPOSER_HINT_RE.test(line) || HORIZONTAL_RULE_RE.test(line))
  ) {
    return false
  }
  const parsed = parseOptionBlock(rows, lastOptionIndex, lastOptionIndex + 1 + footerOffset)
  if (!parsed || parsed.firstOptionIndex < 1) {
    return false
  }
  const questionIndex = parsed.firstOptionIndex - 1
  const title = rows[questionIndex].replace(LEADING_NON_ASCII_RE, '').trim()
  if (!PERMISSION_QUESTION_RE.test(title)) {
    return false
  }
  const allow =
    !ELEVATION_QUESTION_RE.test(title) &&
    uniqueOption(parsed.options, ALLOW_ONCE_LABELS) &&
    hasCompletePromptBody(rows, rawRows, questionIndex)
  return allow || uniqueOption(parsed.options, REFUSE_ONCE_LABELS)
}

/** True when agy's decline notice sits near the bottom of an idle screen. */
export function antigravityScreenShowsDeclined(lines: readonly string[]): boolean {
  return nonBlankPromptRows(lines)
    .trimmed.slice(-DECLINED_TAIL_LINES)
    .some((line) => DECLINED_LINE_RE.test(line))
}
