import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { cubeRuntimes, openHist } from '../../packages/cube/src/index.ts';
import { createCubeState } from '../../packages/cube-state/src/index.ts';
import assert from 'node:assert/strict';
import { takeTurn } from './budget.mjs';

const [runtimeId, phase, runDir, model] = process.argv.slice(2);
const cwd = join(runDir, 'cwd');
const db = process.env.CUBE_HIST_PATH;
const notePath = join(runDir, 'handoff.json');
const log = (step, detail) => console.log(JSON.stringify({ step, pid: process.pid, ...detail }));
const operationalKind = (error) => {
  const message = String(error?.message ?? error?.reason ?? '');
  if (/probe timeout/i.test(message)) return 'probe_timeout';
  if (/no active|busy|still running/i.test(message)) return 'busy_or_no_active';
  if (/429|rate.limit|quota|credits|insufficient.balance/i.test(message)) return 'rate_or_quota';
  if (/401|403|unauthori[sz]ed|authentication|credential|api.key|no matching provider/i.test(message)) return 'auth';
  if (/not found|unknown model|session file|no session/i.test(message)) return 'not_found';
  if (/unsupported|does not support/i.test(message)) return 'unsupported';
  if (/model|provider/i.test(message)) return 'model_or_provider';
  if (/timeout|timed out/i.test(message)) return 'native_timeout';
  if (/ECONN|ENOTFOUND|fetch failed|connection|socket/i.test(message)) return 'transport';
  if (/protocol|ACP|KAP|JSON.RPC/i.test(message)) return 'protocol';
  return /^(?:Error|TypeError|RangeError|SessionNotFoundError|AbortError)$/.test(error?.name) ? error.name : 'other';
};
const outcomeKind = (outcome) => outcome?.kind ?? null;
const compactState = (state) => state && ({
  cursor: state.cursor, status: state.status, currentTurn: Boolean(state.currentTurn),
  outcome: outcomeKind(state.lastTurnOutcome), error: state.lastError?.kind ?? null,
  gap: Boolean(state.gap), pending: state.pendingRequests.length,
});
const stateStatus = (state) => state && ({
  status: state.status, currentTurn: state.currentTurn, outcome: state.outcome,
  error: state.error, gap: state.gap, pending: state.pending,
});
const waitUntil = async (check, ms = 70000) => {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    const value = check();
    if (value) return value;
    await delay(15);
  }
  throw new Error('probe timeout');
};
const withDeadline = async (promise, ms) => {
  const timer = new AbortController();
  try {
    return await Promise.race([promise, delay(ms, undefined, { signal: timer.signal }).then(() => {
      throw new Error('probe timeout');
    })]);
  } finally { timer.abort(); }
};
const isRoot = (event, id) => event.sessionId === id && event.agentPath.length === 0;
const actionRecords = (rows, id, kind) => rows.filter(row =>
  row.source === 'oar-record' && isRoot(row.body, row.key.nativeId) &&
  row.body.kind === 'request' && (!id || row.body.body.inputId === id) &&
  (kind ? row.body.body.kind === kind : ['prompt', 'queue', 'steer'].includes(row.body.body.kind)));
const nativeEnds = (rows) => rows.filter(row =>
  row.source === 'oar-event' && isRoot(row.body, row.key.nativeId) && row.body.kind === 'turn_ended');
const readCurrent = (hist, key) => [...hist.read({ key })];
const otherText = 'Reply only WRONG_REPLAY.';
const openRead = () => openHist(db, { readOnly: true });
const runtime = cubeRuntimes().require(runtimeId);
const basicOptions = { cwd, ...(model ? { model } : {}) };

let session;
let reader;
let state;
let unsubscribe;
let key;
const events = [];

function checkpoint(data) {
  writeFileSync(notePath, JSON.stringify(data), { mode: 0o600 });
}

async function open(installed, resume) {
  const started = performance.now();
  session = await withDeadline(runtime.session(installed, { ...basicOptions, resume }), 85000);
  key = { runtime: runtimeId, nativeId: session.id };
  const reported = session.model().value;
  log('open', {
    resumed: Boolean(resume), sameId: resume ? session.id === resume : null,
    elapsedMs: Math.round(performance.now() - started), modelConfirmed: model ? reported === model : null,
    modelWasReported: reported !== null, execution: session.placement?.execution ?? null,
  });
  if (model && reported !== model) throw new Error('model confirmation missing');
  unsubscribe = session.events(event => {
    if (isRoot(event, session.id)) events.push(event);
  }, { cursor: { sessionId: session.id, afterSeq: -1 } });
  reader = openRead();
  state = createCubeState(reader);
  await withDeadline(state.ready, 10000);
}

const measure = () => {
  const rows = readCurrent(reader, key);
  const head = reader.sessions().find(item => item.key.nativeId === key.nativeId && item.key.runtime === key.runtime);
  const segment = rows.filter(row => row.key.openId === rows.at(-1)?.key.openId);
  const persisted = segment.filter(row => row.source === 'oar-record').map(row => row.body);
  const persistedEvents = segment.filter(row => row.source === 'oar-event' && isRoot(row.body, key.nativeId)).map(row => row.body);
  return {
    rows, head, segment,
    checks: {
      raw: persisted.length,
      rawEqual: isDeepStrictEqual(persisted, session.records()),
      rootEvents: persistedEvents.length,
      rootEventsEqual: isDeepStrictEqual(persistedEvents, events),
      contiguous: rows.every((row, index) => row.cursor === index + 1) && head?.lastCursor === rows.length,
    },
  };
};
async function sync(label) {
  await waitUntil(() => {
    const { head, checks } = measure();
    return checks.rawEqual && checks.rootEventsEqual && state.get(key)?.cursor === head?.lastCursor;
  }, 6000);
  const { checks } = measure();
  const live = compactState(state.get(key));
  const replay = createCubeState(reader);
  try {
    await withDeadline(replay.ready, 8000);
    assert.ok(checks.rawEqual && checks.rootEventsEqual && checks.contiguous);
    assert.ok(live && !live.gap && live.pending === 0);
    assert.deepEqual(state.get(key), replay.get(key));
    log('state', { label, ...checks, live, coldEqual: true });
  } finally { await replay.close(); }
  return live;
}

function start(input, id) {
  const startedAt = performance.now();
  const from = events.length;
  takeTurn(runtimeId, 'deliver');
  const receipt = withDeadline(session.deliver(input, { inputId: id, when: 'when_idle' }), 70000);
  receipt.catch(() => {});
  let recovery;
  receipt.then(value => { recovery = value; }).catch(() => {});
  const get = () => events.slice(from);
  return {
    get, receipt, startedAt,
    end: () => waitUntil(() => get().find(event => event.kind === 'turn_ended' || event.kind === 'exited') ||
      (recovery?.landed === 'rejected' && { kind: 'delivery_rejected', outcome: { kind: 'rejected', reason: recovery.reason } })),
    active: () => waitUntil(() => get().find(event => event.kind === 'turn_active' || event.kind === 'text_delta') ||
      get().find(event => event.kind === 'reasoning' || event.kind === 'turn_ended' || event.kind === 'exited') ||
      (recovery?.landed === 'rejected' && { kind: 'delivery_rejected' }), 20000),
  };
}
function textFrom(events) {
  return events.filter(event => event.kind === 'text_delta').map(event => event.text).join('').trim();
}
function summarizeReceipt(result) {
  return { landed: result.landed, receipt: result.result?.kind ?? null };
}
async function turn(label, input, expected, id = randomUUID(), abort = false) {
  const work = start(input, id);
  let active;
  let stop;
  try {
    if (abort) {
      active = await work.active();
      if (!['turn_ended', 'exited', 'delivery_rejected'].includes(active.kind)) {
        stop = await withDeadline(session.abort(), 15000);
      }
    }
    const [end, receipt] = await Promise.all([work.end(), work.receipt]);
    const outcome = outcomeKind(end.outcome);
    const text = textFrom(work.get());
    log('turn', {
      label, ...summarizeReceipt(receipt), event: end.kind, outcome,
      failure: end.outcome?.reason ? operationalKind(end.outcome) : null,
      match: expected === undefined ? null : text === expected,
      textLength: text.length, active: active?.kind ?? null, abortReceipt: stop?.kind ?? null,
      elapsedMs: Math.round(performance.now() - work.startedAt),
    });
    const view = await sync(label);
    assert.equal(view.status, 'idle');
    assert.equal(outcome, abort ? 'aborted' : 'completed');
    assert.equal(view.outcome, outcome);
    assert.equal(receipt.result?.kind, 'accepted');
    if (abort) assert.equal(stop?.kind, 'accepted');
    if (expected !== undefined) assert.equal(text, expected);
    log(label, { result: 'PASS' });
    return { id, requestId: receipt.result?.requestId, outcome };
  } catch (error) {
    log('turn', { label, error: operationalKind(error), elapsedMs: Math.round(performance.now() - work.startedAt) });
    if (session.status().value.kind === 'running') {
      const stopped = await withDeadline(session.abort(), 15000).catch(() => undefined);
      log('timeout_abort', { label, receipt: stopped?.kind ?? null });
      await withDeadline(work.end(), 4000).catch(() => undefined);
    }
    await sync(label).catch(error => log('state_error', { label, error: operationalKind(error) }));
    log(label, { result: 'FAIL', reason: operationalKind(error) });
    process.exitCode = 1;
    return { id };
  }
}

async function dispose() {
  if (session) {
    const closing = session;
    session = undefined;
    await withDeadline(closing.dispose(), 15000).catch(error => log('dispose_error', { error: operationalKind(error) }));
  }
  unsubscribe?.();
  await state?.close();
  reader?.close();
}

async function run() {
  const installed = await withDeadline(runtime.installation(), 20000);
  log('installation', {
    status: installed?.kind, via: installed?.via ?? null,
    version: /^[0-9]+\.[0-9]+\.[0-9]+$/.test(installed?.version ?? '') ? installed.version : null,
  });
  assert.equal(installed.kind, 'available', 'Runtime unavailable');
  if (phase === 'read') {
    if (!existsSync(notePath)) return log('offline', { skipped: 'handoff_missing' });
    const previous = JSON.parse(readFileSync(notePath, 'utf8'));
    if (!previous.nativeId) return log('offline', { skipped: 'native_id_missing' });
    const offlineKey = { runtime: runtimeId, nativeId: previous.nativeId };
    reader = openRead();
    state = createCubeState(reader);
    await withDeadline(state.ready, 10000);
    const rows = readCurrent(reader, offlineKey);
    const crash = actionRecords(rows, previous.crashId);
    const after = crash.length ? nativeEnds(rows).filter(row => row.cursor > crash[0].cursor) : [];
    assert.ok(crash.length === 1 && after.length === 0);
    assert.deepEqual(stateStatus(compactState(state.get(offlineKey))), stateStatus(previous.crashState));
    log('offline', { result: 'PASS',
      stage: previous.stage, state: compactState(state.get(offlineKey)), rows: rows.length,
      originalDeliveries: actionRecords(rows, previous.original?.id).length, crashDeliveries: crash.length,
      crashNativeOutcomes: after.map(row => row.body.outcome.kind),
      stateKeepsPriorOutcome: isDeepStrictEqual(stateStatus(compactState(state.get(offlineKey))), stateStatus(previous.crashState)),
    });
    return;
  }
  if (phase === 'first') {
    await open(installed);
    const secret = 'Z' + randomBytes(5).toString('hex').toUpperCase();
    const original = await turn('qa1', 'Remember ' + secret + '. Reply only OK1.', 'OK1');
    const abort = await turn('abort', 'Count from 1 to 500.', undefined, randomUUID(), true);
    const priorFailed = process.exitCode === 1;
    const crashId = randomUUID();
    const handoff = { nativeId: session.id, secret, original, abort, crashId, stage: 'before_crash_input' };
    checkpoint(handoff);
    if (session.status().value.kind !== 'idle') return log('crash', { skipped: 'session_not_idle' });
    const unfinished = start('Count from 501 to 1000.', crashId);
    let live;
    try { live = await unfinished.active(); }
    catch (error) {
      log('crash', { skipped: operationalKind(error) });
      return;
    }
    if (['turn_ended','exited','delivery_rejected'].includes(live.kind)) {
      log('crash', { skipped: live.kind, outcome: outcomeKind(live.outcome) });
      return;
    }
    const { head, rows } = measure();
    await waitUntil(() => state.get(key)?.cursor === head?.lastCursor ||
      state.get(key)?.cursor >= head?.lastCursor, 5000);
    const crashState = compactState(state.get(key));
    const request = actionRecords(rows, crashId).at(-1);
    const observedEnd = request && nativeEnds(readCurrent(reader, key)).some(row => row.cursor > request.cursor);
    checkpoint({ ...handoff, stage: 'abrupt_exit', crashState, beforeCrashCursor: request?.cursor, priorFailed });
    log('crash', { active: live.kind, state: crashState, nativeEndBeforeExit: Boolean(observedEnd) });
    assert.ok(request && !observedEnd && crashState.status === 'running', 'Host crash requires an in-flight input');
    process.exit(37);
  }
  const previous = JSON.parse(readFileSync(notePath, 'utf8'));
  if (phase === 'second') {
    log('resume_attempt', { previousStage: previous.stage });
    try { await open(installed, previous.nativeId); }
    catch (error) {
      log('resume_error', { error: operationalKind(error) });
      return;
    }
    const before = await sync('reopened_before_delivery');
    const persisted = measure().rows;
    const historicalCrash = persisted.filter(row => row.key.openId === persisted.at(-1)?.key.openId &&
      row.source === 'oar-event' && isRoot(row.body, key.nativeId) && row.body.kind === 'turn_ended');
    log('resume_facts', { priorOutcome: previous.crashState?.outcome ?? null, before,
      newSegmentNativeOutcomes: historicalCrash.map(row => row.body.outcome.kind) });
    assert.equal(session.id, previous.nativeId);
    assert.equal(previous.stage, 'abrupt_exit');
    assert.equal(before.status, 'idle');
    assert.equal(before.outcome, previous.crashState.outcome);
    assert.equal(historicalCrash.length, 0);
    if (previous.priorFailed) process.exitCode = 1;
    if (previous.original?.requestId) {
      const old = readCurrent(reader, key);
      const id = previous.original.id;
      const marker = session.status().seq;
      try {
        takeTurn(runtimeId, 'replay-attempt');
        const replay = await withDeadline(session.deliver(otherText, { inputId: id, when: 'when_idle' }), 25000);
        await delay(1000);
        const now = readCurrent(reader, key);
        const newNativeSignals = events.filter(event => event.seq > marker &&
          ['turn_started', 'turn_active', 'turn_ended', 'text_delta'].includes(event.kind));
        const facts = { ...summarizeReceipt(replay), sameRequest: replay.result?.requestId === previous.original.requestId,
          deliveriesBefore: actionRecords(old, id).length, deliveriesAfter: actionRecords(now, id).length,
          newNativeSignals: newNativeSignals.length, poisonPersisted: actionRecords(now).some(row => row.body.body.input === otherText) };
        log('duplicate', facts);
        assert.ok(facts.sameRequest && facts.deliveriesBefore === 1 && facts.deliveriesAfter === 1);
        assert.equal(facts.newNativeSignals, 0);
        assert.equal(facts.poisonPersisted, false);
        await sync('after_duplicate');
        log('duplicate-result', { result: 'PASS' });
      } catch (error) {
        log('duplicate-result', { result: 'FAIL', reason: operationalKind(error) });
        process.exitCode = 1;
      }
    }
    await turn('resume_context', 'Reply only with the code I asked you to remember.', previous.secret);
  }
}

try { await run(); }
catch (error) { log('probe_error', { phase, error: operationalKind(error) }); process.exitCode = 1; }
finally { await dispose(); }
