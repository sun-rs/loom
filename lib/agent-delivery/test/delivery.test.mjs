import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createAgentState } from 'agent-state';
import { createAgentDelivery } from '../index.mjs';

const node = process.execPath;
const address = 't1';
const tape = name => readFileSync(new URL(`../../agent-state/test/fixtures/${name}`, import.meta.url), 'utf8')
  .trim().split('\n').map(JSON.parse);
const settings = { confirmMs: 170, retryMs: 15, transportTimeoutMs: 3_000,
  transcriptCheckMs: 15, replyGraceMs: 750, readySettleMs: 5 };

async function until(predicate, description = '观察到预期事件', timeout = 8_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await delay(5);
  }
  assert.fail(description);
}

function expectCrash(script) {
  const { error, status, signal } = spawnSync(node, [script], { timeout: 15_000 });
  assert.ifError(error);
  assert.deepEqual([status, signal], [null, 'SIGKILL']);
}

function fakeState() {
  let row;
  let listener;
  let seq = 0;
  const state = {
    calls: [],
    snapshot: () => row ? [row] : [],
    subscribe(callback) {
      listener = callback;
      callback({ type: 'snapshot', rows: state.snapshot() });
      if (row) callback({ type: 'status', row });
      callback({ type: 'connected', source: 'hc' });
      return () => { listener = undefined; };
    },
    readReply(target, criteria) {
      state.calls.push({ target, ...criteria });
      return { text: 'FINAL', usage: null };
    },
    set(status, turn, fields = {}) {
      row = { address, source: 'hc', cli: 'codex', state: status, turn, seq: ++seq,
        since: Date.now(), observedAt: Date.now(), ...fields };
      listener?.({ type: 'status', row });
    },
  };
  return state;
}

function setup(t, overrides = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'agent-delivery-test-')));
  const hcBinary = join(directory, 'hc');
  const path = join(directory, 'rollout-test.jsonl');
  const wire = join(directory, 'wire.jsonl');
  const state = overrides.state ?? fakeState();
  const events = [];
  let delivery;
  writeFileSync(path, '{"type":"session_meta"}\n');
  writeFileSync(wire, '');
  writeFileSync(hcBinary, `#!${node}
const { appendFileSync, existsSync } = require('node:fs');
appendFileSync(${JSON.stringify(wire)}, JSON.stringify(process.argv.slice(2))+'\\n');
if (existsSync(${JSON.stringify(join(directory, 'crash'))})) process.kill(process.ppid, 'SIGKILL');
console.log(JSON.stringify({ turn: 9900, started: true }));
`, { mode: 0o700 });
  const config = { ...settings, directory, state, hcBinary, resolveTranscript: () => path,
    onEvent: event => { events.push(event); }, ...overrides };
  const start = () => (delivery = createAgentDelivery(config));
  const record = id => delivery.query({ id })[0];
  const calls = () => readFileSync(wire, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const send = (id, steer = false) => delivery.send({ id, sender: '测试', target: address, text: '回复 FINAL', steer, urgent: steer });
  const native = (attempt, prompt = attempt.prompt, time = Date.now()) => {
    writeFileSync(path, JSON.stringify({
      type: 'event_msg', timestamp: new Date(time).toISOString(),
      payload: { type: 'user_message', turn_id: '原生回合', message: prompt },
    }) + '\n', { flag: 'a' });
  };
  t.after(async () => { await delivery?.close(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, hcBinary, path, state, wire, config, events, start, record, calls, send, native };
}

test('working、blocked、error、closed 均保留普通消息，极短回合按状态事件的回合号确认', async t => {
  const h = setup(t);
  h.state.set('working', 3);
  h.start();
  h.send('short');
  for (const [status, kind] of [['blocked', 'permission'], ['blocked', 'question'], ['blocked', 'auth'],
    ['error', 'quota'], ['done', null]]) {
    h.state.set(status, 3, { kind, closed: status === 'done' });
    await delay(8);
    assert.equal(h.record('short').status, 'queued');
  }
  assert.equal(h.calls().length, 0);
  h.state.set('idle', 3);
  await until(() => h.record('short').attempts[0]?.transport === 'returned');
  assert.equal(h.record('short').status, 'pending');
  h.native(h.record('short').attempts[0]);
  h.state.set('done', 4);
  await until(() => h.record('short').reply);
  const sent = h.record('short');
  assert.deepEqual([sent.proof.kind, sent.proof.before.turn, sent.proof.after.turn], ['state', 3, 4]);
  assert.equal(h.state.calls[0].inputId, sent.attempts[0].inputId);
  assert.equal(h.state.calls[0].nativeTurn, '原生回合');
});

test('状态不变先报未送达，迟到的原生输入复核改判且只发送一次', async t => {
  const h = setup(t, { maxRetries: 2, resolveTranscript: () => h.available ? h.path : null });
  h.state.readReply = () => null;
  h.state.set('done', 7);
  h.start();
  h.send('late');
  await until(() => h.events.some(event => event.type === 'undelivered'));
  assert.equal(h.record('late').status, 'undelivered');
  const [attempt] = h.record('late').attempts;
  h.native(attempt, attempt.prompt, attempt.sentAt + 1);
  h.available = true;
  await until(() => h.record('late').status === 'delivered');
  assert.deepEqual(h.events.map(event => event.type), ['undelivered', 'delivered']);
  assert.equal(h.record('late').proof.kind, 'transcript');
  assert.equal(h.calls().length, 1);
});

test('原生输入和最终回复先于 HC 回合帧时立即记为送达', async t => {
  const h = setup(t, { confirmMs: 10_000 });
  h.state.set('done', 7);
  h.start();
  h.send('early');
  const attempt = await until(() => {
    const value = h.record('early').attempts[0];
    return value?.transport === 'returned' && value;
  });
  h.native(attempt);
  const record = await until(() => {
    const value = h.record('early');
    return value.reply && value;
  }, '回复在确认超时前落盘', 1_000);
  assert.equal(record.status, 'delivered');
  assert.equal(record.reply.inputId, attempt.inputId);
  assert.equal(h.state.calls[0].nativeTurn, '原生回合');
  h.state.set('done', 8);
  assert.equal(h.calls().length, 1);
  assert.ok(h.events.every(event => event.type !== 'undelivered'));
});

test('steer 只凭 working 时的原生输入确认，窗口外输入和单纯发送回执维持待确认', async t => {
  const h = setup(t);
  h.state.set('working', 5);
  h.start();
  h.send('first', true);
  h.send('outside', true);
  await until(() => h.record('outside').attempts[0]?.transport === 'returned');
  const inside = h.record('first').attempts[0];
  const outside = h.record('outside').attempts[0];
  h.native(inside, `<hc from="t9 测试">${inside.prompt}</hc> `);
  h.native(outside, outside.prompt, outside.sentAt - 10_000);
  await until(() => h.record('first').status === 'delivered');
  h.state.set('working', 5);
  await delay(220);
  assert.equal(h.record('outside').status, 'pending');
  assert.equal(h.calls().length, 2);
  assert.deepEqual(h.calls().map(call => call.slice(0, 3)), [['send','--if','working'], ['send','--if','working']]);
});

test('确认原生记录确实缺失后重试，到上限只报告一次放弃', async t => {
  const h = setup(t, { maxRetries: 2 });
  h.state.set('idle', 1);
  h.start();
  h.send('retry');
  await until(() => h.events.find(event => event.type === 'abandoned'));
  assert.equal(h.record('retry').status, 'abandoned');
  assert.equal(h.calls().length, 3);
  assert.equal(new Set(h.record('retry').attempts.map(attempt => attempt.inputId)).size, 3);
  assert.deepEqual(h.events.map(event => event.type), ['undelivered', 'undelivered', 'undelivered', 'abandoned']);
});

test('在外部发送后强制终止进程，重启保留排队和未决记录，不重复发送', async t => {
  const h = setup(t);
  const script = join(h.directory, 'crash.mjs');
  writeFileSync(join(h.directory, 'crash'), '');
  writeFileSync(script, `
import { createAgentDelivery } from ${JSON.stringify(new URL('../index.mjs', import.meta.url).href)};
const row = { address: 't1', source: 'hc', cli: 'codex', state: 'done', turn: 2, seq: 1, observedAt: Date.now() };
const state = { snapshot:()=>[row], subscribe(fn) {
  fn({type:'status',row});
  fn({type:'connected',source:'hc'});
  return ()=>{};
}, readReply:()=>null };
const delivery = createAgentDelivery({ directory: ${JSON.stringify(h.directory)}, state,
  hcBinary: ${JSON.stringify(h.hcBinary)}, transportTimeoutMs:3000, confirmMs:170 });
delivery.send({id:'crashed',sender:'测试',target:'t1',text:'回复 FINAL'});
delivery.send({id:'queued',sender:'测试',target:'t2',text:'排队'});
`);
  expectCrash(script);
  assert.equal(h.calls().length, 1);
  h.state.set('done', 2);
  const delivery = h.start();
  assert.equal(h.record('queued').status, 'queued');
  assert.equal(h.send('crashed').attempts.length, 1);
  assert.throws(() => delivery.send({ id: 'crashed', sender: '测试', target: address, text: '不同原文' }), /已用于其他/);
  await until(() => h.record('crashed').status === 'undelivered');
  await delay(50);
  assert.equal(h.calls().length, 1);
  const [attempt] = h.record('crashed').attempts;
  h.native(attempt, attempt.prompt, attempt.sentAt);
  await until(() => h.record('crashed').status === 'delivered');
  assert.equal(h.calls().length, 1);
});

test('发送前进程终止，可信转录确认缺失后按原 ID 重试且释放后继消息', async t => {
  const h = setup(t, { maxRetries: 1, resolveTranscript: () => ({ path: h.path, complete: true }) });
  const killer = h.hcBinary;
  const normalHc = readFileSync(killer);
  writeFileSync(killer, '#!/bin/sh\nkill -KILL "$PPID"\n', { mode: 0o700 });
  const script = join(h.directory, 'crash.mjs');
  writeFileSync(script, `
import { createAgentDelivery } from ${JSON.stringify(new URL('../index.mjs', import.meta.url).href)};
const row = { address: 't1', source: 'hc', cli: 'codex', state: 'done', turn: 2, seq: 1, observedAt: Date.now() };
const state = { snapshot:()=>[row], subscribe(fn) {
  fn({type:'status',row});
  fn({type:'connected',source:'hc'});
  return ()=>{};
}, readReply:()=>null };
const delivery = createAgentDelivery({ directory: ${JSON.stringify(h.directory)}, state,
  hcBinary: ${JSON.stringify(killer)}, transportTimeoutMs: 3_000, confirmMs: 170 });
for (const id of ['crashed', 'follower']) delivery.send({id,sender:'测试',target:'t1',text:'回复 FINAL',combine:false});
`);
  expectCrash(script);
  writeFileSync(killer, normalHc);
  h.state.set('done', 2);
  h.start();
  assert.equal(h.record('crashed').attempts[0].transport, 'started');
  await until(() => h.record('crashed').status === 'abandoned', '撞到重试上限后放弃');
  assert.equal(h.record('crashed').attempts.length, 2);
  await until(() => h.record('follower').attempts[0]?.transport === 'returned');
  h.state.set('done', 3);
  await until(() => h.record('follower').status === 'delivered');
  assert.equal(h.calls().length, 2);
  assert.equal(h.events.filter(event => event.type === 'abandoned').length, 1);
});

test('长排队按工作时段只报告一次，跨重启仍保留去重', async t => {
  const h = setup(t, { longQueueMs: 35 });
  const since = Date.now() - 100;
  h.state.set('working', 5, { since });
  let delivery = h.start();
  h.send('queued1');
  const first = await until(() => h.events.find(event => event.type === 'long-queue'));
  assert.equal(first.count, 1);
  assert.ok(first.workingMs >= 35);
  await delay(15);
  await delivery.close();
  h.state.set('working', 5, { since });
  delivery = h.start();
  h.send('queued2');
  h.state.set('working', 6);
  await delay(70);
  assert.equal(h.events.filter(event => event.type === 'long-queue').length, 1);
  h.state.set('idle', 6);
  h.state.set('working', 7, { since: Date.now() - 100 });
  const notices = await until(() => h.events.filter(event => event.type === 'long-queue').length === 2 && h.events);
  assert.equal(notices.at(-1).count, 2);
  assert.notEqual(notices.at(-1).eventId, first.eventId);
  assert.equal(h.calls().length, 0);
});

for (const status of [null, 'working']) {
  test(`接回面板 ${status ?? 'unreported'} 队头告警并且只用同一输入的转录确认兜底`, async t => {
    const writes = [];
    let safe = false;
    const h = setup(t, { longQueueMs: 25, recoveryCheckMs: 10, confirmMs: 35, transportTimeoutMs: 70,
      recoverHcTarget: async () => safe ? { submit: async attempt => writes.push(attempt) && 'returned' } : undefined });
    h.state.set(status, 5, { cli: 'agy', project: 'field', since: Date.now() - 100 });
    const delivery = h.start();
    h.send('held');
    const alert = await until(() => h.events.find(event => event.type === 'held-queue'), '缺少长队头告警', 500);
    assert.equal(alert.record.id, 'held');
    assert.deepEqual(writes, []);
    safe = true;
    await until(() => writes.length === 1);
    const [attempt] = writes;
    h.state.set('working', 5, { cli: 'agy', project: 'field' });
    await until(() => h.record('held').status === 'undelivered');
    await delay(60);
    assert.equal(h.record('held').attempts.length, 1);
    writeFileSync(h.path, JSON.stringify({ timestamp: attempt.sentAt + 1, source: 'USER_EXPLICIT', type: 'USER_INPUT',
      content: `[loom:${attempt.inputId}]\n${attempt.prompt}` }) + '\n', { flag: 'a' });
    await until(() => h.record('held').status === 'delivered');
    assert.equal(h.record('held').proof.kind, 'transcript');
    assert.equal(h.events.filter(event => event.type === 'held-queue').length, 1);
    await delivery.close();
  });
}

for (const testCase of ['Magpie 切号', '人手输入相同文字']) {
  test(`${testCase}触发的 done 不会调用 readReply`, async t => {
    const h = setup(t, testCase === 'Magpie 切号' ? { resolveTranscript: () => null } : {});
    h.state.set('idle', 5, { sessionId: '旧会话' });
    h.start();
    h.send('negative');
    const attempt = await until(() => {
      const at = h.record('negative').attempts[0];
      return at?.transport === 'returned' && at;
    });
    if (testCase === '人手输入相同文字') {
      h.native(attempt, h.record('negative').text);
      h.state.set('working', 5, { sessionId: '旧会话' });
      h.state.set('done', 6, { sessionId: '旧会话' });
      await until(() => h.record('negative').status === 'delivered');
    } else {
      h.state.set('done', 6, { sessionId: '新会话' });
      await until(() => h.record('negative').status === 'undelivered');
    }
    await delay(50);
    assert.equal(h.state.calls.length, 0);
    assert.equal(h.record('negative').reply, undefined);
    assert.ok(!h.events.some(event => event.type === 'reply'));
  });
}

class ReplaySession {
  history = [];
  listeners = new Set();

  constructor(records) {
    this.id = records[0].sessionId;
    this.tape = records;
  }

  records() { return this.history.slice(); }

  rawEvents(fn, { afterSeq }) {
    for (const row of this.history) if (row.seq > afterSeq) fn(row);
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  advance(seq, transform = row => row) {
    for (const row of this.tape.slice(this.history.length, seq + 1)) {
      const current = { ...transform(row), receivedAt: Date.now() };
      this.history.push(current);
      for (const fn of this.listeners) fn(current);
    }
  }
}

for (const cli of ['codex', 'claude']) {
  test(`回放 ${cli} 的真实 OAR 录制，完整回合结束后按 inputId 取回复`, async t => {
    const rows = tape(`w3-${cli}.ndjson`);
    const session = new ReplaySession(rows);
    const incoming = rows.find(row => row.body.kind === 'prompt');
    const end = rows.find(row => row.body.events?.some(event => event.kind === 'turn_ended'));
    session.advance(incoming.seq - 1);
    session.prompt = async (prompt, { inputId }) => {
      assert.equal(prompt, incoming.body.input);
      session.advance(end.seq, row => JSON.parse(JSON.stringify(row).replaceAll(incoming.body.inputId, inputId)));
      return { kind: 'accepted' };
    };
    const target = `oar:${cli}`;
    const h = setup(t, { sessions: new Map([[target, session]]) });
    h.config.state = createAgentState({ directory: join(h.directory, 'state'), hc: false, oar: [{ session, cli, id: cli }] });
    const delivery = h.start();
    delivery.send({ id: 'oar', target, sender: '测试', text: incoming.body.input });
    const reply = await until(() => h.events.find(event => event.type === 'reply'));
    assert.equal(reply.record.reply.text.trim(), 'W3_NORMAL');
    assert.equal(reply.record.reply.inputId, reply.record.attempts[0].inputId);
    assert.deepEqual([reply.record.proof.before.state, reply.record.proof.after.state, reply.record.attempts[0].completion.state],
      ['idle', 'working', 'done']);
  });
}

test('回放 Codex resume 中的无关回合，不能给旧投递取回复', async t => {
  const h = setup(t);
  const original = new ReplaySession(tape('w3-codex.ndjson'));
  original.advance(original.tape.find(row => row.body.kind === 'prompt').seq - 1);
  original.prompt = async () => ({ kind: 'accepted' });
  const target = 'oar:codex';
  const makeState = session => createAgentState({
    directory: join(h.directory, 'state'), hc: false, oar: [{ session, cli: 'codex', id: 'codex' }],
  });
  h.config.state = makeState(original);
  h.config.sessions = new Map([[target, original]]);
  const initial = h.start();
  initial.send({ id: 'old', sender: '测试', target, text: '[W3 test]' });
  await until(() => h.record('old').attempts[0]?.transport === 'returned');
  await initial.close();
  const resumed = new ReplaySession(tape('w3-codex-reopen.ndjson'));
  resumed.advance(1);
  h.config.state = makeState(resumed);
  h.config.sessions = new Map([[target, resumed]]);
  h.start();
  resumed.advance(resumed.tape.length - 1);
  await until(() => h.record('old').status === 'undelivered');
  assert.equal(h.record('old').attempts[0].completion, undefined);
  assert.ok(!h.events.some(event => event.type === 'reply'));
});

test('真实 HC 录制通过 agent-state 回放，状态证据不读取 hc send 回执', async t => {
  const [snapshot, ...frames] = tape('w1-hc.ndjson').map(row => row.frame);
  const [working, done, nextTurn] = frames.filter(row => row.params?.terminal === 'tw3');
  const h = setup(t);
  const replayBinary = join(h.directory, 'hc-replay');
  writeFileSync(replayBinary, `#!${node}
const { execFileSync }=require('node:child_process'), { watchFile, unwatchFile }=require('node:fs');
if(process.argv[2]==='events') {
  console.log(${JSON.stringify(JSON.stringify(snapshot))});
  watchFile(${JSON.stringify(h.wire)}, {interval:5}, (curr,prev)=>{
    if(curr.size<=prev.size) return;
    unwatchFile(${JSON.stringify(h.wire)});
    for(const row of ${JSON.stringify([working, done, nextTurn])}) console.log(JSON.stringify(row));
  });
  setInterval(()=>{},500);
} else {
  process.stdout.write(execFileSync(${JSON.stringify(h.hcBinary)},process.argv.slice(2)));
}
`, { mode: 0o700 });
  h.config.hcBinary = replayBinary;
  h.config.state = createAgentState({ directory: join(h.directory, 'state'), hc: { binary: replayBinary } });
  const delivery = h.start();
  delivery.send({ id: 'replay-hc', sender: '测试', target: 'tw3', text: '回复 FINAL' });
  const { record } = await until(() => h.events.find(event => event.type === 'delivered'));
  assert.deepEqual([record.proof.before.state, record.proof.before.turn, record.proof.after.state, record.proof.after.turn],
    ['done', 15, 'working', 15]);
});

test('同一目标转空闲时合并普通消息，各 ID 跨重启保留独立送达记录', async t => {
  const h = setup(t);
  h.state.set('working', 3);
  let delivery = h.start();
  h.send('batch-a');
  h.send('batch-b');
  assert.equal(h.calls().length, 0);
  h.state.set('idle', 3);
  const attempt = await until(() => h.record('batch-a').attempts[0]?.transport === 'returned' &&
    h.record('batch-a').attempts[0]);
  assert.equal(h.calls().length, 1);
  assert.match(attempt.prompt, /batch-a[\s\S]*batch-b/);
  assert.equal(h.record('batch-b').attempts[0].inputId, attempt.inputId);
  await delivery.close();
  h.native(attempt);
  delivery = h.start();
  await until(() => h.record('batch-b').status === 'delivered');
  assert.equal(h.record('batch-a').status, 'delivered');
  assert.equal(h.record('batch-b').attempts.length, 1);
  assert.equal(h.calls().length, 1);
});

test('要求 steer 但没有紧急标记的投递等候空闲', async t => {
  const h = setup(t);
  h.state.set('working', 3);
  const delivery = h.start();
  delivery.send({ id: 'ordinary-steer', sender: '测试', target: address, text: '普通指令', steer: true });
  await delay(40);
  assert.equal(h.record('ordinary-steer').status, 'queued');
  assert.equal(h.calls().length, 0);
  h.state.set('idle', 3);
  await until(() => h.calls().length === 1);
  assert.equal(h.record('ordinary-steer').attempts[0].steering, false);
});

test('OAR 回合帧缺失时也核对同会话完整原生记录', async t => {
  const target = 'oar:fixture';
  const sessionId = 'fixture-native';
  const prompts = [];
  const sessions = new Map([[target, {
    id: sessionId, records: () => [],
    async prompt(text, { inputId }) {
      prompts.push({ text, inputId });
      return { kind: 'accepted' };
    },
  }]]);
  const h = setup(t, { sessions, resolveTranscript: () => ({ path: h.path, sessionId, complete: true }) });
  h.state.set('idle', 3, { address: target, sessionId, source: 'oar' });
  const delivery = h.start();
  delivery.send({ id: 'oar-proof', sender: '测试', target, text: '原生证明' });
  const attempt = await until(() => h.record('oar-proof').attempts[0]?.transport === 'returned' &&
    h.record('oar-proof').attempts[0]);
  h.native(attempt);
  await until(() => h.record('oar-proof').reply);
  assert.equal(h.record('oar-proof').proof.kind, 'transcript');
  assert.equal(prompts.length, 1);
});

test('OAR 交接前未收到结束状态，重启从受绑定的回执补上回复', async t => {
  const target = 'oar:fixture';
  const sessionId = 'fixture-native';
  let calls = 0;
  const sessions = new Map([[target, { id: sessionId, records: () => [],
    async prompt() { calls++; return { kind: 'accepted' }; },
  }]]);
  const h = setup(t, { sessions, resolveTranscript: () => undefined });
  h.state.readReply = () => null;
  h.state.set('idle', 3, { address: target, sessionId, source: 'oar' });
  let delivery = h.start();
  delivery.send({ id: 'restart-reply', sender: '测试', target, text: '等待前一代结果' });
  const attempt = await until(() => h.record('restart-reply').attempts[0]?.transport === 'returned' &&
    h.record('restart-reply').attempts[0]);
  h.state.set('working', 4, { address: target, sessionId, source: 'oar' });
  await until(() => h.record('restart-reply').status === 'delivered');
  await delivery.close();
  h.state.readReply = (address, bound) => {
    assert.equal(address, target);
    assert.equal(bound.sessionId, sessionId);
    return bound.inputId === attempt.inputId ? { text: '前一代的最终回复' } : null;
  };
  delivery = h.start();
  assert.equal((await until(() => h.record('restart-reply').reply)).text, '前一代的最终回复');
  assert.equal(calls, 1);
});
