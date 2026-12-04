import { DatabaseSync } from 'node:sqlite';
import type { RawEvent, TokenTotals } from '@botiverse/oar';
import type { AppOrchestrator, LoomAppOptions, RoleBinding } from './orchestrator.ts';

const tokenFields = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const;
const roles = ['worker', 'leader', 'auditor'] as const;
type Field = typeof tokenFields[number];
type Tokens = Record<Field, number | null>;
type UsageQuery = { project?: string; run?: string; since?: number; until?: number };
type History = LoomAppOptions['history'];
type Core = NonNullable<AppOrchestrator['core']>;
export type UsageProvider = { vendor: string; rates?: { input: number; cacheRead: number; output: number } };
const providers: Record<string, string> = { codex: 'OpenAI', 'codex-hosted': 'OpenAI', claude: 'Anthropic' };
const thresholds = { 'first-dispatch': 10, review: 5, incident: 5 } as const;
const uncached = (tokens: Tokens) => tokens.input === null || tokens.cacheRead === null || tokens.cacheRead > tokens.input
  ? null : tokens.input - tokens.cacheRead;
type Turn = {
  id: string; inputId?: string; at: number; cursor: number; span?: string; ended: boolean; gap: boolean;
  before?: TokenTotals; after?: TokenTotals; sourceCursor?: number; tokenSource?: string;
  calls: number | null; callCursor?: number;
};
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function difference(after: number | undefined, before: number | undefined) {
  return count(after) && count(before) && after >= before ? after - before : null;
}

function tokensBetween(turn: Turn): Tokens {
  const { before, after } = turn.ended && !turn.gap ? turn : {};
  return Object.fromEntries(tokenFields.map(field => [field, difference(after?.[field], before?.[field])])) as Tokens;
}

// Codex `last` represents one call. A repeated total adds nothing. A jump larger
// than `last` proves coverage is incomplete and does not give an exact count.
function codexCall(native: unknown, before?: TokenTotals, after?: TokenTotals) {
  const last = (native as { tokenUsage?: { last?: { inputTokens?: number; outputTokens?: number } } })?.tokenUsage?.last;
  const input = difference(after?.input, before?.input), output = difference(after?.output, before?.output);
  if (input === 0 && output === 0) return 0;
  return input !== null && output !== null && input === last?.inputTokens && output === last?.outputTokens ? 1 : null;
}

function readTurns(history: History, key: RoleBinding['key']) {
  const rows = new Map<string, Turn>();
  const spans = new Map<string, Turn>();
  let current: Turn | undefined, previous: number | undefined, total: TokenTotals | undefined = zero;
  let coverageGap = false;
  const codex = key.runtime === 'codex' || key.runtime === 'codex-hosted';
  for (const row of history.read({ key })) {
    if (row.key.openId !== key.openId || row.source !== 'oar-record') continue;
    const record = row.body as RawEvent;
    if (previous !== undefined && record.seq <= previous) continue;
    if (record.seq > (previous ?? 0) + 1) {
      coverageGap = true;
      total = undefined;
      if (current) current.gap = true;
    }
    previous = record.seq;
    if (record.sessionId !== key.nativeId || record.agentPath.length) {
      coverageGap = true;
      if (current) current.gap = true;
      continue;
    }
    const { spanId, receivedAt } = record;
    const start = (id: string) => {
      // A cumulative sample can anchor the next turn only after an observed preceding turn.
      if (current && (!current.ended || !current.after || current.gap)) total = undefined;
      const turn: Turn = { id, at: receivedAt, cursor: row.cursor, ended: false, gap: false, before: total,
        calls: codex ? 0 : null };
      rows.set(id, turn);
      return turn;
    };
    if (record.kind === 'request' && record.direction === 'toRuntime' && record.body.kind === 'prompt') {
      current = rows.get(record.id) ?? start(record.id);
      current.inputId = record.body.inputId ?? record.id;
    }
    if (record.kind === 'response' && record.body.kind === 'rejected' && current?.id === record.requestId && !current.sourceCursor && !current.span) {
      rows.delete(current.id);
      current = undefined;
    }
    if (record.kind !== 'frame') continue;
    const { type, native, events } = record.body;
    const sample = events.find(event => event.kind === 'usage')?.usage.tokens;
    const priorTurn = spanId && spans.get(spanId);
    if (priorTurn && priorTurn !== current) {
      if (sample && (sample.input !== priorTurn.after?.input || sample.output !== priorTurn.after?.output)) {
        priorTurn.gap = coverageGap = true;
        if (current) current.gap = true;
        total = undefined;
      }
      continue;
    }
    if (events.some(event => event.kind === 'turn_active') && (!current || current.ended || spanId && current.span && current.span !== spanId)) {
      const id = spanId ?? `hist:${row.cursor}`;
      current = rows.get(id) ?? start(id);
    }
    if (current && spanId && current.span === undefined && !current.ended) {
      current.span = spanId;
      spans.set(spanId, current);
    }
    const turn = current && (spanId ? current.span === spanId : !current.ended) ? current : undefined;
    const usageEvidence = (native as { evidence?: { usageSource?: string; nativeResponses?: number } })?.evidence;
    if (sample && turn && type === 'tui/turn-ended' && usageEvidence?.usageSource === 'agy-transcript-jsonl') {
      turn.before = zero;
      turn.after = sample;
      turn.sourceCursor = turn.callCursor = row.cursor;
      turn.tokenSource = usageEvidence.usageSource;
      turn.calls = usageEvidence.nativeResponses ?? null;
    } else if (sample) {
      if (turn) {
        turn.after = sample;
        turn.sourceCursor = row.cursor;
        if (codex && type === 'thread/tokenUsage/updated' && turn.calls !== null) {
          const call = codexCall(native, total, sample);
          turn.calls = call === null ? null : turn.calls + call;
          if (call === 1) turn.callCursor = row.cursor;
        }
      }
      total = sample;
    }
    if (turn && !turn.ended && events.some(event => event.kind === 'turn_ended')) {
      turn.ended = true;
      if (key.runtime === 'claude' && type === 'result') {
        const calls = (native as { num_turns?: number })?.num_turns;
        turn.calls = count(calls) ? calls : null;
        turn.callCursor = row.cursor;
      }
    }
  }
  return { rows: [...rows.values()], coverageGap: coverageGap || previous === undefined };
}

function sum(values: readonly (number | null)[]) {
  return values.length && values.every(count) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;
}

export function createUsageMeter(project: string, database: string, history: History,
  report = (error: unknown) => process.emitWarning(String(error)), core?: Core) {
  const path = database === ':memory:' ? database : `${database}.role-usage.sqlite`;
  const db = new DatabaseSync(path, { open: false });
  let opened = false, closed = false;
  const unrecorded = new Set<string>();
  function open() {
    if (closed) throw new Error('用量计量已关闭。');
    if (opened) return db;
    db.open();
    try {
      db.exec(`PRAGMA busy_timeout = 250;
        CREATE TABLE IF NOT EXISTS bindings (project TEXT, runtime TEXT, native_id TEXT, open_id TEXT, binding TEXT NOT NULL,
          PRIMARY KEY (project, runtime, native_id, open_id))`);
      opened = true;
      return db;
    } catch (error) { db.close(); throw error; }
  }
  return {
    bind(binding: RoleBinding, provider?: UsageProvider) {
      const { runtime, nativeId, openId } = binding.key;
      try {
        open().prepare('INSERT OR IGNORE INTO bindings VALUES (?, ?, ?, ?, ?)').run(project, runtime, nativeId, openId, JSON.stringify({ ...binding, provider }));
      } catch (error) {
        unrecorded.add(binding.role);
        try { report(error); } catch (callbackError) { process.emitWarning(String(callbackError)); }
      }
    },
    read(query: UsageQuery = {}) {
      const { since = 0, until = Infinity, run } = query;
      if (query.project !== undefined && query.project !== project) throw new RangeError('项目不匹配。');
      if (!count(since) || !(count(until) || until === Infinity) || until <= since) throw new RangeError('无效的用量时间范围。');
      const gaps = new Set(unrecorded);
      const firstDispatch = new Map<string, number>(), messages = new Map<string, string>();
      if (core) for (let after = 0, page; (page = core.events.read(after)).length; after = page.at(-1)!.sequence) {
        for (const event of page) {
          if (event.type === 'dispatch.claimed' && event.runId && !firstDispatch.has(event.runId))
            firstDispatch.set(event.runId, event.at);
          if (event.type === 'turn.started' && event.attemptId && event.openId)
            messages.set(JSON.stringify([event.openId, event.attemptId]), event.objectId);
        }
      }
      const bindings = open().prepare('SELECT binding FROM bindings WHERE project = ? ORDER BY rowid').all(project);
      const turns = bindings.flatMap(({ binding }) => {
        const { key, runId, role, id, provider } = JSON.parse(String(binding)) as RoleBinding & { provider?: UsageProvider };
        const vendor = provider?.vendor ?? providers[key.runtime] ?? '未知';
        if (run !== undefined && runId !== run) return [];
        const { rows, coverageGap } = readTurns(history, key);
        if (coverageGap) gaps.add(role);
        return rows.filter(turn => turn.at >= since && turn.at < until).map(turn => {
          const tokens = tokensBetween(turn), input = uncached(tokens);
          const requests = turn.ended && !turn.gap && turn.callCursor !== undefined ? turn.calls : null;
          const messageId = messages.get(JSON.stringify([key.openId, turn.inputId ?? turn.span]));
          const purpose = messageId && core?.getMessageById(messageId)?.type === 'escalation' ? 'incident' :
            role === 'leader' && messageId?.startsWith('pilot-receipt:') ? 'review' :
            role === 'leader' && runId && turn.at <= (firstDispatch.get(runId) ?? Infinity) ? 'first-dispatch' : undefined;
          const rates = provider?.rates;
          const equivalentUsd = rates && input !== null && tokens.output !== null && tokens.cacheRead !== null
            ? (input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead) / 1_000_000 : null;
          return { project, runId, role, slot: id, turn: turn.span ?? turn.id, at: turn.at, vendor, requests,
            uncachedInput: input, output: tokens.output, equivalentUsd,
            warning: purpose && requests !== null && requests > thresholds[purpose] ? { purpose, requests, limit: thresholds[purpose] } : undefined,
            tokens, coverageGap: tokens.input === null || tokens.output === null,
            source: { key, turnCursor: turn.cursor, tokenCursor: turn.sourceCursor, requestCursor: turn.callCursor, tokenSource: turn.tokenSource },
          };
        });
      });
      const byRole = roles.map(role => {
        const rows = turns.filter(turn => turn.role === role);
        const sumKnown = (values: (number | null)[]) => gaps.has(role) ? null : sum(values);
        const tokens = Object.fromEntries(tokenFields.map(field => [field, sumKnown(rows.map(row => row.tokens[field]))])) as Tokens;
        return { role, turns: rows.length, requests: sumKnown(rows.map(row => row.requests)), tokens,
          rawTokens: sum([tokens.input, tokens.output]),
          uncachedTokens: tokens.input === null || tokens.output === null || tokens.cacheRead === null ||
            tokens.cacheRead > tokens.input ? null : tokens.input + tokens.output - tokens.cacheRead,
          coverageGap: gaps.has(role) || rows.some(row => row.coverageGap) };
      });
      const groups = Map.groupBy(turns, turn => JSON.stringify([turn.vendor, turn.role]));
      const byVendor = [...groups.values()].map(rows => {
        const { role, vendor } = rows[0];
        const requests = sum(rows.map(row => row.requests));
        return { role, vendor, turns: rows.length, requests, responsesPerTurn: requests === null ? null : requests / rows.length,
          uncachedInput: sum(rows.map(row => row.uncachedInput)), output: sum(rows.map(row => row.output)),
          equivalentUsd: rows.every(row => row.equivalentUsd !== null) ? rows.reduce((sum, row) => sum + row.equivalentUsd!, 0) : null,
          rawTokens: sum(rows.map(row => sum([row.tokens.input, row.tokens.output]))) };
      });
      return { project, turns, byRole, byVendor };
    },
    close() { closed = true; if (opened) db.close(); },
  };
}
