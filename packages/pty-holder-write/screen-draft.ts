import claudeRules from './upstream/src/main/runtime/agent-state-rules/claude.json' with { type: 'json' }
import { compileTextTest } from './upstream/src/main/runtime/agent-state-rules/agent-state-rule-matchers.ts'
import type { TerminalVisibleProjectionSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import {
  readCompleteClaudeComposerText,
  readCompleteCodexComposerText,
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
import { isFoldedAgentPromptDraft } from './upstream/src/shared/agent-launch/startup/agent-prompt-injection.ts'

const claudeIdle = claudeRules.anchors.flatMap(({ when }) => when.match ? [compileTextTest(when.match)] : [])

export function readClaudeScreenState({ lastTitle = '', visibleProjection: { lines } }: TerminalVisibleProjectionSnapshot) {
  if (readSubmitHoldOnScreen({ lines }, []) || showsClaudeDialog(lines)) return 'blocked'
  if (claudeIdle.some(matches => matches(lastTitle))) return 'idle'
}

export function readAgyApproval({ visibleProjection }: TerminalVisibleProjectionSnapshot): string | undefined {
  const lines = restoreProjectedComposerDraft(visibleProjection.lines, visibleProjection.draft)
  if (!showsAntigravityPermissionPrompt(lines)) return
  const heading = lines.findLastIndex(line => line.trim() === 'Requesting permission for:')
  return (heading < 0 ? undefined : lines[heading + 1]?.trim()) || 'agy 工具权限请求'
}

export type ScreenDraft =
  | { kind: 'draft'; text: string }
  | { kind: 'blocked' | 'unknown' }

function antigravityDraft(lines: readonly string[], cursor: TerminalCursorContext, stagedText?: string): ScreenDraft {
  if (lines.slice(-8).some((line) =>
    NON_IDLE_FOOTER_RE.test(line) || BRAILLE_SPINNER_RE.test(line.trimStart())
  )) return { kind: 'blocked' }
  const folded = stagedText !== undefined && isFoldedAgentPromptDraft(cursor.beforeCursor.trimStart(), stagedText)
  if (!folded && !hasAntigravityComposerBox(lines)) return { kind: 'unknown' }

  const row = cursor.rows.at(-1)?.trimEnd() ?? ''
  const promptRow = cursor.rows.findLastIndex((line, index) =>
    /^> /.test(line) && COMPOSER_RULE_RE.test(cursor.rows[index - 1] ?? ''))
  if (!folded && !IDLE_CARET_RE.test(row) && promptRow >= 0 && promptRow < cursor.rows.length - 1 &&
      COMPOSER_RULE_RE.test(cursor.rowsBelow[0] ?? '') && cursor.rowsBelowWrapped?.[0] === false &&
      !cursor.rawAfterCursor && (!cursor.cursorHidden || cursor.cursorInverse === true)) {
    const normalize = (rows: readonly string[]) => rows.map((row, index) => index === promptRow ? row.replace(/^>/, '❯') : row)
    return claudeDraft({ ...cursor, rows: normalize(cursor.rows), typedRows: normalize(cursor.typedRows) })
  }

  const wholeRow = /^> (.*)$/u.exec(cursor.beforeCursor)
  if (
    !COMPOSER_RULE_RE.test(cursor.rows.at(-2)?.trim() ?? '') ||
    !COMPOSER_RULE_RE.test(cursor.rowsBelow[0]?.trim() ?? '') ||
    cursor.rowsWrapped?.at(-1) !== false ||
    cursor.rowsBelowWrapped?.[0] !== false ||
    (cursor.cursorHidden && cursor.cursorInverse !== true)
  ) return { kind: 'unknown' }

  if (folded && !cursor.rawAfterCursor) return { kind: 'draft', text: stagedText }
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
    case 'codex': {
      const text = cursor && readCompleteCodexComposerText(cursor)
      return text === null ? { kind: 'unknown' } : { kind: 'draft', text }
    }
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
      return cursor ? antigravityDraft(lines, cursor, stagedText) : { kind: 'unknown' }
    default:
      return { kind: 'unknown' }
  }
}

function claudeDraft(cursor: TerminalCursorContext): ScreenDraft {
  const text = readCompleteClaudeComposerText(cursor)
  if (text === null) return { kind: 'unknown' }
  return { kind: 'draft', text }
}
