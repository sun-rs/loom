import type { TerminalVisibleProjectionSnapshot } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/terminal-snapshot.ts'
import {
  readCompleteClaudeComposerText,
  type TerminalCursorContext
} from './upstream/src/shared/terminal/input/terminal-composer-draft.ts'
import { restoreProjectedComposerDraft } from './upstream/src/main/daemon/emulation/terminal-screen-projection.ts'
import { readSubmitHoldOnScreen } from './upstream/src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts'
import { showsClaudeDialog } from './upstream/src/main/runtime/terminal/wait/claude-open-dialog-hold.ts'
import {
  hasAntigravityComposerBox,
  isAntigravityScreenInputVeto,
  BRAILLE_SPINNER_RE,
  COMPOSER_RULE_RE,
  IDLE_CARET_RE,
  NON_IDLE_FOOTER_RE
} from './upstream/src/main/runtime/terminal/wait/antigravity-readiness-screen.ts'
import { showsAntigravityPermissionPrompt } from './upstream/src/main/runtime/terminal/wait/antigravity-permission-prompt.ts'
import { hasAntigravityUnexpectedComposerText } from './upstream/src/main/runtime/terminal/wait/launch-unexpected-composer-text.ts'
import { TUI_AGENT_CONFIG } from './upstream/src/shared/agent-launch/catalog/tui-agent-config.ts'

export type ScreenDraft =
  | { kind: 'draft'; text: string }
  | { kind: 'blocked' | 'unknown' }

function antigravityDraft(lines: readonly string[], cursor: TerminalCursorContext): ScreenDraft {
  if (lines.slice(-8).some((line) =>
    NON_IDLE_FOOTER_RE.test(line) || BRAILLE_SPINNER_RE.test(line.trimStart())
  )) return { kind: 'blocked' }
  if (!hasAntigravityComposerBox(lines)) return { kind: 'unknown' }

  // Orca detects the agy box and unexpected text. A cursor-bound row gives us exact text
  // in the single-row case, where the full prefix/body/closing rule are all visible.
  const row = cursor.rows.at(-1)?.trimEnd() ?? ''
  const wholeRow = /^> (.*)$/u.exec(cursor.beforeCursor)
  if (
    !COMPOSER_RULE_RE.test(cursor.rows.at(-2)?.trim() ?? '') ||
    !COMPOSER_RULE_RE.test(cursor.rowsBelow[0]?.trim() ?? '') ||
    cursor.rowsWrapped?.at(-1) !== false ||
    cursor.rowsBelowWrapped?.[0] !== false ||
    (cursor.cursorHidden && cursor.cursorInverse !== true)
  ) return { kind: 'unknown' }

  if ((row === '>' || IDLE_CARET_RE.test(row)) && !cursor.afterCursor.trim()) {
    // A native mode hint can contain visible text. Require it to be after the caret.
    if (/^> ?$/u.test(cursor.beforeCursor)) return { kind: 'draft', text: '' }
  }
  return wholeRow && !cursor.rawAfterCursor && hasAntigravityUnexpectedComposerText(lines)
    ? { kind: 'draft', text: wholeRow[1] }
    : { kind: 'unknown' }
}

export function readScreenDraft(
  profile: string,
  screen: TerminalVisibleProjectionSnapshot,
  cursor: TerminalCursorContext | null,
  stagedText?: string
): ScreenDraft {
  const projection = screen.visibleProjection
  if (readSubmitHoldOnScreen(projection, stagedText === undefined ? [] : [stagedText])) {
    return { kind: 'blocked' }
  }
  const lines = projection.draft === stagedText
    ? projection.lines
    : restoreProjectedComposerDraft(projection.lines, projection.draft)

  switch (profile) {
    case 'claude':
      if (showsClaudeDialog(lines)) return { kind: 'blocked' }
      if (TUI_AGENT_CONFIG.claude.draftPasteReadySignal !== 'claude-composer-prompt' || !cursor) {
        return { kind: 'unknown' }
      }
      return claudeDraft(cursor)
    case 'agy':
    case 'antigravity':
      if (isAntigravityScreenInputVeto({ lines }) || showsAntigravityPermissionPrompt(lines)) {
        return { kind: 'blocked' }
      }
      return cursor ? antigravityDraft(lines, cursor) : { kind: 'unknown' }
    default:
      return { kind: 'unknown' }
  }
}

function claudeDraft(cursor: TerminalCursorContext): ScreenDraft {
  if (cursor.cursorHidden && cursor.cursorInverse !== true) return { kind: 'unknown' }
  const text = readCompleteClaudeComposerText(cursor)
  if (text === null) return { kind: 'unknown' }
  return { kind: 'draft', text }
}
