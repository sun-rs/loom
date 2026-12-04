import type { TurnOutcome } from '@botiverse/oar';
import type { TuiProfile } from './profile.ts';
import {
  claudeInterruptedMessageId, claudeRecord, claudeText, claudeTranscriptRootText,
  isClaudeInjectedUserMessage, isClaudeTaskNotificationTurnStart,
  isClaudeTranscriptErrorRow, isClaudeTranscriptFinalReply,
  readClaudeMessageEnvelope,
} from './vendor/claude-transcript.ts';
import { isClaudeConversationEntry } from './vendor/claude/claude-conversation-fork-boundary.ts';
import { STOPPED_MESSAGE_INTERRUPTED_MARKER } from './vendor/claude/agent-session-stopped-history.ts';
import orcaMetadata from './vendor/claude/claude-rewind-hook-metadata.json' with { type: 'json' };

const metadata = new Set([...orcaMetadata, 'session-owner', 'tools-used']);

function claudeFailure(row: Readonly<Record<string, unknown>>): TurnOutcome {
  const error = claudeRecord(row.error) ?? claudeRecord(row.api_error);
  const raw = row.apiErrorStatus ?? row.api_error_status ?? error?.status;
  const status = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{3}$/u.test(raw) ? Number(raw) : undefined;
  const type = row.error ?? row.api_error;
  const firstBlock = claudeRecord(row.message)?.content;
  const errorText = Array.isArray(firstBlock) && firstBlock.length === 1 ? claudeRecord(firstBlock[0])?.text : undefined;
  const loginRequired = typeof errorText === 'string' &&
    /^\s*(?:Not logged in\s*[·.-]?\s*Please run \/login|Please run \/login(?: to (?:authenticate|continue))?)[.!]?\s*$/iu.test(errorText);
  const auth = status === 401 || type === 'authentication_failed' || type === 'authentication_error' ||
    error?.type === 'authentication_error' || error?.type === 'invalid_api_key' || loginRequired;
  const failure = auth ? 'auth' : status === 429 ? 'rate_limited' :
    status !== undefined && status >= 500 && status < 600 ? 'provider' : 'unknown';
  return { kind: 'failed', failure, reason: auth ? 'Claude authentication failed' : 'Claude reported an API error', status };
}

export const claudeProfile: TuiProfile = {
  id: 'claude',
  resolveEnd: ({ entries, boundary }) => boundary.reason === 'claude_escape_idle' ? {
    kind: 'end', id: `pty-escape:${boundary.seq}`, anchor: entries.at(-1)!,
    observedAt: boundary.observedAt, outcome: { kind: 'aborted' },
  } : null,
  decode(row, position, binding) {
    const bookkeeping = typeof row.type === 'string' && metadata.has(row.type) && row.uuid === undefined && row.parentUuid === undefined;
    if ((row.sessionId !== binding.nativeId && !(bookkeeping && row.type === 'file-history-snapshot' && row.sessionId === undefined)) ||
        (row.session_id !== undefined && row.session_id !== binding.nativeId) ||
        (row.cwd !== undefined && row.cwd !== binding.cwd) || row.isSidechain === true || row.parent_tool_use_id != null) {
      return null;
    }
    const id = claudeText(row.uuid) ?? (bookkeeping ? `metadata@${position.start}` : null);
    if (id === null) return null;
    const timestamp = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    const base = { id, parentId: claudeText(row.parentUuid), position,
      ...(Number.isFinite(timestamp) ? { observedAt: timestamp } : {}) };
    const message = readClaudeMessageEnvelope({ ...row, session_id: row.sessionId });
    const text = claudeRecord(message?.content[0]);
    if ((claudeInterruptedMessageId(row) !== undefined && !isClaudeInjectedUserMessage(row)) ||
        (message?.role === 'user' && message.content.length === 1 &&
          text?.type === 'text' && text.text === STOPPED_MESSAGE_INTERRUPTED_MARKER)) {
      return { ...base, kind: 'end', outcome: { kind: 'aborted' } };
    }
    const rootText = claudeTranscriptRootText(row);
    if (rootText !== null) return row.parentUuid === null || base.parentId ? { ...base, kind: 'input', text: rootText } : null;

    if (isClaudeTaskNotificationTurnStart(row) || (row.type === 'system' && row.subtype === 'compact_boundary') ||
        (row.type === 'attachment' && claudeRecord(row.attachment)?.type === 'queued_command') ||
        (row.type === 'user' && !isClaudeInjectedUserMessage(row) &&
          Array.isArray(claudeRecord(row.message)?.content) &&
          (claudeRecord(row.message)?.content as unknown[]).some((item) => {
            const type = claudeRecord(item)?.type;
            return type === 'text' || type === 'image' || type === 'document';
          }))) return { ...base, kind: 'boundary' };

    if (row.type === 'assistant' && message?.role === 'assistant' && isClaudeTranscriptErrorRow(row)) {
      return { ...base, kind: 'end', outcome: claudeFailure(row) };
    }
    if (isClaudeTranscriptFinalReply(row) && claudeRecord(row.message)?.stop_reason === 'end_turn') {
      const text = message?.content.flatMap((part) => {
        const block = claudeRecord(part);
        return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
      }).join('\n');
      if (text?.trim() && message?.role === 'assistant' && message.messageId && claudeRecord(row.message)?.model !== '<synthetic>') {
        return { ...base, kind: 'end', text, messageId: message.messageId, outcome: { kind: 'completed' } };
      }
    }
    if (bookkeeping || (row.type === 'system' && row.subtype === 'turn_duration') ||
        (row.type === 'attachment' && isClaudeConversationEntry(row) && typeof claudeRecord(row.attachment)?.type === 'string'))
      return { ...base, kind: 'neutral' };
    return message ? { ...base, kind: 'link' } : null;
  },
};
