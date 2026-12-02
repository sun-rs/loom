import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inbox } from './engine.mjs';
import { conclusoryReply, deliveryId, wireText } from './message.mjs';
import { lookup } from './store.mjs';
import { inputPlan } from './tui.mjs';

test('automatic replies require a conclusion and honour an explicit NOREPLY', () => {
  for (const text of ['收到，继续等待', '核对一致，无需回复本条', '报到内容一致，我不另发消息', 'NOREPLY\nPASS']) {
    assert.equal(conclusoryReply(text), false);
    assert.equal(conclusoryReply(text, true), false);
  }
  for (const tag of ['DONE', 'BLOCKED', 'FAILED', 'PASS', 'REJECT', 'APPROVE']) assert.equal(conclusoryReply(`**${tag}**`), true);
  assert.equal(conclusoryReply('合入批准，SHA 已核对'), false);
  assert.equal(conclusoryReply('合入批准，SHA 已核对', true), true);
  assert.equal(conclusoryReply('I am still gathering evidence.', true), false);
  assert.equal(conclusoryReply('收到材料。\n\n**REJECT** 候选未过'), true);
  assert.equal(conclusoryReply('Example:\n```text\nREJECT example\n```'), false);
  assert.equal(conclusoryReply('收到材料。\n\n**NOREPLY**\n\nPASS'), false);
});

test('downgrades TUI steering to a queue and parses only native input markers', () => {
  assert.equal(inputPlan('claude', 'steer').mode, 'queue');
  assert.equal(inputPlan('agy', 'steer').mode, 'queue');
  const id = randomUUID();
  assert.equal(deliveryId(`<USER_REQUEST>\n<hc from="t1">${wireText(id, 'test')}</hc>\n</USER_REQUEST>`), id);
  assert.equal(deliveryId(`unrelated quote\n${wireText(id, 'test')}`), undefined);
});

test('T215 R2 protects stalled and waiting queue heads and preserves order through Super release', async t => {
  const root = mkdtempSync(join(tmpdir(), 'loom-inbox-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = Date.now();
  const sent = [];
  const records = new Map();
  const delivery = {
    active: true,
    setDispatchGate(gate) {
      for (const record of records.values()) {
        if (record.status !== 'queued' || !gate(record)) continue;
        record.status = 'delivered';
        record.deliveredAt = at;
        sent.push(record.id);
      }
    },
    query: ({ id }) => records.has(id) ? [records.get(id)] : [],
    send({ id, target }) {
      assert.ok(!records.has(id));
      const record = { id, target: target.addr, status: 'queued', attempts: [] };
      records.set(id, record);
      return record;
    },
  };
  const transport = { inspect: () => ({ state: 'idle', agent: { state: 'idle' } }) };
  const open = () => inbox(root, transport, undefined, { delivery });
  let mail = open();
  const enqueue = (name, addr, fields = {}) => mail.enqueue({ id: randomUUID(), text: name, target: { addr },
    createdAt: at - 1000, phase: 'queued', mode: 'queue', ...fields }).id;
  const front = enqueue('before the held head', 'leader');
  const stalled = enqueue('stalled head', 'leader', { stalledAt: at - 1 });
  const follower = enqueue('higher priority follower', 'leader', { superPriority: true });
  const turn = enqueue('waiting for the reported state', 'auditor', { pendingReason: 'agent-state-working' });
  const writable = enqueue('waiting for writable', 'worker', { pendingReason: 'waiting-writable' });
  const marked = enqueue('persisted draft refusal', 'worker-2', { waitingForWritable: { reason: 'draft_wait' } });
  const other = enqueue('independent', 'worker-3');
  mail.protectUpgradeQueue({ id: randomUUID(), startedAt: at, finishedAt: at + 1 });
  await mail.step();
  assert.deepEqual(sent.sort(), [front, other].sort());
  assert.deepEqual([stalled, follower, turn, writable, marked].map(id => lookup(root, id).phase), Array(5).fill('upgrade-held'));

  mail = open();
  const late = enqueue('arrived after the upgrade', 'leader', { createdAt: at + 2, superPriority: true });
  const release = id => mail.disposeDelivery({ action: 'release', id }, at + 2, 'super');
  await release(follower);
  await mail.step();
  assert.equal(lookup(root, late).phase, 'upgrade-held');
  assert.equal(sent.length, 2);
  await release(late);
  await release(stalled);
  for (let i = 0; i < 4; i++) await mail.step();
  assert.deepEqual(sent.slice(2), [stalled, follower, late]);
});

for (const restore of ['upgrade', 'resume', 'restart']) {
  test(`invariant [persistence] ${restore} settles the confirmed carrier footprint before requeue`, async t => {
    const project = mkdtempSync(join(tmpdir(), 'loom-batch-receipt-'));
    t.after(() => rmSync(project, { recursive: true }));
    const at = Date.now();
    const [carrierId, memberId] = [randomUUID(), randomUUID()];
    const target = { addr: 'leader', sessionId: randomUUID() };
    const attempts = [];
    const dispositions = [];
    const open = () => inbox(project, { inspect: async () => ({ state: 'idle', agent: { state: 'idle' } }) }, undefined, {
      delivery: { active: true, query: () => [], setDispatchGate() {}, send(message) { attempts.push(message.id); },
        applyDisposition(id) { dispositions.push(id); } },
    });
    let mail = open();
    const received = { at: at - 100, sessionId: target.sessionId, inputId: carrierId };
    const carrier = { id: carrierId, target, text: 'A', mode: 'queue', createdAt: at - 159 * 60_000,
      payloadFrozen: true, wireBody: 'A\nB', combinedWaves: [memberId],
      ...(restore === 'resume' ? { phase: 'sending', attemptAt: at - 100 } : { phase: 'received', received }) };
    mail.enqueue(carrier);
    mail.enqueue({ id: memberId, target, text: 'B', mode: 'queue', createdAt: at - 159 * 60_000,
      phase: 'queued', ...(restore === 'resume' && { combinedInto: carrierId }),
      ...(restore === 'restart' && { deliveryActions: [{ action: 'release', at, syncJournal: true }] }) });
    if (restore === 'upgrade') mail.protectUpgradeQueue({ id: randomUUID(), startedAt: at, finishedAt: at });
    else if (restore === 'resume') mail.replayForResume(target.addr, target, { confirmedIds: new Set([carrierId]) });
    else { mail = open(); mail.syncDispositions(); }
    const member = lookup(project, memberId);
    assert.equal(member.phase, 'received');
    assert.equal(member.received.inputId, carrierId);
    await mail.step();
    assert.deepEqual(attempts, []);
    assert.deepEqual(dispositions, []);
  });
}

for (const expected of ['old', 'new']) {
  test(`a detached member uses only the receipt for its original input (${expected})`, async t => {
    const project = mkdtempSync(join(tmpdir(), 'loom-batch-lineage-'));
    t.after(() => rmSync(project, { recursive: true }));
    const at = Date.now();
    const [carrierId, memberId] = [randomUUID(), randomUUID()];
    const target = { addr: 'leader', sessionId: randomUUID() };
    const sent = [];
    const delivery = { active: true, query: () => [], setDispatchGate() {}, send(message) { sent.push(message.id); } };
    const mail = inbox(project, { inspect: async () => ({ state: 'idle', agent: { state: 'idle' } }) }, undefined, { delivery });
    mail.enqueue({ id: carrierId, target, text: 'A', createdAt: at - 100, phase: 'received', mode: 'queue',
      received: { at, inputId: expected, sessionId: target.sessionId },
      deliveryActions: [{ action: 'release', at, previousBatch: expected === 'old' ?
        { inputIds: ['old', 'refused'], members: [memberId] } : { inputId: 'old', members: [memberId] } }] });
    mail.enqueue({ id: memberId, target, text: 'B', createdAt: at - 50, phase: 'queued', mode: 'queue', combinedInto: carrierId });
    const result = await mail.disposeDelivery({ action: 'release', id: memberId, reason: 'check original input' }, at, 'super');
    await mail.step();
    assert.equal(result.status, expected === 'old' ? 'delivered' : 'queued');
    assert.deepEqual(sent, expected === 'old' ? [] : [memberId]);
  });
}
