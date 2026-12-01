import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { spawnSync } from '../fixtures/test-process.mjs';
import { createChannels, findNativeInput } from '../lib/agent-delivery/channel.mjs';
import { createAgentDelivery } from '../lib/agent-delivery/index.mjs';
import { createAgentReminders } from '../lib/agent-reminders/index.mjs';
import { readReply } from '../lib/agent-state/transcript.mjs';

async function until(predicate, ms = 8_000) {
  const deadline = Date.now() + ms;
  do {
    const result = predicate();
    if (result) return result;
    await delay(10);
  } while (Date.now() < deadline);
}

function stateForFixture() {
  const row = { address: 't1', state: 'done', cli: 'codex', source: 'hc', sessionId: 'fixture-session',
    seq: 1, turn: 5, observedAt: Date.now() };
  const listeners = new Set();
  return {
    snapshot: () => [row],
    subscribe(listener) {
      listeners.add(listener);
      listener({ type: 'status', row });
      listener({ type: 'connected', source: 'hc' });
      return () => listeners.delete(listener);
    },
    advance() {
      row.seq++;
      row.turn++;
      row.observedAt = Date.now();
      for (const listener of listeners) listener({ type: 'status', row });
    },
    readReply(_address, { path, ...criteria }) {
      return readReply('codex', path, criteria);
    },
  };
}

function fixture(t, { crash = false, confirmMs = 10_000 } = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'loom-delivery-accept-')));
  const hcBinary = join(directory, 'hc');
  const path = join(directory, 'rollout-delivery-accept.jsonl');
  const wire = join(directory, 'writes.ndjson');
  const crashFlag = join(directory, 'kill-before-native-input');
  const binding = { path, sessionId: 'fixture-session', complete: true };
  writeFileSync(wire, '');
  writeFileSync(path, '{"type":"session_meta"}\n');
  if (crash) writeFileSync(crashFlag, '');
  writeFileSync(hcBinary, `#!${process.execPath}
const { appendFileSync, existsSync, unlinkSync } = require('node:fs');
if (existsSync(${JSON.stringify(crashFlag)})) {
  unlinkSync(${JSON.stringify(crashFlag)});
  process.kill(process.ppid, 'SIGKILL');
  process.exit(0);
}
appendFileSync(${JSON.stringify(wire)}, JSON.stringify(process.argv.at(-1)) + '\\n');
console.log(JSON.stringify({ turn: 1234 }));
`, { mode: 0o700 });
  const options = { directory, hcBinary, confirmMs, transportTimeoutMs: 3_000, retryMs: 15,
    transcriptCheckMs: 15 };
  const events = [];
  const state = stateForFixture();
  let delivery;
  t.after(async () => {
    await delivery?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    options, directory, binding, state, events,
    start() {
      delivery = createAgentDelivery({ ...options, state,
        resolveTranscript: (_row, attempt) => ({ ...binding, complete: Date.now() >= attempt.until }),
        onEvent: event => { events.push(event); } });
      return delivery;
    },
    nativeReply(attempt, body) {
      const nativeTurn = 'turn-for-' + attempt.inputId;
      const write = payload => appendFileSync(path, JSON.stringify({ type: 'event_msg',
        timestamp: new Date().toISOString(), payload: { ...payload, turn_id: nativeTurn } }) + '\n');
      write({ type: 'task_started' });
      write({ type: 'user_message', message: attempt.prompt });
      write({ type: 'task_complete', last_agent_message: body });
      assert.equal(readReply('codex', path, {
        prompt: attempt.prompt, nativeTurn, sentAt: attempt.sentAt, doneAt: Date.now(),
      })?.text, body, 'fixture contains a complete native reply bound to this input');
    },
    writes: () => readFileSync(wire, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse),
  };
}

const message = (id, text) => ({ id, sender: 'worker', target: 't1', text, combine: false });

test('无头 steer 缺少事件绑定时仍可按已绑定会话的原生转录确认', async t => {
  const f = fixture(t);
  const target = 'oar:worker';
  const attempt = { inputId: 'steer-input', prompt: '追加内容\n\n[agent-delivery:steer-input]',
    steering: true, sentAt: Date.now(), until: Date.now() + 1_000,
    baseline: { source: 'oar', cli: 'codex', sessionId: f.binding.sessionId } };
  const session = { id: f.binding.sessionId, records: () => [] };
  const channels = createChannels({ sessions: new Map([[target, session]]),
    resolveTranscript: (_row, binding) => binding.sessionId === session.id && f.binding });
  const record = { target };
  assert.equal((await channels.inspect(record, attempt)).kind, 'absent');
  f.nativeReply(attempt, '收到追加内容');
  assert.equal((await channels.inspect(record, attempt)).kind, 'found');
});

for (const early of [true, false]) {
  test(early ? '原生回复早于 HC 回合帧时立即确认' : '原生回复晚于 HC 回合帧时保留相同输入绑定', async t => {
    const f = fixture(t);
    const delivery = f.start();
    const get = () => delivery.query({ id: 'result' })[0];
    delivery.send(message('result', '请回执本次结果'));
    const attempt = await until(() => {
      const current = get().attempts[0];
      return current?.transport === 'returned' && current;
    });
    assert.ok(attempt, '回执已返回，且没有被当作状态帧');
    assert.equal(get().status, 'pending');
    if (!early) f.state.advance();
    f.nativeReply(attempt, 'DONE fixture\n已接收本次结果。\nLeftovers & deviations: none');
    await until(() => get().reply, 1_000);
    assert.equal(get().status, 'delivered');
    assert.equal(get().reply?.inputId, attempt.inputId);
    if (early) f.state.advance();
    assert.equal(f.writes().length, 1);
    assert.ok(f.events.every(event => event.type !== 'undelivered'));
  });
}

test('SIGKILL 发生在原生写入前时先对账，然后恢复同一 ID 和后继队首', async t => {
  const f = fixture(t, { crash: true, confirmMs: 1_000 });
  const path = join(f.directory, 'pre-write-kill.mjs');
  writeFileSync(path, `
import { createAgentDelivery } from ${JSON.stringify(new URL('../lib/agent-delivery/index.mjs', import.meta.url).href)};
const state = (${stateForFixture.toString()})();
const delivery = createAgentDelivery({ ...${JSON.stringify(f.options)}, state });
delivery.send(${JSON.stringify(message('head', '尚未写入的结果'))});
delivery.send(${JSON.stringify(message('follower', '队首之后的结果'))});
`);
  const { error, status, signal } = spawnSync(process.execPath, [path], { stdio: 'inherit', timeout: 15_000 });
  assert.ifError(error);
  assert.deepEqual([status, signal], [null, 'SIGKILL']);
  assert.deepEqual(f.writes(), []);
  const delivery = f.start();
  const get = id => delivery.query({ id })[0];
  const [attempt] = get('head').attempts;
  assert.equal(attempt.transport, 'started');
  assert.equal(findNativeInput('codex', f.binding, attempt).kind, 'absent');
  assert.equal(get('follower').status, 'queued');
  const retry = await until(() => {
    const current = get('head').attempts[1];
    return current?.transport === 'returned' && current;
  });
  assert.ok(retry, '可信原生记录已证明缺失，应保留原 ID 重试一次');
  assert.ok(retry.sentAt >= attempt.until, '重试应等待原确认窗口关闭');
  assert.notEqual(retry.inputId, attempt.inputId);
  assert.deepEqual(f.writes(), [retry.prompt]);
  assert.ok(retry.prompt.startsWith('尚未写入的结果'));
  f.nativeReply(retry, '已确认恢复的队首');
  const next = await until(() => {
    const current = get('follower').attempts[0];
    return current?.transport === 'returned' && current;
  });
  assert.ok(next?.prompt.startsWith('队首之后的结果'));
  f.nativeReply(next, '已确认后继消息');
  await until(() => get('follower').reply);
  assert.deepEqual(delivery.query().map(record => [record.id, record.status, record.attempts.length]), [
    ['head', 'delivered', 2], ['follower', 'delivered', 1],
  ]);
  assert.deepEqual(f.writes(), [retry.prompt, next.prompt]);
});

test('关停投递写入者后用同一目录接续待确认和排队记录', async t => {
  const f = fixture(t);
  const previous = f.start();
  previous.send(message('pending', '已写入但待确认'));
  previous.send(message('queued', '交接期间仍排队'));
  const attempt = await until(() => {
    const current = previous.query({ id: 'pending' })[0].attempts[0];
    return current?.transport === 'returned' && current;
  });
  assert.ok(attempt);
  assert.equal(previous.query({ id: 'queued' })[0].status, 'queued');
  await previous.close();

  f.nativeReply(attempt, '已确认收到第一条');
  const successor = f.start();
  const record = id => successor.query({ id })[0];
  await until(() => record('pending').status === 'delivered');
  assert.equal(record('pending').attempts.length, 1);
  assert.equal(record('pending').status, 'delivered');
  const next = await until(() => {
    const current = record('queued').attempts[0];
    return current?.transport === 'returned' && current;
  });
  assert.ok(next);
  f.nativeReply(next, '已确认收到第二条');
  f.state.advance();
  await until(() => record('queued').status === 'delivered');
  assert.deepEqual(successor.query().map(item => [item.id, item.status, item.attempts.length]), [
    ['pending', 'delivered', 1],
    ['queued', 'delivered', 1],
  ]);
  assert.deepEqual(f.writes(), [attempt.prompt, next.prompt]);
});

test('投递和提醒 SQLite 在关闭旧写入者后接续，旧期限只生成一次提醒', async t => {
  let reminders;
  t.after(() => reminders?.close());
  const f = fixture(t);
  const directory = join(f.directory, 'reminders');
  let delivery = f.start();
  const startReminders = () => createAgentReminders({
    directory, state: f.state, delivery, repeatMs: [],
  });
  reminders = startReminders();
  assert.throws(() => startReminders(), /database is locked/);
  assert.throws(() => createAgentDelivery({ ...f.options, state: f.state }), /database is locked/);

  const todo = reminders.add({ owner: 't1', subject: '热交接期间到期', delayMs: 100 });
  reminders.close();
  await delivery.close();
  delivery = f.start();
  reminders = startReminders();
  assert.equal(reminders.show(todo.id).dueAt, todo.dueAt);
  const sent = await until(() => delivery.query()[0]?.attempts[0]?.transport === 'returned' && delivery.query()[0]);
  assert.ok(sent?.id.startsWith('agent-reminders:'));
  assert.equal(sent.sender, 'loom');
  assert.match(sent.text, /热交接期间到期/);
  f.state.advance();
  await until(() => delivery.query({ id: sent.id })[0].status === 'delivered');
  assert.equal(delivery.query({ id: sent.id })[0].status, 'delivered');
  reminders.done(todo.id, '已办理');
  reminders.close();
  await delivery.close();
  delivery = f.start();
  reminders = startReminders();
  assert.equal(reminders.list().count, 0);
  assert.equal(reminders.show(todo.id).status, 'done');
  assert.deepEqual(f.writes(), [sent.attempts[0].prompt]);
  assert.equal(delivery.query().length, 1);
});
