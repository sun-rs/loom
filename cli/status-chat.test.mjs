import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { accounts, now } from '../tasks/TUI-STATUS-2/fixtures/board.mjs';
import { boardView } from './status-view.mjs';
import { statusTui } from './status-tui.mjs';

const worker = { addr: 'worker-current', task: 'TUI-CURRENT', state: 'working', startedAt: now - 120_000, contextPercent: 37 };
const recent = { addr: 'worker-recent', task: 'TUI-RECENT', state: 'released', startedAt: now - 300_000, endedAt: now - 60_000 };
const board = { accounts, workers: [worker, recent], attention: [] };

test('interactive Status lists live and recent workers with elapsed time, context and account resets', () => {
  const { body } = boardView('/fixture', { board }, { now, width: 100, interactive: true });
  const screen = body.map(row => row.text).join('\n');
  assert.match(screen, /TUI-CURRENT.*working.*2m.*37%/);
  assert.match(screen, /TUI-RECENT.*released.*4m/);
  assert.match(screen, /Accounts[\s\S]*resets in 2h22m/);
  assert.deepEqual(body.flatMap(row => row.items).flatMap(item => item.chatWorker?.addr ?? []), [worker.addr, recent.addr]);
});

function terminal(t, options) {
  const input = new PassThrough();
  const output = new PassThrough();
  const rows = [];
  let wire = '';
  const rpc = [];
  Object.assign(input, { isTTY: true, isRaw: false, setRawMode(mode) { this.isRaw = mode; } });
  Object.assign(output, { isTTY: true, columns: 90, rows: 28 });
  output.on('data', bytes => {
    wire += bytes;
    for (const match of String(bytes).matchAll(/\x1b\[(\d+);1H\x1b\[2K([^\x1b]*)/g)) rows[Number(match[1]) - 1] = match[2];
  });
  const closed = statusTui({ project: '/fixture' }, { input, output, env: { NO_COLOR: '' }, now: () => now,
    async rpc(_project, method) { rpc.push(method); return board; }, ...options });
  t.after(() => input.end());
  return { input, output, rpc, closed, screen: () => rows.join('\n'), wire: () => wire };
}

test('invariant [egress] Worker tabs use read-only snapshots and sanitize chat, including on refresh', { timeout: 2000 }, async t => {
  const reads = [];
  const turns = [{ id: 'first', prompt: 'Which case failed?\x1b]0;INJECT\x07\x1bPSECRET-CONTROL\x1b\\',
    reply: 'The narrow case.\x1b[31m\x00\nDEPLOY_TOKEN=fixture-private-value\nHOME=/fixture-only',
    tools: [{ name: 'exec_command', status: 'completed', output: 'do not display\n'.repeat(60) + '秘密', exitCode: 0 }], receipt: 'DONE' },
  ...Array.from({ length: 18 }, (_, i) => ({ id: String(i), prompt: `Question ${i + 2}`, reply: `Answer ${i + 2}`, tools: [], receipt: 'completed' }))];
  const term = terminal(t, { workerSource: { async readTurns(project, addr) {
    reads.push([project, addr]);
    return { turns: addr === worker.addr ? [...turns] : [] };
  } } });
  const key = async bytes => { term.input.write(bytes); await new Promise(resolve => setImmediate(resolve)); };
  await key('');
  assert.match(term.screen(), /\[1: Status\]/);
  for (let i = 0; i < 5 && !term.screen().includes('› TUI-CURRENT'); i++) await key('\x1b[B');
  assert.match(term.screen(), /› TUI-CURRENT/);
  await key('\r');
  assert.match(term.screen(), /\[2: TUI-CURRENT\][\s\S]*Answer 19[\s\S]*Following/);
  await key('\x1b[5~');
  assert.match(term.screen(), /Paused/);
  assert.doesNotMatch(term.screen(), /Answer 19/);
  for (let i = 0; i < 4; i++) await key('\x1b[5~');
  assert.match(term.screen(), /Dispatch[\s\S]*Which case failed\?[\s\S]*Reply[\s\S]*The narrow case\.[\s\S]*exec_command.*61 lines.*906 bytes[\s\S]*Receipt · DONE/);
  assert.doesNotMatch(term.wire(), /INJECT|SECRET-CONTROL|fixture-private-value|fixture-only|do not display|\x1b\[31m|\x00/);
  term.output.columns = 31;
  term.output.emit('resize');
  assert.match(term.screen(), /Which case failed\?/);
  term.output.columns = 90;
  term.output.emit('resize');
  turns.push({ id: 'new', reply: 'Fresh answer', tools: [], receipt: 'DONE' });
  await key('G');
  assert.match(term.screen(), /Fresh answer[\s\S]*Following/);
  await key('\x1b[Z');
  assert.match(term.screen(), /› TUI-CURRENT/);
  await key('\x1b[B');
  await key('\r');
  assert.match(term.screen(), /\[3: TUI-RECENT\][\s\S]*No chat records/);
  await key('2');
  assert.match(term.screen(), /Fresh answer/);
  await key('\t');
  assert.match(term.screen(), /No chat records/);
  await key('w');
  assert.doesNotMatch(term.screen(), /\[3: TUI-RECENT\]/);
  await key('\x1b[A');
  await key('\r');
  assert.match(term.screen(), /\[2: TUI-CURRENT\][\s\S]*Fresh answer/);
  await key('\x1b');
  await new Promise(resolve => setTimeout(resolve, 55));
  assert.doesNotMatch(term.screen(), /\[2: TUI-CURRENT\]/);
  await key('q');
  assert.equal(await term.closed, 0);
  assert.equal(term.input.isRaw, false);
  assert.deepEqual(term.rpc, ['board']);
  assert.deepEqual(new Set(reads.map(parts => parts.join('/'))), new Set(['/fixture/worker-current', '/fixture/worker-recent']));
});

test('default source joins relay turns and delivery receipts with bounded read-only input', async t => {
  const { workerViewSource } = await import('./status-chat-source.mjs');
  const root = mkdtempSync(join(process.cwd(), '.status-chat-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const events = join(root, '.project', 'relay', 'events');
  const inbox = join(root, '.project', 'inbox');
  mkdirSync(events, { recursive: true });
  mkdirSync(inbox, { recursive: true });
  const id = '11111111-1111-4111-8111-111111111111';
  const relay = [{ type: 'turn-start', turnId: 'old', at: 1, ignored: 'x'.repeat(3000) }, { type: 'turn-start', at: 20 },
    { type: 'input-received', inputId: id }, { type: 'tool_call_started', callId: 'c', tool: 'shell' },
    { type: 'tool_call_ended', callId: 'c', content: [{ type: 'text', text: 'one\ntwo' }], exitCode: 0 },
    { type: 'turn-end', at: 24, finalReply: 'DONE fixture result', outcome: { kind: 'completed' } }];
  const text = relay.map(row => JSON.stringify({ streamId: 's', turnId: 'current', ...row })).join('\n') + '\n{"partial":';
  const path = join(events, `${worker.addr}.jsonl`);
  writeFileSync(path, text);
  writeFileSync(join(inbox, 'state.json'), JSON.stringify({ messages: [{ id, text: 'Fixture dispatch', target: { addr: worker.addr } }] }));
  const result = await workerViewSource.readTurns(root, worker.addr, { maxBytes: 1024, maxTurns: 1 });
  assert.equal(result.limited, true);
  assert.equal(result.turns.length, 1);
  assert.match(result.turns[0].prompt, /Fixture dispatch/);
  assert.equal(result.turns[0].reply, 'DONE fixture result');
  assert.equal(result.turns[0].receipt, 'DONE');
  assert.deepEqual(result.turns[0].tools, [{ name: 'shell', status: 'completed', exitCode: 0, lines: 2, bytes: 7 }]);
  symlinkSync(path, join(events, `${recent.addr}.jsonl`));
  assert.deepEqual((await workerViewSource.readTurns(root, recent.addr)).turns, []);
  assert.deepEqual((await workerViewSource.readTurns(root, '../worker-current')).turns, []);
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('native history stays within the Worker lifetime and joins an existing delivery completion once', async t => {
  const { workerViewSource } = await import('./status-chat-source.mjs');
  const root = mkdtempSync(join(process.cwd(), '.status-chat-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inbox = join(root, '.project', 'inbox');
  mkdirSync(inbox, { recursive: true });
  const transcriptPath = join(root, 'worker.jsonl');
  const row = (time, payload) => JSON.stringify({ type: 'event_msg', timestamp: new Date(time).toISOString(), payload });
  writeFileSync(transcriptPath, [row(1000, { type: 'task_started', turn_id: 'old' }),
    row(1100, { type: 'task_complete', turn_id: 'old', last_agent_message: 'Earlier session' }),
    row(3000, { type: 'task_started', turn_id: 'current' }),
    row(3500, { type: 'user_message', message: 'Native question' }),
    row(4000, { type: 'task_complete', turn_id: 'current', last_agent_message: 'DONE native answer' })].join('\n') + '\n');
  writeFileSync(join(inbox, 'state.json'), JSON.stringify({ messages: [{ id: 'fixture', target: { addr: worker.addr },
    text: 'Delivery question', createdAt: 2990, completion: { at: 4000, nativeTurnId: 'current', body: 'DONE delivered answer' } }] }));
  const result = await workerViewSource.readTurns(root, worker.addr, { worker: { ...worker, startedAt: 2000,
    cli: 'codex', transcriptPath } });
  assert.deepEqual(result.turns.map(({ prompt, reply, receipt }) => [prompt, reply, receipt]),
    [['Delivery question', 'DONE delivered answer', 'DONE']]);
});
