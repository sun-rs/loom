import { claudeTranscriptRootPrompt } from './claude/claude-transcript-root-prompt.ts'
import { claudeRecord, claudeText } from './claude/claude-structured-item-translation.ts'
import { unwrapClaudePastedContent } from './claude/claude-pasted-content.ts'

export { claudeRecord, claudeText, readClaudeMessageEnvelope } from './claude/claude-structured-item-translation.ts'
export { isClaudeInjectedUserMessage, isClaudeTaskNotificationTurnStart } from './claude/claude-internal-message-content.ts'
export { isClaudeTranscriptErrorRow, isClaudeTranscriptFinalReply } from './claude/claude-transcript-turn-end.ts'
export { claudeInterruptedMessageId } from './claude/transcript-turn-markers.ts'

/** TUI input identity hashes the bytes of one text block, including edge whitespace. */
export function claudeTranscriptRootText(row: Record<string, unknown>): string | null {
  return claudeTranscriptRootPrompt(row, (envelope) => {
    if (envelope.content.length !== 1) return null
    const block = claudeRecord(envelope.content[0])
    if (block?.type !== 'text' || typeof block.text !== 'string') {
      return null
    }
    const text = unwrapClaudePastedContent(block.text)
    return /^\s*<(?:local-command-|command-name>|command-message>|command-args>|task-notification>)/u.test(text)
      ? null
      : claudeText(text)
  })
}
