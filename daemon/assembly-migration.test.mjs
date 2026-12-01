import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { publish, readInbox } from '../inbox/store.mjs';
import { auditorWakeSource } from './routing.mjs';
import { inbox } from '../inbox/engine.mjs';
import { projectReminders, readReminderView } from './reminder-service.mjs';

function projectFor(t) {
  const project = mkdtempSync(join(tmpdir(), 'loom-migration-'));
  t.after(() => rmSync(project, { force: true, recursive: true }));
  return project;
}

test('历史在途投递有据则记原回执，未知尝试隔离，解除后保留队尾 ID', async t => {
  const project = projectFor(t);
  const at = Date.now();
  const ids = Array.from({ length: 4 }, randomUUID);
  const queued = [ids[0], ids[3]];
  for (const [index, id] of ids.entries()) {
    publish(project, { id, createdAt: at - 800 + index, text: '历史正文 ' + index, mode: 'queue',
      requestedMode: 'queue', phase: queued.includes(id) ? 'queued' : 'sending',
      ...(!queued.includes(id) && { attemptAt: at - 500 + index }),
      target: { addr: index === 0 ? 'auditor' : 'leader', backend: 'tui', createdAt: 1 } });
  }
  const admitted = new Map();
  const delivery = {
    active: true,
    setDispatchGate() {},
    query: ({ id }) => admitted.has(id) ? [admitted.get(id)] : [],
    send(message) {
      const record = { id: message.id, status: 'queued', attempts: [] };
      admitted.set(message.id, record);
      return record;
    },
  };
  const transport = {
    inspect: async () => ({ state: 'idle', agent: { state: 'idle', since: at - 600 } }),
    nativeDelivery: message => message.id === ids[1] ? { at, sessionId: 'prior', turnId: 'confirmed', inputId: message.id } : undefined,
    send: () => assert.fail('legacy send used'),
  };
  const mail = inbox(project, transport, undefined, { delivery });
  await mail.step();
  const saved = id => readInbox(project).messages.find(message => message.id === id);
  assert.equal(saved(ids[1]).received.turnId, 'confirmed');
  assert.equal(saved(ids[2]).phase, 'upgrade-held');
  assert.equal(saved(ids[2]).upgradeHold.reason, 'legacy-write-uncertain');
  assert.deepEqual([...admitted.keys()], [ids[0]]);
  const action = { action: 'cancel', id: ids[2], reason: '核对旧记录后撤销' };
  assert.deepEqual(mail.disposeDelivery(action, at + 1, 'super'), mail.disposeDelivery(action, at + 2, 'super'));
  assert.equal(saved(ids[3]).upgradeHold.blockedBy, ids[2]);
  mail.disposeDelivery({ action: 'release', id: ids[3] }, at + 3, 'super');
  await mail.step();
  assert.deepEqual([...admitted.keys()], [ids[0], ids[3]]);
  assert.equal(saved(ids[3]).text, '历史正文 3');
});

test('旧逾期待办保留原 ID 和期限，独立提醒只含安全摘要，重启可结案', async t => {
  const project = projectFor(t);
  const id = randomUUID();
  const createdAt = Date.now() - 60_000;
  const old = { project, id, owner: 'leader', stage: 'pending', kind: 'manual',
    subject: '历史投递原指令', text: '不得复制到催办消息', createdAt, dueMs: 30_000 };
  const directory = join(project, '.project', 'loomd');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'todos.json'), JSON.stringify([old, { ...old, id: randomUUID(), resolvedAt: createdAt }]));
  const records = new Map();
  const delivery = {
    state: { subscribe: () => () => {} },
    query: ({ id }) => records.has(id) ? [records.get(id)] : [],
    sendRaw(record) { records.set(record.id, record); },
  };
  const options = { resolveOwner: () => 'oar:leader', ownerName: owner => owner,
    config: { repeatMs: [] }, report: message => assert.fail(message) };
  let service = projectReminders(project, delivery, options);
  t.after(() => service.close());
  service.activate();
  assert.equal(readReminderView(project).overdue, 1);
  assert.equal(service.list().length, 1);
  assert.equal(service.show(id).dueAt, createdAt + old.dueMs);
  await nextTurn();
  assert.equal(records.size, 1);
  const [notice] = records.values();
  assert.equal(notice.sender, 'loom');
  assert.equal(notice.target, 'oar:leader');
  assert.match(notice.text, /历史待办/);
  assert.doesNotMatch(notice.text, /历史投递原指令|不得复制到催办消息/);
  service.close();
  service = projectReminders(project, delivery, options);
  service.activate();
  assert.equal(service.show(id).count, 1);
  assert.equal(service.done(id, '确认处理').resolvedAt > createdAt, true);
  await nextTurn();
  assert.equal(readReminderView(project).count, 0);
  assert.equal(records.size, 1);
});

test('Auditor admits the relay copy of a worker result', () => {
  assert.equal(auditorWakeSource({ waveBatch: 'wave-result', resultWorkers: ['worker'] }), 'worker-result');
  assert.equal(auditorWakeSource({ waveBatch: 'unattributed' }), undefined);
});
