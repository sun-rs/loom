import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { Session } from '@botiverse/oar';
import { scriptedRuntime } from '@botiverse/oar/testing';
import { openHist } from '@loom/cube-hist';
import { replaceDefaultRuntime } from '../../cube/test/scripted-runtime.ts';
import { scriptedSession } from '../../orch-delivery/test/scripted.ts';
import { AppServerHost, cubeRuntimes } from '@loom/cube';
import { createOrchestrator } from '../src/index.ts';

const host = (cwd: string) => new AppServerHost({ cwd, scope: 'lost-ack', codexHome: join(cwd, 'codex'), stateDir: cwd,
  command: fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url)),
  env: { MOCK_AUTO_COMPLETE: 'yes' } });
test('opt-in delivery binds and unbinds the registry Session with shared Hist', { timeout: 15_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/cube-mail-host-'));
  const codex = host(cwd);
  const history = openHist(join(cwd, 'hist.sqlite'));
  const cube = cubeRuntimes({ codex, history });
  const withoutHistory = { cube: cubeRuntimes({ history: false }), history: false } as const;
  assert.equal(createOrchestrator(withoutHistory).delivery, undefined);
  assert.throws(() => createOrchestrator({ ...withoutHistory, delivery: { directory: cwd } }), /requires history/);
  const { delivery } = createOrchestrator({ cube, history, delivery: { directory: cwd } });
  assert.ok(delivery);
  t.after(async () => {
    await delivery.close();
    history.close();
    await codex.recycle();
    rmSync(cwd, { recursive: true, force: true });
  });
  const runtime = cube.require('codex-hosted');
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
  await delivery.close();
  const reopened = await runtime.session(installed, { cwd, resume: threadId });
  await reopened.dispose();
});

test('opt-in incident mode takes recorded process exits through the Orchestrator and Delivery', { timeout: 5_000 }, async t => {
  const cwd = mkdtempSync('/tmp/cube-incident-host-');
  const history = openHist(join(cwd, 'hist.sqlite'));
  const sender = { runtime: 'fixture', nativeId: 'OA' };
  const subject = { runtime: 'fixture', nativeId: 'worker', openId: 'open' };
  const agent = scriptedSession(subject.nativeId);
  const detach = await history.attach(agent.session, subject);
  const { delivery, oa } = createOrchestrator({ cube: cubeRuntimes({ history }), history, delivery: { directory: cwd }, oa: {
    directory: cwd, sender, incidents: { route: () => [], healthAfter: 1 },
  } });
  t.after(async () => { detach(); await delivery?.close(); history.close(); rmSync(cwd, { recursive: true, force: true }); });
  assert.ok(delivery && oa?.incidents);
  assert.deepEqual(oa.incidents.list(), []);
  agent.kernel.processExited(1);
  let notice, incident;
  while (!notice) {
    [incident] = oa.incidents.list();
    if (incident) [notice] = delivery.query({ id: incident.notices[0].id });
    if (!notice) await delay(10, undefined, { signal: t.signal });
  }
  assert.equal(incident?.kind, 'exited');
  assert.deepEqual(notice.to, { runtime: subject.runtime, nativeId: subject.nativeId });
  assert.equal(oa.incidents.ack(incident!.id, notice.to), true);
});

test('opt-in OA follows State and delivery through the Orchestrator', { timeout: 5_000 }, async t => {
  const cwd = mkdtempSync('/tmp/cube-oa-host-');
  const history = openHist(join(cwd, 'hist.sqlite'));
  const agentSession = scriptedSession('recipient');
  const scripted = {
    ...scriptedRuntime({ id: 'oa-fixture', turn() {} }),
    session: async () => agentSession.session,
  };
  const from = { runtime: 'fixture', nativeId: 'sender' };
  const sender = { runtime: 'fixture', nativeId: 'OA' };
  assert.equal(createOrchestrator({ cube: cubeRuntimes({ history: false }), history: false }).oa, undefined);
  assert.throws(() => createOrchestrator({ cube: cubeRuntimes({ history }), history, oa: { directory: cwd, sender } }), /requires delivery/);
  const registry = (() => {
    const restore = replaceDefaultRuntime(scripted);
    try {
      return createOrchestrator({ cube: cubeRuntimes({ history }), history, delivery: { directory: cwd },
        oa: { directory: cwd, sender, ownerFor: () => from, workingMs: 1, resultMs: 1, repeatMs: [] } });
    } finally { restore(); }
  })();
  const { delivery, oa } = registry;
  let session: Session | undefined;
  t.after(async () => {
    await session?.dispose();
    await delivery?.close();
    history.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  assert.ok(delivery && oa);
  assert.equal(oa.incidents, undefined);
  const runtime = registry.cube.require(scripted.id);
  const installed = await runtime.installation?.();
  assert.ok(installed?.kind === 'available');
  session = await runtime.session(installed, { cwd });
  delivery.send({ id: 'request', from, to: { runtime: runtime.id, nativeId: session.id }, text: 'work', expectsReply: true });
  while (!agentSession.writes.length) await delay(10, undefined, { signal: t.signal });
  const [{ inputId, input }] = agentSession.writes;
  agentSession.start(inputId);
  agentSession.echo(inputId, input);
  const active = (type: string) => oa.list().items.find(todo => todo.type === type);
  let working;
  while (!(working = active('monitor-working'))) await delay(10, undefined, { signal: t.signal });
  assert.equal(oa.show(working.id)?.deliveryId, 'request');
  agentSession.finish(inputId);
  let waiting;
  while (!(waiting = active('reply-waiting')) || oa.show(working.id)?.status !== 'done') {
    await delay(10, undefined, { signal: t.signal });
  }
  assert.equal(oa.show(working.id)?.status, 'done');
  assert.equal(oa.show(waiting.id)?.deliveryId, 'request');
  const [notice] = oa.show(waiting.id)?.notificationIds ?? [];
  assert.deepEqual(delivery.query({ id: notice })[0]?.to, from);
});

test('reopening an unanswered approval keeps its original reminder and deadline', { timeout: 5_000 }, async t => {
  const cwd = mkdtempSync('/tmp/cube-oa-reopen-');
  const history = openHist(join(cwd, 'hist.sqlite'));
  const original = scriptedSession('recipient');
  const empty = scriptedSession('recipient');
  let agent = original;
  const scripted = { ...scriptedRuntime({ id: 'oa-reopen', turn() {} }), session: async () => agent.session };
  const sender = { runtime: 'fixture', nativeId: 'OA' };
  const registry = (() => {
    const restore = replaceDefaultRuntime(scripted);
    try {
      return createOrchestrator({ cube: cubeRuntimes({ history }), history, delivery: { directory: cwd }, oa: {
        directory: cwd, sender, ownerFor: () => sender, blockedMs: { approval: 1 }, repeatMs: [],
      } });
    } finally { restore(); }
  })();
  const { delivery, oa } = registry;
  let session: Session | undefined;
  t.after(async () => {
    await session?.dispose();
    await delivery?.close();
    history.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  assert.ok(delivery && oa);
  const runtime = registry.cube.require(scripted.id);
  const installed = await runtime.installation?.();
  assert.ok(installed?.kind === 'available');
  session = await runtime.session(installed, { cwd });
  const wait = () => delay(10, undefined, { signal: t.signal });
  const request = original.kernel.request('toApp', { kind: 'native', type: 'item/commandExecution/requestApproval', native: {} });
  let todo;
  while (!(todo = oa.list().items.find(item => item.type === 'blocked')) || !oa.show(todo.id)?.reminders) await wait();
  const first = oa.show(todo.id)!;
  assert.equal(first.requestId, request.id);
  assert.equal(first.reminders, 1);
  await session.dispose();
  agent = empty;
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  empty.frame([{ kind: 'text_delta', text: 'unrelated' }]);
  while (oa.show(todo.id)?.pausedReason !== '等待当前请求证据') await wait();
  assert.equal(oa.history().count, 0);
  await session.dispose();
  agent = original;
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  while (oa.show(todo.id)?.pausedReason) await wait();
  assert.deepEqual(oa.list().items.map(item => item.id), [todo.id]);
  assert.deepEqual(oa.show(todo.id), first);
  assert.deepEqual(delivery.query().map(item => item.id), first.notificationIds);
  original.kernel.respond(request.id, { kind: 'answered', native: {} });
  while (oa.show(todo.id)?.status !== 'done') await wait();
  assert.deepEqual(oa.history().items.map(item => item.id), [todo.id]);
  assert.deepEqual(delivery.query().map(item => item.id), first.notificationIds);

  await session.dispose();
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  const next = original.kernel.request('toApp', request.body, { id: request.id });
  let nextTodo;
  while (!(nextTodo = oa.list().items.find(item => item.type === 'blocked')) || !oa.show(nextTodo.id)?.reminders) await wait();
  assert.notEqual(nextTodo.id, first.id);
  const second = oa.show(nextTodo.id)!;
  assert.equal(second.stageStartedAt, next.receivedAt);
  assert.equal(oa.history().count, 1);
  assert.equal(delivery.query().length, 2);

  await session.dispose();
  assert.ok(oa.show(second.id)?.pausedReason);
  session = await runtime.session(installed, { cwd, resume: original.session.id });
  while (oa.show(second.id)?.pausedReason) await wait();
  assert.deepEqual(oa.list().items.map(item => item.id), [second.id]);
  assert.deepEqual(oa.show(second.id), second);
  assert.deepEqual(delivery.query().map(item => item.id), [...first.notificationIds!, ...second.notificationIds!]);
  assert.deepEqual(oa.history().items.map(item => item.id), [first.id]);

  original.kernel.respond(next.id, { kind: 'answered', native: {} });
  while (oa.show(second.id)?.status !== 'done') await wait();
  assert.deepEqual(new Set(oa.history().items.map(item => item.id)), new Set([first.id, second.id]));
  assert.equal(oa.history().count, 2);
  assert.equal(delivery.query().length, 2);
});
