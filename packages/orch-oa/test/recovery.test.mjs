import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OrchestrationDb, dispatchSessionAddress } from '@loom/orch-core';
import { createCubeReminders } from '../index.mjs';

const state = { ready: Promise.resolve(), snapshot: () => [], get: () => undefined, subscribe: () => () => {} };
const history = { *read() {} };
const sender = { runtime: 'fixture', nativeId: 'OA' };
const owner = { runtime: 'fixture', nativeId: 'owner' };
const childDirectory = process.argv[2];

if (childDirectory) {
  const core = new OrchestrationDb(join(childDirectory, 'orca.sqlite'));
  core.createRun({ objective: '接收待办', coordinatorHandle: dispatchSessionAddress(owner) });
  const insert = core.insertMessage.bind(core);
  core.insertMessage = message => {
    insert(message);
    process.kill(process.pid, 'SIGKILL');
  };
  const reminders = createCubeReminders({ directory: childDirectory, state, history, sender, core, repeatMs: [] });
  reminders.add({ owner, subject: '一次即可', delayMs: 0 });
} else test('invariant [persistence] 两个 SQLite 账本间 SIGKILL，重启后同一 Orca 通知只入队一次', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cube-reminders-crash-'));
  const child = spawnSync(process.execPath, [import.meta.filename, directory], { encoding: 'utf8', timeout: 5_000 });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const core = new OrchestrationDb(join(directory, 'orca.sqlite'));
  const rows = () => core.db.prepare('SELECT id FROM messages').all().map(row => row.id);
  const [id] = rows();
  assert.match(id, /^agent-reminders:/);
  const reminders = createCubeReminders({ directory, state, history, sender, core, repeatMs: [] });
  try {
    const [todo] = reminders.list().items;
    assert.equal(reminders.show(todo.id).reminders, 0);
    await Promise.resolve();
    assert.deepEqual(reminders.show(todo.id).notificationIds, [id]);
    assert.equal(reminders.show(todo.id).reminders, 1);
    assert.deepEqual(rows(), [id]);
  } finally {
    reminders.close();
    core.close();
  }
});
