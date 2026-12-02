import assert from 'node:assert/strict';
import { execFile, spawnSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createAgentState } from '../lib/agent-state/index.mjs';
import { agentStateDirectory } from '../daemon/agent-status.mjs';
import { openIndex } from '../index/index.mjs';
import { readPolicy, spawnProfile } from './policy.mjs';
import { projectIndex, socketPath } from './project.mjs';
import { estimateTokens } from '../lib/agent-memory/lib/token-budget.mjs';
import { legacyMemoryLibrary } from '../lib/project-memory-library.mjs';
import { deliveryDecision } from '../inbox/admin.mjs';
import { wireText } from '../inbox/message.mjs';

const executable = fileURLToPath(new URL('../bin/loom', import.meta.url));
const file = path => new URL(path, import.meta.url);

test('status and cost show transcript metrics and separately measure the bound rotation briefing', t => {
  const f = fixture(t);
  const metadata = join(f.cwd, '.project');
  const jobs = join(metadata, 'loomd', 'sessions');
  mkdirSync(jobs, { recursive: true });
  mkdirSync(join(metadata, 'inbox'));
  const index = projectIndex(f.cwd);
  const now = Date.now();
  const startedAt = now - 50;
  const previous = 'old-leader';
  const successor = 'next-leader';
  const transcriptPath = join(f.cwd, 'next.jsonl');
  const row = { role: 'leader', backend: 'headless', cli: 'codex', cwd: f.cwd, project: f.cwd };
  index.register({ ...row, addr: previous, startedAt: now - 1000, endedAt: now - 30 });
  index.register({ ...row, addr: successor, startedAt, transcriptPath });
  index.beginRotation({ project: f.cwd, role: 'leader', predecessor: previous, successor, startedAt });
  index.bindRotation(successor, now - 20);
  const delivery = randomUUID();
  writeFileSync(join(jobs, successor + '.json'), JSON.stringify({ firstId: delivery, rotationReason: 'switch' }));
  writeFileSync(join(metadata, 'inbox', 'state.json'), JSON.stringify({ messages: [{ id: delivery,
    target: { addr: successor }, startup: true, completion: { nativeTurnId: 'brief', at: now - 20 } }] }));
  const event = (dt, payload) => ({ type: 'event_msg', timestamp: new Date(now + dt).toISOString(), payload });
  const usage = (dt, id, input_tokens, output_tokens) => ({ type: 'token_usage_record',
    timestamp: new Date(now + dt).toISOString(), payload: { response_id: id, usage: { input_tokens, output_tokens } } });
  const records = [event(-45, { type: 'task_started', turn_id: 'brief', model_context_window: 1000 }),
    event(-44, { type: 'user_message', message: wireText(delivery, 'Rotation briefing') }), usage(-30, 'one', 12, 3),
    event(-20, { type: 'task_complete', turn_id: 'brief', last_agent_message: 'Acknowledged' }),
    event(-17, { type: 'context_compacted' }), event(-16, { type: 'task_started', turn_id: 'later' }),
    usage(-10, 'two', 7, 1), event(-5, { type: 'task_complete', turn_id: 'later', last_agent_message: 'Done' })];
  const transcript = records.map(record => JSON.stringify(record)).join('\n') + '\n';
  writeFileSync(transcriptPath, transcript);
  const status = f.run(0, 'status', '--all', '--json');
  const metrics = status.seniorSessions.find(session => session.addr === successor);
  assert.deepEqual([metrics.turns, metrics.transcriptBytes, metrics.runtimeMs >= 50], [2, Buffer.byteLength(transcript), true]);
  assert.deepEqual([metrics.context.contextWindow, metrics.context.compactions, metrics.context.afterCompaction[0].percent], [1000, 1, 0.7]);
  assert.deepEqual(status.rotationsToday.leader.map(item => [item.successor, item.reason]), [[successor, 'switch']]);
  const result = f.run(0, 'cost');
  assert.deepEqual(result.rotationBriefings, { measured: 1, rawTokens: 15, entries: [{ role: 'leader', reason: 'switch',
    predecessor: previous, successor, inputTokens: 12, outputTokens: 3, rawTokens: 15 }] });
});

function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'cli-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, 'index.sqlite');
  const index = openIndex(path);
  const env = { ...process.env, HC_TERMINAL_ID: '', LOOM_PROJECT: '', LOOM_ADDR: '', LOOM_INDEX_PATH: path };
  const cli = (...args) => spawnSync(process.execPath, [executable, ...args], { cwd, env, encoding: 'utf8' });
  const run = (code, ...args) => {
    const result = cli(...args, ...(code && !args.includes('--json') ? ['--json'] : []));
    assert.equal(result.status, code, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  const register = (addr, changes = {}) => index.register({ addr, project: cwd, backend: 'tui', cli: 'codex', cwd, ...changes });
  return { cwd, index, env, cli, run, register };
}

test('loom hist exposes bounded L0, L1 and L2 activity views', t => {
  const f = fixture(t);
  f.register('activity', { role: 'leader', transcriptPath: fileURLToPath(file('../adapters/codex/fixtures/experiment/codex.jsonl')) });
  const history = ['hist', 'activity', '--project', f.cwd, '--json'];
  const overview = f.run(0, ...history, '--level', 'L0').activity;
  assert.ok(overview.recordCount > 0);
  const query = [...history, '--view', 'timeline', '--limit', '1', '--max-bytes', '4096'];
  const first = f.run(0, ...query).activity;
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = f.run(0, ...query, '--cursor', first.nextCursor).activity;
  assert.ok(second.items[0].loomSeq > first.items[0].loomSeq);
  const detail = f.run(0, ...history, '--level', 'L2', '--seq', String(first.items[0].loomSeq)).activity;
  assert.equal(detail.loomSeq, first.items[0].loomSeq);
  assert.equal(typeof detail.content, 'string');
});

test('memory search limits count and serialized tokens across title and keyword matches', t => {
  const f = fixture(t);
  const project = join(f.cwd, 'other');
  mkdirSync(project);
  writeFileSync(join(project, 'proof.txt'), 'proof');
  for (let n = 0; n < 12; n++) {
    legacyMemoryLibrary(project).writeMemory({ id: `fact-${n}`, scope: 'project', owner: 'leader',
      source: 'proof.txt', verified: '2025-01-01', keywords: n < 6 ? 'short' : 'long',
      title: n < 6 ? `Fact ${n}` : '限'.repeat(115) + n, body: 'Confirmed.' });
  }
  const args = ['--project', project, '--json'];
  assert.equal(f.run(0, 'memory', 'search', 'short', ...args).length, 5);
  const long = f.cli('memory', 'search', '限', ...args);
  assert.equal(long.status, 0, long.stderr || long.stdout);
  assert.equal(JSON.parse(long.stdout).length, 3);
  assert.ok(estimateTokens(long.stdout) <= 500);
  assert.match(f.cli('memory', 'search', 'Fact 0', '--project', project).stdout, /fact-0\.md.*Fact 0/);
  assert.deepEqual(f.run(0, 'memory', 'search', 'short', '--json'), []);
  assert.equal(f.run(2, 'memory', 'search').error.code, 'invalid-arguments');
});

test('lists the index and reads the newest requested turns from native Codex and agy headless logs', t => {
  const f = fixture(t);
  assert.deepEqual(f.run(0, 'ls', '--json').sessions, []);
  f.register('t1', { role: 'worker', task: 'T1', backend: 'headless', transcriptPath: fileURLToPath(file('../adapters/codex/fixtures/experiment/codex.jsonl')) });
  const other = join(f.cwd, 'other');
  mkdirSync(other);
  f.register('t2', { project: other, role: 'worker', backend: 'headless', cli: 'agy',
    transcriptPath: fileURLToPath(file('../adapters/agy/fixtures/orca-experiment.jsonl')) });

  assert.deepEqual(f.run(0, 'ls', '--json', '--project', f.cwd).sessions.map(row => row.addr), ['t1']);
  const l1 = f.run(0, 'hist', 'T1', '--turns', '2', '--json').turns;
  assert.deepEqual(l1.map(turn => turn.index), [4, 5]);
  assert.ok(l1.every(turn => Buffer.byteLength(turn.summary) <= 800));
  assert.match(l1[1].summary, /回复.*非零退出.*\(1\)/s);
  assert.equal(l1[1].status, 'completed');
  assert.ok(!l1[1].outcomes.includes('failed'));
  const l2 = f.run(0, 'hist', 't1', '--level', 'L2', '--json').turns;
  assert.equal(l2.length, 1);
  assert.match(l2[0].reply, /预期的文件不存在错误/);
  assert.equal(l2[0].calls, undefined);
  assert.equal(l2[0].tools[0].ordinal, 1);
  assert.ok(l2[0].tools[0].timestamp);
  assert.equal(f.run(0, 'hist', 't1', '--with-calls', '--json').turns[0].calls.length, 2);
  assert.ok(f.run(0, 'hist', 't2', '--turns', '1', '--json').turns[0].summary);
  assert.equal(f.run(2, 'hist', 't1', '--turns', '0', '--json').error.code, 'invalid-arguments');
  assert.equal(f.run(3, 'hist', 'nobody', '--json').error.code, 'not-found');
});

test('L2 distinguishes explicit tool cancellation from work still open at interruption', t => {
  const f = fixture(t);
  const path = join(f.cwd, 'interrupted.jsonl');
  const time = new Date().toISOString();
  const call = id => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'echo ' + id } });
  const result = (id, fields = {}) => ({ ...fields, message: { content: [{ type: 'tool_result', tool_use_id: id,
    ...(fields.is_error && { is_error: true }), content: 'tool response' }] }, type: 'user' });
  const rows = [
    { type: 'user', uuid: 'input', message: { content: 'Start several tools' } },
    { type: 'assistant', uuid: 'tools', message: { content: ['done', 'fail', 'cancel', 'open'].map(call) } },
    result('done'),
    result('fail', { is_error: true }),
    result('cancel', { toolUseResult: { interrupted: true } }),
    { type: 'user', message: { content: '[Request interrupted by user]' } },
  ].map(row => JSON.stringify({ ...row, timestamp: time }));
  writeFileSync(path, rows.join('\n') + '\n');
  f.register('t-interrupted', { cli: 'claude', transcriptPath: path });
  const [turn] = f.run(0, 'hist', 't-interrupted', '--level', 'L2', '--json').turns;
  assert.equal(turn.status, 'interrupted');
  assert.deepEqual(turn.tools.map(tool => tool.status), ['completed', 'failed', 'canceled', 'open']);
  assert.equal(turn.facts.openCalls, 1);
  assert.deepEqual(f.run(0, 'hist', 't-interrupted', '--only-failed', '--json').turns[0].tools.map(tool => tool.status), ['failed']);
});

test('status JSON shows the auth mode from Claude launch evidence even offline', t => {
  const f = fixture(t);
  const jobs = join(f.cwd, '.project', 'loomd', 'sessions');
  mkdirSync(jobs, { recursive: true });
  for (const authMode of ['subscription', 'api-key']) {
    const addr = 'loom-' + authMode;
    projectIndex(f.cwd).register({ addr, project: f.cwd, cwd: f.cwd, cli: 'claude', backend: 'tui' });
    writeFileSync(join(jobs, addr + '.json'), JSON.stringify({ authMode }));
  }
  const result = f.run(0, 'status', '--section', 'roles', '--project', f.cwd, '--json');
  assert.deepEqual(result.roles.map(row => row.authMode).sort(), ['api-key', 'subscription']);
});

test('T6 history groups interleaved test results with their own exits and closes nested exec output', t => {
  const f = fixture(t);
  const path = join(f.cwd, 't6.jsonl');
  const stamp = n => new Date(n * 1000).toISOString();
  const event = (type, payload) => ({ type, payload });
  const commands = ['node --test new.test.mjs', 'node --test baseline.test.mjs'];
  const checks = Array.from({ length: 4 }, (_, i) => {
    const base = i % 2 === 1;
    const id = `test-${i}`;
    return [
      event('response_item', { type: 'function_call', call_id: id, name: 'exec_command',
        arguments: JSON.stringify({ cmd: commands[Number(base)] }) }),
      event('response_item', { type: 'function_call_output', call_id: id, output: {
        exit_code: base ? 0 : 1, output: base ? '# tests 4\n# pass 4\n# fail 0' : '# tests 29\n# pass 0\n# fail 29',
      } }),
    ];
  }).flat();
  const rows = [event('event_msg', { type: 'task_started', turn_id: 't6' }),
    event('response_item', { type: 'function_call', name: 'exec_command', call_id: 'nested',
      arguments: '{"cmd":"git status"}' }),
    event('response_item', { type: 'function_call_output', call_id: 'nested', output: 'Script completed without a captured exit code' }),
    ...checks, event('event_msg', { type: 'task_complete', turn_id: 't6', last_agent_message: 'DONE\n原测试 4/4 全绿' }),
  ];
  writeFileSync(path, rows.map((row, i) => JSON.stringify({ ...row, timestamp: stamp(i + 1) })).join('\n') + '\n');
  f.register('t6', { role: 'worker', task: 'T6', transcriptPath: path });
  const [turn] = f.run(0, 'hist', 't6', '--json').turns;
  assert.match(turn.summary, /测试 node --test new\.test\.mjs ×2 0\/29 → 0\/29 · exit 1/);
  assert.match(turn.summary, /测试 node --test baseline\.test\.mjs ×2 4\/4 → 4\/4 · exit 0/);
  assert.doesNotMatch(turn.summary, /未结束工具/);
  assert.doesNotMatch(turn.summary, /MISMATCH/);
});

test('8f1d01d6 binds agy journal ends and Git evidence even when native turn IDs and times differ', t => {
  const f = fixture(t);
  const addr = 'oar-8f1d01d6', path = join(f.cwd, 'review.jsonl');
  const events = join(f.cwd, '.project/relay/events');
  const id = 'feb9db2b-177b-485d-ac4b-b244695d17b0';
  const sha = 'a'.repeat(40);
  mkdirSync(events, { recursive: true });
  const journal = [
    { type: 'turn-start', at: 3000, head: sha, observedAt: 3000 },
    { type: 'tool_call_started', at: 4000, callId: 'call-1', tool: 'read_file', input: { path: 'src.mjs' } },
    { type: 'tool_call_ended', at: 5000, callId: 'call-1', result: 'ok' },
    { type: 'turn-end', at: 8000, head: sha, observedAt: 8000,
      outcome: { kind: 'completed' }, inputIds: [id], unconfirmed: true, unconfirmedBody: 'PASS',
      git: { status: 'ok', source: 'git-worktree', baseCommit: sha, head: sha, files: [], numstat: { net: 0 } } },
  ];
  const native = [
    { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `[loom:${id}]\nReview` },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: 'src.mjs' } }] },
    { source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'PASS' },
  ];
  writeFileSync(join(events, addr + '.jsonl'), journal.map(row =>
    JSON.stringify({ streamId: 'old-stream', turnId: 'runtime-span', turn: 1, ...row })).join('\n') + '\n');
  writeFileSync(path, native.map((row, step_index) =>
    JSON.stringify({ ...row, step_index, created_at: new Date(1000 + step_index * 200).toISOString() })).join('\n') + '\n');
  f.register(addr, { cli: 'agy', backend: 'headless', role: 'auditor', transcriptPath: path });
  const result = f.run(0, 'hist', addr, '--level', 'L2', '--diff', '--json');
  assert.equal(result.turns.length, 1);
  assert.equal(result.turns[0].tools.length, 1);
  assert.equal(result.turns[0].tools[0].status, 'completed');
  assert.equal(result.turns[0].diff.turn.status, 'ok');
});

test('history pages through older L1 summaries and accepts stable cross-session cursors', t => {
  const f = fixture(t);
  function transcript(addr, offset, count, parent) {
    const transcriptPath = join(f.cwd, addr + '.jsonl');
    const rows = Array.from({ length: count }, (_, i) => {
      const turn_id = addr + '-' + (i + 1);
      const timestamp = new Date(Date.UTC(2026, 10, 24, 0, offset + i)).toISOString();
      return [{ type: 'task_started', turn_id }, { type: 'task_complete', turn_id, last_agent_message: 'DONE ' + turn_id }]
        .map(payload => JSON.stringify({ type: 'event_msg', timestamp, payload }));
    });
    writeFileSync(transcriptPath, rows.flat().join('\n') + '\n');
    f.register(addr, { role: parent ? 'leader' : 'worker', transcriptPath, parent });
  }
  transcript('t-worker', 0, 13);
  transcript('t-l1', 0, 7, 't-parent');
  transcript('t-l2', 7, 6, 't-l1');
  const read = (...args) => f.run(0, 'hist', ...args, '--project', f.cwd, '--json');
  const turns = (...args) => read(...args).turns.map(turn => turn.index);
  const latest = read('t-worker');
  assert.deepEqual(latest.turns.map(turn => turn.index), [9, 10, 11, 12, 13]);
  assert.equal(latest.pagination.nextBefore, '9');
  assert.deepEqual(turns('t-worker', '--page', '2'), [4, 5, 6, 7, 8]);
  assert.deepEqual(turns('t-worker', '--before', latest.pagination.nextBefore), [4, 5, 6, 7, 8]);
  assert.deepEqual(turns('t-worker', '--page', '3'), [1, 2, 3]);
  assert.deepEqual(turns('t-worker', '--page', '4'), []);
  assert.deepEqual(turns('t-worker', '--page', '2', '--turns', '3'), [8, 9, 10]);
  assert.deepEqual(turns('t-worker', '--all'), Array.from({ length: 13 }, (_, i) => i + 1));
  const rolePage = read('--role', 'leader');
  assert.equal(rolePage.pagination.nextBefore, 'turn:t-l2#2');
  const older = read('--role', 'leader', '--before', rolePage.pagination.nextBefore).turns;
  assert.deepEqual(older.map(turn => [turn.addr, turn.index]),
    [['t-l1', 4], ['t-l1', 5], ['t-l1', 6], ['t-l1', 7], ['t-l2', 1]]);
  assert.equal(f.run(2, 'hist', 't-worker', '--all', '--level', 'L2').error.code, 'invalid-arguments');
  assert.equal(f.run(2, 'hist', 't-worker', '--page', '0').error.code, 'invalid-arguments');
  assert.equal(f.run(2, 'hist', 't-worker', '--page', '2', '--turn', '2').error.code, 'invalid-arguments');
  assert.equal(f.run(2, 'hist', 't-worker', '--before', 'yesterday').error.code, 'invalid-arguments');
});

test('queries parent chains and role timelines by time and turn across sessions', t => {
  const f = fixture(t);
  function transcript(name, time) {
    const path = join(f.cwd, `${name}.jsonl`);
    const rows = [
      { type: 'task_started', turn_id: name },
      { type: 'user_message', message: `verify ${name}` },
      { type: 'task_complete', turn_id: name, last_agent_message: name },
    ].map(payload => JSON.stringify({ type: 'event_msg', timestamp: time, payload }));
    writeFileSync(path, rows.join('\n') + '\n');
    return path;
  }
  const first = '2026-11-24T00:00:00Z';
  const next = '2026-11-24T01:00:00Z';
  f.register('t-super', { role: 'super', transcriptPath: transcript('outside', first) });
  f.register('t-old', { role: 'leader', parent: 't-super', transcriptPath: transcript('before', first) });
  f.register('t-new', { role: 'leader', parent: 't-old', transcriptPath: transcript('after', next) });
  f.register('t-other', { role: 'leader', project: join(f.cwd, 'Q') });
  const byAddr = f.run(0, 'hist', 't-new', '--json');
  assert.deepEqual(byAddr.turns.map(turn => turn.addr), ['t-old', 't-new']);
  assert.equal(f.run(3, 'hist', 'leader', '--json').error.code, 'ambiguous-target');
  f.env.HC_TERMINAL_ID = 't-super';
  assert.equal(f.run(0, 'hist', 'leader', '--json').addr, 't-new');

  const role = ['hist', '--role', 'leader', '--project', f.cwd, '--json'];
  assert.deepEqual(f.run(0, ...role, '--since', next).turns.map(turn => turn.addr), ['t-new']);
  assert.deepEqual(f.run(0, ...role, '--since', 'turn:2').turns.map(turn => turn.timelineIndex), [2]);
  assert.equal(f.run(0, ...role, '--since', 'turn:t-old#1', '--level', 'L2').turns[0].reply, 'before');
  assert.equal(f.run(2, ...role, '--since', 'yesterday').error.code, 'invalid-arguments');

  f.register('t-unbound', { role: 'leader', parent: 't-new' });
  const partial = f.run(0, ...role);
  assert.equal(partial.turns.length, 2);
  assert.deepEqual(partial.missing.map(row => [row.addr, row.code]), [['t-unbound', 'not-ready']]);

  f.register('t-z', { project: 'undated', role: 'auditor', transcriptPath: transcript('first', undefined) });
  f.register('t-a', { project: 'undated', role: 'auditor', parent: 't-z', transcriptPath: transcript('second', undefined) });
  const undated = f.run(0, 'hist', '--role', 'auditor', '--project', f.cwd, '--json');
  assert.deepEqual(undated.turns.map(turn => turn.addr), ['t-z', 't-a']);
});

test('offline state reads the current checkpoint and reports unobserved sessions', t => {
  const f = fixture(t);
  const agent = createAgentState({ directory: agentStateDirectory(f.cwd), hc: false });
  const addr = 'oar-fixture';
  const startedAt = Date.now() - 1000;
  projectIndex(f.cwd).register({ project: f.cwd, cwd: f.cwd, addr, backend: 'headless', cli: 'codex', startedAt });
  projectIndex(f.cwd).register({ project: f.cwd, cwd: f.cwd, addr: 't3', backend: 'tui', endedAt: 100 });
  projectIndex(f.cwd).register({ project: f.cwd, cwd: f.cwd, addr: 't4', backend: 'tui' });
  agent.observeHost(addr, 'codex', { state: 'blocked', kind: 'question', eventAt: startedAt });
  const { state, stateSince, reason, offline, project, signals } = f.run(0, 'state', addr);
  assert.deepEqual([state, stateSince, reason, offline], ['blocked', startedAt, 'question', true]);
  assert.equal(project, f.cwd);
  assert.deepEqual(signals.context, { tokens: null, contextWindow: null, percent: null });
  assert.equal(f.run(0, 'state', 't3').state, 'exited');
  assert.equal(f.run(0, 'state', 't4').state, 'unreported');
  assert.equal(f.run(4, 'hist', addr, '--json').error.code, 'not-ready');
});

test('validates the policy example and rejects malformed capacity, drift, fast and model guidance', t => {
  const { cwd } = fixture(t);
  mkdirSync(join(cwd, '.project'));
  const path = join(cwd, '.project', 'policy.json');
  const example = JSON.parse(readFileSync(file('../examples/policy.json'), 'utf8'));
  assert.ok(!example.deny.some(({ cli }) => cli === 'claude'));
  assert.equal(example.roles.reviewer, undefined);
  for (const role of ['super', 'leader', 'auditor', 'worker']) {
    assert.ok(new Set(example.roles[role].preferred.map(({ cli }) => cli)).size >= 2, `${role} needs at least two CLI vendors`);
  }
  const select = role => spawnProfile(cwd, { role }).selected;
  writeFileSync(path, JSON.stringify(example));
  assert.equal(select('leader').effort, 'high');
  assert.equal(select('worker').effort, 'medium');
  assert.notEqual(select('auditor').cli, select('worker').cli);

  for (const invalid of [
    { roles: { leader: { maxActiveWorkers: 5 } } },
    { roles: { leader: { toolGuard: 'yes' } } },
    { roles: { super: { toolGuard: false } } },
    { roles: { leader: { maxActiveWorkers: 2.5 } } },
    { roles: { worker: { maxActiveWorkers: 3 } } },
    { drift: { slowCommandFactor: 1 } },
    { delivery: { coalesceMs: -1 } },
    { roles: { leader: { auth: 'yes' } } },
    { roles: { worker: { preferred: [{ cli: 'codex', model: 'fixture', effort: 'high', fast: 'true' }] } } },
    { roles: { auditor: { guidance: { vendorFamily: 'same' } } } },
    { roles: { worker: { guidance: { routineEffort: ['xhigh'] } } } },
  ]) {
    writeFileSync(path, JSON.stringify({ ...example, ...invalid }));
    assert.throws(() => select('worker'), { code: 'invalid-policy' });
  }
});

test('legacy roles.reviewer is ignored with a migration warning', t => {
  const f = fixture(t);
  const metadata = join(f.cwd, '.project');
  mkdirSync(metadata);
  const path = join(metadata, 'policy.json');
  const original = { roles: { reviewer: { maxDurationMs: 0, preferred: 'obsolete' }, leader: { maxActiveWorkers: 2 } } };
  writeFileSync(path, JSON.stringify(original));
  const warnings = [];
  const load = () => readPolicy(f.cwd, { warn: warning => warnings.push(warning) });
  assert.deepEqual(load().roles, { leader: { maxActiveWorkers: 2 } });
  load();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Remove roles\.reviewer/);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), original);
  assert.equal(f.run(2, 'spawn', 'reviewer', '--cwd', f.cwd, '--wave', 'W', 'Check evidence').error.code, 'invalid-arguments');
});

test('worker admission counts live sessions by parent and project across waves', async t => {
  const { cwd, env } = fixture(t);
  mkdirSync(join(cwd, '.project'));
  const policy = join(cwd, '.project', 'policy.json');
  writeFileSync(policy, '{}');
  const index = projectIndex(cwd);
  const register = (addr, role, changes = {}) =>
    index.register({ addr, role, project: cwd, backend: 'headless', cli: 'codex', cwd, ...changes });
  register('lead', 'leader', { pane: 'lead-pane' });
  register('other-lead', 'leader');
  register('foreign', 'worker', { project: 'other-project', parent: 'lead' });
  register('exited', 'worker', { parent: 'lead', endedAt: 1 });
  register('other', 'worker', { parent: 'other-lead' });
  register('audit', 'auditor', { parent: 'lead' });
  register('initial', 'worker', { parent: 'lead', wave: 'earlier' });

  const server = createServer(socket => {
    socket.once('data', body => {
      const { args, caller, capability } = JSON.parse(body);
      try {
        assert.equal(caller, undefined);
        assert.equal(args.workerCaller, undefined);
        assert.equal(capability, 'fixture-leader');
        if (args.task === 'second') assert.deepEqual([args.deliver, args.barrier, args['expect-red']], ['barrier', 'W', true]);
        spawnProfile(cwd, { ...args, workerCaller: 'lead' });
        const session = register(args.task, 'worker', { parent: 'lead', wave: args.wave });
        socket.end(JSON.stringify({ ok: true, session }));
      } catch (error) {
        socket.end(JSON.stringify({ ok: false, error: { code: error.code, message: error.message } }));
      }
    });
  }).listen(socketPath(cwd));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');

  async function spawn(task, ...parent) {
    const args = [executable, 'spawn', 'worker', '--cwd', cwd, '--project', cwd, '--task', task,
      '--wave', task, '--cli', 'codex', '--model', 'fixture', '--effort', 'medium', ...parent, 'start', '--json'];
    try {
      const { stdout } = await promisify(execFile)(process.execPath, args, {
        env: { ...env, LOOM_PROJECT: cwd, LOOM_CAPABILITY: 'fixture-leader' },
      });
      return JSON.parse(stdout);
    } catch (error) {
      assert.equal(error.code, 1, error.stderr);
      return JSON.parse(error.stdout);
    }
  }
  assert.equal((await spawn('second', '--parent', 'lead', '--deliver', 'barrier', '--barrier', 'W', '--expect-red')).ok, true);
  const attempts = await Promise.all([spawn('third'), spawn('fourth', '--parent', 'lead-pane')]);
  assert.equal(attempts.filter(result => result.ok).length, 1);
  assert.match(attempts.find(result => !result.ok).error.message, /lead.*3 active workers \(limit 3\)/);
  index.update('initial', { endedAt: 2 });
  assert.equal((await spawn('replacement')).ok, true);

  writeFileSync(policy, '{"roles":{"leader":{"maxActiveWorkers":4}}}');
  assert.equal((await spawn('extra-one')).ok, true);
  assert.equal((await spawn('extra-two')).error.code, 'worker-capacity');
  assert.equal((await spawn('over-limit')).error.code, 'worker-capacity');
});

test('prints the project board while offline and sends an explicit switch profile to loomd', async t => {
  const f = fixture(t);
  mkdirSync(join(f.cwd, '.project', 'loomd'), { recursive: true });
  projectIndex(f.cwd).register({ addr: 'lead', role: 'leader', project: f.cwd, backend: 'headless',
    cli: 'codex', cwd: f.cwd });
  const board = f.run(0, 'status', '--project', f.cwd, '--json');
  assert.equal(board.running, false);
  assert.deepEqual(board.roles, [{ role: 'leader', count: 1 }]);
  assert.deepEqual(board.attention, []);
  assert.match(f.cli('status', '--all', '--project', f.cwd).stdout, /Roles.*leader codex unreported offline.*\n.*Waves and cards/s);
  const server = createServer(socket => {
    socket.once('data', body => {
      const { command, args } = JSON.parse(body);
      socket.end(JSON.stringify({ ok: true, command, ...args }));
    });
  }).listen(socketPath(f.cwd));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const { stdout } = await promisify(execFile)(process.execPath, [executable, 'switch', 'worker',
    '--project', f.cwd, '--to', 'codex/fixture/high/fast'], { env: f.env });
  const receipt = JSON.parse(stdout);
  assert.equal(receipt.command, 'switch');
  assert.equal(receipt.role, 'worker');
  assert.equal(receipt.to, 'codex/fixture/high/fast');
  const call = (...args) => promisify(execFile)(process.execPath, [executable, ...args, '--project', f.cwd], { env: f.env });
  const pack = await call('gate', 'pack', 'G1');
  assert.equal(JSON.parse(pack.stdout).gate, 'G1');
  assert.equal(pack.stderr, '');
  assert.equal(JSON.parse((await call('notifications', '--complete', 'done', '--phase', 'goal-3')).stdout).phase, 'goal-3');
  assert.equal(JSON.parse((await call('notifications', '--needs-decision', 'choose', '--kind', 'decision')).stdout).kind, 'decision');
  for (const args of [['--phase', 'goal-3'], ['--needs-decision', 'choose', '--kind', 'decision', '--audit-escalation', 'major-risk']]) {
    assert.equal(f.run(2, 'notifications', ...args).error.code, 'invalid-arguments');
  }
});

for (const [pilot, closedTodos, closedWorkers, backlog, idleWorkers] of [
  ['pilot-2', 1340, 231, 25, 3],
  ['pilot-cell', 1310, 208, 13, 2],
]) {
  test('R69 status on ' + pilot, async t => {
    const f = fixture(t);
    const project = join(f.cwd, pilot);
    const runtime = join(project, '.project', 'loomd');
    const inbox = join(project, '.project', 'inbox');
    mkdirSync(join(runtime, 'sessions'), { recursive: true });
    mkdirSync(inbox);
    const now = Date.now();
    const old = now - 25 * 60 * 60_000;
    const startedAt = now - 16 * 60_000;
    const id = (type, i) => `00000000-0000-4000-8000-${type}${String(i).padStart(11, '0')}`;
    const rules = { state: 'stale', ruleVersion: 'stale-rules-version', rulingsVersion: 'stale-rulings-version' };
    const active = [
      { addr: 'leader-live', role: 'leader', state: 'idle', rules },
      { addr: 'auditor-live', role: 'auditor', state: 'awaiting-user', userPrompt: { kind: 'awaiting-user', since: startedAt } },
      { addr: 'worker-live', role: 'worker', state: 'busy', task: 'SHIP-THIS' },
      ...Array.from({ length: idleWorkers }, (_, i) => ({ addr: 'idle-worker-' + i, role: 'worker',
        state: 'idle-warm', task: 'KEEP-WARM-' + i })),
    ];
    const index = projectIndex(project);
    const base = { project, cwd: project, cli: 'codex', backend: 'headless' };
    for (const { addr, role, task } of active) index.register({ ...base, addr, role, task, startedAt });
    const closed = Array.from({ length: closedWorkers }, (_, i) => {
      const addr = `closed-worker-${i}`;
      const row = { ...base, addr, task: addr, wave: 'past-wave', role: 'worker', endedAt: old, startedAt: old - 1000 };
      index.register(row);
      writeFileSync(join(runtime, 'sessions', addr + '.json'), JSON.stringify({ row, closed: { at: old, reason: 'closed' } }));
      return { addr, role: 'worker', state: i % 2 ? 'closed' : 'exited' };
    });
    const successor = 'failed-handover-addr';
    index.beginRotation({ project, role: 'leader', predecessor: active[0].addr, successor, startedAt: now - 2000 });
    index.failRotation(successor, now - 1000, 'historical-handover-failure');
    writeFileSync(join(runtime, 'notifications.json'), JSON.stringify([{
      type: 'leader-handover-failed', addr: successor, text: 'historical-handover-failure', at: now - 1000, project,
    }]));
    writeFileSync(join(runtime, 'layout.json'), JSON.stringify({ space: { name: project, id: 'herdr-space-' + id(8, 1) },
      tabs: { leader: { name: 'Leader', id: 'herdr-tab-' + id(8, 2) } } }));
    writeFileSync(join(runtime, 'release.json'), JSON.stringify({ current: { id: 'fixture-release' } }));
    const account = { cli: 'codex', source: 'codex-rollout', masked_account: 'fixture@example.test', limit_id: 'codex',
      observed_at: new Date(now - 3 * 60 * 60_000).toISOString() };
    writeFileSync(join(runtime, 'accounts.json'), JSON.stringify({ version: 1, pending_warnings: [], snapshots: [
      { ...account, bucket: 'primary', resets_at: new Date(now + 30 * 60_000).toISOString(), window_minutes: 10080, used_percent: 43 },
      { ...account, bucket: 'secondary', resets_at: new Date(now - 60_000).toISOString(), window_minutes: 300, used_percent: 99 },
    ] }));
    const deliveries = Array.from({ length: backlog }, (_, i) => ({
      id: id(1, i), phase: i === 0 ? 'upgrade-held' : 'queued', mode: 'queue', target: { addr: active[0].addr },
      createdAt: now - (93 - i) * 60_000, stalledAt: i > 1 ? now - 140_000 : undefined, pendingReason: 'waiting-writable',
      ...(i === 0 && { upgradeHold: { id: 'prior-release', reason: 'age', at: now, ageMs: 93 * 60_000 } }),
    }));
    const fresh = { id: id(1, backlog), phase: 'queued', mode: 'queue', target: { addr: active[0].addr }, createdAt: now };
    const suppressed = Array.from({ length: 600 }, (_, i) => ({ id: id(2, i), phase: 'received',
      target: { addr: active[0].addr }, expectReply: true, received: { at: now - i },
      completion: { at: now - i, relay: { status: 'suppressed', reason: 'no-final-reply' } } }));
    writeFileSync(join(inbox, 'state.json'), JSON.stringify({ messages: [...deliveries, fresh, ...suppressed] }));
    const open = Array.from({ length: 4 }, (_, i) => ({ id: id(3, i), project, kind: 'decision', owner: 'super',
      subject: `Review item ${i}`, createdAt: old, stageEnteredAt: old, pausedFor: [], escalations: [], overdue: i === 0 }));
    const todos = [...open, ...Array.from({ length: closedTodos }, (_, i) => ({ ...open[0], id: `closed-todo-${i}`,
      resolvedAt: old + 1000, resolution: 'reviewed', text: 'Prior pilot action and supporting evidence. '.repeat(11) }))];
    writeFileSync(join(runtime, 'todos.json'), JSON.stringify(todos));
    const legacyDecision = { id: id(5, 1), since: startedAt, addr: active[0].addr };
    const snapshot = { ok: true, sessions: [...active, ...closed], todos, exits: closed.map(({ addr }) =>
      ({ addr, role: 'worker', since: now - 1000, reason: 'historical-exit-marker' })),
    health: { roles: [], alerts: [], projects: [{ project, lastProgressAt: now - 180_000,
      pendingDecisions: [legacyDecision, { ...legacyDecision, id: open[1].id }], pendingCount: 2, alertCount: 0 }] } };
    const statusRequests = [];
    const server = createServer(socket => socket.once('data', body => {
      const { command, args } = JSON.parse(body);
      if (command === 'status') statusRequests.push(args);
      socket.end(JSON.stringify(command === 'todo' ? { ok: true, todos: args.all ? todos : open } : snapshot));
    })).listen(socketPath(project));
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const run = (...args) => promisify(execFile)(process.execPath, [executable, 'status', ...args],
      { cwd: project, env: f.env, maxBuffer: 5 * 1024 * 1024 }).then(({ stdout }) => stdout);
    const [human, json, history, historyText] = await Promise.all([run(), run('--json'), run('--all', '--json'), run('--all')]);
    assert.deepEqual(statusRequests.toSorted((a, b) => Number(a.all) - Number(b.all)), [
      { all: false, summary: true }, { all: false, summary: true }, { all: true }, { all: true },
    ]);
    const bytes = value => Buffer.byteLength(value);
    const lines = value => value.trimEnd().split('\n').length;
    t.diagnostic(`${pilot}: text ${bytes(human)} B / ${lines(human)} lines, JSON ${bytes(json)} B / ${lines(json)} lines, all JSON ${bytes(history)} B`);

    await t.test('human output groups current issues and keeps the required lines', () => {
      assert.ok(bytes(human) <= 1024, `${bytes(human)} B exceeds the 1 KB budget`);
      assert.ok(lines(human) <= 8, human);
      assert.equal(human.match(/^Decisions · /gm)?.length, 1);
      assert.match(human, /^Decisions · .*needs decision 4.*overdue decisions 1.*awaiting user 1/m);
      assert.match(human, new RegExp(`^Loom · ${pilot} · online · release fixture-release · last progress`, 'm'));
      assert.match(human, /^Needs attention · .*deliver.*\b1h 3[0-3]m\b.*leader/m);
      assert.match(human, /stale rules.*leader/);
      assert.equal(human.match(/^Needs attention · /gm)?.length, 1);
      assert.match(human, /^Running cards · SHIP-THIS \(16m\)/m);
      assert.match(human, /^Roles · .*leader.*auditor.*worker/m);
      assert.match(human, /^Accounts · codex 57% left .*reset.* · claude — · agy — · opencode —$/m);
      assert.equal(human.match(/\bcodex\b/g)?.length, 1, human);
      assert.doesNotMatch(human, /无快照|snapshot unavailable|unknown/);
      assert.match(human, new RegExp(`^Hygiene · 0 orphan processes · ${idleWorkers} idle workers · 4 open todos`, 'm'));
      assert.match(human, /status --section deliveries\|todos\|roles\|accounts.*todo show.*card show.*log/);
      assert.doesNotMatch(human, /00000000-0000|KEEP-WARM|stale-rules-version|2026-\d\d-\d\dT/);
    });

    await t.test('default JSON has counts and actionable IDs', () => {
      assert.ok(bytes(json) <= 4096, `${bytes(json)} B exceeds the 4 KB budget`);
      assert.equal(lines(json), 1);
      const view = JSON.parse(json);
      assert.equal(view.release, 'fixture-release');
      assert.deepEqual(view.hygiene, { orphanProcesses: 0, idleWorkers, openTodos: 4 });
      const deliveryIssues = view.attention.filter(row => ['held-deliveries', 'stalled-deliveries'].includes(row.kind));
      assert.equal(deliveryIssues.reduce((sum, row) => sum + row.count, 0), backlog);
      assert.deepEqual(new Set(deliveryIssues.flatMap(row => row.ids)), new Set(deliveries.map(row => row.id)));
      assert.deepEqual(view.attention.find(row => row.kind === 'overdue-decisions').ids, [open[0].id]);
      assert.deepEqual(new Set(view.attention.find(row => row.kind === 'needs-decision').ids),
        new Set([...open.slice(1).map(row => row.id), legacyDecision.id]));
      assert.deepEqual(view.attention.find(row => row.kind === 'awaiting-user').ids, [active[1].addr]);
      assert.ok(!view.attention.some(row => row.kind === 'role-down'));
      assert.ok(view.attention.find(row => row.kind === 'stale-rules').ids.includes(active[0].addr));
      assert.deepEqual(view.cards.map(row => row.task), ['SHIP-THIS']);
      const [codex, ...others] = view.accounts;
      assert.deepEqual(codex, { cli: 'codex', remainingPercent: 57, resetsAt: now + 30 * 60_000, stale: true });
      assert.deepEqual(others, [{ cli: 'claude' }, { cli: 'agy' }, { cli: 'opencode' }]);
      assert.doesNotMatch(json, new RegExp(`${fresh.id}|Review item|KEEP-WARM|stale-rules-version`));
    });

    await t.test('both defaults exclude history, settled items and Herdr identifiers', () => {
      for (const output of [human, json]) assert.doesNotMatch(output,
        /closed-worker-|\bclosed\b|\bexited\b|closed-todo-|historical-handover-failure|failed-handover-addr|historical-exit-marker|suppressedReplies|suppressed replies|no-final-reply|"exits"|herdr-(?:space|tab)-/i);
      assert.ok(bytes(history) > 1_200_000, 'the expanded state has production-scale history');
      const detail = JSON.parse(history);
      assert.equal(detail.todos.length, open.length + closedTodos);
      assert.equal(detail.sessions.length, active.length + closedWorkers);
      assert.equal(detail.suppressedReplies.length, suppressed.length);
      assert.match(historyText, /historical-handover-failure/);
      assert.match(historyText, /herdr-tab-/);
    });

    for (const [section, examples] of [
      ['deliveries', [deliveries[0].id, deliveries.at(-1).id, fresh.id]],
      ['todos', open.map(row => row.id)],
      ['roles', [active[0].addr, rules.ruleVersion]],
      ['accounts', ['codex', 'f***@example.test']],
    ]) {
      await t.test('section ' + section + ' in both formats', async () => {
        const [sectionText, sectionJson] = await Promise.all([run('--section', section), run('--section', section, '--json')]);
        assert.ok(Array.isArray(JSON.parse(sectionJson)[section]));
        for (const example of examples) for (const output of [sectionText, sectionJson]) assert.ok(output.includes(example), example);
        assert.doesNotMatch(sectionJson, /herdr-(?:space|tab)-|closed-todo-|historical-handover-failure/);
      });
    }
    await t.test('invalid sections are rejected and all can include section history', async () => {
      await assert.rejects(run('--section', 'history', '--json'), error => error.code === 2 &&
        /invalid.*section.*deliveries.*todos.*roles.*accounts/i.test(error.stdout + error.stderr));
      const scoped = JSON.parse(await run('--section', 'todos', '--all', '--json'));
      assert.equal(scoped.todos.length, todos.length);
    });
    if (pilot === 'pilot-cell') await t.test('role-down persists until a successor takes office', async () => {
      const auditor = active[1];
      const replacement = 'auditor-pending-successor';
      index.update(auditor.addr, { endedAt: now - 2000 });
      index.register({ ...base, addr: replacement, role: auditor.role, startedAt: now - 1000 });
      index.beginRotation({ project, role: auditor.role, predecessor: auditor.addr, successor: replacement, startedAt: now - 1000 });
      const [text, structured] = await Promise.all([run(), run('--json')]);
      assert.match(text, /^Needs attention · .*role down 1.*auditor/m);
      assert.doesNotMatch(text, /historical-handover-failure|closed-worker-/);
      const alert = JSON.parse(structured).attention.find(row => row.kind === 'role-down');
      assert.deepEqual([alert.count, alert.object, alert.ids], [1, 'auditor', [auditor.addr]]);
      index.bindRotation(replacement, now);
      assert.doesNotMatch(await run('--json'), /role-down|auditor-live/);
    });
    if (pilot === 'pilot-2') await t.test('backlog growth keeps exact counts and bounds the ID sample', async () => {
      const burst = Array.from({ length: 500 }, (_, i) => ({ ...deliveries.at(-1), id: id(4, i) }));
      writeFileSync(join(inbox, 'state.json'), JSON.stringify({ messages: [...deliveries, ...burst] }));
      const [text, structured] = await Promise.all([run(), run('--json')]);
      assert.ok(bytes(text) <= 1024 && bytes(structured) <= 4096);
      const { count, ids, omitted } = JSON.parse(structured).attention.find(row => row.kind === 'stalled-deliveries');
      assert.equal(count, 524);
      assert.equal(count - ids.length, omitted);
      assert.ok(ids.length > 0 && omitted > 0);
    });
    if (pilot === 'pilot-2') await t.test('R3 held delivery does not inflate decisions', async () => {
      const held = deliveries[0];
      const ordinary = open[1];
      snapshot.todos = [ordinary, ...deliveryDecision(held, project)];
      snapshot.health.projects[0].pendingDecisions = [];
      snapshot.health.projects[0].pendingCount = 0;
      writeFileSync(join(inbox, 'state.json'), JSON.stringify({ messages: [held] }));
      const [text, json] = await Promise.all([run(), run('--json')]);
      assert.match(text, /^Decisions · needs decision 1 \(/m);
      assert.match(text, /^Needs attention · held deliveries 1 \(/m);
      const issues = JSON.parse(json).attention.filter(row => ['needs-decision', 'held-deliveries'].includes(row.kind));
      assert.deepEqual(issues.map(({ kind, count, ids }) => [kind, count, ids]), [
        ['held-deliveries', 1, [held.id]], ['needs-decision', 1, [ordinary.id]],
      ]);
      assert.ok(bytes(text) <= 1024 && bytes(json) <= 4096);
    });
  });
}

test('R69 quiet status has four or five lines including its offline todo hygiene', t => {
  const f = fixture(t);
  const runtime = join(f.cwd, '.project', 'loomd');
  mkdirSync(runtime, { recursive: true });
  projectIndex(f.cwd).register({ addr: 'agy-live', role: 'leader', project: f.cwd, cwd: f.cwd, cli: 'agy', backend: 'headless' });
  const now = Date.now();
  writeFileSync(join(runtime, 'todos.json'), JSON.stringify([{ id: 'offline-todo', kind: 'manual', owner: 'leader',
    project: f.cwd, subject: 'Offline check', createdAt: now, stageEnteredAt: now, pausedFor: [], escalations: [] }]));
  const { status, stdout } = f.cli('status');
  assert.equal(status, 0);
  assert.ok([4, 5].includes(stdout.trimEnd().split('\n').length), stdout);
  assert.match(stdout, /Loom · .* · offline · release .* · last progress/);
  assert.match(stdout, /Hygiene · 0 orphan processes · 0 idle workers · 1 open todos/);
  assert.doesNotMatch(stdout, /offline-todo|Needs attention|Running cards/);
  const limitation = /done reports late.*agy timer is pending/;
  for (const format of [[], ['--json']]) {
    assert.doesNotMatch(f.cli('status', ...format).stdout, limitation);
    assert.doesNotMatch(f.cli('status', '--all', ...format).stdout, limitation);
    assert.match(f.cli('status', '--section', 'roles', ...format).stdout, limitation);
  }
  assert.match(f.cli('status', '--section', 'todos').stdout, /offline-todo/);
  writeFileSync(join(runtime, 'reminder-view.json'), JSON.stringify({ count: 1, overdue: 1,
    items: [{ id: 'silenced-todo', owner: 'leader', overdue: true, subject: 'Quota pause',
      silencedAt: now, silenceReason: 'max-reminders' }] }));
  assert.match(f.cli('status', '--section', 'todos').stdout, /silenced-todo.*提醒已达上限/);
  assert.equal(f.run(0, 'status', '--section', 'todos', '--json').todos[0].silencedAt, now);
  writeFileSync(join(runtime, 'notifications.json'), JSON.stringify([{ id: 'offline-decision', project: f.cwd,
    type: 'needs-decision', text: 'Decide offline', at: now }]));
  assert.match(f.cli('status').stdout, /^Decisions · needs decision 1.*super/m);
  assert.deepEqual(f.run(0, 'status', '--json').attention.find(row => row.kind === 'needs-decision').ids, ['offline-decision']);
});

test('cost totals native usage and counts only calls after the passing result', t => {
  const f = fixture(t);
  function transcript(name, entries) {
    const path = join(f.cwd, `${name}.jsonl`);
    writeFileSync(path, entries.map(([seconds, type, payload]) =>
      JSON.stringify({ type, timestamp: new Date(seconds * 1000).toISOString(), payload })).join('\n') + '\n');
    return path;
  }
  const start = (time, id) => [time, 'event_msg', { type: 'task_started', turn_id: id }];
  const end = (time, id) => [time, 'event_msg', { type: 'task_complete', turn_id: id, last_agent_message: 'DONE' }];
  const call = (time, id, input, cached, write, output) => [time, 'token_usage_record', { response_id: id, usage: {
    input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output,
  } }];
  const command = (time, id) => [time, 'response_item', { type: 'function_call', call_id: id,
    name: 'exec_command', arguments: '{"cmd":"npm test"}' }];
  const result = (time, id, exitCode) => [time, 'event_msg', { type: 'exec_command_end', call_id: id, exit_code: exitCode }];
  const worker = transcript('worker', [
    start(1, 'worker-1'), command(2, 'early-pass'), result(3, 'early-pass', 0), call(4, 'early', 100, 50, 0, 5),
    command(5, 'final-pass'), call(6, 'during', 110, 60, 10, 5), result(7, 'final-pass', 0),
    call(8, 'tail', 120, 80, 0, 5), end(9, 'worker-1'),
    start(10, 'worker-2'), command(11, 'fail'), result(12, 'fail', 1), call(13, 'failure', 30, 0, 0, 5), end(14, 'worker-2'),
  ]);
  f.register('worker', { role: 'worker', task: 'TEST', transcriptPath: worker });
  f.register('worker-alias', { role: 'worker', transcriptPath: worker });
  f.register('leader', { role: 'leader', transcriptPath: transcript('leader', [
    start(20, 'leader-1'), call(21, 'startup', 20, 0, 0, 5), end(22, 'leader-1'),
    start(23, 'leader-2'), call(24, 'wake', 10, 5, 0, 5), end(25, 'leader-2'),
  ]) });
  f.register('unbound', { role: 'auditor' });
  f.register('foreign', { role: 'worker', project: join(f.cwd, 'other') });

  const report = f.run(0, 'cost', '--project', f.cwd);
  const { estimatedCostUsd, estimatedCostShare, ...totals } = report.byRole.worker;
  assert.deepEqual(totals, {
    sessions: 2, turns: 2, turnsWithUsage: 2, modelCalls: 4, rawTokens: 380, inputTokens: 360,
    freshInputTokens: 160, cachedInputTokens: 190, cacheWriteInputTokens: 10, outputTokens: 20, reasoningOutputTokens: 0,
  });
  assert.equal(estimatedCostUsd, (160 * 2.5 + 10 * 2.5 + 190 * 0.25 + 20 * 15) / 1_000_000);
  assert.equal(estimatedCostShare, report.estimatedWorkerShare);
  assert.equal(report.pricing.estimate, true);
  assert.equal(report.leaderWakes, 1);
  assert.equal(report.rawTokens, 420);
  assert.equal(report.workerShare, 380 / 420);
  assert.deepEqual(report.workerTurns.map(turn => [turn.turn, turn.modelCalls, turn.lastPassingAcceptanceAt, turn.callsAfterAcceptance]), [
    [1, 3, new Date(7000).toISOString(), 1], [2, 1, null, null],
  ]);
  assert.deepEqual(report.missing, [{ addr: 'unbound', code: 'not-ready' }]);
});

test('cost splits Claude and agy cache usage and pairs their passing results', t => {
  const f = fixture(t);
  mkdirSync(join(f.cwd, '.project'), { recursive: true });
  writeFileSync(join(f.cwd, '.project', 'policy.json'), JSON.stringify({
    cost: { prices: { agy: { freshInput: 4, cacheWrite: 5, cacheRead: 0.4, output: 20 } } },
  }));
  const time = seconds => new Date(seconds * 1000).toISOString();
  const add = (cli, rows) => {
    const transcriptPath = join(f.cwd, `${cli}.jsonl`);
    writeFileSync(transcriptPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    f.register(cli, { role: 'worker', cli, transcriptPath });
  };
  const agy = (step_index, source, type, payload) =>
    ({ step_index, source, type, created_at: time(step_index + 1), ...payload });
  const agyUsage = { input_tokens: 10, cache_read_tokens: 5, cache_write_tokens: 3, output_tokens: 2 };
  add('agy', [
    agy(0, 'USER_EXPLICIT', 'USER_INPUT', { content: 'Run acceptance' }),
    agy(1, 'MODEL', 'PLANNER_RESPONSE', { ...agyUsage, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
    agy(2, 'MODEL', 'GENERIC', { content: 'Command exited with code 0.\nCommand output:\npassed' }),
    agy(3, 'MODEL', 'PLANNER_RESPONSE', { ...agyUsage, content: 'DONE' }),
  ]);
  const claude = (seconds, type, content, message = {}) =>
    ({ timestamp: time(seconds), uuid: String(seconds), type, message: { content, ...message } });
  const claudeUsage = { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 3, output_tokens: 2 };
  add('claude', [
    claude(1, 'user', [{ type: 'text', text: 'Run acceptance' }]),
    claude(2, 'assistant', [{ type: 'tool_use', id: 'check', name: 'Bash', input: { command: 'npm test' } }],
      { stop_reason: 'tool_use', usage: claudeUsage }),
    claude(3, 'user', [{ type: 'tool_result', tool_use_id: 'check', content: 'passed' }]),
    claude(4, 'assistant', [{ type: 'text', text: 'DONE' }], { stop_reason: 'end_turn', usage: claudeUsage }),
  ]);

  const report = f.run(0, 'cost', '--project', f.cwd);
  const { rawTokens, freshInputTokens, cachedInputTokens, cacheWriteInputTokens } = report.byRole.worker;
  assert.deepEqual([rawTokens, freshInputTokens, cachedInputTokens, cacheWriteInputTokens], [80, 46, 20, 12]);
  assert.equal(report.byRole.worker.estimatedCostUsd,
    (20 * 4 + 6 * 5 + 10 * 0.4 + 4 * 20 + 20 * 3 + 6 * 3.75 + 10 * 0.3 + 4 * 15) / 1_000_000);
  assert.deepEqual(report.workerTurns.map(turn => [turn.addr, turn.lastPassingAcceptanceAt, turn.callsAfterAcceptance]),
    [['agy', time(3), 1], ['claude', time(3), 1]]);
});

test('cost and status check the pyramid using calls inside the rolling window', t => {
  const f = fixture(t);
  const now = Date.now();
  const add = (role, calls) => {
    const transcriptPath = join(f.cwd, `${role}.jsonl`);
    const rows = calls.map(([age, input], index) => ({
      type: 'token_usage_record', timestamp: new Date(now - age).toISOString(),
      payload: { response_id: role + index, usage: { input_tokens: input, output_tokens: 5 } },
    }));
    rows.unshift({ type: 'event_msg', timestamp: new Date(now - 75 * 60_000).toISOString(),
      payload: { type: 'task_started', turn_id: role } });
    rows.push({ type: 'event_msg', timestamp: new Date(now - 500).toISOString(),
      payload: { type: 'task_complete', turn_id: role, last_agent_message: 'done' } });
    writeFileSync(transcriptPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    f.register(role, { role, transcriptPath });
  };
  add('worker', [[70 * 60_000, 1000], [2000, 20]]);
  add('leader', [[2000, 40]]);
  add('auditor', [[3000, 5], [2000, 5]]);
  const args = ['--project', f.cwd];
  const cost = f.run(0, 'cost', ...args);
  const status = f.run(0, 'status', ...args, '--all', '--json').cost;
  assert.deepEqual(status.usageByRole, cost.byRole);
  assert.equal(status.byRole.worker, 1030);
  const { byRole, inversions, windowMs, state } = cost.pyramid;
  assert.equal(windowMs, 3_600_000);
  assert.equal(state, 'inverted');
  assert.deepEqual(inversions.map(({ higher, lower, metric }) => [higher, lower, metric]),
    [['auditor', 'leader', 'modelCalls'], ['leader', 'worker', 'rawTokens']]);
  assert.deepEqual(status.pyramid.inversions, inversions);
  assert.deepEqual([byRole.worker.modelCalls, byRole.worker.rawTokens, byRole.worker.freshInputTokens, byRole.worker.outputTokens],
    [1, 25, 20, 5]);
  assert.equal(f.run(2, 'gate', 'pack', ...args).error.code, 'invalid-arguments');
  assert.equal(f.run(4, 'gate', 'pack', 'G1', ...args).error.code, 'not-ready');
});

test('cost and status report auditor calls per turn with target <= 5', t => {
  const f = fixture(t);
  const now = Date.now();
  const makeTranscript = (name, turns) => {
    const path = join(f.cwd, `${name}.jsonl`);
    const rows = [];
    let t0 = now - 60_000;
    for (const [ti, count] of turns.entries()) {
      const id = `${name}-turn-${ti}`;
      rows.push({ type: 'event_msg', timestamp: new Date(t0).toISOString(), payload: { type: 'task_started', turn_id: id } });
      for (let c = 0; c < count; c++) {
        t0 += 500;
        rows.push({ type: 'token_usage_record', timestamp: new Date(t0).toISOString(),
          payload: { response_id: `${id}-c${c}`, usage: { input_tokens: 100, output_tokens: 10 } } });
      }
      t0 += 500;
      rows.push({ type: 'event_msg', timestamp: new Date(t0).toISOString(), payload: { type: 'task_complete', turn_id: id, last_agent_message: 'PASS' } });
      t0 += 500;
    }
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return path;
  };
  const args = ['--project', f.cwd];
  // No auditor turns yet -> null
  const emptyCost = f.run(0, 'cost', ...args);
  assert.equal(emptyCost.auditorCallsPerTurn, null);
  assert.equal(emptyCost.auditorCallsPerTurnTarget, 5);

  // Auditor with 2 turns: 8 calls + 6 calls = 14 calls / 2 turns = 7.0 (over target 5)
  f.register('auditor-1', { role: 'auditor', transcriptPath: makeTranscript('auditor', [8, 6]) });
  const cost = f.run(0, 'cost', ...args);
  assert.equal(cost.auditorCallsPerTurn, 7);
  assert.equal(cost.auditorCallsPerTurnTarget, 5);
  assert.equal(cost.pyramid.auditorCallsPerTurn, 7);
  assert.equal(cost.pyramid.auditorCallsPerTurnTarget, 5);

  assert.equal(f.run(0, 'status', ...args, '--json').cost, undefined);
  assert.equal(f.run(0, 'status', ...args, '--all', '--json').cost.pyramid.auditorCallsPerTurn, 7);

  const statusText = f.cli('status', '--all', ...args).stdout;
  assert.match(statusText, /Auditor calls\/turn · 7\.0 \(target ≤ 5\) · over target/);
});
