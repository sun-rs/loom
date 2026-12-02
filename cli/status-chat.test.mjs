import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { test } from 'node:test';
import { accounts, now } from '../tasks/TUI-STATUS-2/fixtures/board.mjs';
import { createSupervisor } from '../daemon/supervisor.mjs';
import { eventPath } from '../daemon/io.mjs';
import { projectIndex, socketPath } from './project.mjs';
import { workerViewSource } from './status-chat-source.mjs';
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

test('invariant [egress] default chat source reads masked daemon activity with an oversized inbox', async t => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'chat-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const daemon = createSupervisor(project, { activityOptions: { storeRoot: join(project, 'private') }, report() {} });
  t.after(daemon.shutdown);
  const addr = 'oar-00000000-0000-4000-8000-000000000001';
  const bind = (address, backend, extra) => projectIndex(project).register({ addr: address, role: 'worker',
    backend, cli: 'codex', project, cwd: project, startedAt: now - 60_000, endedAt: now, ...extra });
  bind(addr, 'headless');
  const path = eventPath(project, addr);
  mkdirSync(dirname(path), { recursive: true });
  const events = [
    { kind: 'turn_active', inputId: 'old' },
    { kind: 'message_ended', role: 'user', messageId: 'old', inputId: 'old', text: 'Older dispatch' },
    { kind: 'turn_ended', inputId: 'old', outcome: { kind: 'completed' } },
    { kind: 'turn_active', inputId: 'current' },
    { kind: 'message_ended', role: 'user', messageId: 'prompt', inputId: 'current', text: 'Snapshot dispatch' },
    { kind: 'tool_call_started', callId: 'c', tool: 'shell' },
    { kind: 'tool_call_ended', callId: 'c', content: 'tool-only\nbody', exitCode: 0 },
    { kind: 'message_ended', messageId: 'reply', inputId: 'current', text: 'DONE fixture result\nBearer mock-private-value' },
  ];
  writeFileSync(path, events.map((event, seq) => JSON.stringify({ ...event, streamId: 's', seq, at: now - 100 + seq }) + '\n').join(''));
  const native = join(project, 'native.jsonl');
  bind(recent.addr, 'tui', { transcriptPath: native });
  const row = (at, payload) => JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload }) + '\n';
  writeFileSync(native, row(now - 90_000, { type: 'user_message', message_id: 'old', message: 'Earlier session' }) +
    row(now - 100, { type: 'user_message', message_id: 'current', message: 'Current native dispatch' }));
  await daemon.tick();
  rmSync(path);
  rmSync(native);
  const inbox = join(project, '.project', 'inbox', 'state.json');
  mkdirSync(dirname(inbox), { recursive: true });
  const oversized = JSON.stringify({ messages: [{ target: { addr }, text: 'Stale inbox dispatch' }], padding: 'x'.repeat(1024 ** 2) });
  writeFileSync(inbox, oversized);
  const reads = [];
  const connect = t.mock.method(net, 'createConnection', address => {
    assert.equal(address, socketPath(project));
    const socket = new Duplex({ read() {}, write(body, _encoding, done) {
      const { command, args } = JSON.parse(body);
      reads.push({ command, args });
      daemon.handle(command, args).then(value => {
        this.push(JSON.stringify({ ok: true, ...value }));
        this.push(null);
        done();
      }, done);
    } });
    socket.setTimeout = () => {};
    queueMicrotask(() => socket.emit('connect'));
    return socket;
  });
  syncBuiltinESMExports();
  t.after(() => { connect.mock.restore(); syncBuiltinESMExports(); });
  const result = await workerViewSource.readTurns(project, addr, { maxTurns: 1, raw: true });
  assert.deepEqual(reads.map(({ command, args }) => [command, args.target, args.workerChatbox, args.kind]),
    [['activity-history', addr, true, 'messages'], ['activity-history', addr, true, 'tools']]);
  assert.ok(reads.every(({ args }) => args.raw === undefined));
  assert.equal(result.limited, true);
  assert.deepEqual(result.turns.map(({ prompt, reply, receipt }) => [prompt, reply, receipt]),
    [['Snapshot dispatch', 'DONE fixture result\n[REDACTED]', 'DONE']]);
  assert.deepEqual(result.turns[0].tools.map(({ name, lines, bytes }) => [name, lines, bytes]), [['shell', 2, 14]]);
  assert.doesNotMatch(JSON.stringify(result), /tool-only|mock-private-value/);
  assert.deepEqual((await workerViewSource.readTurns(project, recent.addr)).turns.map(turn => turn.prompt), ['Current native dispatch']);
  assert.deepEqual((await workerViewSource.readTurns(project, '../worker-current')).turns, []);
  assert.equal(readFileSync(inbox, 'utf8'), oversized);
});
