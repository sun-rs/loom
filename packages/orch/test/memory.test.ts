import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { awaitTurnEnd } from '@botiverse/oar/observe';
import { scriptedRuntime } from '@botiverse/oar/testing';
import type { InputOrigin, RawEvent, Session } from '@botiverse/oar';
import { openHist } from '@loom/cube-hist';
import { cubeRuntimes } from '@loom/cube';
import { createOrchestrator, type MemoryBinding } from '../src/index.ts';

const actor: MemoryBinding = { sessionId: 'agent', principal: 'release-lead', role: 'leader', project: 'cube' };
const user = { kind: 'user' } as const;

async function promptToEnd(session: Session, text: string, origin?: InputOrigin) {
  const inputId = randomUUID();
  const result = await session.prompt(text, { inputId, origin });
  assert.equal(result.kind, 'accepted');
  return awaitTurnEnd(session, result.seq, inputId);
}

async function setup(t: TestContext, gate?: Promise<void>) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'cube-memory-')));
  const path = join(cwd, 'history.sqlite');
  const storageDir = join(cwd, 'store');
  const history = openHist(path, { ttlMs: Infinity });
  let calls = 0;
  const runtime = scriptedRuntime({ turn: async ({ input, say }) => { calls++; say(`REMEMBER: ${input}`); await gate; } });
  const session = await runtime.session({ kind: 'available', via: 'bundled' }, { cwd });
  const key = { runtime: runtime.id, nativeId: session.id, openId: 'fixture-open' };
  await history.attach(session, key);
  t.after(async () => { await session.dispose(); history.close(); rmSync(cwd, { recursive: true, force: true }); });
  const config = { storageDir, project: 'cube', evidenceRoot: cwd,
    bindingFor: (open: typeof key) => open.runtime === key.runtime && open.nativeId === key.nativeId &&
      open.openId === key.openId ? actor : undefined };
  const memory = createOrchestrator({ cube: cubeRuntimes({ history }), history, memory: config }).memory!;
  return { cwd, path, history, session, key, config, memory, calls: () => calls };
}

test('replays a completed user root turn into startup recall with a persistent Hist backlink', { timeout: 5000 }, async t => {
  const { cwd, history, session, key, config, memory, calls } = await setup(t);
  assert.equal(createOrchestrator({ cube: cubeRuntimes({ history }), history }).memory, undefined);
  assert.equal((await promptToEnd(session, 'Verify the release manifest', user)).kind, 'completed');
  assert.equal((await promptToEnd(session, 'Unattributed input')).kind, 'completed');
  const terminal = [...history.read({ key })].find(row => {
    const record = row.source === 'oar-record' ? row.body as RawEvent : undefined;
    return record?.kind === 'frame' && record.body.events.some(event => event.kind === 'turn_ended');
  });
  assert.ok(terminal);

  assert.equal(await memory.importHistory({ ...key, openId: 'unbound' }), 0);
  assert.equal(await memory.importHistory(key), 1);
  const reopened = createOrchestrator({ cube: cubeRuntimes({ history }), history, memory: config }).memory!;
  assert.equal(await reopened.importHistory(key), 1);
  const { rows, prompt } = await reopened.recall(actor);
  assert.equal(calls(), 2);
  assert.equal(rows.length, 1);
  assert.match(prompt, /Verify the release manifest/);
  assert.doesNotMatch(prompt, /Unattributed input/);
  const source = (await reopened.get(actor, rows[0].id)).item?.source.hist;
  assert.equal(source?.addr, actor.sessionId);
  assert.deepEqual(JSON.parse(source!.turnId), { ...key, cursor: terminal.cursor });

  writeFileSync(join(cwd, 'proof.txt'), 'Fixture evidence');
  await reopened.write(actor, { requestId: 'manual', entry: { layer: 'shared', kind: 'lesson',
    title: 'Check the checksum', body: 'Read the checksum from the fixture.', checkedAt: new Date().toISOString(),
    source: { path: 'proof.txt' } } });
  assert.match((await reopened.recall(actor)).prompt, /Check the checksum/);
});

test('a Hist gap invalidates the affected turn and keeps a later complete turn', { timeout: 5000 }, async t => {
  const { history, path, session, key, config } = await setup(t);
  for (const text of ['Crosses a gap', 'After the gap']) assert.equal((await promptToEnd(session, text, user)).kind, 'completed');
  const missing = [...history.read({ key })].find(row => row.source === 'oar-event' &&
    (row.body as { kind: string }).kind === 'text_delta');
  assert.ok(missing);
  history.close();
  const db = new DatabaseSync(path);
  db.prepare('DELETE FROM entries WHERE runtime = ? AND native_id = ? AND cursor = ?').run(key.runtime, key.nativeId, missing.cursor);
  db.close();
  const recovered = openHist(path);
  t.after(() => recovered.close());
  const memory = createOrchestrator({ cube: cubeRuntimes({ history: recovered }), history: recovered, memory: config }).memory!;
  assert.equal(await memory.importHistory(key), 1);
  const { rows, prompt } = await memory.recall(actor);
  assert.equal(rows.length, 1);
  assert.match(prompt, /After the gap/);
  assert.doesNotMatch(prompt, /Crosses a gap/);
});

test('a streamed reply stays out of memory until the root turn completes', { timeout: 5000 }, async t => {
  const gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  const { session, key, memory } = await setup(t, gate.promise);
  const streamed = Promise.withResolvers<void>();
  const stop = session.events(event => { if (event.kind === 'text_delta') streamed.resolve(); });
  t.after(stop);
  const result = promptToEnd(session, 'Still running', user);
  await streamed.promise;
  assert.equal(await memory.importHistory(key), 0);
  assert.deepEqual((await memory.recall(actor)).rows, []);
  gate.resolve();
  assert.equal((await result).kind, 'completed');
  assert.equal(await memory.importHistory(key), 1);
  assert.match((await memory.recall(actor)).prompt, /Still running/);
});
