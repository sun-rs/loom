import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { findNativeInput, wireText } from '../channel.mjs';
import { createAgentDelivery } from '../index.mjs';
import { openJournal } from '../journal.mjs';

function resumedState(row) {
  return { snapshot: () => [row], readReply: () => null, subscribe(listener) {
    listener({ type: 'status', row });
    listener({ type: 'connected', source: 'hc' });
    return () => {};
  } };
}

test('普通消息只在独立消息两侧分别合批并依序送达', { timeout: 5_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'delivery-batch-order-'));
  const address = 'oar:leader';
  let publish;
  const state = { snapshot: () => [], readReply: () => null, subscribe(listener) { publish = listener; return () => {}; } };
  const calls = [];
  const session = { id: 'fixture', records: () => [], prompt(text) { calls.push(text); return { kind: 'accepted' }; } };
  const delivery = createAgentDelivery({ directory, state, sessions: new Map([[address, session]]), confirmMs: 5_000 });
  t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true, force: true }); });
  const observe = (status, turn) => publish({ type: 'status', row: {
    address, source: 'oar', cli: 'codex', sessionId: session.id, state: status, turn, observedAt: Date.now(),
  } });
  const record = id => delivery.query({ id })[0];
  for (const id of ['A', 'B', 'C', 'D']) {
    delivery.send({ id, target: address, sender: 'fixture', text: id, combine: id !== 'B' });
  }
  observe('idle', 1);
  for (const [index, ids] of [['A'], ['B'], ['C', 'D']].entries()) {
    while (record(ids[0]).attempts[0]?.transport !== 'returned') await delay(5, undefined, { signal: t.signal });
    assert.deepEqual(record(ids[0]).attempts[0].batchIds ?? [ids[0]], ids);
    observe('done', index + 2);
    while (!ids.every(id => record(id).status === 'delivered')) await delay(5, undefined, { signal: t.signal });
  }
  assert.equal(calls.length, 3);
});

test('invariant [retry] HC ordinary input requeues if status becomes unknown during target lookup', { timeout: 5_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'delivery-hc-final-state-'));
  const address = 't1';
  const resolving = Promise.withResolvers();
  const resolved = Promise.withResolvers();
  const writes = [];
  let publish;
  const delivery = createAgentDelivery({
    directory, confirmMs: 5_000, retryMs: 5, readySettleMs: 5, maxRetries: 0,
    state: { snapshot: () => [], subscribe(listener) { publish = listener; return () => {}; } },
    async resolveHcTarget() {
      resolving.resolve();
      await resolved.promise;
      return { submit(text) { writes.push(text); } };
    },
  });
  t.after(async () => {
    resolved.resolve();
    await delivery.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let seq = 0;
  const observe = (state, turn) => publish({ type: 'status', row: {
    address, source: 'hc', cli: 'codex', state, turn, seq: ++seq, observedAt: Date.now(),
  } });
  const record = id => delivery.query({ id })[0];
  publish({ type: 'connected', source: 'hc' });
  observe('done', 4);
  for (const id of ['A', 'B']) delivery.send({ id, target: address, sender: 'fixture', text: id });
  await resolving.promise;
  observe(null, 4);
  resolved.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 0);
  assert.deepEqual(['A', 'B'].map(id => [record(id).status, record(id).attempts.length]), [['queued', 0], ['queued', 0]]);
  observe('idle', 4);
  while (record('A').attempts[0]?.transport !== 'returned') await delay(5, undefined, { signal: t.signal });
  observe('done', 5);
  while (record('B').status !== 'delivered') await delay(5, undefined, { signal: t.signal });
  assert.equal(writes.length, 1);
  assert.deepEqual(record('A').attempts[0].batchIds, ['A', 'B']);
});

test('invariant [idempotency] a receipt arriving during HC target lookup wins before another write', { timeout: 5_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'delivery-hc-late-receipt-')));
  const path = join(directory, 'transcript.jsonl');
  writeFileSync(path, '{}\n');
  const row = { address: 't1', source: 'hc', cli: 'codex', state: 'done', turn: 4, observedAt: Date.now() };
  const sentAt = Date.now() - 100;
  const attempt = { inputId: 'prior', prompt: 'Original input', sentAt, until: sentAt + 50, baseline: row, transport: 'returned' };
  const journal = openJournal(directory);
  journal.saveBatch([{ record: { id: 'fixture', order: 1, target: row.address, sender: 'fixture',
    text: attempt.prompt, status: 'queued', queuedAt: sentAt, attempts: [attempt] } }]);
  journal.close();
  const resolving = Promise.withResolvers();
  const resolved = Promise.withResolvers();
  const writes = [];
  const delivery = createAgentDelivery({ directory, state: resumedState(row), resolveTranscript: () => path,
    async resolveHcTarget() {
      resolving.resolve();
      await resolved.promise;
      return { submit(text) { writes.push(text); } };
    },
  });
  t.after(async () => { resolved.resolve(); await delivery.close(); rmSync(directory, { recursive: true, force: true }); });
  await resolving.promise;
  appendFileSync(path, JSON.stringify({ type: 'event_msg', timestamp: sentAt,
    payload: { type: 'user_message', message: attempt.prompt } }) + '\n');
  resolved.resolve();
  const record = () => delivery.query({ id: 'fixture' })[0];
  while (record().status !== 'delivered' && !writes.length) await delay(5, undefined, { signal: t.signal });
  assert.deepEqual(writes, []);
  assert.equal(record().proof.inputId, attempt.inputId);
});

for (const framed of [false, true]) {
  for (const senderWrapped of [false, true]) {
    test(`agy quoted request tags are literal with ${framed ? 'outer' : 'raw'} input and ${senderWrapped ? 'HC' : 'plain'} sender`,
      { timeout: 5_000 }, async t => {
        const directory = realpathSync(mkdtempSync(join(tmpdir(), 'agy-literal-input-')));
        const path = join(directory, 'transcript.jsonl');
        writeFileSync(path, '{}\n');
        const row = { address: 't1', source: 'hc', cli: 'agy', sessionId: 'fixture', streamId: 'bound-pane',
          state: 'idle', turn: 1, observedAt: Date.now() };
        const id = 'document-example';
        const text = '[loom:00000000-0000-4000-8000-000000000001]\n  Describe <USER_REQUEST>example</USER_REQUEST>.' +
          '\nInclude this literal <hc from="example">too</hc>.\n';
        const writes = [];
        let allow = true;
        const delivery = createAgentDelivery({
          directory, state: resumedState(row), confirmMs: 20, retryMs: 10, transcriptCheckMs: 10, maxRetries: 1,
          canSend: () => allow, resolveTranscript: () => ({ path, sessionId: row.sessionId, complete: true }),
          resolveHcTarget: async () => ({ async submit(prompt) {
            allow = false;
            const attributed = senderWrapped ? `<hc from="fixture">${prompt}</hc>` : prompt;
            const content = framed ? `<USER_REQUEST>\n${attributed}\n</USER_REQUEST>` : attributed;
            const attempt = delivery.query({ id })[0].attempts.at(-1);
            writes.push(attempt.inputId);
            appendFileSync(path, JSON.stringify({ timestamp: attempt.sentAt, source: 'USER_EXPLICIT', type: 'USER_INPUT', content }) + '\n');
          } }),
        });
        t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true }); });
        const record = () => delivery.query({ id })[0];
        const until = async condition => {
          while (!condition()) await delay(5, undefined, { signal: t.signal });
        };
        delivery.send({ id, target: row.address, sender: 'fixture', text });
        await until(() => writes.length === 1 && ['delivered', 'queued'].includes(record().status));
        const [first] = record().attempts;
        const receipt = findNativeInput('agy', { path, sessionId: row.sessionId }, first);
        allow = true;
        delivery.wake();
        await until(() => record().status === 'delivered' || writes.length === 2);
        assert.deepEqual(writes, [first.inputId]);
        assert.equal(first.prompt, wireText(text, first.inputId));
        assert.equal(receipt.kind, 'found');
        assert.equal(record().proof.inputId, first.inputId);
      });
  }
}

test('agy matching treats a changed body with the exact input marker as unresolved', t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'agy-marker-input-')));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'transcript.jsonl');
  const inputId = 'native-1';
  const sentAt = Date.now();
  const body = '[loom:00000000-0000-4000-8000-000000000001]\nquote <USER_REQUEST>example</USER_REQUEST>';
  const attempt = { prompt: wireText(body, inputId), inputId, sentAt, until: sentAt + 100 };
  const saveInput = content => writeFileSync(path, JSON.stringify({ timestamp: sentAt, source: 'USER_EXPLICIT', type: 'USER_INPUT', content }) + '\n');
  saveInput(wireText(body + ` quotes [agent-delivery:${inputId}]`, 'another-native-input'));
  assert.equal(findNativeInput('agy', { path }, attempt).kind, 'absent');
  saveInput(`<USER_REQUEST><hc from="fixture">${wireText(body + ' changed', inputId)}</hc></USER_REQUEST>`);
  assert.equal(findNativeInput('agy', { path }, attempt).kind, 'unknown');
  saveInput(body);
  assert.equal(findNativeInput('agy', { path }, attempt).kind, 'unknown');
});

test('invariant [retry] a receipt arriving after requeue wins at the native write fence', { timeout: 5_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'late-retry-receipt-')));
  const path = join(directory, 'transcript.jsonl');
  writeFileSync(path, '{}\n');
  const row = { address: 'oar:leader', source: 'oar', cli: 'codex', sessionId: 'fixture', state: 'idle', observedAt: Date.now() };
  const writes = [];
  let allow = true;
  const session = { id: row.sessionId, records: () => [], prompt(text) {
    writes.push(text);
    allow = false;
    return { kind: 'accepted' };
  } };
  const delivery = createAgentDelivery({ directory, state: resumedState(row), sessions: new Map([[row.address, session]]),
    canSend: () => allow, resolveTranscript: () => path, confirmMs: 20, retryMs: 30, transcriptCheckMs: 10 });
  t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true }); });
  const id = 'late-at-dispatch';
  const record = () => delivery.query({ id })[0];
  delivery.send({ id, target: row.address, sender: 'fixture', text: 'Send once' });
  while (record().status !== 'queued' || !record().attempts.length) await delay(5, undefined, { signal: t.signal });
  const [first] = record().attempts;
  appendFileSync(path, JSON.stringify({ type: 'event_msg', timestamp: first.sentAt,
    payload: { type: 'user_message', message: first.prompt } }) + '\n');
  allow = true;
  delivery.wake();
  while (!['delivered', 'abandoned'].includes(record().status) && writes.length === 1) await delay(5, undefined, { signal: t.signal });
  assert.deepEqual(writes, ['Send once']);
  assert.equal(record().proof.inputId, first.inputId);
});

for (const scenario of ['before second', 'after refusal', 'release after refusal', 'release before refusal', 'older unresolved']) {
  test(`invariant [retry] checks earlier input IDs ${scenario}`, { timeout: 5_000 }, async t => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'delivery-history-')));
    const path = join(directory, 'transcript.jsonl');
    writeFileSync(path, '{}\n');
    const row = { address: 't1', source: 'hc', cli: 'agy', sessionId: 'fixture', streamId: 'bound-pane',
      state: 'idle', turn: 1, seq: 1, observedAt: Date.now() };
    const id = 'delivery-history';
    const writes = [];
    const attempts = [];
    let allow = true;
    let complete = true;
    const delivery = createAgentDelivery({
      directory, state: resumedState(row), confirmMs: 20, retryMs: 15, transcriptCheckMs: 10,
      canSend: () => allow,
      resolveTranscript: (_, attempt) => ({ path, sessionId: row.sessionId, complete: complete && Date.now() >= attempt.until }),
      resolveHcTarget: async () => ({ async submit(prompt) {
        const attempt = delivery.query({ id })[0].attempts.at(-1);
        attempts.push(attempt.inputId);
        allow = false;
        if (attempts.length === 2) throw Object.assign(new Error('fixture refused before writing'), { code: 3 });
        writes.push({ inputId: attempt.inputId, timestamp: attempt.sentAt, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: prompt });
        if (writes.length > 1) appendFileSync(path, JSON.stringify(writes.at(-1)) + '\n');
      } }),
    });
    t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true }); });
    const record = () => delivery.query({ id })[0];
    const until = async condition => {
      while (!condition()) await delay(5, undefined, { signal: t.signal });
    };
    const release = () => delivery.applyDisposition(id, { action: 'release', at: Date.now() }, 1);
    delivery.send({ id, target: row.address, sender: 'fixture', text: 'Apply this once' });
    await until(() => record().status === 'queued' && attempts.length === 1);
    if (scenario === 'release before refusal') release();
    if (scenario !== 'before second') {
      allow = true;
      delivery.wake();
      await until(() => record().status === 'queued' && attempts.length === 2);
      assert.equal(record().attempts.at(-1).transport, 'not-sent');
    }
    if (scenario === 'older unresolved') {
      complete = false;
      allow = true;
      delivery.wake();
      await until(() => record().status === 'undelivered' || writes.length > 1);
      assert.equal(writes.length, 1);
    }
    appendFileSync(path, JSON.stringify(writes[0]) + '\n');
    if (scenario === 'release after refusal') release();
    allow = true;
    delivery.wake();
    await until(() => record().status === 'delivered' || writes.length > 1);
    assert.equal(writes.length, 1);
    assert.equal(record().proof.inputId, writes[0].inputId);
    assert.equal(attempts.length, scenario === 'before second' ? 1 : 2);
    assert.deepEqual(record().attempts.map(attempt => attempt.inputId), attempts);
  });
}

for (const strategy of ['release', 'automatic', 'agy recovery']) {
  test(`invariant [retry] ${strategy} cannot resend a confirmed journal batch member`, async t => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'journal-batch-receipt-')));
    const at = Date.now() - 159 * 60_000;
    const hc = strategy === 'agy recovery';
    const row = { address: hc ? 't1' : 'oar:leader', source: hc ? 'hc' : 'oar', cli: hc ? 'agy' : 'codex',
      sessionId: 'same-session', state: hc ? null : 'idle', observedAt: at };
    const common = { target: row.address, sender: 'fixture', queuedAt: at };
    const attempt = { inputId: 'old-batch', batchIds: ['carrier', 'member'], baseline: row,
      sentAt: at, until: at + 10, transport: 'returned', prompt: 'A and B' };
    const refused = { inputId: 'later-refusal', baseline: row, sentAt: at + 20, until: at + 30, transport: 'not-sent' };
    const journal = openJournal(directory);
    journal.saveBatch([{ record: { ...common, id: 'carrier', text: 'A', order: 1, status: 'delivered',
      attempts: [attempt, refused], deliveredAt: at + 1, proof: { kind: 'transcript', inputId: attempt.inputId } } },
    { record: { ...common, id: 'member', text: 'B', order: 2, status: 'queued', attempts: [] } }]);
    journal.close();
    const writes = [];
    const session = { id: row.sessionId, records: () => [], prompt(body) { writes.push(body); return { kind: 'accepted' }; } };
    const delivery = createAgentDelivery({ directory, state: resumedState(row), longQueueMs: 10, transcriptCheckMs: 10,
      sessions: new Map([[row.address, session]]), recoverHcTarget: async () => ({ async submit(input) {
        writes.push(input.prompt);
        return 'returned';
      } }) });
    t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true }); });
    if (strategy === 'release') delivery.applyDisposition('member', { action: 'release', at: Date.now() }, 1);
    await delay(50);
    assert.deepEqual(writes, []);
    assert.equal(delivery.query({ id: 'member' })[0].status, 'delivered');
  });
}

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

test('invariant [retry] a manual replay waits for a negative receipt across restart', { timeout: 5_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'delivery-disposition-')));
  const transcript = join(directory, 'transcript.jsonl');
  writeFileSync(transcript, '{}\n');
  const journal = openJournal(directory);
  const sentAt = Date.now() - 159 * 60_000;
  const target = 'oar:fixture-leader';
  const row = { address: target, source: 'oar', cli: 'agy', sessionId: 'fixture',
    state: 'idle', turn: 5, seq: 1, observedAt: Date.now() };
  const ids = ['marked', 'cancelled', 'retry'];
  journal.saveBatch(ids.map((id, order) => ({ record: { id, order, target, sender: 'fixture-sender',
    status: 'undelivered', text: id, queuedAt: sentAt,
    attempts: [{ inputId: 'old', batchIds: ids, baseline: row, sentAt, until: sentAt + 100, transport: 'returned', prompt: 'old batch' }],
  } })));
  journal.close();
  const events = new EventEmitter();
  const writes = [];
  let allow = false;
  let absent = false;
  let publish;
  const session = { id: row.sessionId, records: () => [], prompt(text) {
    writes.push(text);
    publish({ type: 'status', row: { ...row, state: 'working', seq: 2, observedAt: Date.now() } });
    return { kind: 'accepted' };
  } };
  const options = { directory, canSend: () => allow, sessions: new Map([[target, session]]),
    transcriptCheckMs: 15, resolveTranscript: () => absent ? { path: transcript, complete: true } : undefined,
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
  assert.deepEqual(delivery.query().map(record => record.status), ['delivered', 'cancelled', 'undelivered']);
  const settled = once(events, 'delivered');
  allow = true;
  delivery.wake();
  await delay(50);
  assert.deepEqual(writes, []);
  absent = true;
  delivery.wake();
  const [event] = await settled;
  assert.equal(event.id, 'retry');
  assert.equal(event.record.attempts[0].inputId, 'old');
  assert.notEqual(event.record.attempts.at(-1).inputId, 'old');
  assert.deepEqual(writes, ['retry']);
  dispose();
  assert.equal(delivery.query({ id: 'retry' })[0].status, 'delivered');
});

for (const inFlight of [false, true]) {
  test(`invariant [idempotency] release preserves the old receipt ${inFlight ? 'while writing' : 'after stall'}`,
    { timeout: 5_000 }, async t => {
      const directory = realpathSync(mkdtempSync(join(tmpdir(), 'release-receipt-')));
      const path = join(directory, 'transcript.jsonl');
      writeFileSync(path, '{}\n');
      const row = { address: 't1', source: 'hc', cli: 'agy', state: null, turn: 1, observedAt: Date.now() };
      const events = new EventEmitter();
      const ack = Promise.withResolvers();
      const writes = [];
      const saveInput = attempt => appendFileSync(path, JSON.stringify({
        timestamp: attempt.sentAt + 1, source: 'USER_EXPLICIT', type: 'USER_INPUT',
        content: `[loom:${attempt.inputId}]\n${attempt.prompt}`,
      }) + '\n');
      const delivery = createAgentDelivery({
        directory, state: resumedState(row), longQueueMs: 10, recoveryCheckMs: 10, confirmMs: 25,
        transcriptCheckMs: 15, resolveTranscript: () => path,
        recoverHcTarget: async () => ({ async submit(attempt) {
          writes.push(attempt);
          if (writes.length > 1 || inFlight) saveInput(attempt);
          events.emit('write', attempt);
          if (writes.length === 1 && inFlight) await ack.promise;
          return 'returned';
        } }),
        onEvent: event => events.emit(event.type, event),
      });
      t.after(async () => { ack.resolve(); await delivery.close(); rmSync(directory, { recursive: true }); });
      const written = once(events, 'write');
      const stalled = once(events, 'undelivered');
      const delivered = once(events, 'delivered');
      delivery.send({ id: 'original', target: row.address, sender: 'fixture', text: 'Do this once' });
      const [first] = await written;
      if (!inFlight) { await stalled; saveInput(first); }
      assert.equal(delivery.query({ id: 'original' })[0].status, inFlight ? 'pending' : 'undelivered');
      delivery.applyDisposition('original', { action: 'release', at: Date.now() }, 1);
      ack.resolve();
      const [{ record }] = await delivered;
      assert.deepEqual(writes.map(attempt => attempt.inputId), [first.inputId]);
      assert.equal(record.proof.inputId, first.inputId);
    });
}

for (const status of [null, 'working']) {
  test(`invariant [retry] release recovers a non-head batch member with ${status ?? 'unreported'} state`,
    { timeout: 5_000 }, async t => {
      const directory = realpathSync(mkdtempSync(join(tmpdir(), 'release-nonhead-')));
      const path = join(directory, 'transcript.jsonl');
      writeFileSync(path, '{}\n');
      const past = Date.now() - 159 * 60_000;
      const row = { address: 't1', source: 'hc', cli: 'agy', state: status, since: past, observedAt: past };
      const ids = ['head', 'follower'];
      const extension = { source: 'newer-writer' };
      const journal = openJournal(directory);
      journal.saveBatch(ids.map((id, order) => ({ record: { id, order, target: row.address, sender: 'fixture',
        text: id, queuedAt: past, status: 'undelivered', extension, attempts: [{ inputId: 'old', batchIds: ids,
          baseline: row, sentAt: past, until: past + 100, transport: 'returned', recovery: true, prompt: 'old batch', extension }],
      } })));
      journal.close();
      const written = Promise.withResolvers();
      const delivery = createAgentDelivery({
        directory, state: resumedState(row), longQueueMs: 10, recoveryCheckMs: 10, transcriptCheckMs: 15,
        resolveTranscript: (_, attempt) => ({ path, complete: attempt.manualRetry === true }),
        recoverHcTarget: async () => ({ async submit(attempt) { written.resolve(attempt); return 'returned'; } }),
      });
      t.after(async () => { await delivery.close(); rmSync(directory, { recursive: true }); });
      delivery.applyDisposition('follower', { action: 'release', at: Date.now() }, 1);
      const attempt = await Promise.race([written.promise, delay(750, null, { ref: false })]);
      assert.ok(attempt, 'selected follower must reach the guarded transport');
      const follower = delivery.query({ id: 'follower' })[0];
      assert.deepEqual(follower.extension, extension);
      assert.deepEqual(follower.attempts[0].extension, extension);
      assert.match(attempt.prompt, /^follower\n/);
      assert.notEqual(attempt.inputId, 'old');
      assert.equal(delivery.query({ id: 'head' })[0].status, 'undelivered');
    });
}
