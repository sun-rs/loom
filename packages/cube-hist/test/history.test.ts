import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { promptAndWait } from '@botiverse/oar/observe';
import { scriptedRuntime } from '@botiverse/oar/testing';
import type { Event, Session } from '@botiverse/oar';
import { openHist, type HistEntry, type HistGap } from '../src/index.ts';

const install = { kind: 'available', via: 'bundled' } as const;
const runtime = scriptedRuntime({ turn: async ({ input, say, tool }) => {
  for (let i = 0; i < (input === 'paged' ? 140 : 1); i++) say(input);
  await tool('test', '{}', () => 'ok');
  say('done');
} });
const start = (cwd: string, resume?: string) => runtime.session(install, { cwd, resume });
const keyFor = (session: Session) => ({ runtime: runtime.id, nativeId: session.id });
const source = (entries: HistEntry[], kind: HistEntry['source']) =>
  entries.filter(entry => entry.source === kind).map(entry => entry.body);

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'cube-hist-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return { cwd, path: join(cwd, 'history.sqlite') };
}

async function take(iterator: AsyncIterator<HistEntry | HistGap>, count: number) {
  const items = [];
  for (let i = 0; i < count; i++) {
    const item = await iterator.next();
    assert.equal(item.done, false);
    items.push(item.value);
  }
  return items;
}

test('OAR replay, native body fidelity, ranges, tailing and resume across writer opens', { timeout: 5000 }, async t => {
  const { cwd, path } = fixture(t);
  const writer = openHist(path);
  t.after(() => writer.close());
  const session = await start(cwd);
  const key = keyFor(session);
  await session.prompt('already in OAR');
  await session.queue('will withdraw');
  const stop = await writer.attach(session, { ...key, openId: 'open-1' });
  await assert.rejects(writer.attach(session, key), /already attached/);
  t.after(() => { stop(); return session.dispose(); });

  const cursor = writer.sessions()[0].lastCursor;
  const reader = openHist(path, { readOnly: true });
  t.after(() => reader.close());
  assert.equal('attach' in reader, false);
  const live = reader.subscribe({ key, fromCursor: cursor - 2, signal: AbortSignal.timeout(4000) });
  assert.deepEqual(await take(live, 2), [...writer.read({ key, from: cursor - 1, to: cursor })]);
  const tail = live.next();
  await session.prompt('live');
  assert.equal((await tail).value.cursor, cursor + 1);
  await live.return?.();
  await session.dispose();
  const saved = [...reader.read({ key })];
  const events: Event[] = [];
  session.events(event => events.push(event), { cursor: { sessionId: session.id, afterSeq: -1 } })();
  assert.deepEqual(source(saved, 'oar-record'), session.records());
  assert.deepEqual(source(saved, 'oar-event'), events);
  assert.deepEqual(saved.map(row => row.cursor), Array.from({ length: saved.length }, (_, i) => i + 1));
  assert.deepEqual([...reader.read({ key, from: 2, to: cursor, limit: 2 })], saved.slice(1, 3));
  assert.ok(saved.every(row => row.type === 'entry' && row.key.openId === 'open-1'));
  reader.close();
  writer.close();

  const restarted = openHist(path);
  t.after(() => restarted.close());
  assert.deepEqual([...restarted.read({ key })], saved);
  const reopened = await start(cwd, session.id);
  const detach = await restarted.attach(reopened, { ...key, openId: 'open-2' });
  t.after(async () => { await reopened.dispose(); detach(); });
  const next = [...restarted.read({ key, from: saved.length + 1 })];
  assert.equal(next[0].cursor, saved.length + 1);
  assert.equal(next[0].key.openId, 'open-2');
  assert.equal((next[0].body as { seq: number }).seq, 0);
  assert.deepEqual(restarted.sessions(), [{
    key, firstCursor: 1, lastCursor: saved.length + next.length, lastAt: next.at(-1)!.at, segments: 2,
  }]);
});

test('all sessions finish replay before live writes and retain independent cursors', { timeout: 5000 }, async t => {
  const writer = openHist(fixture(t).path);
  t.after(() => writer.close());
  const active = new AbortController();
  const sessions = await Promise.all([start(tmpdir(), 'a'), start(tmpdir(), 'b')]);
  for (const session of sessions) await writer.attach(session, keyFor(session));
  t.after(async () => { await Promise.all(sessions.map(session => session.dispose())); });
  await promptAndWait(sessions[0], 'paged', { timeoutMs: 1000 });
  const initial = writer.sessions().flatMap(({ key }) => [...writer.read({ key })]);
  assert.ok(initial.length > 256);
  const all = writer.subscribe({ all: true, signal: AbortSignal.any([active.signal, AbortSignal.timeout(4000)]) });
  assert.deepEqual(await take(all, 1), initial.slice(0, 1));
  await Promise.all(sessions.map(session => session.prompt('simultaneous')));
  const third = await start(tmpdir(), 'c');
  await writer.attach(third, keyFor(third));
  t.after(() => third.dispose());
  assert.deepEqual(await take(all, initial.length - 1), initial.slice(1));
  const appended = writer.sessions().reduce((sum, head) => sum + head.lastCursor, 0) - initial.length;
  const tail = await take(all, appended);
  for (const session of [...sessions, third]) {
    const key = keyFor(session);
    assert.deepEqual([...initial, ...tail].filter(item => item.key.nativeId === session.id), [...writer.read({ key })]);
  }
  const waiting = all.next();
  active.abort();
  assert.equal((await waiting).done, true);

  const readStop = new AbortController();
  const partial = writer.read({ key: keyFor(third), signal: readStop.signal });
  assert.equal(partial.next().done, false);
  readStop.abort();
  assert.equal(partial.next().done, true);
  const idle = writer.subscribe({ key: { runtime: 'scripted', nativeId: 'absent' } });
  const closed = idle.next();
  writer.close();
  assert.equal((await closed).done, true);
});

test('retention, corrupt body and missing rows produce explicit gaps', { timeout: 5000 }, async t => {
  const { cwd, path } = fixture(t);
  const writer = openHist(path, { ttlMs: Infinity });
  const session = await start(cwd);
  const key = keyFor(session);
  await writer.attach(session, key);
  await session.prompt('history to prune');
  await session.dispose();
  const before = writer.sessions()[0];
  writer.close();

  const damage = new DatabaseSync(path);
  damage.exec(`
    UPDATE entries SET stored_at = 0 WHERE cursor < 3;
    DELETE FROM entries WHERE cursor = 4;
    UPDATE entries SET body = x'ff' WHERE cursor = 5;
  `);
  damage.close();
  const retained = openHist(path, { ttlMs: 60_000 });
  t.after(() => retained.close());
  const subscription = retained.subscribe({ key, signal: AbortSignal.timeout(4000) });
  const [pruned, kept, missing, corrupt] = await take(subscription, 4);
  assert.deepEqual(pruned, { type: 'gap', key, from: 1, to: 2, reason: 'retention' });
  assert.equal(kept.type, 'entry');
  assert.equal(kept.cursor, 3);
  assert.deepEqual(missing, { type: 'gap', key, from: 4, to: 4, reason: 'unknown' });
  assert.deepEqual(corrupt, { type: 'gap', key: kept.key, from: 5, to: 5, reason: 'corrupt' });
  assert.equal((await subscription.next()).value.cursor, 6);
  await subscription.return?.();
  assert.deepEqual(retained.sessions(), [{ ...before, firstCursor: 3 }]);
  assert.deepEqual([...retained.read({ key, to: 6 })].map(entry => entry.cursor), [3, 6]);
});

test('idle TTL can expire a whole session while preserving its cursor', { timeout: 5000 }, async t => {
  const { cwd, path } = fixture(t);
  const writer = openHist(path, { ttlMs: 20 });
  t.after(() => writer.close());
  const session = await start(cwd);
  const key = keyFor(session);
  const detach = await writer.attach(session, key);
  await session.dispose();
  detach();
  const high = writer.sessions()[0].lastCursor;
  const signal = AbortSignal.timeout(1000);
  while (writer.sessions()[0].firstCursor <= high) await delay(20, undefined, { signal });
  assert.deepEqual([...writer.read({ key })], []);
  const initial = writer.subscribe({ key });
  assert.deepEqual(await take(initial, 1), [{ type: 'gap', key, from: 1, to: high, reason: 'retention' }]);
  const reopened = await start(cwd, session.id);
  await writer.attach(reopened, key);
  const [entry] = await take(initial, 1);
  assert.equal(entry.type, 'entry');
  assert.equal(entry.cursor, high + 1);
  await initial.return?.();
  await reopened.dispose();
});

test('separate process tails commits, rejects a second writer, and recovers a torn WAL tail', { timeout: 10000 }, async t => {
  const { cwd, path } = fixture(t);
  const key = { runtime: 'scripted', nativeId: 'child' };
  const module = new URL('../src/index.ts', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { scriptedRuntime } from '@botiverse/oar/testing';
    import { openHist } from ${JSON.stringify(module)};
    const history = openHist(process.argv[1]);
    const runtime = scriptedRuntime({ turn: ({ input, say }) => say(input) });
    const session = await runtime.session({ kind: 'available', via: 'bundled' }, { cwd: process.cwd(), resume: 'child' });
    await history.attach(session, { runtime: 'scripted', nativeId: session.id });
    process.on('message', async (input) => {
      await session.prompt(input);
      process.send(history.sessions()[0].lastCursor);
    });
    process.send(history.sessions()[0].lastCursor);
  `, path], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  t.after(async () => { child.kill('SIGKILL'); await exited; });
  const [startCursor] = await once(child, 'message', { signal: AbortSignal.timeout(4000) });
  assert.throws(() => openHist(path), /locked/);
  const reader = openHist(path, { readOnly: true });
  t.after(() => reader.close());
  const tail = reader.subscribe({ key, fromCursor: startCursor, signal: AbortSignal.timeout(4000) });
  const first = tail.next();
  child.send('cross-process');
  const [endCursor] = await once(child, 'message', { signal: AbortSignal.timeout(4000) });
  assert.equal((await first).value.cursor, startCursor + 1);
  const last = (await take(tail, endCursor - startCursor - 1)).at(-1)!;
  assert.equal(last.type, 'entry');
  assert.equal(last.cursor, endCursor);
  await tail.return?.();
  const saved = [...reader.read({ key })];
  reader.close();
  child.kill('SIGKILL');
  await exited;

  const walPath = path + '-wal';
  const wal = readFileSync(walPath);
  const frameSize = wal.readUInt32BE(8) + 24;
  assert.equal((wal.length - 32) % frameSize, 0);
  appendFileSync(walPath, wal.subarray(wal.length - frameSize, wal.length - Math.floor(frameSize / 2)));
  const restarted = openHist(path);
  t.after(() => restarted.close());
  assert.deepEqual([...restarted.read({ key })], saved);
  const session = await start(cwd, key.nativeId);
  await restarted.attach(session, key);
  assert.equal([...restarted.read({ key, from: endCursor + 1 })][0].cursor, endCursor + 1);
  assert.equal(restarted.sessions()[0].segments, 2);
  await session.dispose();
});
