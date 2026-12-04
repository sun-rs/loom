import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openHist } from '@loom/cube-hist';
import { AppServerHost, cubeRuntimes } from '@loom/cube';
import { createOrchestrator, dispatchSessionAddress } from '@loom/orch';

const host = (cwd: string) => new AppServerHost({ cwd, scope: 'lost-ack', codexHome: join(cwd, 'codex'), stateDir: cwd,
  command: fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url)),
  env: { MOCK_AUTO_COMPLETE: 'yes' } });
test('opt-in delivery binds and unbinds the registry Session with shared Hist', { timeout: 15_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/cube-mail-host-'));
  const codex = host(cwd);
  const history = openHist(join(cwd, 'hist.sqlite'));
  const cube = cubeRuntimes({ codex, history });
  const dbPath = join(cwd, 'orch.sqlite');
  const withoutHistory = { cube: cubeRuntimes({ history: false }), history: false } as const;
  assert.equal(createOrchestrator(withoutHistory).delivery, undefined);
  assert.throws(() => createOrchestrator({ ...withoutHistory, delivery: { db: dbPath } }), /requires history/);
  const { core: db, delivery, oa } = createOrchestrator({ cube, history, delivery: { db: dbPath }, oa: {
    directory: cwd, sender: { runtime: 'fixture', nativeId: 'oa' }, repeatMs: [],
  } });
  assert.ok(db && delivery && oa);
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
  const run = db.createRun({ objective: 'Cube delivery', coordinatorHandle: dispatchSessionAddress(to) });
  const mail = { id: 'first', runId: run.id, from: 'sender', to: `run:${run.id}`, subject: 'request', body: 'One native write' };
  db.insertMessage(mail);
  const session = await runtime.session(installed, { cwd, resume: threadId });
  const completed = () => db.events.read().find(e => e.objectId === 'first' && e.type === 'turn.completed');
  try {
    while (!completed()) await delay(10, undefined, { signal: t.signal });
  } finally { await session.dispose(); }
  const event = completed()!;
  const threads = JSON.parse(readFileSync(join(cwd, 'codex/mock-rollouts.json'), 'utf8'));
  const thread = threads.find((row: { id: string }) => row.id === threadId);
  assert.equal(thread.history.length, 1);
  assert.equal(thread.history[0].items[0].clientId, event.attemptId);
  assert.ok([...history.read({ key: to })].some(row => row.key.openId === event.openId));
  const todo = oa.add({ owner: to, subject: '从 OA 通知', delayMs: 0 });
  while (!oa.show(todo.id)?.notificationIds?.length) await delay(10, undefined, { signal: t.signal });
  const noticeId = oa.show(todo.id)!.notificationIds![0];
  const personalMailbox = `run:oa:${dispatchSessionAddress(to)}`;
  assert.equal(db.getMessageById(noticeId)?.to_handle, personalMailbox);
  assert.equal(db.getStructuredMailSend(personalMailbox, noticeId), undefined);
  db.insertMessage({ ...mail, id: 'offline' });
  await delay(30, undefined, { signal: t.signal });
  assert.equal(db.getStructuredMailSend(mail.to, 'offline'), undefined);
  await delivery.close();
  const reopened = await runtime.session(installed, { cwd, resume: threadId });
  await reopened.dispose();
});

test('host restart stays quiet and a killed bridge sends one incident', { timeout: 15_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/orch-incidents-'));
  const codex = host(cwd);
  const histPath = join(cwd, 'hist.sqlite');
  const address = (nativeId: string) => ({ runtime: 'codex-hosted', nativeId });
  t.after(async () => {
    await codex.recycle();
    rmSync(cwd, { recursive: true, force: true });
  });
  const owner = address((await codex.createThread({ name: 'Coordinator' })).threadId);
  const worker = address((await codex.createThread({ name: 'Worker' })).threadId);
  function open() {
    const history = openHist(histPath);
    const cube = cubeRuntimes({ codex, history });
    const orch = createOrchestrator({ cube, history, delivery: { db: join(cwd, 'orch.sqlite') }, oa: {
      directory: cwd, sender: owner, incidents: { ownerFor: () => owner, escalation: () => [] },
    } });
    const runtime = cube.require(worker.runtime);
    return { ...orch, history, reopen: async (nativeId: string) => runtime.session(await runtime.installation!(), { cwd, resume: nativeId }) };
  }

  const first = open();
  const firstOwner = await first.reopen(owner.nativeId);
  const firstWorker = await first.reopen(worker.nativeId);
  await first.delivery!.close();
  await Promise.all([firstOwner.dispose(), firstWorker.dispose()]);
  first.history.close();

  const second = open();
  const secondOwner = await second.reopen(owner.nativeId);
  const bridgePids = () => execFileSync('pgrep', ['-P', String(process.pid), '-f', '/codex-hosted/src/bridge.ts'], { encoding: 'utf8' })
    .trim().split(/\s+/).map(Number);
  const before = new Set(bridgePids());
  const secondWorker = await second.reopen(worker.nativeId);
  const coordinatorWrites = () => JSON.parse(readFileSync(join(cwd, 'codex/mock-rollouts.json'), 'utf8'))
    .find((row: { id: string }) => row.id === owner.nativeId).history ?? [];
  try {
    assert.deepEqual(second.oa!.incidents!.list(), []);
    assert.equal(second.core!.getRun(`oa:${dispatchSessionAddress(owner)}`), undefined);
    assert.equal(coordinatorWrites().length, 0);

    const killed = bridgePids().filter(pid => !before.has(pid));
    assert.equal(killed.length, 1);
    process.kill(killed[0], 'SIGKILL');
    const db = second.core!;
    const completions = () => db.events.read().filter(event => event.type === 'turn.completed');
    while (!completions().length) await delay(10, undefined, { signal: t.signal });
    const incidents = second.oa!.incidents!.list();
    assert.deepEqual(incidents.map(row => [row.kind, row.subject]), [['exited', dispatchSessionAddress(worker)]]);
    assert.deepEqual(completions().map(event => event.objectId), [incidents[0].notices[0].id]);
    assert.equal(coordinatorWrites().length, 1);
  } finally {
    await second.delivery!.close();
    await Promise.all([secondOwner.dispose(), secondWorker.dispose()]);
    second.history.close();
  }
});
