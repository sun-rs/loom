import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as observe from '@botiverse/oar/observe';
import { createAgentDelivery } from '../../agent-delivery/index.mjs';
import { createAgentState } from '../index.mjs';
import { reconcileHc, watchHc } from '../hc.mjs';
import { applyOarRelay, bindOar } from '../oar.mjs';
import { Current, oscEvent, writableAgent } from '../state.mjs';

const fixture = name => new URL(`./fixtures/${name}`, import.meta.url);
const read = name => readFileSync(fixture(name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const states = entries => entries.map(row => [row.state, row.kind ?? null, row.outcome ?? null, row.turn]);
const state = (table, address) => table.terminals.get(address)?.event;
const hcFrame = (seq, type, data) => ({ jsonrpc: '2.0', method: 'event', params: { terminal: 'tw1', seq, type, data } });

class ReplaySession {
  observers = new Set();
  history = [];

  constructor(records) {
    this.id = records[0].sessionId;
    this.tape = records;
  }

  records() { return this.history.slice(); }

  advance(seq) {
    for (const record of this.tape.slice(this.history.length, seq + 1)) {
      this.history.push(record);
      for (const observer of this.observers) observer(record);
    }
  }

  rawEvents(callback, { afterSeq }) {
    for (const record of this.history) if (record.seq > afterSeq) callback(record);
    this.observers.add(callback);
    return () => this.observers.delete(callback);
  }
}

const freshDirectory = t => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-state-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

test('协议映射和旧回合保护', () => {
  const table = new Current('test');
  table.register({ address: 'tw1', source: 'hc' });
  const apply = (seq, status) => table.apply(oscEvent(hcFrame(seq, 'status', { status }), seq)).event;
  assert.equal(apply(1, { app: 'claude-code', state: 'blocked', kind: 'permission' }).kind, 'permission');
  assert.equal(apply(2, { app: 'claude-code', state: 'blocked', kind: 'auth' }).kind, 'auth');
  assert.equal(apply(3, { app: 'claude-code', state: 'blocked', kind: 'question' }).kind, 'question');
  assert.deepEqual(states([apply(4, { app: 'claude-code', state: 'quota' })]), [['error', 'quota', null, null]]);
  table.apply(oscEvent(hcFrame(5, 'turn', { turn: 8, state: 'working' }), 5));
  assert.equal(apply(6, { app: 'claude-code', state: 'done' }).turn, 8);
  assert.equal(table.apply(oscEvent(hcFrame(7, 'turn', { turn: 7, state: 'idle' }), 7)), null);
  const relay = { addr: 'oar-x', streamId: 'r', eventId: 'r:1', seq: 1, at: 7, turn: 1, type: 'turn-end' };
  assert.deepEqual(states([applyOarRelay(table, { ...relay, outcome: { kind: 'failed', failure: 'quota' } }).event]),
    [['error', 'quota', 'failed', 1]]);
  assert.deepEqual(states([applyOarRelay(table, { ...relay, seq: 2, eventId: 'r:2', at: 8,
    outcome: { kind: 'aborted' } }).event]), [['idle', null, 'aborted', 1]]);
});

test('接回面板缺少 status 时保留原生 turn 和序号，不能写入', () => {
  const table = new Current('test');
  reconcileHc(table, { seq: 1, terminals: [{ address: 'tw1', state: 'live',
    created_ms: 1, turn: 4, labels: { 'loom-tui-provider': 'agy' } }] }, 2);
  const row = table.apply(oscEvent(hcFrame(2, 'turn', { turn: 5 }), 3));
  assert.equal(row?.turn, 5);
  assert.equal(row.event, undefined);
  assert.deepEqual(row.turnFrame, { turn: 5, seq: 2, at: 3 });
  assert.equal(table.apply(oscEvent(hcFrame(2, 'status', { status: { app: 'agy', state: 'idle' } }), 4)), null);
});

test('新的未知 HC status 清除可写状态并保留回合和序号', { timeout: 5_000 }, async t => {
  const directory = freshDirectory(t);
  const binary = join(directory, 'hc-test');
  const status = (seq, state) => hcFrame(seq, 'status', { reported: true, status: { app: 'codex', state } });
  const frames = [{ seq: 1, terminals: [{ address: 'tw1', state: 'live', turn: 4,
    status: { app: 'codex', state: 'done' } }] }, status(2, 'unknown'), status(2, 'done'),
    hcFrame(3, 'turn', { turn: 5 }), status(4, 'idle')];
  const output = frames.map(frame => JSON.stringify(frame));
  writeFileSync(binary, `#!${process.execPath}
console.log(${JSON.stringify(output.slice(0, -1).join('\n'))});
setTimeout(() => console.log(${JSON.stringify(output.at(-1))}), 50);
`, { mode: 0o700 });
  const controller = new AbortController();
  const rows = [];
  let publish, writesBeforeIdle, sent;
  const submitted = new Promise(resolve => { sent = resolve; });
  const state = { snapshot: () => [], subscribe(listener) { publish = listener; return () => {}; } };
  const writes = [];
  const delivery = createAgentDelivery({ directory: join(directory, 'delivery'), state, readySettleMs: 5,
    resolveHcTarget: () => ({ submit(text) { writes.push(text); sent(); } }),
  });
  t.after(() => delivery.close());
  await watchHc(new Current('test'), { binary, signal: controller.signal, change(row) {
    if (row.type === 'connected') publish({ type: 'connected', source: 'hc' });
    if (row.address) {
      rows.push([row.state, row.seq, row.turn, writableAgent(row)]);
      if (row.state === 'idle') writesBeforeIdle = writes.length;
      publish({ type: 'status', row: { ...row, observedAt: row.at } });
      if (row.seq === 3) delivery.send({ id: 'wait-for-idle', sender: 'fixture', target: row.address, text: 'wait for idle' });
    }
    if (row.state === 'idle' || row.type === 'disconnected') controller.abort();
  } });
  assert.deepEqual(rows, [['done', 1, 4, true], ['unknown', 2, 4, false],
    ['unknown', 3, 5, false], ['idle', 4, 5, true]]);
  assert.equal(writesBeforeIdle, 0);
  await submitted;
  assert.equal(writes.length, 1);
});

test('W1 的 HC 增量、原生快照和 OAR relay 共用持久表', t => {
  const directory = freshDirectory(t);
  const table = new Current('state', null, directory);
  const [first, ...frames] = read('w1-hc.ndjson');
  reconcileHc(table, first.frame, first.recv_ms);
  for (const { recv_ms, frame } of frames) {
    const row = table.terminals.get(frame.params.terminal);
    const event = oscEvent(frame, recv_ms);
    if (!row || !event) continue;
    assert.ok(table.apply(event));
  }
  assert.equal(table.terminals.size, 4);
  const relayRows = read('w1-oar-relay.ndjson').map(row => applyOarRelay(table, row)?.event).filter(Boolean);
  assert.ok(relayRows.some(row => row.state === 'done' && row.outcome === 'completed'));
  assert.ok(relayRows.some(row => row.state === 'error' && row.outcome === 'failed'));
  const restored = createAgentState({ directory, hc: false }).snapshot();
  assert.equal(restored.length, 6);
  assert.equal(restored.filter(row => row.source === 'oar').length, 2);
});

test('HC 子进程退出后自动重订阅，并由第二份快照补回完成状态', async t => {
  const directory = freshDirectory(t);
  const binary = join(directory, 'hc-test');
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.slice(2).join(' ') !== 'events --json --label herdr.space=fixture') process.exit(3);
const marker = ${JSON.stringify(join(directory, 'subscribed'))};
const second = fs.existsSync(marker);
fs.writeFileSync(marker, '');
const state = second ? 'done' : 'working';
console.log(JSON.stringify({ seq: second ? 4 : 1, terminals: [
  { address: 'tw1', state: 'live', labels: { 'herdr.space': 'fixture' }, status: { app: 'claude-code', state }, turn: second ? 2 : 1 }
] }));
if (second) setInterval(() => {}, 1000);
`, { mode: 0o700 });
  const agent = createAgentState({ directory, hc: false });
  let stop;
  try {
    const done = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('未收到重连快照')), 5000);
      stop = agent.subscribe(event => {
        if (event.row?.state !== 'done') return;
        clearTimeout(timer);
        resolve(event.row);
      });
      agent.connectHc({ binary, label: { name: 'herdr.space', value: 'fixture' } });
    });
    assert.equal(done.turn, 2);
    assert.equal(agent.hcOnline(), true);
    assert.equal(createAgentState({ directory, hc: false }).snapshot()[0].state, 'done');
  } finally {
    stop?.();
  }
});

test('W2 Pi 真实拒绝回放仍报 error，并保留回合号', () => {
  for (const sample of read('w2-pi-rpc.ndjson')) {
    // W2 保存了字段摘要，按记录类型还原可用于归约的原生字段。
    const session = new ReplaySession(sample.records.map(record => {
      const { seq, kind, type, events } = record;
      return { seq, kind, sessionId: sample.session, agentPath: [], receivedAt: sample.observed.eventAt,
        ...(kind === 'request' && { id: 'open-' + seq, direction: 'toRuntime', body: { kind: type,
          ...(type === 'prompt' && { inputId: sample.inputId, input: '' }) } }),
        ...(kind === 'response' && { requestId: 'open-' + (seq === 1 ? 0 : sample.receipt.requestSeq),
          body: { kind: type, ...(type === 'rejected' && { code: sample.receipt.code }) } }),
        ...(kind === 'frame' && { body: { type, events: events.map(([kind]) => ({ kind })) } }) };
    }));
    const table = new Current('test');
    const observer = bindOar(table, { session, observe, cli: 'pi' });
    observer.connect();
    session.advance(5);
    assert.deepEqual(states([state(table, `oar:${session.id}`)]), [['error', null, 'failed', 1]]);
    observer.disconnect();
  }
});

test('W3 六家真实 Session 录制正常回复和用量', t => {
  for (const cli of ['codex', 'claude', 'agy', 'opencode', 'pi', 'kimi']) {
    const records = read(`w3-${cli}.ndjson`);
    const session = new ReplaySession(records);
    const [normal] = records.filter(record => record.body.kind === 'prompt');
    const end = records.find(record => observe.eventsOf(record).some(event => event.kind === 'turn_ended')).seq;
    session.advance(normal.seq - 1);
    const directory = freshDirectory(t);
    const agent = createAgentState({ directory, hc: false, oar: [{ session, cli, id: cli }] });
    const updates = [];
    const stop = agent.subscribe(event => { if (event.row) updates.push(event.row); });
    session.advance(normal.seq);
    assert.equal(agent.snapshot()[0].state, 'working', cli);
    stop();
    session.advance(end);
    assert.equal(agent.snapshot()[0].state, 'working', cli);
    const again = agent.subscribe(event => { if (event.row) updates.push(event.row); });
    assert.deepEqual(states(updates.filter(row => row.state !== 'working')),
      [['idle', null, null, 0], ['done', null, 'completed', 1]], cli);
    const path = cli === 'kimi' ? fileURLToPath(fixture('kimi-native/agents/main/wire.jsonl')) : undefined;
    const reply = agent.readReply(`oar:${cli}`, { inputId: normal.body.inputId, path });
    assert.equal(reply.text.trim(), 'W3_NORMAL', cli);
    assert.ok(reply.usage.output > 0, cli);
    assert.equal(agent.readReply(`oar:${cli}`, { inputId: 'other' }), null, cli);
    again();
  }
});

test('W3 互动类型、中断和新流沿用回合水位', t => {
  const directory = freshDirectory(t);
  let table = new Current('state', null, directory);
  for (const cli of ['codex', 'opencode', 'agy', 'kimi-question', 'pi-ui']) {
    const records = read(`w3-${cli}.ndjson`);
    const session = new ReplaySession(records);
    session.advance(1);
    const changes = [];
    const watch = bindOar(table, { session, observe, cli, id: cli, change: row => changes.push(row.event) });
    watch.connect();
    session.advance(records.length - 1);
    watch.disconnect();
    const mapped = states(changes);
    if (['agy', 'opencode'].includes(cli)) {
      assert.ok(mapped.some(([state, kind]) => state === 'blocked' && kind === 'permission'));
      assert.ok(mapped.some(([state, _kind, outcome]) => state === 'idle' && outcome === 'aborted'));
    } else if (cli === 'kimi-question') {
      assert.ok(mapped.some(([state, kind]) => state === 'blocked' && kind === 'question'));
      assert.ok(mapped.every(([state, kind]) => state !== 'blocked' || kind !== 'permission'));
    } else if (cli === 'pi-ui') {
      assert.ok(mapped.some(([state, _kind, outcome]) => state === 'idle' && outcome === 'handled'));
      assert.ok(mapped.every(([state]) => state !== 'done'));
    }
  }
  const previous = state(table, 'oar:codex');
  // 此夹具保留为续接模块输入。此处仅检验状态表水位。
  const resumed = read('w3-codex-reopen.ndjson');
  const session = new ReplaySession(resumed);
  session.advance(1);
  table = new Current('state', null, directory);
  const watch = bindOar(table, { session, observe, cli: 'codex', id: 'codex' });
  watch.connect();
  assert.equal(state(table, 'oar:codex').turn, previous.turn);
  session.advance(resumed.length - 1);
  const latest = state(table, 'oar:codex');
  assert.equal(latest.turn, previous.turn + 3);
  watch.disconnect();
  const duplicate = bindOar(table, { session, observe, cli: 'codex', id: 'codex' });
  duplicate.connect();
  assert.equal(state(table, 'oar:codex').turn, latest.turn);
  duplicate.disconnect();
});

test('invariant persistence retires a closed hosted row into the daily archive', t => {
  const directory = freshDirectory(t);
  const agent = createAgentState({ directory, hc: false });
  const at = Date.UTC(2026, 10, 30);
  agent.observeHost('oar-worker', 'codex', { state: 'working', eventAt: at - 1, turn: 1 });
  const closed = { state: 'done', closed: true, eventAt: at, turn: 1 };
  agent.observeHost('oar-worker', 'codex', closed);
  agent.observeHost('oar-worker', 'codex', closed);
  assert.deepEqual(agent.snapshot(), []);
  const restored = createAgentState({ directory, hc: false });
  restored.observeHost('oar-worker', 'codex', closed);
  assert.deepEqual(restored.snapshot(), []);
  const archive = readFileSync(join(directory, 'archive', '2026-11-30.jsonl'), 'utf8');
  assert.deepEqual(archive.trim().split('\n').map(line => JSON.parse(line).address), ['oar:oar-worker']);
});
