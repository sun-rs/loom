// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/input/terminal-composer-draft.ts

import type { TerminalCursorContext } from '@loom/pty-holder-protocol/terminal-cursor-context'
import { detectDshComposerDraft } from './dsh-composer-draft.ts'
import { isStockPlaceholder } from './terminal-composer-stock-placeholder.ts'

export type { TerminalCursorContext } from '@loom/pty-holder-protocol/terminal-cursor-context'

export type TerminalComposerDraft = {
  text: string
  promptRow: number
  cursorRow: number
  endRow: number
  promptGlyph: '❯' | '›' | '»'
}

type TerminalComposerMatch = TerminalComposerDraft & { placeholder: boolean }

const COMPOSER_PROMPT_PREFIX = /^\s*[\u276F\u203A\u00BB]\s?/
export const COMPOSER_FRAME_LINE = /^[\u2500\u2501-]{8,}\s*$/
export const COMPOSER_TOP_FRAME_PREFIX = /^[\u2500\u2501-]{8,}/
// Codex can follow the model with reasoning effort and service tier (`gpt-5.4 high Fast`).
const CODEX_FOOTER_LINE = /^\s*(?:gpt-\S+|o\d\S*)(?:\s+[\w-]+){0,2}\s+[\u00B7\u2022]\s+\S.*$/i
// Codex marks a draft scrolled past its top with a dim up arrow (U+2191) right of the prompt row's text.
const CODEX_SCROLL_INDICATOR_END = /\u2191\s*$/

function isCodexScrolledPromptRow(context: TerminalCursorContext, index: number): boolean {
  return (
    CODEX_SCROLL_INDICATOR_END.test(context.rows[index] ?? '') &&
    !CODEX_SCROLL_INDICATOR_END.test(context.typedRows[index] ?? '')
  )
}

function composerContinuationRows(
  context: TerminalCursorContext,
  afterCursor: string,
  codexFooterIndex: number,
  typedOnly: boolean
): { text: string; wrapped: boolean }[] {
  if (!afterCursor.trim() && !context.typedRowsBelow.some((row) => row.trim())) {
    return []
  }
  const continuation: { text: string; wrapped: boolean }[] = []
  const hasTypedContinuationAfter = context.rowsBelow.map(() => false)
  let hasFollowingTyped = false
  for (let index = context.rowsBelow.length - 1; index >= 0; index -= 1) {
    const raw = context.rowsBelow[index] ?? ''
    if (COMPOSER_FRAME_LINE.test(raw) || index === codexFooterIndex) {
      hasFollowingTyped = false
      continue
    }
    hasTypedContinuationAfter[index] = hasFollowingTyped
    if ((context.typedRowsBelow[index] ?? '').trim()) {
      hasFollowingTyped = true
    }
  }
  for (let index = 0; index < context.rowsBelow.length; index += 1) {
    const raw = context.rowsBelow[index] ?? ''
    if (COMPOSER_FRAME_LINE.test(raw) || index === codexFooterIndex) {
      break
    }
    const typed = context.typedRowsBelow[index] ?? ''
    if (!(typedOnly ? typed : raw).trim() && !hasTypedContinuationAfter[index]) {
      break
    }
    continuation.push({
      text: typed.trim() || typedOnly ? typed : raw,
      wrapped: context.rowsBelowWrapped?.[index] ?? false
    })
  }
  return continuation
}

function hasFooterGap(context: TerminalCursorContext, index: number): boolean {
  return index > 0 && !(context.rowsBelow[index - 1] ?? '').trim()
}

function isCodexFooterRow(context: TerminalCursorContext, index: number): boolean {
  const row = context.rowsBelow[index] ?? ''
  const undimmed = context.typedRowsBelow[index] ?? ''
  const gap = hasFooterGap(context, index)
  const isDimmedFooter = gap && !undimmed.trim() && context.rowsBelowWrapped?.[index] === false
  const isColoredFooter =
    gap &&
    context.rowsBelowCustomForeground?.[index] === true &&
    context.rowsBelowWrapped?.[index] === false
  return isDimmedFooter || isColoredFooter || CODEX_FOOTER_LINE.test(row)
}

function findCodexFooterIndex(context: TerminalCursorContext): number {
  const last = context.rowsBelow.findLastIndex((row) => row.trim())
  if (last === -1 || isCodexFooterRow(context, last)) {
    return last
  }
  // Why: Codex's separate status line keeps its hint row (`? for shortcuts`) directly below it.
  const status = last - 1
  // Codex 0.174 also places that pair immediately below the composer frame.
  if (COMPOSER_FRAME_LINE.test(context.rowsBelow[status - 1] ?? '') &&
    CODEX_FOOTER_LINE.test(context.rowsBelow[status] ?? '') &&
    /^\s*(?:← for agents · )?\? for shortcuts\s*$/u.test(context.rowsBelow[last] ?? '')) return status
  if (
    COMPOSER_FRAME_LINE.test(context.rowsBelow[last] ?? '') ||
    !(context.rowsBelow[status] ?? '').trim() ||
    !hasFooterGap(context, status)
  ) {
    return -1
  }
  return isCodexFooterRow(context, status) ? status : -1
}

// Why: Claude's default caret hides the native cursor and parks it at a painted caret cell. That paint
// drops on focus-out, so it is required only where another program's alternate-screen frame could
// mimic the box; a complete frame with the cursor inside is always required.
function isHiddenComposerCaret(
  context: TerminalCursorContext,
  cursorOnPromptRow: boolean,
  closedByFrame: boolean
): boolean {
  return (
    closedByFrame &&
    (!cursorOnPromptRow || /^\s*\u276F/.test(context.beforeCursor)) &&
    (context.activeBuffer === 'normal' || context.cursorInverse === true)
  )
}

// Why: Claude paints its caret over a suggestion's first glyph undimmed and dims the rest (#40195).
function isCaretOverDimSuggestion(context: TerminalCursorContext): boolean {
  const painted = context.afterCursor
  const raw = context.rawAfterCursor
  return (
    context.cursorInverse === true &&
    [...painted].length === 1 &&
    raw.length > painted.length &&
    raw.startsWith(painted) &&
    // Why: on a typed word's last glyph the caret sits before a dim hint and the glyph is real.
    (!context.beforeCursor.replace(COMPOSER_PROMPT_PREFIX, '').trim() ||
      !/\s/.test(raw[painted.length] ?? ''))
  )
}

function detectTerminalComposer(
  context: TerminalCursorContext | null | undefined,
  typedOnly = false
): TerminalComposerMatch | null {
  if (!context || context.rows.length === 0) {
    return null
  }
  const cursorIndex = context.rows.length - 1
  const codexFooterIndex = findCodexFooterIndex(context)
  const typedAfter = isCaretOverDimSuggestion(context) ? '' : context.afterCursor
  let afterCursor = typedOnly ? typedAfter : typedAfter || context.rawAfterCursor
  let continuationRows = composerContinuationRows(context, afterCursor, codexFooterIndex, typedOnly)
  // Why: the continuation walk stops at the row that would close the frame; typed-only walks also
  // stop at dim suggestion rows, which still sit inside the frame.
  let frameIndex = continuationRows.length
  while (
    typedOnly &&
    (context.rowsBelow[frameIndex] ?? '').trim() &&
    !(context.typedRowsBelow[frameIndex] ?? '').trim() &&
    !COMPOSER_FRAME_LINE.test(context.rowsBelow[frameIndex] ?? '')
  ) {
    frameIndex += 1
  }
  const closedByFrame = COMPOSER_FRAME_LINE.test(context.rowsBelow[frameIndex] ?? '')
  // Typed-only reads already drop dim placeholders; undimmed text that matches one is the user's.
  const placeholder = !typedOnly && isStockPlaceholder(afterCursor, continuationRows)
  if (placeholder) {
    afterCursor = ''
    continuationRows = []
  }
  const cursorText = `${context.beforeCursor}${afterCursor}`
  for (let index = cursorIndex; index >= 0; index -= 1) {
    const row = context.rows[index] ?? ''
    const matched = row.match(/^\s*([\u276F\u203A\u00BB])/)?.[1]
    const glyph = (['❯', '›', '»'] as const).find((candidate) => candidate === matched)
    if (glyph) {
      if (glyph === '❯') {
        const top = context.rows[index - 1] ?? ''
        if (
          (!COMPOSER_FRAME_LINE.test(top) &&
            (!COMPOSER_TOP_FRAME_PREFIX.test(top.trimStart()) || !closedByFrame)) ||
          (context.cursorHidden &&
            !isHiddenComposerCaret(context, index === cursorIndex, closedByFrame))
        ) {
          return null
        }
      } else if (
        context.cursorHidden ||
        context.promptGlyphBoldRows[index] !== true ||
        // Why: a draft taller than the composer's cap takes the footer's rows (#51750). Typed reads
        // stay null there: callers take their text as the whole draft, and only its tail shows.
        (codexFooterIndex === -1 && (typedOnly || !isCodexScrolledPromptRow(context, index)))
      ) {
        return null
      }
      const lines: { text: string; wrapped: boolean }[] =
        index === cursorIndex
          ? [
              { text: cursorText.replace(COMPOSER_PROMPT_PREFIX, ''), wrapped: false },
              ...continuationRows
            ]
          : [
              {
                text: (context.typedRows[index] ?? row).replace(COMPOSER_PROMPT_PREFIX, ''),
                wrapped: false
              },
              ...context.typedRows.slice(index + 1, cursorIndex).map((text, offset) => ({
                text,
                wrapped: context.rowsWrapped?.[index + 1 + offset] ?? false
              })),
              {
                text: cursorText,
                wrapped: context.rowsWrapped?.[cursorIndex] ?? false
              },
              ...continuationRows
            ]
      // The agent pads continuation rows to the width of its prompt; deeper indentation is the user's.
      const layoutPadding = typedOnly ? (row.match(COMPOSER_PROMPT_PREFIX)?.[0].length ?? 0) : 0
      const text = lines
        .map((line, lineIndex) => {
          const continuesPrevious = lineIndex > 0 && line.wrapped
          const continuesNext = lines[lineIndex + 1]?.wrapped ?? false
          const start = continuesPrevious ? '' : lineIndex > 0 ? '\n' : ''
          const content = continuesPrevious
            ? line.text
            : typedOnly && lineIndex > 0
              ? line.text.slice(Math.min(layoutPadding, line.text.search(/\S|$/)))
              : line.text.trimStart()
          return `${start}${continuesNext ? content : content.trimEnd()}`
        })
        .join('')
        .trim()
      if (!text && !placeholder && !typedOnly) {
        return null
      }
      return {
        text,
        promptRow: context.cursorViewportRow - (cursorIndex - index),
        cursorRow: context.cursorViewportRow,
        endRow: context.cursorViewportRow + continuationRows.length,
        promptGlyph: glyph,
        placeholder: !text && placeholder
      }
    }
    if (row.length > 0 && context.rowsWrapped?.[index] !== true && !/^\s/.test(row)) {
      return null
    }
  }
  return null
}

export function detectTerminalComposerDraft(
  context: TerminalCursorContext | null | undefined
): TerminalComposerDraft | null {
  const dsh = detectDshComposerDraft(context)
  if (dsh) {
    return dsh
  }
  const match = detectTerminalComposer(context)
  if (!match || match.placeholder) {
    return null
  }
  return {
    text: match.text,
    promptRow: match.promptRow,
    cursorRow: match.cursorRow,
    endRow: match.endRow,
    promptGlyph: match.promptGlyph
  }
}

/** The user's own text in the composer, '' when it holds only a placeholder or a dim suggestion, null when no composer is visible. */
export function readTerminalComposerTypedText(
  context: TerminalCursorContext | null | undefined
): string | null {
  return (
    detectDshComposerDraft(context)?.text ?? detectTerminalComposer(context, true)?.text ?? null
  )
}

/** True when a verified composer paints only a placeholder, suggestion or dim hint right of its cursor. */
export function hasTerminalComposerPlaceholder(
  context: TerminalCursorContext | null | undefined
): boolean {
  if (!context?.rawAfterCursor.trim()) {
    return false
  }
  // Why: the IME overlay redraws the row from the cursor without cell attributes, so a dim tail turns white.
  // Exclude boxed composers whose right border sits in rawAfterCursor and may be dim.
  const onlyDimAfterCursor = !context.afterCursor.trim() || isCaretOverDimSuggestion(context)
  return (
    (onlyDimAfterCursor && detectTerminalComposer(context, true) !== null) ||
    detectTerminalComposer(context)?.placeholder === true
  )
}

/** Same Claude composer geometry, retaining spaces for an exact write fence. */
export function readCompleteClaudeComposerText(context: TerminalCursorContext): string | null {
  const match = detectTerminalComposer(context, true)
  if (
    match?.promptGlyph !== '❯' ||
    match.endRow !== match.cursorRow ||
    (context.afterCursor && !isCaretOverDimSuggestion(context))
  ) {
    return null
  }
  let frameIndex = 0
  while (
    (context.rowsBelow[frameIndex] ?? '').trim() &&
    !(context.typedRowsBelow[frameIndex] ?? '').trim() &&
    !COMPOSER_FRAME_LINE.test(context.rowsBelow[frameIndex] ?? '')
  ) {
    frameIndex += 1
  }
  if (!COMPOSER_FRAME_LINE.test(context.rowsBelow[frameIndex] ?? '')) {
    return null
  }
  return readComposerThroughCursor(context, match)
}

export function readCompleteCodexComposerText(context: TerminalCursorContext): string | null {
  const match = detectTerminalComposer(context, true)
  if (!match || (match.promptGlyph !== '›' && match.promptGlyph !== '»') ||
    match.endRow !== match.cursorRow || (context.afterCursor && !isCaretOverDimSuggestion(context))) return null
  return readComposerThroughCursor(context, match)
}

function readComposerThroughCursor(context: TerminalCursorContext, match: TerminalComposerMatch): string | null {
  const cursorIndex = context.rows.length - 1
  const firstIndex = cursorIndex - (match.cursorRow - match.promptRow)
  const first = firstIndex === cursorIndex ? context.beforeCursor : context.rows[firstIndex]
  const prefix = first?.match(COMPOSER_PROMPT_PREFIX)?.[0]
  if (!prefix) return null

  let text = ''
  for (let index = firstIndex; index <= cursorIndex; index += 1) {
    const row = index === cursorIndex ? context.beforeCursor : context.rows[index]
    if (index !== cursorIndex && row.trimEnd() !== context.typedRows[index]?.trimEnd()) {
      return null
    }
    if (index === firstIndex) {
      text = row.slice(prefix.length)
      continue
    }
    const wrapped = context.rowsWrapped?.[index]
    if (wrapped === undefined) return null
    // The same layout padding used by the typed read, without trimming any draft text.
    text += wrapped ? row : '\n' + row.slice(Math.min(prefix.length, row.search(/\S|$/)))
  }
  return text
}
