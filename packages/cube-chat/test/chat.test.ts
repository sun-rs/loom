import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createSessionKernel } from '@botiverse/oar/kernel';
import { ProcessTerminal } from '../vendor/pi-tui/dist/index.js';
import { runChat } from '../src/chat.ts';
import { clean } from '../src/view.ts';
import { openScripted } from './scripted.ts';

class TestTerminal extends ProcessTerminal {
  output = '';
  key = (_key: string) => {};
  override start(input: typeof this.key) { this.key = input; }
  override stop() {}
  override write(text: string) { this.output += clean(text); }
  override hideCursor() {}
  override showCursor() {}
  override get columns() { return 100; }
  override get rows() { return 30; }
  send(text: string) { this.key(text); this.key('\r'); }
  async see(text: string) {
    for (let i = 0; !this.output.includes(text) && i < 150; i++) await delay(10);
    assert.ok(this.output.includes(text), `Expected ${text} in ${this.output}`);
  }
}

for (const holder of [false, true]) test(holder ? 'queues while the holder works and releases on exit' : 'steers and interrupts a scripted turn', async () => {
  const base = await openScripted();
  const session = holder ? Object.assign(base, { openId: 'fixture', resolveInput() {},
    nativeStatus: () => ({ state: base.status().value.kind === 'running' ? 'working' : 'idle' }),
  }) : base;
  const terminal = new TestTerminal();
  const running = runChat(session, 'scripted', terminal);
  try {
    terminal.key('hold');
    terminal.key('\n');
    terminal.send('two lines');
    await terminal.see('First chunk');
    await terminal.see('demo-tool');
    terminal.send('fail');
    if (holder) await terminal.see('1 queued');
    else assert.ok(base.records().some(record => record.kind === 'request' && record.body.kind === 'steer'));
    assert.ok(base.records().some(record => record.kind === 'request' && record.body.kind === 'prompt'
      && record.body.input === 'hold\ntwo lines'));
    terminal.key('\x1b');
    await terminal.see('Interrupted');
    if (holder) await terminal.see('Scripted failure');
  } finally { terminal.key('\x03'); await running; }
  assert.ok(base.records().some(record => record.kind === 'request' && record.body.kind === 'dispose'));
});

test('renders and answers a retained OAR question', async () => {
  const base = await openScripted();
  const kernel = createSessionKernel(base.id);
  const request = kernel.request('toApp', { kind: 'native', type: 'item/tool/requestUserInput',
    native: { questions: [{ id: 'name', question: 'Your choice?', isSecret: true }] } }, { id: 'ask-1' });
  const terminal = new TestTerminal();
  const running = runChat({ ...base, rawEvents: kernel.rawEvents, async answerQuestion(id, answer) {
    assert.equal(id, request.id);
    assert.deepEqual(answer, { kind: 'answered', answers: { name: { text: 'private-value' } } });
    const response = kernel.respond(id, { kind: 'answered', native: '[redacted]' });
    return { kind: 'answered', requestId: id, response, seq: response.seq };
  } }, 'scripted', terminal);
  try {
    await terminal.see('blocked');
    await terminal.see('Your choice?');
    terminal.key('/answer ask-1 {"name":"private-value"}');
    await terminal.see('•••');
    terminal.key('\r');
    await terminal.see('idle');
    assert.ok(!terminal.output.includes('private-value'));
  } finally { terminal.key('\x03'); await running; }
});
