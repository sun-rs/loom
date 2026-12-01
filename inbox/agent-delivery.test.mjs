import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createAgentState } from '../lib/agent-state/index.mjs';
import { inbox } from './engine.mjs';
import { wireText } from './message.mjs';
import { lookup, publish } from './store.mjs';
import { tui } from './tui.mjs';

const content = text => [{ type: 'text', text }];
const providers = {
  codex: ['rollout-test.jsonl', (at, id, prompt, reply) => [
    { timestamp: at, type: 'event_msg', payload: { type: 'task_started', turn_id: id } },
    { timestamp: at, type: 'event_msg', payload: { type: 'user_message', message: prompt } },
    { timestamp: at + 1, type: 'event_msg', payload: { type: 'task_complete', turn_id: id, last_agent_message: reply } },
  ]],
  claude: ['projects/test/12345678-1234-1234-1234-123456789abc.jsonl', (at, id, prompt, reply) => [
    { timestamp: at, type: 'user', uuid: id, message: { content: prompt } },
    { timestamp: at + 1, type: 'assistant', message: { stop_reason: 'end_turn', content: content(reply) } },
  ]],
  agy: ['brain/test/.system_generated/logs/transcript.jsonl', (at, id, prompt, reply) => [
    { timestamp: at, source: 'USER', type: 'REQUEST', step_index: id, content: prompt },
    { timestamp: at + 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: reply, status: 'DONE' },
  ]],
  opencode: ['session.json', (at, id, prompt, reply) => [
    { time: { created: at }, type: 'user', id, text: prompt },
    { time: { created: at + 1 }, type: 'assistant', finish: 'stop', content: content(reply) },
    { time: { created: at + 2 }, type: 'idle', outcome: 'succeeded' },
  ]],
  pi: ['pi_12345678-1234-1234-1234-123456789abc.jsonl', (at, id, prompt, reply) => [
    { timestamp: at, type: 'message', id, message: { role: 'user', content: content(prompt) } },
    { timestamp: at + 1, type: 'message', message: { role: 'assistant', stopReason: 'stop', content: content(reply) } },
  ]],
  kimi: ['agents/main/wire.jsonl', (at, turnId, prompt, reply) => [
    { timestamp: at, type: 'turn.prompt', turnId, input: content(prompt) },
    { timestamp: at + 1, type: 'context.append_loop_event', turnId,
      event: { type: 'content.part', step: 1, part: { type: 'text', text: reply } } },
    { timestamp: at + 2, type: 'turn.ended', turnId, reason: 'completed' },
  ]],
};

for (const [provider, [file, records]] of Object.entries(providers)) {
  test(`invariant [retry] ${provider} waits for writable evidence and routes only the bound reply after restart`, async t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-agent-delivery-')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    const target = { addr: 't1', cwd: root, createdAt: 1, pid: 101, provider, sessionId: 'native-session',
      tui: { transport: 'holder-v3' } };
    const labels = Object.defineProperty({}, 'herdr.seen', { enumerable: true, get() { assert.fail('delivery read herdr.seen'); } });
    const terminal = { address: target.addr, cwd: root, pid: 101, created_ms: 1, state: 'live', labels, turn: 40 };
    let row = { address: 't1', cli: provider, state: 'done', turn: 40, seq: 100, since: 1 };
    const table = createAgentState({ directory: join(root, 'agent-state'), hc: false });
    // All providers use the same bound-reader API as the production TUI transport.
    const readReply = (_address, options) => {
      table.observeHost('fixture', provider, { state: 'done', eventAt: Date.now() });
      return table.readReply('oar:fixture', { ...options, path, sessionId: target.sessionId });
    };
    let draft = true;
    const writes = [];
    const call = async (action, addr, text) => {
      assert.equal(addr, 't1');
      if (action === 'get') return terminal;
      assert.equal(action, 'send');
      if (draft) return { address: addr, started: false, reason: 'draft_wait' };
      writes.push(text);
      return { started: true, turn: 40 };
    };
    const transport = tui(root, call, undefined,
      () => assert.fail('Queue delivery must not read the holder for state'), { lookup: () => row, readReply });
    const reopen = () => inbox(root, transport, () => {});
    const id = randomUUID();
    const message = () => lookup(root, id);
    publish(root, { id, phase: 'queued', text: 'same prompt', target, from: { addr: 'super', external: true },
      expectReply: true, createdAt: Date.now() - 601_000, mode: 'queue', requestedMode: 'queue' });
    for (const state of [null, 'blocked', 'error', 'working', 'closed']) {
      row = { ...row, state, closed: state === 'closed' };
      await reopen().step(undefined, { stallMs: 100 });
      assert.equal(message().phase, 'queued');
      if (state == null) assert.equal(message().pendingReason, 'agent-state-unreported');
      assert.deepEqual(writes, []);
    }
    row = { ...row, state: 'done', closed: false };
    await reopen().step();
    assert.equal(message().phase, 'queued');
    draft = false;
    await reopen().step();
    assert.deepEqual(writes, [wireText(id, 'same prompt')]);
    assert.equal(message().phase, 'sending');
    const at = message().attemptAt;
    const write = data => writeFileSync(path, provider === 'opencode' ?
      JSON.stringify({ info: { id: target.sessionId }, messages: data }) :
      data.map(record => JSON.stringify(record)).join('\n') + '\n');
    write([...records(at - 10, 'older', writes[0], 'DONE old'),
      ...records(at, 'human', 'same prompt', 'DONE external')]);
    row = { ...row, state: 'working', observedAt: at + 10 };
    await reopen().step();
    assert.equal(message().phase, 'sending');
    row = { ...row, state: 'done', turn: 41, seq: 102, turnFrame: { turn: 41, seq: 102, at: at + 3 } };
    await reopen().step();
    assert.equal(message().completion, undefined);
    write([...records(at, 'human', 'same prompt', 'DONE external'),
      ...records(at + 4, 'bound', writes[0], 'DONE bound')]);
    row = { ...row, observedAt: at + 20 };
    await reopen().step();
    await reopen().step();
    assert.equal(message().completion?.body, 'DONE bound');
    assert.equal(message().completion?.inputId, id);
    assert.equal(message().completion?.relay?.status, 'notification');
    assert.equal(writes.length, 1);
  });
}
