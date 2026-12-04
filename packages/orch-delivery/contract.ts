import type { RejectionCode, Session, TurnOutcome } from '@botiverse/oar';
import type { HistReader, SessionKey } from '@loom/cube-hist';

export type Address = Pick<SessionKey, 'runtime' | 'nativeId'>;
export type Binding = Address & { openId: string };
export type Source = { openId: string; cursor: number };

// Orca aeef02e0: src/main/runtime/orchestration/db/messages/message-insert.ts
type Reply = {
  /** The message this answers: what settles that ask, whatever thread or mailbox the reply lands in. */
  replyTo?: string
};
// Orca aeef02e0: src/shared/terminal/runtime/runtime-terminal-send-contract.ts
export type RuntimeTerminalPromptStage = 'input_accepted' | 'turn_started'

type Envelope = Reply & { id?: string; from: Address; to: Address; expectsReply?: boolean; card?: string };
export type DeliveryMessage = Envelope & ({ text: string; source?: never } | { text?: never; source: Source });
export type Stage = RuntimeTerminalPromptStage | 'completed';
export type ManualStatus = 'cancelled' | 'closed';
export type Status = Stage | 'queued' | 'pending' | 'verifying' | 'stalled' | 'failed' | ManualStatus;
export type Disposition = { action: 'cancel' | 'close'; inputId: string; reason: string };
export type Query = { id?: string; to?: Address; status?: Status; replyTo?: string };
export type Receipt = { inputId: string; openId: string; cursor?: number; seq?: number; at: number };
export type Completion = Receipt & { cursor: number; seq: number; outcome: TurnOutcome | { kind: 'handled' } };
export type Transport = { kind: 'accepted' | 'unknown'; reason?: string } |
  { kind: 'absent'; reason: string; retryable: boolean };
export type Attempt = {
  inputId: string; prompt: string; sentAt: number; deadline: number;
  baseline: { openId: string; cursor: number; durable: boolean };
  transport?: Transport; returnedAt?: number; dropped?: boolean;
};
export type DeliveryRecord = Envelope & {
  id: string; text: string; source?: Source; expectsReply: boolean;
  target: string; order: number; queuedAt: number; status: Status;
  attempts: Attempt[]; retryAt?: number; longQueueReported?: boolean;
  reason?: string; stalledAt?: number; blockedBy?: string; disposition?: Disposition & { at: number };
  accepted?: Receipt; observed?: Receipt; started?: Receipt; completion?: Completion;
};
export type DeliveryEvent = {
  eventId: number; type: Stage | 'queued' | 'verifying' | 'stalled' | 'rejected' | 'failed' | 'long-queue' | ManualStatus;
  at: number; id: string; target: string; record: DeliveryRecord;
};
export type Options = {
  directory: string; history: HistReader; onEvent?: (event: DeliveryEvent) => unknown;
  confirmMs?: number; retryMs?: number; maxRetries?: number; longQueueMs?: number; transportTimeoutMs?: number;
};
export type LiveSession = { key: Binding; session: Session };
export type Refusal = { code: RejectionCode; reason: string; native?: unknown };

/** @internal */
export function addressOf({ runtime, nativeId }: Address) {
  return JSON.stringify([runtime, nativeId]);
}

/** @internal */
export function freezeMessage(message: DeliveryMessage, id: string, records: Map<string, DeliveryRecord>,
  readFinal: (from: Address, source: Source) => string | undefined) {
  const nonempty = (value: unknown) => typeof value === 'string' && !!value.trim() && !value.includes('\0');
  const { from, to, source, text, replyTo, card, expectsReply = false } = message;
  if (!nonempty(id) || ![from, to].every(key => nonempty(key?.runtime) && nonempty(key?.nativeId)) ||
    typeof expectsReply !== 'boolean' || (replyTo !== undefined && !nonempty(replyTo)) || (card !== undefined && !nonempty(card)) ||
    (source === undefined ? !nonempty(text) : text !== undefined || !nonempty(source?.openId) ||
      !Number.isSafeInteger(source.cursor) || source.cursor < 1)) throw new TypeError('Invalid delivery envelope');
  const sender = addressOf(from), target = addressOf(to);
  const previous = records.get(id);
  // Orca aeef02e0 question-threads.ts: a duplicate returns the stored message or conflicts.
  if (previous) {
    if (addressOf(previous.from) !== sender || previous.target !== target ||
      (source ? previous.source?.cursor !== source.cursor || previous.source.openId !== source.openId :
        previous.source !== undefined || previous.text !== text) ||
      previous.replyTo !== replyTo || previous.card !== card || previous.expectsReply !== expectsReply) {
      throw Object.assign(new Error(`Delivery ID already has a different payload: ${id}`), { code: 'delivery_conflict' });
    }
    return { previous };
  }
  const original = replyTo && records.get(replyTo);
  if (replyTo && (!original || original.target !== sender || addressOf(original.from) !== target)) {
    throw new Error('replyTo must identify a delivery in the opposite direction');
  }
  const payload = source ? readFinal(from, source) : text;
  if (typeof payload !== 'string' || !nonempty(payload)) throw new Error('Final delivery source is unavailable');
  const address = ({ runtime, nativeId }: Address) => ({ runtime, nativeId });
  return { envelope: { id, from: address(from), to: address(to), target, text: payload, expectsReply,
    ...(card !== undefined && { card }),
    ...(replyTo !== undefined && { replyTo }), ...(source && { source: { openId: source.openId, cursor: source.cursor } }) } };
}
