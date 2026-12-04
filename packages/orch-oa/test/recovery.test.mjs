import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCubeDelivery } from '@loom/orch-delivery';
import { createCubeReminders } from '../index.mjs';

const state = { ready: Promise.resolve(), snapshot: () => [], get: () => undefined, subscribe: () => () => {} };
const history = { sessions: () => [], *read() {}, async *subscribe() {} };
const sender = { runtime: 'fixture', nativeId: 'OA' };
const owner = { runtime: 'fixture', nativeId: 'owner' };
const childDirectory = process.argv[2];

if (childDirectory) {
  const delivery = createCubeDelivery({ directory: childDirectory, history });
  const reminders = createCubeReminders({ directory: childDirectory, state, history, sender, repeatMs: [],
    delivery: { ...delivery, send(message) {
      delivery.send(message);
      process.kill(process.pid, 'SIGKILL');
    } },
  });
  reminders.add({ owner, subject: '一次即可', delayMs: 0 });
} else test('invariant [persistence] 两个 SQLite 账本间 SIGKILL，重启后同一通知只入队一次', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cube-reminders-crash-'));
  const child = spawnSync(process.execPath, [import.meta.filename, directory], { encoding: 'utf8', timeout: 5_000 });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const delivery = createCubeDelivery({ directory, history });
  const [queued] = delivery.query();
  assert.match(queued.id, /^agent-reminders:/);
  const reminders = createCubeReminders({ directory, state, history, sender, delivery, repeatMs: [] });
  try {
    const [todo] = reminders.list().items;
    assert.equal(reminders.show(todo.id).reminders, 0);
    await Promise.resolve(); // Restore the unacknowledged OA batch.
    assert.deepEqual(reminders.show(todo.id).notificationIds, [queued.id]);
    assert.equal(reminders.show(todo.id).reminders, 1);
    assert.deepEqual(delivery.query().map(record => record.id), [queued.id]);
  } finally {
    reminders.close();
    await delivery.close();
  }
});
