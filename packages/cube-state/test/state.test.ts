import assert from 'node:assert/strict';
import { EventEmitter, on } from 'node:events';
import test from 'node:test';
import type { RawEvent, RuntimeEventBody } from '@botiverse/oar';
import { createSessionKernel } from '@botiverse/oar/kernel';
import { eventsOf } from '@botiverse/oar/observe';
import { createCubeState, type HistEntry, type HistSource, type SessionKey, type StateChange } from '../src/index.ts';

function memory() {
  const bus = new EventEmitter();
  const rows: HistEntry[] = [];
  const cursors = new Map<string, number>();
  const reads: SessionKey[] = [];
  const id = (key: SessionKey) => JSON.stringify([key.runtime, key.nativeId]);
  const hist: HistSource = {
    sessions: () => [...new Map(rows.map(row => [id(row.key), {
      key: row.key, firstCursor: 1, lastCursor: row.cursor, lastAt: row.at, segments: 1,
    }])).values()],
    *read({ key }) { reads.push(key); yield* rows.filter(row => id(row.key) === id(key)); },
    async *subscribe({ signal }) {
      const live = on(bus, 'row', { signal });
      try {
        yield* rows.slice();
        for await (const [row] of live) yield row;
      } catch (error) { if (!signal?.aborted) throw error; }
      finally { await live.return?.(); }
    },
  };
  function append(key: SessionKey, body: RawEvent, live = true, duplicateEvents = false) {
    const write = (source: HistEntry['source'], body: unknown) => {
      const cursor = (cursors.get(id(key)) ?? 0) + 1;
      cursors.set(id(key), cursor);
      const row = { type: 'entry', key, cursor, at: new Date(cursor * 1000).toISOString(), source, body } as const;
      rows.push(row);
      if (live) bus.emit('row', row);
    };
    write('oar-record', body);
    if (duplicateEvents) for (const event of eventsOf(body)) write('oar-event', event);
  }
  return { hist, bus, rows, reads, append };
}

const key = { runtime: 'scripted', nativeId: 'one', openId: 'first' };
function nextChange(state: ReturnType<typeof createCubeState>, filter?: (change: StateChange) => boolean) {
  const next = Promise.withResolvers<StateChange>();
  const unsubscribe = state.subscribe(change => { unsubscribe(); next.resolve(change); }, filter);
  return next.promise;
}

test('replays an active turn, handles requests and outcomes, and matches a fresh index', async t => {
  const { hist, append, bus } = memory();
  const kernel = createSessionKernel(key.nativeId);
  const frame = (...events: RuntimeEventBody[]) => kernel.frame({ type: 'scripted', native: null, events });
  append(key, kernel.request('toRuntime', { kind: 'prompt', input: 'hello', inputId: 'input' }));
  const state = createCubeState(hist);
  t.after(() => state.close());
  await state.ready;
  assert.equal(state.get(key)?.currentTurn?.inputId, 'input');
  const q = kernel.request('toApp', { kind: 'native', type: 'item/tool/requestUserInput', native: {} });
  const a = kernel.request('toApp', { kind: 'native', type: 'item/commandExecution/requestApproval', native: {} });
  const blocked = nextChange(state, change => change.current.pendingRequests.length === 2);
  append(key, q, true, true);
  append(key, a);
  assert.deepEqual((await blocked).current.pendingRequests.map(request => request.kind), ['question', 'approval']);
  assert.equal(state.get(key)?.nativeFault, undefined);
  const resumed = nextChange(state, change => change.current.status === 'running');
  append(key, frame({ kind: 'app_request_cancelled', requestId: q.id }));
  append(key, kernel.respond(a.id, { kind: 'answered', native: {} }));
  assert.equal((await resumed).previous?.status, 'blocked');
  for (const outcome of [{ kind: 'completed' }, { kind: 'aborted' }, { kind: 'failed', failure: 'provider', reason: 'upstream' }] as const) {
    const ended = nextChange(state, change => change.current.status === 'idle');
    append(key, frame({ kind: 'turn_active' }));
    append(key, frame({ kind: 'turn_ended', outcome }));
    assert.deepEqual((await ended).current.lastTurnOutcome, outcome);
  }
  assert.equal(state.get(key)?.lastError?.reason, 'upstream');
  const cursor = state.get(key)!.cursor + 1;
  const rebuilt = nextChange(state);
  append(key, frame({ kind: 'text_delta', text: 'late output' }), false);
  bus.emit('row', { type: 'gap', key, from: cursor, to: cursor, reason: 'unknown' });
  assert.equal((await rebuilt).current.gap, undefined);
  const replay = createCubeState(hist);
  t.after(() => replay.close());
  await replay.ready;
  assert.deepEqual(replay.snapshot(), state.snapshot());
});

test('projects background, holder recovery and process exits from existing records', async t => {
  const { hist, append } = memory();
  const tui = { ...key, runtime: 'tui' };
  const hosted = { ...key, runtime: 'codex-hosted' };
  const kernel = createSessionKernel(tui.nativeId);
  const state = createCubeState(hist);
  t.after(() => state.close());
  await state.ready;
  const observe = async (type: string, evidence: unknown, status: string, events: RuntimeEventBody[] = []) => {
    const change = nextChange(state, change => change.current.runtime === 'tui');
    append(tui, kernel.frame({ type: `tui/${type}`, native: { openId: tui.openId, evidence }, events }));
    assert.equal((await change).current.status, status);
  };
  await observe('status', { snapshot: { state: 'working' } }, 'running', [{ kind: 'turn_active' }]);
  await observe('status', { snapshot: { state: 'done', reason: '本轮已结束·等待后台' } }, 'waiting-background');
  await observe('turn-ended', {}, 'waiting-background', [{ kind: 'turn_ended', outcome: { kind: 'completed' } }]);
  await observe('coverage', { state: 'unknown', reason: 'PTY owner disconnected' }, 'disconnected');
  await observe('status', { snapshot: { state: 'idle' } }, 'idle');
  await observe('tasks', {}, 'waiting-background', [{ kind: 'task_started', taskType: 'shell', taskId: 'bg', background: true }]);
  await observe('tasks', {}, 'idle', [{ kind: 'task_ended', taskId: 'bg', status: 'completed' }]);
  await observe('status', { snapshot: { state: 'blocked' } }, 'blocked');
  const blocked = { kind: 'blocked', since: 8_000, cursor: 8 };
  assert.deepEqual(state.get(tui)?.nativeFault, blocked);
  await observe('status', { snapshot: { state: 'blocked' } }, 'blocked');
  assert.deepEqual(state.get(tui)?.nativeFault, blocked);
  await observe('coverage', { state: 'unknown' }, 'unknown');
  await observe('status', { snapshot: { state: 'blocked' } }, 'blocked');
  assert.deepEqual(state.get(tui)?.nativeFault, { ...blocked, since: 11_000 });
  await observe('status', { snapshot: { state: 'idle' } }, 'idle');
  assert.equal(state.get(tui)?.nativeFault, undefined);
  await observe('status', { snapshot: { state: 'closed' } }, 'exited');
  assert.deepEqual(state.get(tui)?.nativeFault, { kind: 'exited', since: 13_000, cursor: 13 });
  const codex = createSessionKernel(hosted.nativeId);
  codex.processExited(1, 'stderr (tail):\nHosted Codex WebSocket disconnected');
  const unavailable = nextChange(state, change => change.current.runtime === hosted.runtime);
  append(hosted, codex.records().at(-1)!);
  assert.equal((await unavailable).current.status, 'unavailable');
  assert.equal(state.get(hosted)?.nativeFault, undefined);
  assert.equal(state.get(tui)?.status, 'exited');
  assert.equal(state.snapshot().length, 2);
});

test('a gap replaces only its session, discards missing facts, and resumes by Hist cursor across opens', async t => {
  const { hist, append, rows, reads, bus } = memory();
  const kernel = createSessionKernel(key.nativeId);
  const other = { ...key, nativeId: 'two' };
  append(other, createSessionKernel(other.nativeId).frame({ type: 'start', native: null, events: [{ kind: 'turn_active' }] }));
  append(key, kernel.request('toApp', { kind: 'native', type: 'item/tool/requestUserInput', native: {} }));
  const state = createCubeState(hist);
  t.after(() => state.close());
  await state.ready;
  append(key, kernel.frame({ type: 'lost', native: null, events: [] }), false);
  rows.splice(2, 1);
  const reopened = { ...key, openId: 'second' };
  const reopenedKernel = createSessionKernel(key.nativeId);
  append(reopened, reopenedKernel.frame({ type: 'start', native: null, events: [{ kind: 'turn_active' }] }), false);
  const rebuilt = nextChange(state);
  bus.emit('row', { type: 'gap', key, from: 2, to: 2, reason: 'corrupt' });
  const change = await rebuilt;
  assert.equal(change.previous?.status, 'blocked');
  assert.equal(change.current.openId, 'second');
  assert.equal(change.current.status, 'running');
  assert.deepEqual(change.current.pendingRequests, []);
  assert.equal(change.current.gap?.reason, 'corrupt');
  assert.deepEqual(reads, [{ runtime: key.runtime, nativeId: key.nativeId }]);
  assert.equal(state.get(other)?.status, 'running');
  bus.emit('row', rows.at(-1));
  const ended = nextChange(state);
  append(reopened, reopenedKernel.frame({ type: 'end', native: null, events: [{ kind: 'turn_ended', outcome: { kind: 'completed' } }] }));
  assert.equal((await ended).current.cursor, 4);
});
