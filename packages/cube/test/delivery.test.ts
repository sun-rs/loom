import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { defaultRuntimes } from '@botiverse/oar';
import { awaitIdle } from '@botiverse/oar/observe';
import { scriptedRuntime } from '@botiverse/oar/testing';
import { openHist } from '@loom/cube-hist';
import { scriptedSession } from '../../cube-delivery/test/scripted.ts';
import { AppServerHost, cubeRuntimes } from '../src/index.ts';

const host = (cwd: string) => new AppServerHost({ cwd, project: 'lost-ack', codexHome: join(cwd, 'codex'), stateDir: cwd,
  command: fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url)),
  env: { MOCK_AUTO_COMPLETE: 'yes' } });
const [phase, agent, cwd, resume, inputId, nextId] = process.argv.slice(2);
if (phase) {
  const codex = agent === 'codex-hosted' ? host(cwd) : undefined;
  if (!codex) defaultRuntimes.list = () => [scriptedRuntime({ id: agent,
    turn: ({ input }) => { appendFileSync(join(cwd, 'native.log'), input + '\n'); } })];
  const runtime = cubeRuntimes({ codex }).require(agent);
  const installed = await runtime.installation?.();
  assert.equal(installed?.kind, 'available');
  const session = await runtime.session(installed, { cwd, resume });
  const sent = await session.deliver('original', { inputId, when: 'when_idle' });
  assert.equal(sent.landed, 'prompted');
  await awaitIdle(session);
  if (phase === 'first') process.exit(0); // The business confirmation is never saved.
  assert.deepEqual(await session.prompt('original', { inputId }), sent.result);
  const [next, repeated] = await Promise.all([
    session.deliver('next', { inputId: nextId, when: 'when_idle' }),
    session.prompt('next', { inputId: nextId }),
  ]);
  assert.equal(next.landed, 'prompted');
  assert.deepEqual(next.result, repeated);
  await awaitIdle(session);
  await session.dispose();
} else for (const runtime of ['opencode', 'kimi', 'codex-hosted']) test(`${runtime} recovery executes each input only once`, { timeout: 20000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/cube-delivery-'));
  const codex = runtime === 'codex-hosted' ? host(cwd) : undefined;
  t.after(async () => { await codex?.recycle(); rmSync(cwd, { recursive: true, force: true }); });
  const resume = codex ? (await codex.createThread({ name: 'Lost business confirmation' })).threadId : randomUUID();
  const [inputId, nextId] = [randomUUID(), randomUUID()];
  const env = { ...process.env, HOME: cwd, XDG_STATE_HOME: runtime === 'kimi' ? undefined : join(cwd, 'state'),
    CUBE_HIST_PATH: codex ? join(cwd, 'override', 'history.sqlite') : undefined };
  for (const phase of ['first', 'retry']) {
    await promisify(execFile)(process.execPath, [import.meta.filename, phase, runtime, cwd, resume, inputId, nextId], { timeout: 9000, env });
  }
  if (codex) {
    const threads = JSON.parse(readFileSync(join(cwd, 'codex/mock-rollouts.json'), 'utf8'));
    const turns: { status: string; items: { clientId: string }[] }[] = threads.find((thread: { id: string }) => thread.id === resume).history;
    assert.deepEqual(turns.filter(turn => turn.status === 'completed').map(turn => turn.items[0].clientId), [inputId, nextId]);
  } else {
    assert.equal(readFileSync(join(cwd, 'native.log'), 'utf8'), 'original\nnext\n');
  }
  const state = runtime === 'kimi' ? join(cwd, '.local', 'state') : join(cwd, 'state');
  assert.equal(readFileSync(env.CUBE_HIST_PATH ?? join(state, 'cube', 'hist.sqlite')).subarray(0, 15).toString(), 'SQLite format 3');
});

if (!phase) test('opt-in delivery binds and unbinds the registry Session with shared Hist', { timeout: 15_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/cube-mail-host-'));
  const codex = host(cwd);
  const history = openHist(join(cwd, 'hist.sqlite'));
  assert.equal(cubeRuntimes({ history: false }).delivery, undefined);
  assert.throws(() => cubeRuntimes({ history: false, delivery: { directory: cwd } }), /requires history/);
  const registry = cubeRuntimes({ codex, history, delivery: { directory: cwd } });
  const delivery = registry.delivery!;
  t.after(async () => {
    await delivery.close();
    history.close();
    await codex.recycle();
    rmSync(cwd, { recursive: true, force: true });
  });
  const runtime = registry.require('codex-hosted');
  const installed = await runtime.installation?.();
  assert.equal(installed?.kind, 'available');
  const { threadId } = await codex.createThread({ name: 'Cube delivery' });
  const to = { runtime: runtime.id, nativeId: threadId };
  const from = { runtime: 'scripted', nativeId: 'A' };
  delivery.send({ id: 'first', from, to, text: 'One native write' });
  assert.equal(delivery.query({ id: 'first' })[0].status, 'queued');
  const session = await runtime.session(installed, { cwd, resume: threadId });
  try {
    while (!delivery.query({ id: 'first', status: 'completed' }).length) await delay(10, undefined, { signal: t.signal });
  } finally { await session.dispose(); }
  const attempt = delivery.query({ id: 'first' })[0].attempts[0];
  const threads = JSON.parse(readFileSync(join(cwd, 'codex/mock-rollouts.json'), 'utf8'));
  const thread = threads.find((row: { id: string }) => row.id === threadId);
  assert.equal(thread.history.length, 1);
  assert.equal(thread.history[0].items[0].clientId, attempt.inputId);
  assert.ok([...history.read({ key: to })].some(row => row.key.openId === attempt.baseline.openId));
  delivery.send({ id: 'offline', from, to, text: 'Queued after dispose' });
  await delay(30, undefined, { signal: t.signal });
  assert.deepEqual(delivery.query({ id: 'offline' })[0].attempts, []);
});

if (!phase) test('opt-in incident mode takes recorded process exits through the Cube registry and Delivery', { timeout: 5_000 }, async t => {
  const cwd = mkdtempSync('/tmp/cube-incident-host-');
  const history = openHist(join(cwd, 'hist.sqlite'));
  const sender = { runtime: 'fixture', nativeId: 'OA' };
  const subject = { runtime: 'fixture', nativeId: 'worker', openId: 'open' };
  const agent = scriptedSession(subject.nativeId);
  const detach = await history.attach(agent.session, subject);
  const { delivery, reminders } = cubeRuntimes({ history, delivery: { directory: cwd }, reminders: {
    directory: cwd, sender, incidents: { route: () => [], healthAfter: 1 },
  } });
  t.after(async () => { detach(); await delivery?.close(); history.close(); rmSync(cwd, { recursive: true, force: true }); });
  assert.ok(delivery && reminders?.incidents);
  assert.deepEqual(reminders.incidents.list(), []);
  agent.kernel.processExited(1);
  let notice, incident;
  while (!notice) {
    [incident] = reminders.incidents.list();
    if (incident) [notice] = delivery.query({ id: incident.notices[0].id });
    if (!notice) await delay(10, undefined, { signal: t.signal });
  }
  assert.equal(incident?.kind, 'exited');
  assert.deepEqual(notice.to, { runtime: subject.runtime, nativeId: subject.nativeId });
  assert.equal(reminders.incidents.ack(incident!.id, notice.to), true);
});

if (!phase) test('opt-in reminders follows State and delivery through the Cube registry', { timeout: 5_000 }, async t => {
  const cwd = mkdtempSync('/tmp/cube-oa-host-');
  const history = openHist(join(cwd, 'hist.sqlite'));
  const agentSession = scriptedSession('recipient');
  const scripted = {
    ...scriptedRuntime({ id: 'oa-fixture', turn() {} }),
    session: async () => agentSession.session,
  };
  const previousList = defaultRuntimes.list;
  const from = { runtime: 'fixture', nativeId: 'sender' };
  const sender = { runtime: 'fixture', nativeId: 'OA' };
  assert.equal(cubeRuntimes({ history: false }).reminders, undefined);
  assert.throws(() => cubeRuntimes({ history, reminders: { directory: cwd, sender } }), /require delivery/);
  defaultRuntimes.list = () => [scripted];
  const registry = (() => {
    try {
      return cubeRuntimes({ history, delivery: { directory: cwd },
        reminders: { directory: cwd, sender, ownerFor: () => from, workingMs: 1, resultMs: 1, repeatMs: [] } });
    } finally { defaultRuntimes.list = previousList; }
  })();
  const { delivery, reminders } = registry;
  assert.ok(delivery && reminders);
  assert.equal(reminders.incidents, undefined);
  const runtime = registry.require(scripted.id);
  const installed = await runtime.installation?.();
  assert.ok(installed?.kind === 'available');
  const session = await runtime.session(installed, { cwd });
  t.after(async () => {
    await session.dispose();
    await delivery.close();
    history.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  delivery.send({ id: 'request', from, to: { runtime: runtime.id, nativeId: session.id }, text: 'work', expectsReply: true });
  while (!agentSession.writes.length) await delay(10, undefined, { signal: t.signal });
  const [{ inputId, input }] = agentSession.writes;
  agentSession.start(inputId);
  agentSession.echo(inputId, input);
  const active = (type: string) => reminders.list().items.find(todo => todo.type === type);
  let working;
  while (!(working = active('monitor-working'))) await delay(10, undefined, { signal: t.signal });
  assert.equal(reminders.show(working.id)?.deliveryId, 'request');
  agentSession.finish(inputId);
  let waiting;
  while (!(waiting = active('reply-waiting')) || reminders.show(working.id)?.status !== 'done') {
    await delay(10, undefined, { signal: t.signal });
  }
  assert.equal(reminders.show(working.id)?.status, 'done');
  assert.equal(reminders.show(waiting.id)?.deliveryId, 'request');
  const [notice] = reminders.show(waiting.id)?.notificationIds ?? [];
  assert.deepEqual(delivery.query({ id: notice })[0]?.to, from);
});

if (!phase) test('reopening an unanswered approval keeps its original reminder and deadline', { timeout: 5_000 }, async t => {
  const cwd = mkdtempSync('/tmp/cube-oa-reopen-');
  const history = openHist(join(cwd, 'hist.sqlite'));
  const original = scriptedSession('recipient');
  const empty = scriptedSession('recipient');
  let agent = original;
  const scripted = { ...scriptedRuntime({ id: 'oa-reopen', turn() {} }), session: async () => agent.session };
  const previousList = defaultRuntimes.list;
  const sender = { runtime: 'fixture', nativeId: 'OA' };
  const registry = (() => {
    defaultRuntimes.list = () => [scripted];
    try {
      return cubeRuntimes({ history, delivery: { directory: cwd }, reminders: {
        directory: cwd, sender, ownerFor: () => sender, blockedMs: { approval: 1 }, repeatMs: [],
      } });
    } finally { defaultRuntimes.list = previousList; }
  })();
  const { delivery, reminders } = registry;
  assert.ok(delivery && reminders);
  const runtime = registry.require(scripted.id);
  const installed = await runtime.installation?.();
  assert.ok(installed?.kind === 'available');
  let session = await runtime.session(installed, { cwd });
  t.after(async () => {
    await session.dispose();
    await delivery.close();
    history.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const wait = () => delay(10, undefined, { signal: t.signal });
  const request = original.kernel.request('toApp', { kind: 'native', type: 'item/commandExecution/requestApproval', native: {} });
  let todo;
  while (!(todo = reminders.list().items.find(item => item.type === 'blocked')) || !reminders.show(todo.id)?.reminders) await wait();
  const first = reminders.show(todo.id)!;
  assert.equal(first.requestId, request.id);
  assert.equal(first.reminders, 1);
  await session.dispose();
  agent = empty;
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  empty.frame([{ kind: 'text_delta', text: 'unrelated' }]);
  while (reminders.show(todo.id)?.pausedReason !== '等待当前请求证据') await wait();
  assert.equal(reminders.history().count, 0);
  await session.dispose();
  agent = original;
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  while (reminders.show(todo.id)?.pausedReason) await wait();
  assert.deepEqual(reminders.list().items.map(item => item.id), [todo.id]);
  assert.deepEqual(reminders.show(todo.id), first);
  assert.deepEqual(delivery.query().map(item => item.id), first.notificationIds);
  original.kernel.respond(request.id, { kind: 'answered', native: {} });
  while (reminders.show(todo.id)?.status !== 'done') await wait();
  assert.deepEqual(reminders.history().items.map(item => item.id), [todo.id]);
  assert.deepEqual(delivery.query().map(item => item.id), first.notificationIds);

  await session.dispose();
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  const next = original.kernel.request('toApp', request.body, { id: request.id });
  let nextTodo;
  while (!(nextTodo = reminders.list().items.find(item => item.type === 'blocked')) || !reminders.show(nextTodo.id)?.reminders) await wait();
  assert.notEqual(nextTodo.id, first.id);
  const second = reminders.show(nextTodo.id)!;
  assert.equal(second.stageStartedAt, next.receivedAt);
  assert.equal(reminders.history().count, 1);
  assert.equal(delivery.query().length, 2);

  await session.dispose();
  assert.ok(reminders.show(second.id)?.pausedReason);
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  while (reminders.show(second.id)?.pausedReason) await wait();
  assert.deepEqual(reminders.list().items.map(item => item.id), [second.id]);
  assert.deepEqual(reminders.show(second.id), second);
  assert.deepEqual(delivery.query().map(item => item.id), [...first.notificationIds!, ...second.notificationIds!]);
  assert.deepEqual(reminders.history().items.map(item => item.id), [first.id]);

  original.kernel.respond(next.id, { kind: 'answered', native: {} });
  while (reminders.show(second.id)?.status !== 'done') await wait();
  assert.deepEqual(new Set(reminders.history().items.map(item => item.id)), new Set([first.id, second.id]));
  assert.equal(reminders.history().count, 2);
  assert.equal(delivery.query().length, 2);
});
