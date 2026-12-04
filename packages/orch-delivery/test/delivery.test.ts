import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Session } from '@botiverse/oar';
import { openHist } from '@loom/cube-hist';
import { connectStructuredMail, dispatchSessionAddress, OrchestrationDb, type OrchEvent } from '@loom/orch-core';
import { claudeProfile, createTuiSession, MockPtyHost } from 'agent-tui-runtime';
import { cubeMailTransport } from '../index.mjs';
import { scriptedSession } from './scripted.ts';

const key = { runtime: 'scripted', nativeId: 'B' };
const options = { timeout: 7_000 };

async function until<T>(t: TestContext, read: () => T | false | undefined): Promise<T> {
  for (;;) {
    const value = read();
    if (value) return value;
    await delay(5, undefined, { signal: t.signal });
  }
}

function fixture(directory: string) {
  const db = new OrchestrationDb(join(directory, 'mail.sqlite'));
  const history = openHist(join(directory, 'hist.sqlite'));
  const closer = new Set<() => Promise<unknown>>();
  return {
    db, history,
    events: (id = 'mail') => db.events.read().filter(event => event.objectId === id),
    async attach(agent: { session: Session; openId: string }, address = key, timeout = 100,
      onError: (error: unknown) => void = error => { throw error; }) {
      const binding = { ...address, openId: agent.openId };
      const detach = await history.attach(agent.session, binding);
      const stop = connectStructuredMail(db, cubeMailTransport(history, { key: binding, session: agent.session }, timeout),
        { confirmMs: 1_000, retryMs: 20, onError });
      const close = async () => { detach(); closer.delete(close); await stop(); };
      closer.add(close);
      return close;
    },
    async close() { await Promise.all([...closer].map(close => close())); history.close(); db.close(); },
  };
}

function insert(db: OrchestrationDb, address = key, body = '工作正文') {
  const from = dispatchSessionAddress({ runtime: 'scripted', nativeId: 'A' });
  const run = db.createRun({ objective: '邮件', coordinatorHandle: dispatchSessionAddress(address) });
  return db.insertMessage({ id: 'mail', runId: run.id, from, to: `run:${run.id}`, subject: '请求', body });
}

function directoryFor(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'orch-mail-cube-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const types = (rows: OrchEvent[]) => rows.filter(event => event.type !== 'mail.queued').map(event => event.type);

const crashDir = process.argv[2];
if (crashDir) {
  const f = fixture(crashDir);
  const message = insert(f.db);
  const agent = scriptedSession(key.nativeId, { write: ({ inputId }) => {
    assert.equal(f.db.getStructuredMailSend(message.to_handle, message.id)?.operation_id, inputId);
    appendFileSync(join(crashDir, 'native.log'), inputId, { flush: true });
    if (process.argv[3] === 'no-receipt') process.kill(process.pid, 'SIGKILL');
    setImmediate(() => process.kill(process.pid, 'SIGKILL'));
  } });
  await f.attach(agent);
} else {
  test('durable queue records acceptance, consumption, start and final-answer completion separately', options, async t => {
    const f = fixture(directoryFor(t));
    t.after(f.close);
    const agent = scriptedSession(key.nativeId, { durable: true });
    agent.start(undefined, 'other');
    await f.attach(agent);
    insert(f.db);
    await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
    const [{ inputId, input, kind }] = agent.writes;
    assert.equal(kind, 'queue');
    assert.equal(f.db.getMessageById('mail')?.read, 0);
    agent.frame([{ kind: 'user_message', inputId, input, evidence: 'conversation' }]);
    await until(t, () => f.events().find(e => e.type === 'mail.received'));
    assert.equal(f.db.getMessageById('mail')?.read, 1);
    assert.deepEqual(types(f.events()), ['mail.accepted', 'mail.received']);
    agent.start(inputId);
    await until(t, () => f.events().find(e => e.type === 'turn.started'));
    agent.frame([{ kind: 'text_delta', phase: 'commentary', messageId: 'comment', text: '过程' },
      { kind: 'text_delta', phase: 'final_answer', messageId: 'final', text: '只取最终答复' }], inputId);
    agent.finish(inputId);
    await until(t, () => f.events().find(e => e.type === 'turn.completed'));
    assert.deepEqual(types(f.events()), ['mail.accepted', 'mail.received', 'turn.started', 'turn.completed']);
    assert.ok(f.events().filter(e => e.attemptId).every(event => event.attemptId === inputId));
    const end = f.events().at(-1) as OrchEvent & { evidence: { finalAnswer: string } };
    assert.equal(end.evidence.finalAnswer, '只取最终答复');
  });

  test('invariant [retry] a native queue drop returns an accepted input to the mailbox', options, async t => {
    const f = fixture(directoryFor(t));
    t.after(f.close);
    const agent = scriptedSession(key.nativeId, { durable: true });
    agent.start(undefined, 'unrelated');
    await f.attach(agent);
    const message = insert(f.db);
    const first = await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
    assert.ok(first.attemptId);
    agent.frame([{ kind: 'input_dropped', inputId: first.attemptId, reason: 'turn_interrupted' }]);
    agent.finish(undefined, 'unrelated');
    const second = await until(t, () => agent.writes[1]);
    assert.notEqual(second.inputId, first.attemptId);
    assert.equal(f.db.getStructuredMailSend(message.to_handle, message.id)?.operation_id, second.inputId);
    assert.equal(f.events().find(e => e.type === 'mail.stalled')?.attemptId, first.attemptId);
    agent.run(second.inputId, second.input);
    await until(t, () => f.events().some(e => e.type === 'turn.completed'));
    assert.deepEqual(f.events().filter(e => e.type === 'mail.received').map(e => e.attemptId), [second.inputId]);
  });

  test('replays exact Hist evidence after SIGKILL without sending the reserved input again', options, async t => {
    const directory = directoryFor(t);
    const child = spawnSync(process.execPath, [import.meta.filename, directory], { encoding: 'utf8', timeout: 3_000 });
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    const f = fixture(directory);
    t.after(f.close);
    const id = readFileSync(join(directory, 'native.log'), 'utf8');
    const message = f.db.getMessageById('mail')!;
    const reservation = f.db.getStructuredMailSend(message.to_handle, 'mail');
    assert.equal(reservation?.operation_id, id);
    const agent = scriptedSession(key.nativeId);
    await f.attach(agent);
    const event = await until(t, () => f.events().find(row => row.type === 'mail.accepted'));
    assert.equal(event.attemptId, id);
    assert.equal(agent.calls.length, 0);
    assert.equal(f.db.getMessageById('mail')?.read, 0);
  });

  test('a crash after a possible write with no receipt holds the old operation for review', options, async t => {
    const directory = directoryFor(t);
    const child = spawnSync(process.execPath, [import.meta.filename, directory, 'no-receipt'],
      { encoding: 'utf8', timeout: 3_000 });
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    const f = fixture(directory);
    t.after(f.close);
    const inputId = readFileSync(join(directory, 'native.log'), 'utf8');
    const agent = scriptedSession(key.nativeId);
    await f.attach(agent);
    const event = await until(t, () => f.events().find(row => row.type === 'mail.stalled'));
    assert.equal(event.attemptId, inputId);
    assert.equal(agent.calls.length, 0);
    assert.deepEqual(types(f.events()), ['mail.stalled']);
  });

  test('PTY full paste and Enter deliver 8 KiB Chinese text and native final answer', options, async t => {
    const directory = directoryFor(t);
    const f = fixture(directory);
    t.after(f.close);
    const address = { ...key, runtime: 'tui' };
    const path = join(directory, 'transcript.jsonl');
    const now = Date.now();
    writeFileSync(path, '');
    const host = new MockPtyHost({ coreId: 'mail', address: key.nativeId, createdMs: now, pid: 1,
      programEpoch: 'fixture', nativeId: key.nativeId, profile: 'claude', cwd: directory }, path, { observedAt: now });
    const session = createTuiSession(host, claudeProfile, { now: () => now, pollMs: 60_000 });
    t.after(() => session.dispose());
    await f.attach({ session, openId: session.openId }, address);
    const text = ('中'.repeat(21) + '\n').repeat(127) + '\n' + '尾'.repeat(21);
    assert.equal(Buffer.byteLength(text), 8192);
    insert(f.db, address, text);
    const accepted = await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
    assert.deepEqual(host.writes.map(write => write.kind), ['paste', 'submit']);
    const submitted = host.writes[1].text!;
    assert.equal(submitted, host.writes[0].text);
    assert.match(submitted.split('\n')[0], new RegExp(`input=${accepted.attemptId} `));
    assert.equal(submitted.split('\n').slice(2).join('\n'), text);
    assert.equal(f.db.getMessageById('mail')?.read, 0);
    const root = randomUUID();
    const row = (type: string, uuid: string, parentUuid: string | null, offset: number, message: unknown) => ({
      type, uuid, parentUuid, message, sessionId: key.nativeId, cwd: directory, isSidechain: false,
      timestamp: new Date(now + offset).toISOString(),
    });
    host.advance('working', { observedAt: now + 200 });
    appendFileSync(path, [
      row('user', root, null, 100, { role: 'user', content: submitted }),
      row('assistant', randomUUID(), root, 300, { id: randomUUID(), role: 'assistant', stop_reason: 'end_turn',
        content: [{ type: 'text', text: '已办' }] }),
    ].map(line => JSON.stringify(line)).join('\n') + '\n');
    host.advance('done', { observedAt: now + 500, turn: 1 });
    await session.refresh();
    const end = await until(t, () => f.events().find(e => e.type === 'turn.completed')) as OrchEvent & {
      evidence: { finalAnswer: string }
    };
    assert.equal(end.evidence.finalAnswer, '已办');
    assert.deepEqual(types(f.events()), ['mail.accepted', 'mail.received', 'turn.started', 'turn.completed']);
  });

  for (const scenario of ['zero', 'partial', 'unknown', 'possible-enter', 'timeout'] as const) {
    test(`PTY ${scenario}: retries only confirmed zero paste and zero Enter`, options, async t => {
      const f = fixture(directoryFor(t));
      t.after(f.close);
      let calls = 0;
      const target = { ...key, runtime: 'tui' };
      const agent = scriptedSession(key.nativeId, { before: () => {
        if (++calls > 1) return;
        const paste = scenario === 'possible-enter' ? 'full' : scenario === 'timeout' ? 'unknown' : scenario;
        const submit = scenario === 'possible-enter' ? 'unknown' : 'zero';
        return { kind: 'rejected', code: 'runtime_refused', reason: scenario,
          native: { write: { paste: { outcome: paste }, submit: { outcome: submit } } } };
      } });
      const session = { ...agent.session, openId: agent.openId,
        promptVerified: scenario === 'timeout' ? () => { calls++; return new Promise<never>(() => {}); } : agent.promptVerified,
        nativeStatus: () => ({ state: 'idle' }),
        inputStatus: () => undefined,
        resolveInput: () => { throw new Error('unexpected TUI disposition'); },
      };
      const unbind = await f.attach({ session, openId: agent.openId }, target);
      const message = insert(f.db, target);
      const first = await until(t, () => f.db.getStructuredMailSend(message.to_handle, message.id));
      if (scenario === 'zero') {
        const event = await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
        assert.equal(calls, 2);
        assert.notEqual(event.attemptId, agent.calls[0].inputId);
      } else {
        await until(t, () => f.events().find(e => e.type === 'mail.stalled'));
        await unbind();
        await f.attach({ session, openId: agent.openId }, target);
        await delay(80, undefined, { signal: t.signal });
        assert.equal(f.db.getStructuredMailSend(message.to_handle, message.id)?.operation_id, first.operation_id);
        assert.equal(calls, 1);
      }
    });
  }

  test('binding a Run wakes its existing Cube session for queued mail', options, async t => {
    const f = fixture(directoryFor(t));
    t.after(f.close);
    const agent = scriptedSession(key.nativeId);
    await f.attach(agent);
    const mail = insert(f.db, { ...key, nativeId: 'not-attached' });
    await delay(50, undefined, { signal: t.signal });
    assert.equal(agent.calls.length, 0);
    f.db.bindRun({ runId: mail.run_id, coordinatorHandle: dispatchSessionAddress(key) });
    await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
    assert.equal(agent.writes.length, 1);
  });

  test('failed draft recovery stalls the recipient until the held mail is reconciled', options, async t => {
    const f = fixture(directoryFor(t));
    t.after(f.close);
    const agent = scriptedSession(key.nativeId, { before: () => agent.calls.length === 1 ? {
      kind: 'rejected', code: 'runtime_refused', reason: 'submit_preflight_failed_draft_unconfirmed',
      native: { write: { paste: { outcome: 'full' }, submit: { outcome: 'zero' } } },
    } : undefined });
    const errors: unknown[] = [];
    f.db.db.exec(`CREATE TRIGGER reject_stall BEFORE INSERT ON orch_events
      WHEN json_extract(NEW.value, '$.type') = 'mail.stalled'
      BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END`);
    const stopFirst = await f.attach(agent, key, 100, error => errors.push(error));
    const first = insert(f.db);
    await until(t, () => errors.length > 0);
    await stopFirst();
    assert.deepEqual(types(f.events()), []);
    f.db.db.exec('DROP TRIGGER reject_stall');
    const detach = await f.attach(agent);
    const stalled = await until(t, () => f.events().find(e => e.type === 'mail.stalled'));
    assert.equal(stalled.status, 'stalled');
    assert.equal(stalled.reason, 'submit_preflight_failed_draft_unconfirmed');
    await detach();
    const other = { ...key, nativeId: 'other-recipient' };
    const otherAgent = scriptedSession(other.nativeId);
    const otherRun = f.db.createRun({ objective: 'other', coordinatorHandle: dispatchSessionAddress(other) });
    for (const [id, runId, to] of [['next', first.run_id, first.to_handle], ['other', otherRun.id, `run:${otherRun.id}`]]) {
      f.db.insertMessage({ id, runId, from: first.from_handle, to, subject: id });
    }
    await f.attach(agent);
    await f.attach(otherAgent, other);
    await until(t, () => otherAgent.writes[0]);
    assert.equal(agent.calls.length, 1);
    assert.equal(f.db.getMessageById('next')?.delivered_at, null);

    agent.run(agent.calls[0].inputId, agent.calls[0].input);
    await until(t, () => f.events('next').find(e => e.type === 'mail.accepted'));
    assert.equal(f.events().filter(e => e.type === 'mail.stalled').length, 1);
    assert.equal(f.db.getMessageById(first.id)?.read, 1);
  });

  test('approval admission refusal leaves mail unread and unaccepted', options, async t => {
    const directory = directoryFor(t);
    const f = fixture(directory);
    const address = { ...key, runtime: 'tui' };
    const path = join(directory, 'transcript.jsonl');
    writeFileSync(path, '');
    const host = new MockPtyHost({ coreId: 'mail', address: key.nativeId, createdMs: 1, pid: 1,
      programEpoch: 'fixture', nativeId: key.nativeId, profile: 'agy', cwd: directory }, path);
    const session = createTuiSession(host, { id: 'agy', decode: () => null });
    const binding = { ...address, openId: session.openId };
    const detach = await f.history.attach(session, binding);
    const transport = cubeMailTransport(f.history, { key: binding, session });
    let refused: string | undefined;
    const stop = connectStructuredMail(f.db, { ...transport, send(attempt) {
      if (!refused) host.advance('blocked', { approval: { summary: 'git status' } });
      return transport.send(attempt);
    } }, { retryMs: 20, onRefused: inputId => { refused = inputId; } });
    t.after(async () => { detach(); await stop(); await session.dispose(); await f.close(); });
    const message = insert(f.db, address);
    const first = await until(t, () => refused);
    assert.equal(transport.available(), false);
    assert.equal(host.writes.length, 0);
    assert.deepEqual(types(f.events()), []);
    assert.equal(f.db.getMessageById(message.id)?.delivered_at, null);
    assert.equal(f.db.getMessageById(message.id)?.read, 0);
    assert.equal(f.db.getStructuredMailSend(message.to_handle, message.id), undefined);

    host.advance('idle', { approval: undefined });
    const accepted = await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
    assert.notEqual(accepted.attemptId, first);
    assert.deepEqual(host.writes.map(write => write.kind), ['paste', 'submit']);
  });

  test('rolls back mailbox acceptance if its outbox write fails', options, async t => {
    const f = fixture(directoryFor(t));
    t.after(f.close);
    const failures: unknown[] = [];
    const agent = scriptedSession(key.nativeId);
    f.db.db.exec(`CREATE TRIGGER reject_receipt BEFORE INSERT ON orch_events
      WHEN json_extract(NEW.value, '$.type') = 'mail.accepted'
      BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END`);
    await f.attach(agent, key, 100, error => failures.push(error));
    insert(f.db);
    await until(t, () => failures.length > 0);
    assert.equal(f.db.getMessageById('mail')?.delivered_at, null);
    assert.deepEqual(types(f.events()), []);
    f.db.db.exec('DROP TRIGGER reject_receipt');
    agent.frame([]);
    const event = await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
    assert.equal(event.attemptId, agent.writes[0].inputId);
    assert.equal(agent.writes.length, 1);
    assert.ok(f.db.getMessageById('mail')?.delivered_at);
  });

  test('reopened PTY attributes delayed consumption only to the old input and openId', options, async t => {
    const f = fixture(directoryFor(t));
    t.after(f.close);
    const target = { ...key, runtime: 'tui' };
    const old = scriptedSession(key.nativeId);
    const detach = await f.attach(old, target);
    insert(f.db, target);
    const first = await until(t, () => f.events().find(e => e.type === 'mail.accepted'));
    await detach();
    const replacement = scriptedSession(key.nativeId);
    await f.attach(replacement, target);
    const stalled = await until(t, () => f.events().find(e => e.type === 'mail.stalled'));
    assert.equal(stalled.reason, 'incarnation_replaced');
    const late = (requestOpenId: string) => replacement.kernel.frame({ type: 'tui/input-attributed', events: [],
      native: { evidence: { requestOpenId, inputId: first.attemptId, receipt: {}, stages: ['input_accepted', 'turn_started'] } } });
    late(replacement.openId);
    await delay(65, undefined, { signal: t.signal });
    assert.equal(f.db.getMessageById('mail')?.read, 0);
    late(old.openId);
    const event = await until(t, () => f.events().find(e => e.type === 'turn.started'));
    assert.equal(event.attemptId, first.attemptId);
    assert.equal(event.openId, old.openId);
    assert.equal(f.db.getMessageById('mail')?.read, 1);
    assert.equal(replacement.calls.length, 0);
  });

  test('old consumer completion cannot mark the replacement generation’s mail read', options, async t => {
    const f = fixture(directoryFor(t));
    t.after(f.close);
    const old = scriptedSession(key.nativeId);
    await f.attach(old);
    const message = insert(f.db);
    const sent = await until(t, () => old.writes[0]);
    const nextKey = { ...key, nativeId: 'replacement' };
    const next = scriptedSession(nextKey.nativeId);
    const rebound = f.db.bindRun({ runId: message.run_id, coordinatorHandle: dispatchSessionAddress(nextKey) })!;
    old.run(sent.inputId, sent.input);
    const completion = await until(t, () => f.events().find(e => e.type === 'turn.completed'));
    assert.notEqual(completion.generation, rebound.consumer_generation);
    assert.equal(completion.attemptId, sent.inputId);
    assert.equal(f.db.getMessageById(message.id)?.read, 0);
    // A mail accepted under the old generation can remain delivered. A new explicit take still sees it.
    assert.equal(f.db.getUnreadMessages(message.to_handle)[0]?.id, message.id);
    const nextMail = f.db.insertMessage({ id: 'next', runId: message.run_id, from: message.from_handle,
      to: message.to_handle, subject: 'next' });
    await f.attach(next, nextKey);
    const accepted = await until(t, () => f.events(nextMail.id).find(e => e.type === 'mail.accepted'));
    assert.equal(accepted.generation, rebound.consumer_generation);
    assert.notEqual(accepted.attemptId, sent.inputId);
  });
}
