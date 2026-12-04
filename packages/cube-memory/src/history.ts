import type { RawEvent } from '@botiverse/oar';
import { initialSessionView, reduceSessionView, type SessionView } from '@botiverse/oar/observe';
import type { HistReader, SessionKey } from '@loom/cube-hist';

export type HistoryOpen = SessionKey & { openId: string };
export type HistoryBacklink = HistoryOpen & { cursor: number };

function completedTurn(view: SessionView, frame: Extract<RawEvent, { kind: 'frame' }>,
  phases: ReadonlyMap<string, string>, backlink: HistoryBacklink, endedAt: string) {
  const ends = frame.body.events.filter(event => event.kind === 'turn_ended');
  const end = ends[0];
  if (ends.length !== 1 || end.outcome.kind !== 'completed' ||
      view.status.kind !== 'idle' || view.status.lastTurnOutcome !== end.outcome) return;
  if (end.inputIds && (end.inputIds.length !== 1 || (end.inputId && end.inputId !== end.inputIds[0]))) return;

  const segment = view.messages.findLast(message => message.kind === 'turn' && message.outcome === end.outcome);
  if (segment?.kind !== 'turn') return;
  const inputId = end.inputId ?? end.inputIds?.[0];
  const input = [...view.conversation.inputs.values()].find(candidate => {
    const request = candidate.attempts.at(-1)?.request;
    return request?.sessionId === backlink.nativeId && !request.agentPath.length &&
      (inputId === undefined ? request.id === segment.openedBy : candidate.inputId === inputId);
  });
  const attempt = input?.attempts.at(-1);
  if (!attempt || input?.state !== 'accepted' || input.origin?.kind !== 'user' || input.disposition ||
      input.carries?.length || input.turn?.state === 'queued' || attempt.state !== 'accepted' ||
      (segment.openedBy && segment.openedBy !== attempt.request.id) || !input.input.trim()) return;

  const parts = segment.sections.filter(section => section.sessionId === backlink.nativeId && !section.agentPath.length)
    .flatMap(section => section.parts);
  const final = parts.findLast(part => part.kind === 'text' && part.messageId && phases.get(part.messageId) === 'final_answer');
  const tail = final ?? parts.findLast(part => ['text', 'tool', 'app_request'].includes(part.kind));
  if (tail?.kind !== 'text' || !tail.text.trim() || (tail.messageId && phases.has(tail.messageId) && !final)) return;

  // Loom preserves turn.id in source.hist.turnId. Encode the Hist address there to keep the store format intact.
  const id = JSON.stringify(backlink);
  return { backlink, turn: { id, status: 'completed' as const, startedAt: attempt.request.receivedAt,
    endedAt, reply: tail.text, prompts: [input.input], deliveryIds: [id] } };
}

export function readHistoryTurns(history: Pick<HistReader, 'read'>, key: HistoryOpen) {
  const { runtime, nativeId, openId } = key;
  let view = initialSessionView(nativeId);
  let cursor = 0;
  const phases = new Map<string, string>();
  const turns: NonNullable<ReturnType<typeof completedTurn>>[] = [];
  for (const row of history.read({ key })) {
    if (row.key.runtime !== runtime || row.key.nativeId !== nativeId || row.key.openId !== openId) continue;
    // Hist.read omits HistGap entries. Never carry an input or assistant text across the missing cursors.
    if (row.cursor !== cursor + 1) {
      view = initialSessionView(nativeId);
      phases.clear();
    }
    cursor = row.cursor;
    if (row.source !== 'oar-record') continue;
    const record = row.body as RawEvent;
    view = reduceSessionView(view, record, openId);
    if (record.kind !== 'frame' || record.sessionId !== nativeId || record.agentPath.length) continue;
    for (const event of record.body.events) {
      if (event.kind === 'text_delta' && event.messageId && event.phase) phases.set(event.messageId, event.phase);
    }
    if (!record.body.events.some(event => event.kind === 'turn_ended')) continue;
    const turn = completedTurn(view, record, phases, { runtime, nativeId, openId, cursor }, row.at);
    if (turn) turns.push(turn);
    phases.clear();
  }
  return turns;
}
