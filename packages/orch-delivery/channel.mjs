// @ts-check
import { eventsOf, initialConversation, reduceConversation, tasksOf } from '@botiverse/oar/observe';
import { isTuiSession } from 'agent-tui-runtime';
import { addressOf } from './contract.ts';

/** @typedef {import('@botiverse/oar').RawEvent} RawEvent */
/** @typedef {import('@loom/cube-hist').HistReader} HistReader */
/** @typedef {import('./contract.ts').Address} Address */
/** @typedef {import('./contract.ts').Attempt} Attempt */
/** @typedef {import('./contract.ts').LiveSession} LiveSession */
/** @typedef {import('./contract.ts').Receipt} Receipt */
/** @typedef {import('./contract.ts').Completion} Completion */
/** @typedef {import('./contract.ts').Refusal} Refusal */
/** @typedef {import('./contract.ts').Transport} Transport */
/** @typedef {Extract<Transport, {kind: 'absent'}>} Absent */

const unknown = /** @type {const} */ ({ kind: 'unknown' });

/** @param {string} runtime @param {Refusal} refusal @returns {Transport} */
function rejected(runtime, { code, reason, native }) {
  const proof = /** @type {{code?: unknown; write?: {paste?: {outcome?: string}; submit?: {outcome?: string; reason?: string}}}} */ (native);
  const codex = runtime === 'codex' || runtime === 'codex-hosted';
  const zero = proof?.write?.paste?.outcome === 'zero' && proof?.write?.submit?.outcome === 'zero';
  if (proof?.write?.paste?.outcome === 'full' && proof.write.submit?.outcome === 'zero' &&
      proof.write.submit.reason === 'submit_preflight_failed_draft_cleared') return { kind: 'absent', reason, retryable: false };
  if (proof?.write?.paste?.outcome === 'full' && proof.write.submit?.outcome === 'zero') return { kind: 'unknown', reason, stalled: true };
  if (zero) return { kind: 'absent', reason, retryable: true };
  if (!proof?.write && (code === 'busy' || code === 'unsupported' ||
      (code === 'runtime_refused' && codex && typeof proof?.code === 'number'))) {
    return { kind: 'absent', reason, retryable: code === 'busy' };
  }
  return { kind: 'unknown', reason };
}

/** @param {HistReader} history */
export function createChannels(history) {
  return {
    /** @param {Address} key */
    cursor(key) {
      return history.sessions().find(row => addressOf(row.key) === addressOf(key))?.lastCursor ?? 0;
    },
    /** @param {LiveSession} binding */
    available({ session }) {
      const status = session.status().value;
      if (status.kind === 'running') return session.capabilities.queue.durable && !isTuiSession(session);
      if (status.kind !== 'idle' || status.released || status.pendingPrompt) return false;
      const records = session.records();
      if (tasksOf(records, session.id).value.some(task => !task.ambient && ['pending', 'running', 'paused'].includes(task.status))) return false;
      const inputs = [...records.filter(row => row.sessionId === session.id && !row.agentPath.length)
        .reduce((state, row) => reduceConversation(state, row), initialConversation()).inputs.values()];
      if (inputs.some(input => input.state === 'pending' || input.turn?.state === 'queued' ||
        (input.state === 'accepted' && !input.observations.length && input.attempts.at(-1)?.request.body.kind === 'queue'))) return false;
      if (!isTuiSession(session)) return true;
      const native = session.nativeStatus();
      return native.state === 'idle' && native.snapshot?.reason !== '本轮已结束·等待后台' &&
        !inputs.some(input => input.inputId && session.inputStatus(input.inputId)?.state === 'verifying');
    },
    /** @param {LiveSession} binding @param {Attempt} attempt @param {number} timeout @returns {Promise<Transport>} */
    async transmit({ key, session }, attempt, timeout) {
      const { inputId, prompt } = attempt;
      const options = { inputId, origin: { kind: /** @type {const} */ ('notification') } };
      const tui = isTuiSession(session);
      const control = tui ? session.promptVerified(prompt, options) : attempt.baseline.durable ?
        session.deliver(prompt, { ...options, when: 'after_turn' }) : session.prompt(prompt, options);
      /** @type {NodeJS.Timeout | undefined} */
      let timer;
      const limit = new Promise(resolve => { timer = setTimeout(() => resolve(undefined), timeout); });
      const response = await Promise.race([control, /** @type {Promise<undefined>} */ (limit)]).finally(() => clearTimeout(timer));
      if (!response) return unknown;
      if ('landed' in response) {
        if (response.landed !== 'rejected') return { kind: 'accepted' };
        const body = response.result?.response.body;
        return rejected(key.runtime, body?.kind === 'rejected' ? body : response);
      }
      if (response.kind === 'accepted') return { kind: 'accepted' };
      const body = response.response.body;
      if (body.kind === 'rejected') return rejected(key.runtime, body);
      return response.kind === 'verifying' ? { kind: 'unknown', reason: response.reason } : rejected(key.runtime, response);
    },
    /** @param {Address} key @param {Attempt} attempt @param {string | undefined} liveOpenId */
    inspect(key, attempt, liveOpenId) {
      return inspectOar(history, key, attempt, this.cursor(key), liveOpenId);
    },
    /** @param {Address} key @param {import('./contract.ts').Source} source */
    readFinal(key, { openId, cursor }) {
      const entry = history.read({ key, from: cursor, to: cursor }).next().value;
      if (entry?.source !== 'oar-record' || entry.key.openId !== openId) return;
      const end = /** @type {RawEvent} */ (entry.body);
      if (!root(end, key) || end.kind !== 'frame' ||
        !end.body.events.some(event => event.kind === 'turn_ended' && event.outcome.kind === 'completed')) return;
      if (end.body.type === 'tui/turn-ended') {
        return end.body.events.filter(part => part.kind === 'text_delta').map(part => part.text).join('');
      }
      let expected = end.spanId ? 1 : cursor;
      /** @type {Map<string, string>} */
      const messages = new Map();
      /** @type {Map<string, string>} */
      const phases = new Map();
      for (const row of end.spanId ? history.read({ key, to: cursor }) : [entry]) {
        if (row.cursor !== expected++) return;
        if (row.key.openId !== openId) continue;
        const event = /** @type {RawEvent} */ (row.body);
        if (row.source !== 'oar-record' || !root(event, key) || event.kind !== 'frame' || event.spanId !== end.spanId) continue;
        for (const part of event.body.events) {
          if (part.kind === 'text_delta') {
            if (part.messageId) messages.set(part.messageId, (messages.get(part.messageId) ?? '') + part.text);
            if (part.messageId && part.phase) phases.set(part.messageId, part.phase);
          }
          if (part.kind === 'turn_ended' && row.cursor !== cursor) {
            messages.clear();
            phases.clear();
          }
        }
      }
      if (expected !== cursor + 1) return;
      const final = [...messages.keys()].findLast(messageId => phases.get(messageId) === 'final_answer');
      return final === undefined ? undefined : messages.get(final);
    },
  };
}

/** @param {RawEvent} row @param {Address} key */
const root = (row, key) => row.sessionId === key.nativeId && row.agentPath.length === 0;

/** @param {HistReader} history @param {Address} key @param {Attempt} attempt @param {number} head
 * @param {string | undefined} liveOpenId */
function inspectOar(history, key, attempt, head, liveOpenId) {
  let openId = attempt.baseline.openId;
  let expected = attempt.baseline.cursor + 1;
  let gap = false;
  /** @type {Receipt | undefined} */
  let accepted, observed, started;
  /** @type {Completion | undefined} */
  let completion;
  /** @type {Absent | undefined} */
  let refusal;
  /** @type {string | undefined} */ let stalled;
  /** @type {import('@loom/orch-core').MailEvidence['refusal']} */
  let drop;
  /** @type {Map<string, 'prompt' | 'queue'>} */
  const requests = new Map();
  const spans = new Set(), active = new Set(), turnIds = new Set();
  for (const entry of history.read({ key, from: expected, to: head })) {
    if (entry.cursor !== expected || entry.key.openId !== openId) {
      gap ||= entry.cursor !== expected;
      openId = entry.key.openId ?? '';
      requests.clear(); spans.clear(); active.clear(); turnIds.clear();
    }
    expected = entry.cursor + 1;
    const row = /** @type {RawEvent} */ (entry.body);
    if (entry.source !== 'oar-record' || !root(row, key)) continue;
    const native = row.kind === 'frame' && row.body.type.startsWith('tui/')
      ? /** @type {{evidence?: Partial<import('agent-tui-runtime').TuiInputStatus>}} */ (row.body.native)?.evidence
      : undefined;
    const original = openId === attempt.baseline.openId;
    const attested = native?.requestOpenId === attempt.baseline.openId;
    if (!original && !attested) continue;
    const proof = { at: row.receivedAt, inputId: attempt.inputId, seq: row.seq, cursor: entry.cursor, openId };
    if (row.kind === 'request' && openId === attempt.baseline.openId && row.direction === 'toRuntime' &&
      (row.body.kind === 'prompt' || row.body.kind === 'queue') &&
      row.body.inputId === attempt.inputId && row.body.input === attempt.prompt) {
      requests.set(row.id, row.body.kind);
      refusal = undefined;
      stalled = undefined;
    }
    if (row.kind === 'response' && requests.has(row.requestId)) {
      const mode = requests.get(row.requestId);
      if (row.body.kind === 'accepted') accepted ??= proof;
      if (row.body.kind === 'rejected' && (!attempt.baseline.durable || mode === 'queue' || row.body.code !== 'busy')) {
        const verdict = rejected(key.runtime, row.body);
        if (verdict.kind === 'absent') refusal = verdict;
        if ('stalled' in verdict) stalled = verdict.reason;
      }
    }
    if (row.kind !== 'frame') continue;
    if (row.body.type === 'tui/input' || row.body.type === 'tui/input-attributed') {
      const settled = inputEvidence(native, attempt, proof);
      accepted ??= settled?.accepted;
      started ??= settled?.started;
      observed ??= settled?.observed;
      refusal ??= settled?.refusal;
    }
    for (const event of eventsOf(row)) {
      const sameInput = 'inputId' in event && event.inputId === attempt.inputId;
      const span = event.spanId;
      if (event.kind === 'turn_active' && span) active.add(span);
      if (event.kind === 'user_message' && sameInput && event.input === attempt.prompt) {
        observed ??= proof;
        if (event.evidence === 'turn_item') {
          if (span) spans.add(span);
          if (event.turnId) turnIds.add(event.turnId);
          if (event.turnId || (span && active.has(span))) started ??= proof;
        }
      }
      if (event.kind === 'turn_active' && (sameInput || span && spans.has(span))) {
        if (span) spans.add(span);
        started ??= proof;
      }
      const exactRequest = 'requestId' in event && event.requestId && requests.has(event.requestId);
      if (event.kind === 'input_dropped' && (event.inputId ? sameInput : exactRequest)) {
        drop ??= { kind: 'absent', reason: event.reason, retryable: false, drop: proof };
      }
      if (event.kind === 'input_handled' && (sameInput || exactRequest)) {
        observed ??= proof;
        completion ??= { ...proof, outcome: { kind: 'handled' } };
      }
      if (event.kind === 'turn_ended') {
        if (sameInput || event.inputIds?.includes(attempt.inputId) ||
            (!event.inputId && !event.inputIds?.length && (span && spans.has(span) || event.forkAnchor && turnIds.has(event.forkAnchor)))) {
          started ??= proof;
          completion ??= { ...proof, outcome: event.outcome };
        }
        if (span) { spans.delete(span); active.delete(span); }
      }
    }
  }
  gap ||= expected <= head || head < attempt.baseline.cursor;
  const replaced = (liveOpenId ?? openId) !== attempt.baseline.openId;
  return { accepted: accepted ?? observed ?? started ?? completion, observed, started, completion, gap, replaced, refusal: drop ?? refusal, stalled };
}

/** @param {Partial<import('agent-tui-runtime').TuiInputStatus> | undefined} evidence
 * @param {Attempt} attempt @param {Receipt} proof */
export function inputEvidence(evidence, attempt, proof) {
  if (evidence?.inputId !== attempt.inputId || evidence.requestOpenId !== attempt.baseline.openId) return;
  const started = evidence.receipt && evidence.stages?.includes('turn_started') ? proof : undefined;
  return {
    accepted: evidence.state !== 'refused' && (evidence.enter === 'written' || evidence.receipt) &&
      evidence.stages?.includes('input_accepted') ? proof : undefined,
    observed: started, started,
    refusal: evidence.state === 'refused' && evidence.reason === 'submit_preflight_failed_draft_cleared'
      ? /** @type {const} */ ({ kind: 'absent', reason: evidence.reason, retryable: false })
      : evidence.state === 'refused' && evidence.enter === 'not_sent' && !evidence.written && !evidence.stages?.includes('input_accepted')
      ? /** @type {const} */ ({ kind: 'absent', reason: evidence.reason ?? 'holder_refused', retryable: true }) : undefined,
  };
}
