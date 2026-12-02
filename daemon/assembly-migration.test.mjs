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
import { wireText } from '../inbox/message.mjs';
import { tui } from '../inbox/tui.mjs';
import { projectDelivery } from './delivery-service.mjs';
import { oarDelivery } from './oar.mjs';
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
  assert.deepEqual(await mail.disposeDelivery(action, at + 1, 'super'), await mail.disposeDelivery(action, at + 2, 'super'));
  assert.equal(saved(ids[3]).upgradeHold.blockedBy, ids[2]);
  await mail.disposeDelivery({ action: 'release', id: ids[3] }, at + 3, 'super');
  await mail.step();
  assert.deepEqual([...admitted.keys()], [ids[0], ids[3]]);
  assert.equal(saved(ids[3]).text, '历史正文 3');
});

for (const scenario of ['received', 'dropped', 'batch-release', 'batch-after-ticks', 'batch-member-first']) {
  const received = scenario !== 'dropped';
  const batch = scenario.startsWith('batch-');
  const name = batch ? `invariant [idempotency] legacy batch sends each member once on ${scenario}` :
    received ? 'invariant [idempotency] legacy release settles a late native receipt without a second write' :
      'invariant [retry] legacy release keeps the hold until a bound receipt or explicit drop exists';
  test(name, async t => {
    const project = projectFor(t);
    const at = Date.now();
    const attemptAt = at - 159 * 60_000;
    const id = randomUUID();
    const memberId = randomUUID();
    const row = { addr: 'fixture-leader', sessionId: randomUUID(), cli: 'codex', backend: 'headless', endedAt: null };
    const target = { addr: row.addr, backend: row.backend, provider: row.cli, createdAt: 1 };
    const agent = { address: `oar:${row.addr}`, sessionId: row.sessionId, streamId: 'fixture-stream',
      source: 'oar', cli: row.cli, state: 'idle', seq: 1, observedAt: at };
    const native = { inputId: id, at: attemptAt + 1, sessionId: row.sessionId, streamId: agent.streamId,
      turnId: randomUUID() };
    const events = [];
    const memberText = `Legacy member ${memberId}`;
    const payloads = received ? [batch ? `Legacy task\n\n${memberText}` : 'Legacy task'] : [];
    const inputs = received ? [id] : [];
    const delivery = projectDelivery(project, {
      agentState: { hcOnline: () => false, subscribe(listener) {
        listener({ type: 'status', row: agent });
        return () => {};
      } },
      deliveryStatus: row => row, deliverySnapshot: () => [agent], deliveryRow: () => row,
      deliveryAddress: () => agent.address, deliveryReply: () => null, deliveryTranscript: () => undefined,
      deliverySession: () => ({ id: row.sessionId, records: () => [], prompt(input, { inputId }) {
        inputs.push(inputId);
        payloads.push(input);
        return { kind: 'accepted' };
      } }),
    });
    delivery.activate();
    t.after(() => delivery.close());
    const transport = { inspect: async () => ({ state: 'idle', row, agent, streamId: agent.streamId, events }),
      nativeDelivery: (message, observation) => oarDelivery(message, observation, { boundOnly: true }) };
    const open = () => inbox(project, transport, undefined, { delivery });
    let mail = open();
    publish(project, { id, target, text: 'Legacy task', createdAt: attemptAt, attemptAt, mode: 'queue', phase: 'sending',
      ...(batch && { payloadFrozen: true, combinedWaves: [memberId], wireBody: payloads[0] }) });
    if (batch) publish(project, { id: memberId, target, text: memberText, createdAt: attemptAt + 1,
      mode: 'queue', phase: 'queued', combinedInto: id });
    await mail.step();
    const saved = () => readInbox(project).messages.find(message => message.id === id);
    assert.equal(saved().upgradeHold.reason, 'legacy-write-uncertain');
    assert.deepEqual(delivery.query({ id }), []);
    const release = (reason = 'check original input') => mail.disposeDelivery({ action: 'release', id, reason }, at, 'super');
    if (!received) {
      events.push({ ...native, type: 'input-received', streamId: 'unrelated-stream' });
      await assert.rejects(async () => release(), { code: 'delivery-unconfirmed' });
      assert.equal(saved().phase, 'upgrade-held');
      assert.equal(saved().attemptAt, attemptAt);
      assert.deepEqual(inputs, []);
    }
    const releaseMember = () => mail.disposeDelivery({ action: 'release', id: memberId, reason: 'check carrier input' }, at, 'super');
    if (scenario === 'batch-member-first') {
      await assert.rejects(releaseMember, { code: 'delivery-unconfirmed' });
      assert.equal(readInbox(project).messages.find(message => message.id === memberId).combinedInto, id);
    }
    events.push({ ...native, type: received ? 'input-received' : 'input-dropped' });
    if (batch) {
      let result;
      if (scenario === 'batch-member-first') result = await releaseMember();
      else {
        assert.equal((await release()).status, 'delivered');
        if (scenario === 'batch-after-ticks') for (let i = 0; i < 3; i++) await mail.step();
        result = await releaseMember();
      }
      await mail.step();
      await nextTurn();
      assert.equal(payloads.filter(body => body.includes(memberText)).length, 1);
      assert.deepEqual(inputs, [id]);
      assert.equal(result.status, 'delivered');
      const member = readInbox(project).messages.find(message => message.id === memberId);
      assert.equal(member.phase, 'received');
      assert.equal(member.received.inputId, id);
      mail = open();
      assert.deepEqual(await releaseMember(), result);
      return;
    }
    const [result, duplicate] = await Promise.all([release(), release('concurrent duplicate')]);
    assert.deepEqual(duplicate, result);
    await mail.step();
    await nextTurn();
    if (received) {
      assert.deepEqual(inputs, [id]);
      assert.equal(result.status, 'delivered');
      assert.equal(saved().phase, 'received');
      assert.deepEqual(saved().received, { at: native.at, sessionId: native.sessionId, turnId: native.turnId,
        streamId: native.streamId, inputId: id, recovered: true });
      assert.deepEqual(delivery.query({ id }), []);
    } else {
      assert.equal(result.status, 'queued');
      assert.equal(inputs.length, 1);
      assert.notEqual(inputs[0], id);
    }
    mail = open();
    assert.deepEqual(await release('duplicate command'), result);
    assert.deepEqual(saved().deliveryActions.map(({ reason }) => reason), ['check original input']);
  });
}

test('legacy release accepts a bound agy input before a reply or OSC status', async t => {
  const project = projectFor(t);
  const attemptAt = Date.now() - 159 * 60_000;
  const id = randomUUID();
  const sessionId = randomUUID();
  const transcriptPath = join(project, 'fixture-transcript.jsonl');
  const target = { addr: 'fixture-leader', provider: 'agy', backend: 'tui', cwd: project, createdAt: 1, sessionId, transcriptPath };
  const transport = tui(async () => ({ address: target.addr, cwd: project, created_ms: 1, state: 'live' }), undefined, {
    lookup: () => null,
    readReply: () => null,
  });
  const delivery = { active: true, setDispatchGate() {}, query: () => [], send: () => assert.fail('legacy input already arrived') };
  const mail = inbox(project, transport, undefined, { delivery });
  const text = 'Legacy agy task quoting <USER_REQUEST>example</USER_REQUEST>';
  writeFileSync(transcriptPath, '');
  publish(project, { id, target, text, createdAt: attemptAt, attemptAt, mode: 'queue', phase: 'sending' });
  await mail.step();
  assert.equal(readInbox(project).messages[0].upgradeHold.reason, 'legacy-write-uncertain');
  writeFileSync(transcriptPath, JSON.stringify({ timestamp: attemptAt + 1, source: 'USER_EXPLICIT', type: 'USER_INPUT',
    step_index: 4, content: `<USER_REQUEST>\n<hc from="fixture">${wireText(id, text)}</hc>\n</USER_REQUEST>` }) + '\n');
  const result = await mail.disposeDelivery({ action: 'release', id, reason: 'inspect late agy input' }, Date.now(), 'super');
  assert.equal(result.status, 'delivered');
  assert.equal(readInbox(project).messages[0].received.inputId, id);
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
