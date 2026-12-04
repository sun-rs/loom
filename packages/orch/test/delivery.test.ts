import assert from 'node:assert/strict';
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
