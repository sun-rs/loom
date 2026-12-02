import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createAgentDelivery } from '../index.mjs';
import { openJournal } from '../journal.mjs';

for (const status of [null, 'working']) {
  test(`接回面板 ${status ?? 'unreported'} 队头告警并且只用同一输入的转录确认兜底`, { timeout: 5_000 }, async t => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'held-queue-test-')));
    const path = join(directory, 'transcript.jsonl');
    writeFileSync(path, '{}\n');
    const events = new EventEmitter();
    const writes = [];
    let publish;
    let safe = false;
    let alerts = 0;
    const address = 't1';
    const row = { address, source: 'hc', cli: 'agy', state: status, turn: 5, seq: 1,
      project: 'field', since: Date.now() - 100, observedAt: Date.now() };
    const state = {
      snapshot: () => [row],
      readReply: () => null,
      subscribe(listener) {
        publish = listener;
        listener({ type: 'status', row });
        listener({ source: 'hc', type: 'connected' });
        return () => {};
      },
    };
    const delivery = createAgentDelivery({
      directory, longQueueMs: 25, recoveryCheckMs: 10, confirmMs: 35, transportTimeoutMs: 70, transcriptCheckMs: 15, state,
      resolveTranscript: () => path,
      recoverHcTarget: async () => safe ? { async submit(attempt) {
        writes.push(attempt);
        events.emit('recovery', attempt);
        return 'returned';
      } } : undefined,
      onEvent(event) {
        if (event.type === 'held-queue') alerts++;
        events.emit(event.type, event);
      },
    });
    t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true, force: true }); });
    const held = once(events, 'held-queue');
    delivery.send({ id: 'held', sender: 'fixture', target: address, text: 'FIXTURE' });
    assert.equal((await held)[0].record.id, 'held');
    assert.deepEqual(writes, []);
    const recovered = once(events, 'recovery');
    const undelivered = once(events, 'undelivered');
    safe = true;
    const [attempt] = await recovered;
    publish({ type: 'status', row: { ...row, state: 'working', seq: 2, observedAt: Date.now() } });
    await undelivered;
    await delay(60);
    assert.equal(delivery.query({ id: 'held' })[0].attempts.length, 1);
    const delivered = once(events, 'delivered');
    writeFileSync(path, JSON.stringify({ timestamp: attempt.sentAt + 1, source: 'USER_EXPLICIT', type: 'USER_INPUT',
      content: `[loom:${attempt.inputId}]\n${attempt.prompt}` }) + '\n', { flag: 'a' });
    assert.equal((await delivered)[0].record.proof.kind, 'transcript');
    assert.equal(alerts, 1);
  });
}

test('invariant [retry] a manual replay replaces an uncertain batch attempt and survives restart', { timeout: 5_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'delivery-disposition-')));
  const journal = openJournal(directory);
  const sentAt = Date.now() - 159 * 60_000;
  const target = 'oar:fixture-leader';
  const row = { address: target, source: 'oar', cli: 'agy', sessionId: 'fixture',
    state: 'idle', turn: 5, seq: 1, observedAt: Date.now() };
  const ids = ['marked', 'cancelled', 'retry'];
  journal.saveBatch(ids.map((id, order) => ({ record: { id, order, target, sender: 'fixture-sender',
    status: 'undelivered', text: id, queuedAt: sentAt,
    attempts: [{ inputId: 'old', batchIds: ids, baseline: row, sentAt, until: sentAt + 100, transport: 'returned' }],
  } })));
  journal.close();
  const events = new EventEmitter();
  const writes = [];
  let allow = false;
  let publish;
  const session = { id: row.sessionId, records: () => [], prompt(text) {
    writes.push(text);
    publish({ type: 'status', row: { ...row, state: 'working', seq: 2, observedAt: Date.now() } });
    return { kind: 'accepted' };
  } };
  const options = { directory, canSend: () => allow, sessions: new Map([[target, session]]),
    state: { snapshot: () => [row], readReply: () => null, subscribe(listener) {
      publish = listener;
      listener({ type: 'status', row });
      return () => {};
    } },
    onEvent: event => events.emit(event.type, event),
  };
  let delivery = createAgentDelivery(options);
  t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true, force: true }); });
  const at = Date.now();
  const dispose = () => ['mark-delivered', 'cancel', 'release'].forEach((action, i) =>
    delivery.applyDisposition(ids[i], { action, at }, 1));
  dispose();
  await delivery.close();
  delivery = createAgentDelivery(options);
  dispose();
  assert.deepEqual(delivery.query().map(record => record.status), ['delivered', 'cancelled', 'queued']);
  const settled = once(events, 'delivered');
  allow = true;
  delivery.wake();
  const [event] = await settled;
  assert.equal(event.id, 'retry');
  assert.notEqual(event.record.attempts[0].inputId, 'old');
  assert.deepEqual(writes, ['retry']);
  dispose();
  assert.equal(delivery.query({ id: 'retry' })[0].status, 'delivered');
});
