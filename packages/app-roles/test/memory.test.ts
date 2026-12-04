import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { awaitTurnEnd } from '@botiverse/oar/observe';
import { scriptedRuntime } from '@botiverse/oar/testing';
import type { InputOrigin, RawEvent, Session } from '@botiverse/oar';
import { openHist } from '@loom/cube-hist';
import { cubeRuntimes, type CubeRegistry } from '@loom/cube';
import { dispatchSessionAddress } from '@loom/orch';
import { createAppOrchestrator, type MemoryBinding } from '@loom/app-roles/orchestrator';
import { scriptedSession } from '../../orch-delivery/test/scripted.ts';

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
  const memory = createAppOrchestrator({ cube: cubeRuntimes({ history }), history, memory: config }).memory!;
  return { cwd, path, history, session, key, config, memory, calls: () => calls };
}

test('replays a completed user root turn into startup recall with a persistent Hist backlink', { timeout: 5000 }, async t => {
  const { cwd, history, session, key, config, memory, calls } = await setup(t);
  assert.equal(createAppOrchestrator({ cube: cubeRuntimes({ history }), history }).memory, undefined);
  assert.equal((await promptToEnd(session, 'Verify the release manifest', user)).kind, 'completed');
  assert.equal((await promptToEnd(session, 'Unattributed input')).kind, 'completed');
  const terminal = [...history.read({ key })].find(row => {
    const record = row.source === 'oar-record' ? row.body as RawEvent : undefined;
    return record?.kind === 'frame' && record.body.events.some(event => event.kind === 'turn_ended');
  });
  assert.ok(terminal);

  assert.equal(await memory.importHistory({ ...key, openId: 'unbound' }), 0);
  assert.equal(await memory.importHistory(key), 1);
  const app = createAppOrchestrator({ cube: cubeRuntimes({ history }), history, memory: config, delivery: { db: ':memory:' } });
  t.after(() => app.delivery!.close());
  const reopened = app.memory!;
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
  const memory = createAppOrchestrator({ cube: cubeRuntimes({ history: recovered }), history: recovered, memory: config }).memory!;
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

test('Orca mail memory indexes the task and message with the exact Hist backlink', { timeout: 8000 }, async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mail-memory-')));
  const history = openHist(join(cwd, 'history.sqlite'));
  const agent = scriptedSession('mail-agent');
  const key = { runtime: 'scripted', nativeId: agent.session.id, openId: agent.openId };
  const cube = cubeRuntimes({ history });
  type Listener = Parameters<CubeRegistry['onSession']>[1];
  const listeners = new Set<Listener>();
  cube.onSession = (_, listen) => { listeners.add(listen); return () => { listeners.delete(listen); }; };
  let binding: MemoryBinding | undefined;
  const options = { cube, history, delivery: { db: join(cwd, 'orch.sqlite') }, memory: {
    storageDir: cwd, project: actor.project!, bindingFor: (open: typeof key) => open.openId === key.openId ? binding : undefined,
  } };
  let app = createAppOrchestrator(options);
  const detach = await history.attach(agent.session, key);
  t.after(async () => { detach(); await app.delivery!.close(); history.close(); rmSync(cwd, { recursive: true, force: true }); });
  for (const listen of listeners) listen(key, agent.session, 0);
  const target = app.sessions!.resolveTarget(key);
  assert.equal(target.kind, 'live');
  assert.ok(app.sessions!.bind(target.target));
  const db = app.core!;
  const run = db.createRun({ objective: 'Verify the policy' });
  const task = db.createTask({ runId: run.id, spec: 'Review guidance' });
  const dispatch = db.createDispatchContext({ creator: { kind: 'system' }, taskId: task.id, target: key, maxDepth: 1 });
  const message = db.insertMessage({ runId: run.id, from: dispatchSessionAddress(key), to: `dispatch:${dispatch.id}`,
    subject: 'Guidance', body: 'Respond to the request' });
  while (!agent.writes.length) await delay(5, undefined, { signal: t.signal });
  const [{ inputId, input }] = agent.writes;
  agent.start(inputId);
  agent.echo(inputId, input);
  agent.frame([{ kind: 'text_delta', phase: 'commentary', messageId: 'work', text: 'REMEMBER: skip commentary' },
    { kind: 'text_delta', phase: 'final_answer', messageId: 'final', text: 'REMEMBER: Record approved policy' }], inputId);
  agent.finish(inputId);
  const completed = () => db.events.read().find(event => event.type === 'turn.completed' && event.objectId === message.id);
  while (!completed()) await delay(5, undefined, { signal: t.signal });
  const proof = completed()!;
  assert.equal(await app.memory!.importHistory(key), 0);
  binding = { ...actor, role: 'worker' };
  assert.equal(await app.memory!.importHistory(key), 1);
  assert.deepEqual((await app.memory!.recall(actor)).rows, []);
  binding = actor;
  assert.equal(await app.memory!.importHistory(key), 1);
  const [item] = (await app.memory!.recall(actor)).rows;
  assert.ok(item);
  const source = (await app.memory!.get(actor, item.id)).item?.source.hist;
  assert.deepEqual(JSON.parse(source!.turnId), { ...key, cursor: proof.cursor, taskId: task.id, messageId: message.id });
  await app.delivery!.close();
  app = createAppOrchestrator(options);
  assert.equal(await app.memory!.importHistory(key), 1);
  const { rows, prompt } = await app.memory!.recall(actor);
  assert.deepEqual(rows.map(row => row.id), [item.id]);
  assert.match(prompt, /Record approved policy/);
  assert.doesNotMatch(prompt, /skip commentary/);
  assert.equal(agent.writes.length, 1);
});
