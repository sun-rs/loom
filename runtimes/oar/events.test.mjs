import assert from 'node:assert/strict';
import test from 'node:test';
import { protocolEvents } from './events.mjs';
import { oarDelivery } from '../../daemon/oar.mjs';
import { codexRuntime } from '@botiverse/oar/runtimes/codex';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnHeadless } from './index.mjs';

function fixture(cli, nativeReply = () => null) {
  const events = [];
  const exits = [];
  const map = protocolEvents({
    addr: 'worker', sessionId: 'native', cli, nativeReply,
    write: event => events.push(event), exited: at => exits.push(at),
  });
  let seq = 0;
  const event = (kind, data) => map({ sessionId: 'native', agentPath: [], seq: ++seq, receivedAt: seq * 100, kind, ...data });
  const end = outcome => event('turn_ended', { outcome });
  return { events, event, end, exits };
}

test('Codex sends root turn boundaries, final text and deduplicated token increments', () => {
  const { events, event, end, exits } = fixture('codex');
  event('turn_active', { agentPath: ['child'] });
  event('turn_active');
  event('text_delta', { phase: 'commentary', text: 'Working' });
  event('text_delta', { phase: 'final_answer', messageId: 'final', text: '完成\n' });
  event('text_delta', { phase: 'final_answer', messageId: 'final', text: '\n🧵 ' });
  const usage = { tokens: { input: 20, output: 4, cacheRead: 7, reasoning: 1 } };
  event('usage', { usage });
  event('usage', { usage });
  end({ kind: 'completed' });
  event('turn_active');
  event('text_delta', { sessionId: 'other', phase: 'final_answer', text: 'Foreign' });
  event('usage', { usage: { tokens: { input: 40, output: 5, cacheRead: 10, reasoning: 1 } } });
  end({ kind: 'aborted' });
  event('exited');

  assert.deepEqual(events.map(e => [e.type, e.turn]), [
    ['turn-start', 1], ['usage', 1], ['turn-end', 1],
    ['turn-start', 2], ['usage', 2], ['turn-end', 2],
  ]);
  assert.equal(events[2].finalReply, '完成\n\n🧵 ');
  assert.equal(events[5].finalReply, null);
  assert.deepEqual(events[1].usage, { inputTokens: 20, outputTokens: 4, cachedInputTokens: 7, reasoningOutputTokens: 1 });
  assert.deepEqual(events[4].usage, { inputTokens: 20, outputTokens: 1, cachedInputTokens: 3 });
  assert.equal(events[2].eventId, 'worker:8:turn-end');
  assert.deepEqual(exits, [1300]);
});

test('agy uses native reply and marks a repeated quota block once', () => {
  const { events, event, end } = fixture('agy', turn => turn === 3 ? ' 原生回复\n' : null);
  event('usage', { usage: { context: { tokens: 4 } } });
  end({ kind: 'failed', failure: 'quota' });
  end({ kind: 'failed', failure: 'rate_limited' });
  event('text_delta', { text: 'progress' });
  event('tool_call_started');
  event('text_delta', { text: 'streamed' });
  event('usage', { usage: { total: { input: 10, output: 2, cacheWrite: 3 } } });
  end({ kind: 'completed' });
  end({ kind: 'failed', failure: 'quota' });

  assert.deepEqual(events.filter(e => e.type === 'stuck').map(e => e.reason), ['rate-limit', 'rate-limit']);
  assert.deepEqual(events.filter(e => e.type === 'turn-start').map(e => e.turn), [1, 2, 3, 4]);
  assert.deepEqual(events.filter(e => e.type === 'turn-end').map(e => e.finalReply), [null, null, ' 原生回复\n', null]);
  assert.deepEqual(events.find(e => e.type === 'usage').usage, { inputTokens: 10, outputTokens: 2, cacheWriteInputTokens: 3 });
});

test('restricted CLI names are rejected before opening a session', async () => {
  await assert.rejects(spawnHeadless({
    cli: 'claude', cwd: '.', project: 'demo', task: 'T1', wave: 'W1', prompt: 'test',
  }), /Expected codex or agy/);
});

test('OAR delivery binds root input, session and stream across loss, replay, failure and interruption', () => {
  const message = { id: 'loom-input', phase: 'sending', mode: 'queue', attemptAt: 10, nativeAttempt: { streamId: 'current' } };
  const frame = { at: 20, sessionId: 'native', streamId: 'current', turnId: 'turn' };
  const done = { ...frame, type: 'turn-end', outcome: { kind: 'completed' }, finalReply: 'DONE result' };
  const observe = events => oarDelivery(message, { events, row: { sessionId: 'native' } }, { boundOnly: true });
  assert.equal(observe([done, { ...done, streamId: 'old', inputIds: [message.id] },
    { ...done, sessionId: 'other', inputIds: [message.id] }, { ...done, type: 'released' }]), undefined);
  const start = { ...frame, type: 'input-received', inputId: message.id };
  assert.equal(observe([start]).inputId, message.id);
  const replay = observe([start, done, done]);
  assert.equal(replay.completion.inputId, message.id);
  assert.equal(replay.completion.body, 'DONE result');
  assert.deepEqual(observe([start, { ...done, finalReply: undefined, outcome: { kind: 'aborted' } }]).completion.outcome,
    { kind: 'aborted' });
  assert.deepEqual(observe([{ ...frame, type: 'input-failed', action: 'prompt', inputId: message.id, reason: 'request-timeout' }]),
    { failed: 'request-timeout', at: 20 });
});

test('standalone headless Codex pins noninteractive launch arguments', async t => {
  const { spawnHeadless } = await import('./entry.mjs');
  const cwd = mkdtempSync(join(tmpdir(), 'loom-oar-launch-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const command = join(cwd, 'codex');
  writeFileSync(command, `#!${process.execPath}
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') console.log(JSON.stringify({ id, result: { userAgent: 'codex/0.171.0' } }));
  if (method !== 'thread/start') continue;
  writeFileSync('launch.json', JSON.stringify({ argv: process.argv.slice(2), approvalPolicy: params.approvalPolicy }));
  console.log(JSON.stringify({ id, error: { code: -32603, message: 'fixture captured the launch' } }));
}
`, { mode: 0o700 });
  t.mock.method(codexRuntime, 'installation', async () => ({ kind: 'available', via: 'executable', command }));
  await assert.rejects(spawnHeadless({ cli: 'codex', cwd, project: cwd, task: 'T1', wave: 'W1', prompt: 'test' }), /fixture captured/);
  const { argv, approvalPolicy } = JSON.parse(readFileSync(join(cwd, 'launch.json'), 'utf8'));
  assert.equal(approvalPolicy, 'never');
  assert.ok(argv.includes('approval_policy="never"'));
  assert.ok(argv.includes('features.default_mode_request_user_input=false'));
});
