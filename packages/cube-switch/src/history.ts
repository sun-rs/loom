import { eventsOf, initialConversation, reduceConversation, tasksOf, type RawEvent, type Session } from '@botiverse/oar';
import { handoffBudget, historyCost, renderHistory, selectHistory, type HistoricalMessage } from './handoff-budget.ts';

const rootRecords = (session: Session) => session.records().filter(row => row.sessionId === session.id && !row.agentPath.length);
const inputsOf = (records: readonly RawEvent[]) =>
  [...records.reduce((state, row) => reduceConversation(state, row), initialConversation()).inputs.values()];

export const rootInputs = (session: Session) => inputsOf(rootRecords(session));

export function idle(session: Session): boolean {
  const status = session.status().value;
  if (status.kind !== 'idle' || status.released || status.pendingPrompt) return false;
  const records = session.records();
  if (tasksOf(records, session.id).value.some(task => !task.ambient && ['pending', 'running', 'paused'].includes(task.status))) return false;
  const requests = new Set<string>();
  for (const row of records) {
    if (row.kind === 'request' && row.direction === 'toApp') requests.add(row.id);
    if (row.kind === 'response') requests.delete(row.requestId);
    if (row.kind === 'frame') for (const event of row.body.events) {
      if (event.kind === 'app_request_cancelled') requests.delete(event.requestId);
    }
  }
  return !requests.size && !rootInputs(session).some(input => input.state === 'pending' ||
    input.turn?.state === 'queued' || (input.state === 'accepted' && !input.observations.length &&
      input.attempts.at(-1)?.request.body.kind === 'queue'));
}

export function historyOf(session: Session, chatId: string, segment: number,
  seed: { inputId: string | null; input?: string; delivery?: string }): HistoricalMessage[] {
  const records = rootRecords(session);
  type Message = { -readonly [K in keyof HistoricalMessage]: HistoricalMessage[K] } & { seq: number };
  const rows: Message[] = [];
  const add = (seq: number, role: Message['role'], text: string, runId: string | null, status: string) => {
    const row: Message = { seq, role, text, runId, status, threadId: chatId, providerThreadId: session.id,
      itemId: `${segment}:${rows.length}`, kind: role === 'user' ? 'user_message' : 'assistant_message' };
    rows.push(row);
    return row;
  };
  const inputs = inputsOf(records);
  const seeded = inputs.find(input => input.inputId === seed.inputId);
  if (!seeded && seed.delivery === 'accepted' && seed.input !== undefined) {
    add(-1, 'user', seed.input, null, 'accepted');
  }
  for (const input of inputs) {
    if (input.disposition || (input.origin && input.origin.kind !== 'user')) continue;
    const attempt = input.attempts.findLast(a => a.state === 'accepted' && ['prompt', 'steer'].includes(a.request.body.kind));
    const observed = input.observations[0];
    if (input !== seeded && seeded?.input === input.input && !input.inputId && !input.attempts.length) continue;
    if (!observed && (!attempt || input.state !== 'accepted' || input.turn?.state === 'queued')) continue;
    add(attempt?.request.seq ?? observed!.seq, 'user', input === seeded ? seed.input ?? input.input : input.input,
      observed?.turnId ?? attempt?.request.spanId ?? null, 'accepted');
  }
  let open: Message[] = [];
  let lastMessage: string | undefined;
  let span: string | undefined;
  for (const event of records.flatMap(row => eventsOf(row))) {
    if (event.kind === 'text_delta') {
      if (!open.length || lastMessage !== event.messageId || span !== event.spanId) {
        open.push(add(event.seq, 'assistant', '', event.spanId ?? null, 'partial'));
      }
      open.at(-1)!.text += event.text;
      lastMessage = event.messageId;
      span = event.spanId;
    } else if (event.kind === 'turn_ended') {
      for (const row of open) row.status = event.outcome.kind === 'completed' ? 'completed' : `partial (${event.outcome.kind})`;
      open = [];
    }
  }
  const { value } = session.status();
  if (value.kind === 'idle' && value.lastTurnOutcome && value.lastTurnOutcome.kind !== 'completed') {
    for (const row of open) row.status = `partial (${value.lastTurnOutcome.kind})`;
  }
  return rows.toSorted((a, b) => a.seq - b.seq).map(({ seq, ...row }) => row);
}

export function handoff(messages: readonly HistoricalMessage[], chatId: string, input: string, maxTextBytes: number) {
  const prefix = '<chat-history-summary>\n';
  const suffix = '\n</chat-history-summary>\n\n';
  const textByteBudget = maxTextBytes - Buffer.byteLength(prefix + suffix + input);
  const budget = handoffBudget({ tokenCap: 4_096, userText: input, attachments: [], providerThread: {}, nativeContextEstimate: 0 });
  const coverage = `Chat ${chatId}. Available OAR history only.`;
  // A portable seed must also pass the managed TUI text gate.
  const portable = messages.map(message => ({ ...message, text: message.text.toWellFormed().replace(
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  ) }));
  const selected = selectHistory({ messages: portable, coverage, budget, textByteBudget });
  const history = renderHistory(selected.messages, selected.context);
  return !messages.length || Buffer.byteLength(history) > textByteBudget || historyCost(selected.messages, selected.context) > budget
    ? { text: input, omittedItems: messages.length }
    : { text: prefix + history + suffix + input, omittedItems: selected.omittedItems };
}
