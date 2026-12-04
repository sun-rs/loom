import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Session } from '@botiverse/oar';
import { openHist } from '@loom/cube-hist';
import { claudeProfile, createTuiSession, MockPtyHost, type TuiSession } from 'agent-tui-runtime';
import { createCubeDelivery, type DeliveryEvent, type DeliveryOptions } from '../index.mjs';
import { scriptedSession } from './scripted.ts';

const a = { runtime: 'scripted', nativeId: 'A' };
const b = { runtime: 'scripted', nativeId: 'B' };
const message = { id: 'question', from: a, to: b, text: '请求' };
const busy = { kind: 'rejected', code: 'busy', reason: 'native busy' } as const;
const unsupported = { kind: 'rejected', code: 'unsupported', reason: 'unsupported input' } as const;
const testOptions = { timeout: 7_000 };
const until = async <T>(t: TestContext, read: () => T | false | undefined) => {
  for (;;) {
    const value = read();
    if (value) return value;
    await delay(5, undefined, { signal: t.signal });
  }
};
function fixture(t: TestContext, options: Partial<DeliveryOptions> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cube-mail-'));
  const path = join(directory, 'history.sqlite');
  const history = openHist(path);
  const events: DeliveryEvent[] = [];
  const open = () => createCubeDelivery({ directory, history, retryMs: 20, confirmMs: 100,
    longQueueMs: 80, transportTimeoutMs: 150, onEvent: event => events.push(event), ...options });
  let delivery = open();
  t.after(async () => { await delivery.close(); history.close(); rmSync(directory, { recursive: true }); });
  return { directory, path, history, events, get delivery() { return delivery; }, async reopen() {
    await delivery.close();
    delivery = open();
    return delivery;
  } };
}
async function attach(f: ReturnType<typeof fixture>, target: typeof b, agent: { session: Session; openId: string }) {
  const key = { ...target, openId: agent.openId };
  const detach = await f.history.attach(agent.session, key);
  const unbind = f.delivery.bind(key, agent.session);
  return () => { unbind(); detach(); };
}

const crashDirectory = process.argv[2];
if (crashDirectory) {
  // Existing Loom SIGKILL case, moved to a scripted Session with a durable native write log.
  const history = openHist(join(crashDirectory, 'history.sqlite'));
  const delivery = createCubeDelivery({ directory: crashDirectory, history });
  const agent = scriptedSession(b.nativeId, { write: ({ inputId }) => {
    const saved = delivery.query({ id: message.id })[0];
    assert.equal(saved.status, 'pending');
    assert.equal(saved.attempts[0].inputId, inputId);
    assert.equal(saved.attempts[0].prompt, message.text);
    appendFileSync(join(crashDirectory, 'native.log'), inputId + '\n', { flush: true });
    process.kill(process.pid, 'SIGKILL');
  } });
  const key = { ...b, openId: agent.openId };
  await history.attach(agent.session, key);
  delivery.bind(key, agent.session);
  delivery.send(message);
} else {
  test('invariant [idempotency] offline FIFO, duplicate payload and explicit reverse reply from a final cursor', testOptions, async t => {
    const f = fixture(t);
    const first = f.delivery.send({ ...message, expectsReply: true });
    assert.deepEqual(f.delivery.send({ ...message, expectsReply: true }), first);
    assert.throws(() => f.delivery.send({ ...message, text: '其它内容' }), { code: 'delivery_conflict' });
    assert.throws(() => f.delivery.send({ ...message, to: a }), { code: 'delivery_conflict' });
    assert.throws(() => f.delivery.send({ ...message, id: 'wrong', replyTo: message.id }), /opposite direction/);
    const second = { ...message, id: 'second', text: '后续' };
    f.delivery.send(second);
    await f.reopen();
    const agentA = scriptedSession(a.nativeId, { complete: true });
    const agentB = scriptedSession(b.nativeId, { complete: true });
    await attach(f, a, agentA);
    assert.deepEqual(f.delivery.query({ to: b }).map(row => row.status), ['queued', 'queued']);
    assert.equal(agentB.writes.length, 0);
    await attach(f, b, agentB);
    const original = await until(t, () => f.delivery.query({ id: first.id, status: 'completed' })[0]);
    const completion = original.completion!;
    const source = { openId: completion.openId, cursor: completion.cursor };
    const reply = { id: 'reply', from: b, to: a, source, replyTo: original.id };
    assert.throws(() => f.delivery.send({ ...reply, id: 'bad', source: { ...source, cursor: source.cursor - 1 } }), /unavailable/);
    assert.equal(f.delivery.send(reply).text, '答复 请求');
    await until(t, () => f.delivery.query({ id: 'reply', status: 'completed' })[0]);
    const stored = f.delivery.query({ replyTo: original.id })[0];
    assert.deepEqual(f.delivery.send(reply), stored);
    assert.throws(() => f.delivery.send({ ...reply, source: { ...source, cursor: source.cursor + 1 } }), { code: 'delivery_conflict' });
    assert.deepEqual(agentB.writes.map(write => write.input), ['请求', '后续']);
    assert.deepEqual(agentA.writes.map(write => write.input), ['答复 请求']);
    await until(t, () => f.events.some(event => event.id === first.id && event.type === 'completed'));
    assert.deepEqual(f.events.filter(event => event.id === first.id).map(event => event.type),
      ['queued', 'input_accepted', 'turn_started', 'completed']);
  });

  for (const durable of [true, false]) test(`busy Session holds FIFO with durable=${durable}`, testOptions, async t => {
    const f = fixture(t);
    const agent = scriptedSession(b.nativeId, { durable });
    agent.start(undefined, 'foreign');
    await attach(f, b, agent);
    f.delivery.send(message);
    f.delivery.send({ ...message, id: 'fifo', text: '队尾' });
    if (durable) {
      await until(t, () => f.delivery.query({ status: 'input_accepted' })[0]);
      assert.deepEqual(agent.writes.map(write => write.kind), ['queue']);
    } else {
      await until(t, () => f.events.filter(event => event.type === 'long-queue').length === 2);
      await f.reopen();
      f.delivery.bind({ ...b, openId: agent.openId }, agent.session);
      assert.equal(agent.writes.length, 0);
      assert.deepEqual(f.events.filter(event => event.type === 'long-queue').map(event => event.id), [message.id, 'fifo']);
    }
    agent.finish(undefined, 'foreign');
    await until(t, () => agent.writes[0]);
    assert.equal(f.delivery.query({ id: message.id })[0].completion, undefined);
    agent.run(agent.writes[0].inputId, message.text);
    await until(t, () => agent.writes[1]);
    agent.run(agent.writes[1].inputId, '队尾');
    await until(t, () => f.delivery.query({ status: 'completed' }).length === 2);
    assert.deepEqual(agent.writes.map(write => [write.kind, write.input]), [
      [durable ? 'queue' : 'prompt', message.text], ['prompt', '队尾'],
    ]);
  });

  test('TUI delivery and reverse reply each submit one exact multiline prompt and expose runtime rejection', testOptions, async t => {
    const f = fixture(t);
    const now = Date.now();
    async function tui(nativeId: string) {
      const key = { runtime: 'tui', nativeId };
      const path = join(f.directory, `${nativeId}.jsonl`);
      writeFileSync(path, '');
      const host = new MockPtyHost({ coreId: 'delivery-test', address: nativeId, createdMs: now, pid: 1,
        programEpoch: 'fixture', nativeId, profile: 'claude', cwd: f.directory }, path, { observedAt: now });
      const session = createTuiSession(host, claudeProfile, { now: () => now, pollMs: 60_000 });
      t.after(() => session.dispose());
      await attach(f, key, { session, openId: session.openId });
      function assertSubmit(id: string, text: string) {
        const record = f.delivery.query({ id })[0];
        assert.equal(record.text, text);
        assert.equal(record.attempts.length, 1);
        const [attempt] = record.attempts;
        const requests = session.records().filter(row => row.kind === 'request' && row.body.kind === 'prompt');
        assert.deepEqual(requests.map(row => 'inputId' in row.body && row.body.inputId), [attempt.inputId]);
        assert.deepEqual(host.writes.map(write => write.kind), ['paste', 'submit']);
        const wire = host.writes[1].text!;
        assert.equal(wire, host.writes[0].text);
        assert.ok(wire.split('\n')[0].includes(`input=${attempt.inputId} `));
        assert.equal(wire.slice(wire.indexOf('\n') + 1), text);
        return wire;
      }
      async function finish(wire: string, answer: string) {
        const root = randomUUID();
        const row = (type: string, uuid: string, parentUuid: string | null, offset: number, message: unknown) => ({
          type, uuid, parentUuid, message, sessionId: nativeId, cwd: f.directory, isSidechain: false,
          timestamp: new Date(now + offset).toISOString(),
        });
        host.advance('working', { observedAt: now + 200 });
        const rows = [row('user', root, null, 100, { role: 'user', content: wire }),
          row('assistant', randomUUID(), root, 300, { id: randomUUID(), role: 'assistant', stop_reason: 'end_turn',
            content: [{ type: 'text', text: answer }] })];
        appendFileSync(path, rows.map(line => JSON.stringify(line)).join('\n') + '\n');
        host.advance('done', { observedAt: now + 500, turn: 1 });
        await session.refresh();
      }
      return { key, host, assertSubmit, finish };
    }
    const sender = await tui(a.nativeId);
    const target = await tui(b.nativeId);
    const body = ('中'.repeat(21) + '\n').repeat(127) + '\n' + '尾'.repeat(21);
    const answer = body.replaceAll('中', '答');
    assert.equal(Buffer.byteLength(body), 8192);
    f.delivery.send({ ...message, from: sender.key, to: target.key, text: body, expectsReply: true });
    await until(t, () => f.delivery.query({ id: message.id })[0].accepted);
    await target.finish(target.assertSubmit(message.id, body), answer);
    const { completion } = await until(t, () => f.delivery.query({ id: message.id, status: 'completed' })[0]);
    f.delivery.send({ id: 'reply', from: target.key, to: sender.key, replyTo: message.id,
      source: { openId: completion!.openId, cursor: completion!.cursor } });
    await until(t, () => f.delivery.query({ id: 'reply' })[0].accepted);
    await sender.finish(sender.assertSubmit('reply', answer), '收到');
    await until(t, () => f.delivery.query({ id: 'reply', status: 'completed' })[0]);
    sender.host.advance('idle', { observedAt: now + 600 });
    f.delivery.send({ id: 'oversized', from: target.key, to: sender.key, text: '中'.repeat(21_846) });
    const failed = await until(t, () => f.delivery.query({ id: 'oversized', status: 'failed' })[0]);
    assert.equal(failed.reason, 'unsupported prompt text');
    assert.equal(failed.attempts.length, 1);
    assert.equal(sender.host.writes.length, 2);
  });

  test('invariant [persistence] delayed holder acceptance is distinct from a TUI turn start', testOptions, async t => {
    const f = fixture(t, { confirmMs: 10 });
    const target = { ...b, runtime: 'tui' };
    const agent = scriptedSession(b.nativeId, { write: () => ({
      kind: 'rejected', code: 'runtime_refused', reason: 'holder receipt pending',
    }) });
    const session = { ...agent.session, openId: agent.openId,
      nativeStatus: () => ({ state: 'idle', historicalGap: false, closed: false }),
      inputStatus: () => undefined,
      resolveInput: () => { throw new Error('unexpected manual resolution'); },
      promptVerified: agent.promptVerified,
    } satisfies Pick<TuiSession, 'openId' | 'nativeStatus' | 'resolveInput' | 'promptVerified' | 'inputStatus'>;
    await attach(f, target, { ...agent, session });
    f.delivery.send({ ...message, to: target });
    const unresolved = await until(t, () => f.delivery.query({ status: 'stalled' })[0]);
    const [attempt] = unresolved.attempts;
    agent.kernel.frame({ type: 'tui/input', events: [], native: { evidence: {
      inputId: attempt.inputId, requestOpenId: agent.openId, stages: ['input_accepted'], enter: 'unknown',
    } } });
    const accepted = await until(t, () => f.delivery.query()[0].accepted);
    assert.equal(accepted.inputId, attempt.inputId);
    assert.equal(f.delivery.query()[0].started, undefined);
    agent.run(attempt.inputId, message.text);
    await until(t, () => f.delivery.query({ status: 'completed' })[0]);
    await until(t, () => f.events.some(event => event.type === 'completed'));
    assert.deepEqual(f.events.map(event => event.type), ['queued', 'stalled', 'input_accepted', 'turn_started', 'completed']);
    assert.equal(agent.writes.length, 1);
  });

  for (const action of ['cancel', 'close'] as const) test(`stalled FIFO survives restart and manual ${action} releases the tail`, testOptions, async t => {
    const events: DeliveryEvent[] = [];
    let reopened = false;
    const f = fixture(t, { confirmMs: 20, longQueueMs: 60, onEvent: event => {
      events.push(event);
      if (event.type === 'stalled' && !reopened) throw new Error('notification endpoint unavailable');
    } });
    const agent = scriptedSession(b.nativeId);
    await attach(f, b, agent);
    f.delivery.send(message);
    f.delivery.send({ ...message, id: 'tail', text: '次封' });
    const queued = await until(t, () => {
      const [record] = f.delivery.query({ id: 'tail' });
      return record.blockedBy === message.id && record;
    });
    assert.equal(queued.blockedBy, message.id);
    assert.equal(queued.attempts.length, 0);
    const escalation = await until(t, () => events.find(event => event.type === 'stalled'));
    assert.equal(escalation.record.reason, 'confirmation_pending');
    assert.equal(escalation.record.status, 'stalled');
    assert.ok(escalation.record.stalledAt);
    const [attempt] = escalation.record.attempts;
    assert.equal(agent.writes.length, 1);

    const replayFrom = events.length;
    await f.reopen();
    reopened = true;
    f.delivery.bind({ ...b, openId: agent.openId }, agent.session);
    assert.deepEqual(f.delivery.query({ id: message.id })[0], escalation.record);
    assert.equal(f.delivery.query({ id: 'tail' })[0].blockedBy, message.id);
    const replay = await until(t, () => events.slice(replayFrom).find(event => event.type === 'stalled'));
    assert.deepEqual(replay, escalation);
    const aged = await until(t, () => events.find(event => event.id === 'tail' && event.type === 'long-queue'));
    assert.equal(aged.record.blockedBy, message.id);
    assert.ok(aged.at >= queued.queuedAt + 60);
    assert.equal(agent.writes.length, 1);

    const disposition = { action, inputId: attempt.inputId, reason: '工单已由值班员核对' };
    assert.equal(f.delivery.applyDisposition(message.id, { ...disposition, inputId: 'stale-attempt' }), false);
    assert.throws(() => f.delivery.applyDisposition(message.id, { ...disposition, reason: ' ' }), TypeError);
    assert.equal(f.delivery.applyDisposition(message.id, disposition), true);
    assert.equal(f.delivery.applyDisposition(message.id, disposition), false);
    agent.run(attempt.inputId, attempt.prompt);
    const tail = await until(t, () => agent.writes[1]);
    agent.run(tail.inputId, tail.input);
    await until(t, () => f.delivery.query({ id: 'tail', status: 'completed' })[0]);
    const status = action === 'cancel' ? 'cancelled' : 'closed';
    const handled = await until(t, () => events.find(event => event.type === status));
    await f.reopen();
    const [original] = f.delivery.query({ id: message.id });
    assert.equal(original.status, status);
    assert.deepEqual(original.disposition, { ...disposition, at: handled.record.disposition!.at });
    assert.ok(original.disposition!.at >= escalation.at);
    assert.equal(original.completion, undefined);
    assert.equal(original.started, undefined);
    assert.equal(original.attempts.length, 1);
    assert.equal(f.delivery.query({ id: 'tail' })[0].blockedBy, undefined);
    assert.deepEqual(agent.writes.map(write => write.input), [message.text, '次封']);
    assert.ok(events.filter(event => event.type === 'stalled').every(event => event.eventId === escalation.eventId));
    assert.ok(events.every(event => event.id !== message.id || !['turn_started', 'completed'].includes(event.type)));
  });

  test('invariant [persistence] SIGKILL after native write preserves the frozen attempt and recovers a late receipt', testOptions, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'cube-mail-crash-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const child = spawn(process.execPath, [import.meta.filename, directory], { stdio: ['ignore', 'ignore', 'inherit'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    assert.deepEqual(await once(child, 'exit'), [null, 'SIGKILL']);
    const history = openHist(join(directory, 'history.sqlite'));
    const delivery = createCubeDelivery({ directory, history, confirmMs: 10 });
    t.after(async () => { await delivery.close(); history.close(); });
    const record = delivery.query({ id: message.id })[0];
    const [attempt] = record.attempts;
    assert.equal(record.status, 'pending');
    assert.ok(attempt.baseline.cursor >= 0);
    assert.equal(readFileSync(join(directory, 'native.log'), 'utf8'), attempt.inputId + '\n');
    const agent = scriptedSession(b.nativeId, { complete: true });
    const key = { ...b, openId: agent.openId };
    await history.attach(agent.session, key);
    delivery.bind(key, agent.session);
    await until(t, () => delivery.query({ status: 'verifying' })[0]?.reason === 'incarnation_replaced');
    delivery.send({ ...message, id: 'after', text: '后发' });
    agent.finish(undefined, attempt.inputId);
    assert.equal(agent.writes.length, 0);
    agent.run(attempt.inputId, attempt.prompt);
    await until(t, () => delivery.query({ status: 'completed' }).length === 2);
    assert.equal(delivery.query({ id: message.id })[0].completion?.inputId, attempt.inputId);
    assert.deepEqual(agent.writes.map(write => write.input), ['后发']);
    assert.equal(readFileSync(join(directory, 'native.log'), 'utf8').trim().split('\n').length, 1);
  });

  test('invariant [retry] persisted refusal retries with a new ID and makes exhaustion visible', testOptions, async t => {
    const f = fixture(t, { retryMs: 220, maxRetries: 1 });
    const script = { complete: true, before: ({ input }: { input: string }) => input === '失败' ? busy : undefined };
    const first = scriptedSession(b.nativeId, script);
    const detach = await attach(f, b, first);
    f.delivery.send({ ...message, id: 'fail', text: '失败' });
    await until(t, () => f.delivery.query({ id: 'fail', status: 'queued' })[0]?.attempts.length === 1);
    detach();
    await f.reopen();
    const agent = scriptedSession(b.nativeId, script);
    await attach(f, b, agent);
    f.delivery.send(message);
    const failed = await until(t, () => {
      const record = f.delivery.query({ id: 'fail' })[0];
      assert.notEqual(record.reason, 'incarnation_replaced', 'the persisted zero-write refusal releases the old reservation');
      return record.status === 'failed' && record;
    });
    await until(t, () => f.delivery.query({ status: 'completed' })[0]);
    assert.equal(failed.reason, busy.reason);
    assert.equal(new Set(failed.attempts.map(attempt => attempt.inputId)).size, 2);
    assert.notEqual(failed.attempts[0].baseline.openId, failed.attempts[1].baseline.openId);
    assert.equal(first.writes.length, 0);
    assert.deepEqual(agent.writes.map(write => write.input), [message.text]);
    await until(t, () => f.events.some(event => event.id === 'fail' && event.type === 'failed'));
  });

  for (const afterRefusal of [false, true]) test(`invariant [retry] old receipt wins ${afterRefusal ? 'after another refusal' : 'at the write fence'}`, testOptions, async t => {
    const f = fixture(t, { retryMs: 160 });
    const agent = scriptedSession(b.nativeId, { durable: true, before: ({ kind }) => {
      if (kind !== 'prompt' || !afterRefusal) return;
      agent.run(agent.writes[0].inputId, message.text);
      return unsupported;
    } });
    agent.start(undefined, 'previous');
    await attach(f, b, agent);
    f.delivery.send(message);
    const [first] = await until(t, () => agent.writes.length > 0 && agent.writes);
    agent.finish(undefined, 'previous');
    agent.frame([{ kind: 'input_dropped', inputId: first.inputId, reason: 'turn_interrupted' }]);
    await until(t, () => f.delivery.query({ status: 'queued' })[0]?.retryAt);
    if (!afterRefusal) agent.run(first.inputId, message.text);
    const done = await until(t, () => f.delivery.query({ status: 'completed' })[0]);
    assert.equal(done.completion?.inputId, first.inputId);
    assert.equal(done.attempts.length, afterRefusal ? 2 : 1);
    assert.equal(agent.writes.length, 1);
    assert.equal(agent.calls.length, afterRefusal ? 2 : 1);
  });

  test('invariant [retry] a Hist gap fences retry and a standalone user echo cannot complete a turn', testOptions, async t => {
    const f = fixture(t, { retryMs: 220 });
    const agent = scriptedSession(b.nativeId, { before: () => busy });
    await attach(f, b, agent);
    f.delivery.send(message);
    const saved = await until(t, () => f.delivery.query({ status: 'queued' })[0]?.attempts[0]);
    const db = new DatabaseSync(f.path);
    db.prepare('UPDATE entries SET body = ? WHERE cursor = ? AND native_id = ?').run(Buffer.from('corrupt'), saved.baseline.cursor + 1, b.nativeId);
    db.close();
    await f.reopen();
    f.delivery.bind({ ...b, openId: agent.openId }, agent.session);
    await until(t, () => f.delivery.query({ status: 'verifying' })[0]?.reason === 'history_gap');
    // Same text, missing ID; exact ID from a child; and a root echo with a
    // shared span still supply no attributable root turn.
    agent.frame([{ kind: 'user_message', input: message.text, evidence: 'conversation' }], 'external');
    agent.kernel.frame({ type: 'child', native: {}, events: [{ kind: 'turn_active', inputId: saved.inputId }] }, { agentPath: ['child'] });
    agent.start(undefined, 'external');
    agent.frame([{ kind: 'user_message', inputId: saved.inputId, input: message.text, evidence: 'acknowledged' }], 'external');
    agent.finish(undefined, 'external');
    await until(t, () => f.delivery.query()[0].observed);
    assert.equal(f.delivery.query()[0].completion, undefined);
    assert.equal(f.delivery.query()[0].started, undefined);
    assert.equal(agent.calls.length, 1);
    assert.equal(agent.writes.length, 0);
  });
}
