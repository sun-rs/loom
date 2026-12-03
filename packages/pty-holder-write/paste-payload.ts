import {
  AGENT_PROMPT_BRACKETED_PASTE_START,
  AGENT_PROMPT_BRACKETED_PASTE_END,
  buildAgentPromptPasteBytes
} from './upstream/src/shared/agent-launch/startup/agent-prompt-injection.ts'
import {
  isTerminalInputTooLarge, TERMINAL_INPUT_MAX_BYTES
} from './upstream/src/shared/terminal/input/terminal-input.ts'

const FRAME_BYTES = AGENT_PROMPT_BRACKETED_PASTE_START.length + AGENT_PROMPT_BRACKETED_PASTE_END.length

export function pasteText(input: string): string {
  // Older PtyHost callers supplied the canonical frame. Validate the body in either form.
  const framed = input.startsWith(AGENT_PROMPT_BRACKETED_PASTE_START) &&
    input.endsWith(AGENT_PROMPT_BRACKETED_PASTE_END)
  return framed
    ? input.slice(AGENT_PROMPT_BRACKETED_PASTE_START.length, -AGENT_PROMPT_BRACKETED_PASTE_END.length)
    : input
}

export function preparePaste(input: string): { text: string; bytes: Buffer } | null {
  const text = pasteText(input)
  if (isTerminalInputTooLarge(text, TERMINAL_INPUT_MAX_BYTES - FRAME_BYTES) ||
      !text.trim() || !text.isWellFormed() || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u.test(text)) {
    return null
  }
  return { text, bytes: Buffer.from(buildAgentPromptPasteBytes(text), 'utf8') }
}
