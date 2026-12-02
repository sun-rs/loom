import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFileSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { updateSuperRecord } from '../daemon/global-registry.mjs';
import { createSupervisor } from '../daemon/supervisor.mjs';
import { board } from '../tasks/TUI-STATUS-2/fixtures/board.mjs';
import { main } from './loom.mjs';
import { projectIndex, projectReceipt, socketPath } from './project.mjs';
import { publish } from '../inbox/store.mjs';
import { openJournal } from '../lib/agent-delivery/journal.mjs';
import { projectReminders } from '../daemon/reminder-service.mjs';
import { generateSuperLive } from '../daemon/super-live.mjs';

const sha = 'a'.repeat(40);
const evidence = 'proof.md:2';
const reason = 'checked the supporting evidence';
const notices = Array.from({ length: 25 }, (_, i) => ({
  id: `notice-${i + 1}`, type: 'needs-decision', text: `Review item ${i + 1}`, at: i + 1,
}));
const lines = output => output.trimEnd().split(/\r?\n/);
const helpLine = /^\s*loom\s+([^<[\n]+?)(?=\s+[<[\-]|\s*$)/gm;

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lc-')));
  const project = join(root, 'p');
  const runtime = join(project, '.project', 'loomd');
  mkdirSync(runtime, { recursive: true });
  const beforeEnv = { ...process.env };
  const cwd = process.cwd();
  for (const name of Object.keys(process.env)) {
    if (/^(?:LOOM_|HC_|HERDR_|OAR_|CODEX_|CLAUDE_|GEMINI_|ANTIGRAVITY_)/.test(name)) delete process.env[name];
  }
  // The test runner owns HOME. All lookups here use fixture-local overrides.
  Object.assign(process.env, {
    LOOM_INDEX_PATH: join(root, 'index.sqlite'),
    LOOM_GLOBAL_DIR: join(root, 'global'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_DATA_HOME: join(root, 'data'),
    LOOM_HERDR_LAYOUT: '0',
    LOOM_CLAUDE_BIN: join(root, 'absent-claude'),
    LOOM_CODEX_BIN: join(root, 'absent-codex'),
    LOOM_AGY_BIN: join(root, 'absent-agy'),
    LOOM_OPENCODE_BIN: join(root, 'absent-opencode'),
  });
  process.chdir(project);
  t.after(() => {
    process.chdir(cwd);
    for (const name of Object.keys(process.env)) if (!Object.hasOwn(beforeEnv, name)) delete process.env[name];
    Object.assign(process.env, beforeEnv);
    rmSync(root, { recursive: true, force: true });
  });
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  writeFileSync(join(project, '.project', 'policy.json'), '{}');
  writeFileSync(join(project, 'proof.md'), 'Summary\nEvidence\n');
  writeFileSync(join(runtime, 'notifications.json'), JSON.stringify(notices.map(row => ({ ...row, project }))));
  writeFileSync(join(runtime, 'layout.json'), JSON.stringify({
    space: { name: 'Fixture', id: 'fixture' }, tabs: { leader: { name: 'Leader', terminal: 't1' } },
  }));
  const addr = role => `fixture-${role}`;
  const transcriptPath = join(project, 'worker.jsonl');
  const transcript = ['before filter', 'matching proof', 'unrelated step'].flatMap((last_agent_message, i) => {
    const turn_id = String(i + 1);
    return [{ type: 'task_started', turn_id }, { type: 'task_complete', turn_id, last_agent_message }]
      .map(payload => JSON.stringify({ type: 'event_msg', timestamp: `2026-11-28T12:0${i}:00.000Z`, payload }));
  });
  writeFileSync(transcriptPath, transcript.join('\n') + '\n');
  const index = projectIndex(project);
  for (const role of ['worker', 'leader', 'auditor', 'super']) {
    index.register({ addr: addr(role), role, project, cwd: project, backend: 'headless', cli: 'codex',
      ...(['worker', 'leader'].includes(role) && { transcriptPath }),
      ...(role === 'worker' && { task: 'T1', wave: 'W1', parent: addr('leader') }) });
  }

  const calls = [];
  let todoDaemon;
  const responses = new Map([
    ['daemon-status', () => ({ running: true, protocol: 1, attachmentCheck: true })],
    ['daemon-stop', () => ({ running: false, pid: 2147483647 })],
    ['upgrade-plan', () => ({ blockers: [] })],
    ['upgrade-holder', () => ({ attached: true })],
    ['recover', () => ({ project, sessions: [] })],
    ['status', () => ({ sessions: [] })],
    ['session-memory', () => ({ memory: null })],
    ['board', () => board],
    ['ls', () => ({ workers: [] })],
    ['state', ({ target }) => ({ addr: target === 'T1' ? addr('worker') : addr(target), state: 'idle', deliveries: [] })],
    ['todo', args => {
      if (!todoDaemon) {
        todoDaemon = createSupervisor(project, { report: () => {} });
        t.after(todoDaemon.shutdown);
      }
      return todoDaemon.handle('todo', args, undefined, { external: process.env.LOOM_ADDR === addr('super') });
    }],
    ['notifications', args => Object.keys(args).every(key => ['take', 'history'].includes(key)) ?
      { notifications: notices } : { receipt: 'notification-1' }],
    ['mem', () => ({ id: 'entry-1' })],
    ['senior-override', () => ({ cwd: project, command: '/bin/echo fixture' })],
  ]);
  let dispatch = (command, args) => (responses.get(command) ?? (() => ({ receipt: 'fixture-1' })))(args);
  let socketError;
  t.mock.method(net, 'createConnection', path => {
    const socket = new EventEmitter();
    socket.setEncoding = socket.setTimeout = () => socket;
    socket.write = async line => {
      const { command, args, capability, projectId, managed } = JSON.parse(line);
      calls.push({ path, command, args, capability, projectId, managed });
      let response;
      try {
        response = { ok: true, ...await dispatch(command, args, capability) };
      } catch ({ code, message }) {
        response = { ok: false, error: { code, message } };
      }
      socket.emit('data', JSON.stringify(response));
      socket.emit('end');
    };
    queueMicrotask(() => {
      if (socketError) socket.emit('error', socketError);
      else if (path === socketPath(project)) socket.emit('connect');
      else socket.emit('error', Object.assign(new Error('Fixture accepts only its own project'), { code: 'ENOENT' }));
    });
    return socket;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  function asRole(role) {
    for (const key of ['LOOM_PROJECT', 'LOOM_PROJECT_ID', 'LOOM_ADDR', 'LOOM_CAPABILITY', 'LOOM_ROLE']) delete process.env[key];
    if (role) Object.assign(process.env, {
      LOOM_PROJECT: project, LOOM_ADDR: addr(role), LOOM_CAPABILITY: `fixture-${role}`, LOOM_ROLE: role,
    });
  }

  async function run(args, { tty = false } = {}) {
    let stdout = '', stderr = '';
    const start = calls.length;
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    const methods = [
      t.mock.method(process.stdout, 'write', (chunk, ...options) => {
        if (typeof chunk !== 'string') return out(chunk, ...options);
        stdout += chunk;
        return true;
      }),
      t.mock.method(process.stderr, 'write', (chunk, ...options) => {
        if (typeof chunk !== 'string') return err(chunk, ...options);
        stderr += chunk;
        return true;
      }),
    ];
    const streams = [process.stdout, process.stderr];
    const ttyDescriptors = streams.map(stream => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
    for (const stream of streams) Object.defineProperty(stream, 'isTTY', { configurable: true, value: tty });
    try {
      const code = await main(args);
      return { code, stdout, stderr, calls: calls.slice(start) };
    } finally {
      for (const method of methods) method.mock.restore();
      for (const [i, stream] of streams.entries()) {
        if (ttyDescriptors[i]) Object.defineProperty(stream, 'isTTY', ttyDescriptors[i]);
        else delete stream.isTTY;
      }
    }
  }

  const readNotices = () => readFileSync(join(runtime, 'notifications.json'), 'utf8');
  const reject = (code, message) => () => { throw Object.assign(new Error(message), { code }); };
  return { root, project, runtime, run, asRole, responses, readNotices, reject,
    refuseSocket(error) { socketError = error; }, useDaemon(handler) { dispatch = handler; } };
}

function mockBoundary(t, module, source) {
  const url = new URL(module, import.meta.url).href;
  const replacement = 'data:text/javascript,' + encodeURIComponent(`export * from ${JSON.stringify(url + '?fixture')};\n${source}`);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      return result.url === url ? nextResolve(replacement, context) : result;
    },
  });
  t.after(() => hooks.deregister());
}

const rotateExample = /loom role rotate auditor --project <DIR>/;

test('rule scope sends canonical paths for equivalent project selections', async t => {
  const f = fixture(t);
  const linked = join(f.root, 'linked');
  symlinkSync(f.project, linked, 'dir');
  const child = join(f.project, 'nested');
  const linkedChild = join(f.root, 'linked-child');
  mkdirSync(child);
  symlinkSync(child, linkedChild, 'dir');
  f.asRole('leader');
  process.env.LOOM_PROJECT = linked;
  for (const path of [f.project, f.project + '/.', f.project + '/', linked, '../linked/', linkedChild + '/..']) {
    const result = await f.run(['rule', 'scope', '--phase', 'phase1', '--project', path]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.calls.map(({ path, args, capability }) => [path, args.project, capability]),
      [[socketPath(f.project), f.project, 'fixture-leader']]);
  }
});

test('handover checks project scope before reading the target index or briefing material', async t => {
  const f = fixture(t);
  const other = join(f.root, 'q');
  mkdirSync(join(other, '.project', 'loomd'), { recursive: true });
  writeFileSync(join(other, '.project', 'rulings.md'), '## 1\n> AUDIT_FIXTURE_PRIVATE_BRIEF\n');
  const stat = fs.statSync;
  const targetIndex = join(other, '.project', 'index.sqlite');
  t.mock.method(fs, 'statSync', (path, ...args) => {
    assert.notEqual(path, targetIndex, 'handover looked up the target index before authorization');
    return stat(path, ...args);
  });
  syncBuiltinESMExports();
  f.asRole('leader');
  for (const command of [['internal', 'handover'], ['handover']]) {
    for (const recipient of [[], ['--to', 't1']]) {
      const result = await f.run([...command, 'leader', '--project', other, ...recipient]);
      assert.equal(result.code, 3, result.stderr + result.stdout);
      assert.match(result.stderr + result.stdout, /own project/);
      assert.doesNotMatch(result.stderr + result.stdout, /AUDIT_FIXTURE_PRIVATE_BRIEF|"brief"/);
      assert.deepEqual(result.calls, []);
      assert.equal(existsSync(targetIndex), false);
    }
  }
  const local = await f.run(['internal', 'handover', 'leader', '--project', '.', '--to', 't1']);
  assert.equal(local.code, 0, local.stderr);
  assert.equal(local.calls[0]?.command, 'handover');
  f.responses.set('handover', f.reject('forbidden', 'Fixture denied delivery'));
  const denied = await f.run(['internal', 'handover', 'leader', '--project', '.', '--to', 't1']);
  assert.equal(denied.code, 3);
  assert.deepEqual(JSON.parse(denied.stdout), { ok: false, error: { code: 'forbidden', message: 'Fixture denied delivery' } });
});

test('terminal adoption checks scope and authenticates external Super before layout work', async t => {
  const f = fixture(t);
  mockBoundary(t, '../daemon/herdr-layout.mjs', 'export function superLayout(project, terminal) { return { project, terminal }; }');
  for (const command of [['up', '--adopt', 't1'], ['super', '--terminal', 't1']]) {
    f.asRole();
    delete process.env.LOOM_EXTERNAL_SUPER;
    for (const role of [undefined, 'leader', 'super']) {
      f.asRole(role);
      if (role) process.env.LOOM_EXTERNAL_SUPER = '1';
      for (const project of [f.project, f.root]) {
        const result = await f.run([...command, '--project', project]);
        assert.equal(result.code, 3, result.stderr + result.stdout);
        assert.doesNotMatch(result.stdout, /"layout"/);
        assert.deepEqual(result.calls, []);
      }
    }
    f.asRole();
    const accepted = await f.run([...command, '--project', '.']);
    assert.equal(accepted.code, 0, accepted.stderr);
    assert.deepEqual(JSON.parse(accepted.stdout).layout, { project: f.project, terminal: 't1' });
  }
  delete process.env.LOOM_EXTERNAL_SUPER;
  process.env.HC_TERMINAL_ID = 't9';
  updateSuperRecord({ hcAddress: 't9' });
  const registered = await f.run(['up', '--adopt', 't1', '--project', '.']);
  assert.equal(registered.code, 0, registered.stderr);
  f.asRole('leader');
  for (const command of [['internal', 'layout'], ['layout']]) {
    const denied = await f.run([...command, 'adopt', '--project', f.root, '--leader', 't1', '--auditor', 't2']);
    assert.equal(denied.code, 3, denied.stderr);
    assert.deepEqual(denied.calls, []);
  }
});

test('project-local management entry points check the launch project ID before work', async t => {
  const f = fixture(t);
  projectIndex(f.project).register({ addr: 'retired-worker', role: 'worker', project: 'P', cwd: f.project,
    backend: 'tui', cli: 'codex', startedAt: 1, endedAt: 2 });
  mockBoundary(t, '../daemon/main.mjs', 'export function main(args) { console.log(JSON.stringify(args)); }');
  mockBoundary(t, './doctor.mjs', 'export function doctor() { return { ok: true }; }');
  mockBoundary(t, './prompt-doctor.mjs', 'export function promptDoctor() { return { ok: true }; }');
  f.asRole('super');
  const ownId = projectReceipt(f.project).projectId;
  const otherId = projectReceipt(f.root).projectId;
  const cases = [
    ['project', 'up'], ['admin', 'daemon', 'start'], ['internal', 'daemon', 'start', '--foreground'],
    ['admin', 'doctor', 'fix'], ['doctor', '--prompts'], ['admin', 'accounts', 'refresh', '--json'],
    ['internal', 'layout', 'adopt', '--leader', 't1', '--auditor', 't2'],
  ];
  for (const command of cases) {
    for (const [project, projectId, exit] of [[f.project, ownId, 0], [f.root, ownId, 3], [f.project, otherId, 3]]) {
      process.env.LOOM_PROJECT_ID = projectId;
      const result = await f.run([...command, '--project', project]);
      assert.equal(result.code, exit, [command.join(' '), result.stderr, result.stdout].join('\n'));
      if (exit === 3) assert.ok(result.calls.every(call => call.command === 'cli-alias' && call.path === socketPath(f.project)));
    }
  }
});

test('rotation requires explicit project selection for named project targets', async t => {
  const f = fixture(t);
  for (const caller of [undefined, 'super']) {
    f.asRole(caller);
    for (const target of ['leader', 'auditor', 'worker', 'T1', 'loom-fixture', 'oar-fixture']) {
      for (const args of [['role', 'rotate', target], ['rotate', '--target', target]]) {
        const human = await f.run(args);
        assert.deepEqual([human.code, human.calls], [2, []]);
        assert.match(human.stderr, rotateExample);
        const json = await f.run([...args, '--json']);
        assert.deepEqual([json.code, json.stderr, json.calls], [2, '', []]);
        const { ok, error } = JSON.parse(json.stdout);
        assert.deepEqual([ok, error.code], [false, 'invalid-arguments']);
        assert.match(error.message, rotateExample);
      }
    }
  }
  process.chdir(f.root);
  f.asRole();
  process.env.LOOM_PROJECT = f.root;
  const explicit = await f.run(['role', 'rotate', 'auditor', '--project', f.project]);
  assert.equal(explicit.code, 0);
  assert.ok(explicit.calls.some(call => call.command === 'rotate' && call.path === socketPath(f.project) &&
    call.args.target === 'auditor'));
});

test('rotation self is bound to the injected project', async t => {
  const f = fixture(t);
  const { projectId } = projectReceipt(f.project);
  process.chdir(f.root);
  for (const args of [['role', 'rotate', 'self'], ['rotate', '--self'], ['rotate', 'self'], ['role', 'rotate', '--self']]) {
    f.asRole('auditor');
    for (const option of [[], ['--project', f.project + '/../p']]) {
      const result = await f.run([...args, ...option]);
      assert.equal(result.code, 0);
      assert.ok(result.calls.some(call => call.command === 'rotate' && call.path === socketPath(f.project) &&
        call.args.self === true && call.args.project === f.project && call.projectId === projectId));
    }
    const other = await f.run([...args, '--project', f.root]);
    assert.deepEqual([other.code, other.calls], [3, []]);
    assert.match(other.stderr, /own project/);
    f.asRole();
    const outside = await f.run([...args, '--project', f.project]);
    assert.deepEqual([outside.code, outside.calls], [2, []]);
    assert.match(outside.stderr, /LOOM_PROJECT/);
  }
  f.asRole('auditor');
  process.env.LOOM_PROJECT_ID = projectReceipt(f.root).projectId;
  const mismatched = await f.run(['role', 'rotate', 'self', '--prepare', '--json']);
  assert.deepEqual([mismatched.code, mismatched.calls], [3, []]);
  assert.equal(JSON.parse(mismatched.stdout).error.code, 'forbidden');
});

test('cross-project role management is forbidden before CLI dispatch', async t => {
  const f = fixture(t);
  const outcomes = [];
  for (const role of ['leader', 'auditor', 'worker']) {
    f.asRole(role);
    process.env.LOOM_PROJECT = f.root;
    process.env.LOOM_EXTERNAL_SUPER = '1';
    for (const [action, ...args] of [['rotate', 'leader'], ['stop', 'leader'],
      ['spawn', 'auditor', '--cwd', f.project, 'Start fixture']]) {
      const result = await f.run(['role', action, ...args, '--project', f.project, '--json']);
      outcomes.push([role, action, result.code, JSON.parse(result.stdout).error?.code, result.calls.length]);
    }
  }
  assert.deepEqual(outcomes, ['leader', 'auditor', 'worker'].flatMap(role =>
    ['rotate', 'stop', 'spawn'].map(action => [role, action, 3, 'forbidden', 0])));
});

test('rotation super can reach the existing dispatch without a project flag', async t => {
  const f = fixture(t);
  for (const args of [['role', 'rotate', 'super'], ['rotate', '--target', 'super']]) {
    const result = await f.run(args);
    assert.equal(result.code, 0);
    assert.ok(result.calls.some(call => call.command === 'rotate' && call.args.target === 'super'));
  }
});

test('rotation help shows the explicit project and both exceptions', async t => {
  const f = fixture(t);
  for (const args of [['role', 'rotate'], ['rotate']]) {
    const { stdout, code } = await f.run([...args, '--help']);
    assert.equal(code, 0);
    assert.match(stdout, rotateExample);
    assert.match(stdout, /loom role rotate self/);
    assert.match(stdout, /loom role rotate super/);
  }
});

const handoff = ['--wip', 'changes staged', '--passed', 'smoke', '--pending', 'review'];
const grant = ['--reason', reason, '--ttl', '30m'];
const memRequest = ['--request-id', 'request-1', '--entry', '{}'];
const toolRetry = ['--retry', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '--file', 'proof.md', '--lines', '1-2', '--reason', reason];
const policyKinds = ['ruling', 'correction', 'constraint', 'rule-change'];
const markKinds = ['error', 'incident', 'spot-check', 'audit'];

function aliases(project) {
  const spawnArgs = ['--cwd', project, 'fixture prompt'];
  const rotateArgs = ['--prepare'];
  return [
    [['notifications'], ['todo']],
    [['notifications', '--peek'], ['todo']],
    [['notifications', '--history'], ['todo', '--all']],
    [['notifications', '--take'], ['internal', 'notifications', '--take']],
    [['notifications', '--needs-decision', 'Choose', '--kind', 'decision'],
      ['todo', 'add', '--kind', 'decision', 'Choose']],
    [['notifications', '--needs-decision', 'Choose', '--audit-escalation', 'blocking-disagreement'],
      ['todo', 'add', '--kind', 'audit-escalation', 'Choose']],
    [['notifications', '--resolve-decision', 'notice-1', '--reason', reason],
      ['todo', 'done', 'notice-1', '--reason', reason]],
    [['notifications', '--complete', 'Delivered', '--phase', 'P1'],
      ['todo', 'add', '--kind', 'phase-complete', '--phase', 'P1', '--owner', 'super', 'Delivered']],
    [['notifications', '--gate-complete', 'G1', '--candidate', sha], ['gate', 'pass', 'G1', '--candidate', sha]],
    [['tui', '--once'], ['status', '--live', '--once']],
    [['tui', '--all', '--once'], ['status', '--live', '--all', '--once']],
    [['ls'], ['status']],
    [['cost'], ['status', '--cost']],
    [['accounts', '--json'], ['admin', 'accounts', '--json']],
    [['spawn', 'worker', '--task', 'T1', '--wave', 'W1', '--tier', 'integration', '--deliver', 'barrier', '--barrier', 'W1', ...spawnArgs],
      ['card', 'start', 'T1', '--wave', 'W1', '--tier', 'integration', '--deliver', 'barrier', '--barrier', 'W1', ...spawnArgs]],
    [['assign', '--resume-attempt', 'T1', '--reason', reason], ['card', 'resume', 'T1', '--reason', reason]],
    [['keep', 'T1'], ['card', 'keep', 'T1']],
    [['keep', 'T1', '--clear'], ['card', 'keep', 'T1', '--clear']],
    [['release', 'T1'], ['card', 'release', 'T1']],
    [['worker-check'], ['card', 'check']],
    [['worker-handoff', ...handoff], ['card', 'handoff', ...handoff]],
    [['worker-handoff', 'T1', '--reason', 'fabrication', '--evidence', evidence],
      ['card', 'reassign', 'T1', '--reason', 'fabrication', '--evidence', evidence]],
    [['state', 'T1', '--json'], ['card', 'show', 'T1', '--json']],
    [['state', 'leader', '--json'], ['role', 'show', 'leader', '--json']],
    [['escalate', 'G1', '--reason', 'assertion', '--evidence', evidence],
      ['gate', 'escalate', 'G1', '--reason', 'assertion', '--evidence', evidence]],
    [['audit-findings', 'P1'], ['gate', 'finding', 'P1']],
    [['audit-findings', 'P1', '--id', 'F1', '--category', 'assertion', '--evidence', evidence],
      ['gate', 'finding', 'P1', '--id', 'F1', '--category', 'assertion', '--evidence', evidence]],
    [['audit-findings', 'P1', '--id', 'F1', '--regression', 'fixture.test.mjs'],
      ['gate', 'finding', 'P1', '--id', 'F1', '--regression', 'fixture.test.mjs']],
    ...['super', 'leader', 'auditor'].map(role => [['spawn', role, ...spawnArgs], ['role', 'spawn', role, ...spawnArgs]]),
    [['stop', 'leader'], ['role', 'stop', 'leader']],
    [['resume', 'fixture-leader'], ['role', 'resume', 'fixture-leader']],
    [['switch', 'leader', '--to', '2'], ['role', 'switch', 'leader', '--to', '2']],
    [['rotate', '--target', 'leader'], ['role', 'rotate', 'leader']],
    [['rotate', '--self', ...rotateArgs], ['role', 'rotate', 'self', ...rotateArgs]],
    [['rotate', '--target', 'leader', ...rotateArgs], ['role', 'rotate', 'leader', ...rotateArgs]],
    [['handover', 'leader'], ['internal', 'handover', 'leader']],
    ...policyKinds.map(kind => [
      ['rotation-policy', kind, '--detail', reason, '--evidence', evidence],
      ['rule', 'add', '--kind', kind, '--detail', reason, '--evidence', evidence],
    ]),
    ...['phase', 'goal'].map(scope => [
      ['rotation-policy', 'scope', '--' + scope, 'P1'], ['rule', 'scope', '--' + scope, 'P1'],
    ]),
    ...markKinds.map(kind => [
      ['rotation-policy', kind, '--target', 'leader', '--evidence', evidence],
      ['role', 'mark', 'leader', '--kind', kind, '--evidence', evidence],
    ]),
    ...['verify', 'verify-note', 'verify-decision', 'abort'].map(action => {
      const args = [action, '--target', 'leader', '--id', 'R1'];
      return [['rotation-policy', ...args], ['internal', 'rotation-policy', ...args]];
    }),
    [['grant', 'T1', 'host', ...grant, '--request'], ['grant', 'host', 'T1', ...grant, '--request']],
    [['senior-tool', '--file', 'proof.md', '--lines', '1-2', '--reason', reason, '--', '/bin/echo fixture'],
      ['grant', 'tool', '--file', 'proof.md', '--lines', '1-2', '--reason', reason, '--', '/bin/echo fixture']],
    [['senior-tool', ...toolRetry], ['grant', 'tool', ...toolRetry]],
    [['hist', 'T1', '--json'], ['log', 'T1', '--json']],
    [['hist', '--role', 'leader', '--json'], ['log', 'leader', '--json']],
    [['hist', '--wave', 'W1', '--json'], ['log', '--wave', 'W1', '--json']],
    [['hist', '--grep', 'proof', '--json'], ['log', '--grep', 'proof', '--json']],
    [['memory', 'search', 'proof', '--json'], ['mem', 'search', 'proof', '--json']],
    ...['write', 'update', 'invalidate'].map(action => {
      const args = [action, ...(action === 'write' ? [] : ['entry-1']), '--expected-revision', action === 'write' ? 'null' : '1',
        ...(action === 'invalidate' ? memRequest.slice(0, 2) : memRequest), '--json'];
      return [['mem', ...args], ['internal', 'mem', ...args]];
    }),
    [['up', '--project', project], ['project', 'up', '--project', project]],
    [['recover', '--json'], ['project', 'recover', '--json']],
    [['pause', '--reason', reason], ['project', 'pause', '--reason', reason]],
    [['pause', '--clear'], ['project', 'unpause']],
    [['super', '--terminal', 't1'], ['up', '--adopt', 't1']],
    [['super', '--close', '--reason', reason], ['down', '--reason', reason]],
    [['daemon', 'status'], ['admin', 'daemon', 'status']],
    [['daemon', 'start'], ['admin', 'daemon', 'start']],
    [['daemon', 'stop'], ['admin', 'daemon', 'stop']],
    [['daemon', 'start', '--foreground'], ['internal', 'daemon', 'start', '--foreground']],
    [['upgrade', '--status'], ['admin', 'upgrade', '--status']],
    [['upgrade', '--rollback', '--check'], ['admin', 'upgrade', '--rollback', '--check']],
    [['upgrade', '--to', project, '--check'], ['admin', 'upgrade', '--release', project, '--check']],
    [['upgrade', '--to', project, '--check', '--holder', 'fixture-leader'],
      ['internal', 'upgrade', '--release', project, '--check', '--holder', 'fixture-leader']],
    [['doctor', '--project', project], ['admin', 'doctor', '--project', project]],
    [['lint', '--json'], ['admin', 'lint', '--json']],
    [['layout', 'get', 'leader', '--json'], ['internal', 'layout', 'get', 'leader', '--json']],
    [['layout', 'adopt', '--leader', 't1', '--auditor', 't2'], ['internal', 'layout', 'adopt', '--leader', 't1', '--auditor', 't2']],
  ];
}

for (const [i, [old, next]] of aliases('/fixture/project').entries()) {
  test(`alias ${old.join(' ')} → ${next.join(' ')} preserves exit and output bytes`, async t => {
    const f = fixture(t);
    const [legacy, canonical] = aliases(f.project)[i];
    if (old[0] === 'daemon' && old.includes('--foreground')) {
      mockBoundary(t, '../daemon/main.mjs', 'export function main(args) { console.log(JSON.stringify(args)); }');
    }
    if (old[0] === 'super' && old.includes('--terminal')) {
      mockBoundary(t, '../daemon/herdr-layout.mjs', 'export function superLayout(project, terminal) { return { project, terminal }; }');
    }
    if (old[0] === 'lint' || old[0] === 'doctor') {
      execFileSync('/usr/bin/git', ['init', '-q'], { cwd: f.project });
    }
    if (old[0] === 'super' && old.includes('--terminal')) process.env.LOOM_EXTERNAL_SUPER = '1';
    else f.asRole('super');
    const qualify = args => {
      if (args.includes('--project') || args.includes('--all') && args.includes('--once')) return args;
      const boundary = args.indexOf('--');
      const option = ['--project', f.project];
      return boundary < 0 ? [...args, ...option] : [...args.slice(0, boundary), ...option, ...args.slice(boundary)];
    };
    // Each pair compares streams without a TTY deprecation warning. Both
    // invocations see the same deterministic receipt or read fixture.
    const current = await f.run(qualify(legacy));
    const rewritten = await f.run(qualify(canonical));
    assert.equal(current.code, 0, current.stderr + current.stdout);
    assert.equal(rewritten.code, current.code, rewritten.stdout + rewritten.stderr);
    assert.equal(rewritten.stdout, current.stdout);
    assert.equal(rewritten.stderr, current.stderr);
    const routed = calls => calls.filter(call => !/alias|telemetry/.test(call.command)).map(call => call.command);
    assert.deepEqual(routed(rewritten.calls), routed(current.calls));
  });
}

const helpSnapshots = {
  worker: ['card check', 'card handoff'],
  leader: ['card keep', 'card reassign', 'card release', 'card resume', 'card start', 'gate escalate', 'gate pack', 'grant host'],
  auditor: ['gate finding', 'gate pass', 'gate reject', 'grant host', 'grant tool'],
  super: ['admin upgrade', 'card keep', 'card release', 'card resume', 'card start', 'gate pass', 'grant host', 'project pause', 'role spawn', 'role switch', 'rule add'],
};
const helpProbe = new Set(Object.values(helpSnapshots).flat());
const headings = output => Array.from(output.matchAll(helpLine), match => match[1].trim());

for (const [role, expected] of Object.entries(helpSnapshots)) {
  test(`${role} help exposes the authorized command snapshot`, async t => {
    const f = fixture(t);
    f.asRole(role);
    const result = await f.run(['help']);
    assert.equal(result.code, 0, result.stdout);
    assert.match(result.stdout, /^Commands$/m);
    for (const command of helpProbe) {
      const detail = await f.run(['help', ...command.split(' ')]);
      assert.equal(detail.code, expected.includes(command) ? 0 : 2, command + ': ' + detail.stderr);
      if (!detail.code) assert.doesNotMatch(detail.stdout, /--(?:trust-workspace|handover-from|resume-session)\b/);
    }
  });
}

test('--help-all exposes the public groups and advanced options while hiding implementation commands', async t => {
  const f = fixture(t);
  const result = await f.run(['--help-all']);
  assert.equal(result.code, 0, result.stdout);
  const publicGroups = 'up down status send todo card gate role rule grant log mem project worker admin agy claude codex opencode kimi'.split(' ');
  const groups = new Set(headings(result.stdout).map(heading => heading.split(' ')[0]));
  for (const group of publicGroups) assert.ok(groups.has(group), `Missing public group ${group}`);
  assert.match(result.stdout, /^Compatibility$/m);
  f.asRole('worker');
  const scoped = await f.run(['--help-all']);
  assert.doesNotMatch(scoped.stdout, /loom (?:up|down|role spawn|card start)\b/);
  f.asRole('leader');
  const detail = await f.run(['card', 'start', '--help-advanced']);
  assert.match(detail.stdout, /--(?:handover-from|trust-workspace)\b/);
  assert.doesNotMatch(result.stdout,
    /^\s*loom\s+(?:internal\b|layout\b|handover\b|mem\s+(?:write|update|invalidate)\b)|--(?:take|holder|foreground)\b/m);
});

test('mistyped verb or option exits 2 with the closest spelling and a runnable example', async t => {
  const f = fixture(t);
  for (const [args, corrected, example] of [
    [['card', 'chek'], /(?:did you mean|是否指|你是指).*card check/i, /loom card check(?:\s|$)/],
    [['todo', '--owenr', 'leader'], /(?:did you mean|是否指|你是指).*--owner/i, /loom todo --owner \S+/],
  ]) {
    const result = await f.run(args);
    const diagnostic = result.stderr + result.stdout;
    assert.equal(result.code, 2);
    assert.match(diagnostic, corrected);
    assert.match(diagnostic, example);
    assert.deepEqual(result.calls, []);
  }
});

test('invariant [egress] Loom separates human diagnostics and byte-compatible JSON', async t => {
  const f = fixture(t);
  const human = await f.run(['xxx']);
  assert.equal(human.code, 2);
  assert.equal(human.stdout, '');
  assert.match(human.stderr, /^Error\n\s+Unknown command: xxx/);
  assert.doesNotMatch(human.stderr, /Did you mean/);

  const machine = await f.run(['xxx', '--json'], { tty: true });
  assert.equal(machine.code, 2);
  assert.equal(machine.stderr, '');
  assert.equal(machine.stdout, '{"ok":false,"error":{"code":"invalid-arguments","message":"Unknown command: xxx\\nDid you mean up?\\nExample: loom up --help"}}\n');

  const legacy = await f.run(['ls', '--json'], { tty: true });
  assert.equal(legacy.code, 0);
  assert.equal(legacy.stderr, '');
  assert.equal(JSON.parse(legacy.stdout).ok, true);

  f.asRole('leader');
  const literal = await f.run(['send', 'fixture-worker', '--', '--json']);
  assert.equal(literal.code, 0, literal.stderr);
  assert.match(literal.stdout, /^OK send /);
  assert.equal(literal.calls[0].args.text, '--json');
  f.asRole(undefined);

  const state = await f.run(['card', 'show', 'T1']);
  assert.equal(state.code, 0, state.stderr);
  assert.match(state.stdout, /fixture-worker/);
  assert.doesNotMatch(state.stdout, /^\{/);
  const raw = await f.run(['card', 'show', 'T1', '--json']);
  assert.equal(raw.code, 0, raw.stderr);
  assert.equal(JSON.parse(raw.stdout).addr, 'fixture-worker');

  const nativeHelp = await f.run(['help', 'agy']);
  assert.equal(nativeHelp.code, 0, nativeHelp.stderr);
  assert.match(nativeHelp.stdout, /Usage\n/);
  assert.match(nativeHelp.stdout, /loom agy/);
  assert.deepEqual(nativeHelp.calls, []);

  const userAccounts = await f.run(['help', 'accounts', 'switch']);
  assert.equal(userAccounts.code, 0, userAccounts.stderr);
  assert.match(userAccounts.stdout, /loom accounts switch <cli> <account>/);
  assert.doesNotMatch(userAccounts.stdout, /loom admin accounts switch/);
});

test('access and state rejection return distinct exits and recovery commands', async t => {
  const f = fixture(t);
  f.asRole('worker');
  const denied = f.reject('forbidden', 'Workers cannot start cards');
  f.responses.set('spawn', denied);
  f.responses.set('card-start', denied);
  const forbidden = await f.run(['card', 'start', 'T1', '--wave', 'W1', '--cwd', f.project, 'Start fixture']);
  assert.equal(forbidden.code, 3, forbidden.stderr + forbidden.stdout);
  assert.match(forbidden.stderr + forbidden.stdout, /leader|Leader/);

  f.asRole('leader');
  const blocked = f.reject('not-ready', 'T1 is already active');
  f.responses.set('assign', blocked);
  f.responses.set('card-resume', blocked);
  const invalidState = await f.run(['card', 'resume', 'T1']);
  assert.equal(invalidState.code, 4, invalidState.stderr + invalidState.stdout);
  assert.match(invalidState.stderr + invalidState.stdout, /loom (?:card show|status)\b/);
});

test('card check reports a restricted daemon socket without recording an offline check', async t => {
  const f = fixture(t);
  f.asRole('worker');
  f.refuseSocket(Object.assign(new Error('Fixture denied Unix connect'), { code: 'EPERM', syscall: 'connect' }));
  for (const args of [['card', 'check'], ['worker-check']]) {
    const result = await f.run(args);
    assert.equal(result.code, 4);
    assert.match(result.stdout + result.stderr, /loomd\.sock.*EPERM.*git rev-parse HEAD.*git status --short/s);
    assert.deepEqual(result.calls, []);
  }
});

test('read flags cannot acknowledge notifications, add todos, or write card, gate or rule state', async t => {
  const f = fixture(t);
  const before = f.readNotices();
  for (const args of [
    ['todo', '--take'], ['todo', '--todo-add', 'surprise'], ['status', '--todo-add', 'surprise'],
    ['card', 'show', 'T1', '--reason', reason], ['gate', 'show', 'G1', '--candidate', sha],
    ['rule', 'status', '--version', '2'],
  ]) {
    const result = await f.run(args);
    assert.equal(result.code, 2, [args, result.stdout]);
    assert.deepEqual(result.calls, []);
    assert.equal(f.readNotices(), before);
  }
});

test('todo read supports JSON, owner filtering, and the 20-line human limit with --all', async t => {
  const f = fixture(t);
  f.asRole('super');
  const before = f.readNotices();
  const output = await f.run(['todo']);
  assert.equal(output.code, 0, output.stdout);
  assert.ok(lines(output.stdout).length <= 20);
  assert.match(lines(output.stdout).at(-1), /loom todo --all/);
  const full = await f.run(['todo', '--all']);
  assert.equal(full.code, 0, full.stdout);
  assert.match(full.stdout, /Review item 25/);
  const json = await f.run(['todo', '--json']);
  assert.equal(json.code, 0, json.stdout);
  const rows = JSON.parse(json.stdout).todos ?? JSON.parse(json.stdout).notifications;
  assert.deepEqual(rows.map(row => row.id), notices.map(row => row.id));
  const filtered = await f.run(['todo', '--owner', 'auditor', '--overdue', '--json']);
  assert.equal(filtered.code, 0, filtered.stdout);
  assert.deepEqual(JSON.parse(filtered.stdout).todos ?? JSON.parse(filtered.stdout).notifications, []);
  assert.equal(f.readNotices(), before);
  for (const { args } of [...output.calls, ...full.calls, ...json.calls, ...filtered.calls]) {
    assert.notEqual(args.take, true);
    assert.equal(args.decision ?? args.complete ?? args.resolveDecision, undefined);
  }
});

test('offline todo, board and Super startup read a complete reminder database', async t => {
  const f = fixture(t);
  const { registerGlobalProject } = await import('../daemon/global-registry.mjs');
  registerGlobalProject(f.project);
  const now = Date.now();
  writeFileSync(join(f.runtime, 'todos.json'), JSON.stringify([{ id: 'old-todo', project: f.project, owner: 'super',
    kind: 'manual', subject: 'Migrated reminder', stage: 'pending', createdAt: now - 2_000, dueMs: 1_000 }]));
  const service = projectReminders(f.project, { state: { subscribe: () => () => {} }, query: () => [] },
    { resolveOwner: () => undefined, ownerName: owner => owner, report: () => {} });
  service.activate();
  const ids = Array.from({ length: 103 }, (_, i) => service.add({
    owner: 'super', kind: 'manual', subject: 'New reminder ' + i, dueMs: 1_000,
  }).id);
  const closed = service.add({ owner: 'super', kind: 'manual', subject: 'Closed reminder', dueMs: 1_000 });
  service.done(closed.id, 'Fixture closed');
  service.close();
  t.mock.method(Date, 'now', () => now + 2_000);
  f.refuseSocket(Object.assign(new Error('Daemon offline'), { code: 'ENOENT' }));

  const shown = await f.run(['todo', 'show', ids.at(-1), '--json']);
  assert.equal(shown.code, 0, shown.stderr || shown.stdout);
  assert.equal(JSON.parse(shown.stdout).todo.subject, 'New reminder 102');
  const listed = JSON.parse((await f.run(['todo', '--overdue', '--owner', 'super', '--json'])).stdout).todos;
  assert.deepEqual(new Set(listed.map(item => item.id)), new Set(['old-todo', ...ids]));
  const all = JSON.parse((await f.run(['todo', '--all', '--json'])).stdout).todos;
  assert.equal(all.find(item => item.id === closed.id).resolution, 'Fixture closed');
  const live = await generateSuperLive({ checkDaemon: async () => false });
  assert.equal(live.pendingDecisions.length, 104);
  assert.match(live.text, /逾期待办 104/);
  const offlineBoard = await f.run(['tui', '--once']);
  assert.equal(offlineBoard.code, 0, offlineBoard.stderr);
  assert.match(offlineBoard.stdout, /逾期.*历史待办/);
  f.refuseSocket(undefined);
  f.responses.set('todo', args => {
    assert.deepEqual(args, { action: 'list', owner: 'super', overdue: true });
    return { todos: [{ id: 'online', owner: 'super', overdue: true, subject: 'From current reminders', createdAt: now }] };
  });
  const online = await generateSuperLive({ checkDaemon: async () => true });
  assert.deepEqual(online.pendingDecisions.map(item => item.id), ['online']);
});

test('status summarizes incumbent roles in JSON and quiet human output', async t => {
  const f = fixture(t);
  const structured = await f.run(['status', '--json']);
  assert.equal(structured.code, 0, structured.stdout);
  assert.deepEqual(JSON.parse(structured.stdout).roles.map(row => row.role).sort(),
    ['auditor', 'leader', 'super', 'worker']);
  const short = await f.run(['status']);
  assert.equal(short.code, 0, short.stdout);
  assert.match(lines(short.stdout).at(-1), /status --section deliveries\|todos\|roles\|accounts/);
  const full = await f.run(['status', '--all']);
  assert.equal(full.code, 0, full.stdout);
  assert.ok(lines(full.stdout).length > lines(short.stdout).length, full.stdout);
});

test('status outside a Loom project shows registered projects and global quota', async t => {
  const f = fixture(t);
  const { registerGlobalProject } = await import('../daemon/global-registry.mjs');
  const { collect } = await import('../lib/agent-accounts/index.mjs');
  const offline = join(f.root, 'offline');
  const offlineRuntime = join(offline, '.project', 'loomd');
  mkdirSync(offlineRuntime, { recursive: true });
  registerGlobalProject(offline);
  registerGlobalProject(f.project);
  f.responses.set('status', () => ({ sessions: [{ role: 'leader', state: 'busy' }], todoCount: 3,
    health: { projects: [{ project: f.project, pendingCount: 2 }] } }));
  const reading = { cli: 'claude', source: 'claude-headless',
    account_ref: 'default', limit_id: 'claude', bucket: 'primary', used_percent: 10, window_minutes: 300,
    observed_at: new Date(Date.now()).toISOString(), resets_at: new Date(Date.now() + 60_000).toISOString(),
  };
  await collect({ kind: 'observations', payload: [reading] }, { storageDir: f.runtime });
  await collect({ kind: 'observations', payload: [{ ...reading, used_percent: 99,
    observed_at: new Date(Date.now() - 120_000).toISOString(),
  }] }, { storageDir: offlineRuntime });
  const unrelated = join(f.root, 'unrelated');
  mkdirSync(join(unrelated, '.git'), { recursive: true });
  process.chdir(unrelated);
  const result = await f.run(['status']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /全局/);
  assert.match(result.stdout, /p · 在线 · leader busy · 待办 3 · 待决 2/);
  assert.match(result.stdout, /offline · 离线 · 无角色 · 待办 0 · 待决 0/);
  assert.match(result.stdout, /claude[\s\S]*90%/);
  assert.doesNotMatch(result.stdout, /unrelated/);
  const machine = await f.run(['status', '--json']);
  assert.equal(JSON.parse(machine.stdout).scope, 'global');
  assert.equal(JSON.parse(machine.stdout).projects.find(row => row.online).pendingDecisions, 2);
  const accounts = await f.run(['accounts']);
  assert.match(accounts.stdout, /claude[\s\S]*90%/);
});

test('account quota blocks show reset and freshness with the old details on --verbose', async t => {
  const f = fixture(t);
  const { collect } = await import('../lib/agent-accounts/index.mjs');
  const observed_at = new Date(Date.now()).toISOString();
  await collect({ kind: 'observations', payload: [['primary', 300, 10], ['secondary', 10080, 20]].map(([bucket, window_minutes, used_percent]) => ({
    cli: 'claude', source: 'claude-headless', account_ref: 'default', limit_id: 'claude', bucket, window_minutes,
    used_percent, observed_at, resets_at: new Date(Date.now() + 3_600_000).toISOString(),
  })) }, { storageDir: f.runtime });
  const result = await f.run(['accounts']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /claude\n\s+账号[^\n]+\n\s+5h[^\n]+90%[^\n]+重置[^\n]+\n\s+周[^\n]+80%[^\n]+重置[^\n]+\n\s+数据[^\n]+/u);
  assert.doesNotMatch(result.stdout, /claude-headless/);
  const verbose = await f.run(['accounts', '--verbose']);
  assert.equal(verbose.code, 0, verbose.stderr);
  assert.match(verbose.stdout, /claude-headless/);
  const json = await f.run(['accounts', '--json']);
  const verboseJson = await f.run(['accounts', '--json', '--verbose']);
  assert.equal(verboseJson.stdout, json.stdout);
});

test('project scope resolves upward outside and uses the managed project when cwd differs', async t => {
  const f = fixture(t);
  const nested = join(f.project, 'nested');
  mkdirSync(nested);
  process.chdir(nested);
  const external = await f.run(['status', '--json']);
  assert.equal(external.code, 0, external.stdout);
  assert.equal(JSON.parse(external.stdout).project, f.project);
  f.asRole('super');
  process.chdir(f.root);
  const managed = await f.run(['status', '--json']);
  assert.equal(managed.code, 0, managed.stdout);
  assert.equal(JSON.parse(managed.stdout).project, f.project);
  const invalid = await f.run(['status', '--project', 'nested']);
  assert.equal(invalid.code, 2);
  assert.match(invalid.stderr + invalid.stdout, /loom status --project \/\S+/);
});

test('log can combine card, wave, keyword and time filters', async t => {
  const f = fixture(t);
  const result = await f.run(['log', 'T1', '--wave', 'W1', '--grep', 'proof', '--since', '2026-11-28T12:01:00Z', '--json']);
  assert.equal(result.code, 0, result.stdout);
  const { turns } = JSON.parse(result.stdout);
  assert.deepEqual(turns.map(turn => turn.index), [2]);
  assert.match(turns[0].summary, /matching proof/);
});

test('card start resolves a card with normal arguments and leaves advanced options to policy', async t => {
  const f = fixture(t);
  mkdirSync(join(f.project, '.project', 'cards'));
  writeFileSync(join(f.project, '.project', 'cards', 'T1.md'), '# T1\nReview the fixture.\n');
  f.asRole('leader');
  const result = await f.run(['card', 'start', 'T1', '--wave', 'W1', '--tier', 'integration',
    '--deliver', 'barrier', '--barrier', 'W1']);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.ok(result.calls.some(({ args }) => (args.task ?? args.card) === 'T1' && args.wave === 'W1' &&
    args.tier === 'integration' && args.deliver === 'barrier' && args.barrier === 'W1'));
});

for (const args of [
  ['todo', 'show', 'notice-1'], ['todo'], ['rule'], ['rule', 'list'], ['rule', 'show', '1'],
  ['rule', 'status', '--role', 'leader'], ['gate', 'show', 'G1'],
  ['card', 'show', 'T1', '--evidence'], ['card', 'show', 'T1', '--log', '--tail', '2'],
  ['card', 'show', 'T1', '--diff'], ['card', 'show', 'T1', '--diff', 'proof.md'],
  ['gate', 'pass', 'G1', '--candidate', sha], ['gate', 'reject', 'G1', '--reason', reason],
]) {
  test(`${args.join(' ')} has a recognized batch 0 entry point`, async t => {
    const f = fixture(t);
    f.asRole('auditor');
    const write = args[0] === 'gate' && ['pass', 'reject'].includes(args[1]);
    const result = await f.run(write ? args : [...args, '--json']);
    const diagnostic = result.stderr + result.stdout;
    assert.doesNotMatch(diagnostic, /unknown command|unknown option|invalid-arguments|unexpected argument/i);
    // Later cards own the backing implementations. Recognized placeholders
    // can report that they are unimplemented or that a record is absent.
    assert.ok(result.code === 0 || /未实现|not[- ](?:implemented|found)|not-ready/i.test(diagnostic), diagnostic);
    if (!write && result.code === 0) assert.doesNotThrow(() => JSON.parse(result.stdout));
  });
}

test('due and TTL reject the same invalid duration syntax and accept documented units', async t => {
  const f = fixture(t);
  f.asRole('super');
  for (const duration of ['0m', 'ten', '2h later', '-3m']) {
    for (const args of [
      ['todo', 'add', 'Review fixture', '--owner', 'leader', `--due=${duration}`],
      ['grant', 'host', 'T1', '--reason', reason, `--ttl=${duration}`],
    ]) {
      const result = await f.run(args);
      assert.equal(result.code, 2, result.stdout);
      assert.match(result.stdout + result.stderr, /duration|时长|positive|正数/i);
      assert.deepEqual(result.calls, []);
    }
  }
  for (const args of [
    ['todo', 'add', 'Review fixture', '--owner', 'leader', '--due', '2h'],
    ['grant', 'host', 'T1', '--reason', reason, '--ttl', '30m'],
  ]) {
    const result = await f.run(args);
    assert.ok(result.code === 0 || /not[- ]implemented|未实现/i.test(result.stdout + result.stderr), result.stdout);
  }
});

test('reassign validates FILE[:LINE], and prose reasons remain valid on project pause', async t => {
  const f = fixture(t);
  f.asRole('leader');
  const bad = await f.run(['card', 'reassign', 'T1', '--reason', 'fabrication', '--evidence', 'proof.md:0']);
  assert.equal(bad.code, 2);
  assert.match(bad.stdout + bad.stderr, /FILE\[:LINE\]|positive line|正整数/i);
  assert.deepEqual(bad.calls, []);
  const good = await f.run(['card', 'reassign', 'T1', '--reason', 'fabrication', '--evidence', evidence]);
  assert.equal(good.code, 0, good.stdout);
  f.asRole('super');
  const pause = await f.run(['project', 'pause', '--reason', reason]);
  assert.equal(pause.code, 0, pause.stdout);
  assert.ok(pause.calls.some(call => call.args.reason === reason));
});

test('send accepts a role alias, card ID and session address with a single-line human receipt', async t => {
  const f = fixture(t);
  f.asRole('leader');
  for (const target of ['auditor', 'T1', 'fixture-worker']) {
    const output = await f.run(['send', target, 'Review fixture']);
    assert.equal(output.code, 0, output.stdout);
    assert.match(output.stdout, /^OK send [^\r\n]+\r?\n$/);
    assert.equal(output.calls.length, 1);
  }
});

test('deprecated spellings warn once on a human TTY and are quiet in scripts and managed sessions', async t => {
  const f = fixture(t);
  const legacy = ['worker-check'];
  const canonical = ['card', 'check'];
  const script = await f.run(legacy);
  const human = await f.run(legacy, { tty: true });
  assert.equal(human.code, 0, human.stdout);
  assert.equal(human.stdout, script.stdout);
  assert.equal(script.stderr, '');
  assert.equal(human.stderr, '→ 新写法：loom card check\n');
  const fresh = await f.run(canonical, { tty: true });
  assert.equal(fresh.stderr, '');
  assert.equal(fresh.stdout, human.stdout);
  f.asRole('worker');
  const managed = await f.run(legacy, { tty: true });
  assert.equal(managed.code, 0, managed.stdout);
  assert.equal(managed.stderr, '');
});

test('admin lint flags aliases at their call sites in skill, task-card and script fixtures', async t => {
  const f = fixture(t);
  execFileSync('/usr/bin/git', ['init', '-q'], { cwd: f.project });
  const paths = ['skills/loom/roles/worker.md', 'tasks/T1/TASK.md', 'scripts/check.sh'];
  for (const path of paths) {
    mkdirSync(join(f.project, path.slice(0, path.lastIndexOf('/'))), { recursive: true });
    writeFileSync(join(f.project, path), 'loom worker-check\nloom card check\n');
  }
  const result = await f.run(['admin', 'lint']);
  assert.equal(result.code, 1, result.stdout);
  const output = result.stderr + result.stdout;
  for (const path of paths) {
    assert.ok(lines(output).some(line => line.includes(path + ':1') && line.includes('card check')), output);
    assert.ok(!lines(output).some(line => line.includes(path + ':2')), output);
  }
});

test('admin upgrade check reports a still-used removed alias and never applies that release', async t => {
  const f = fixture(t);
  f.asRole('super');
  const release = join(f.root, 'candidate');
  mkdirSync(release);
  const alias = 'worker-check';
  f.responses.set('upgrade-plan', () => ({
    blockers: [{ alias, count: 3, reason: `Target release removes alias still in use: ${alias}` }],
  }));
  const result = await f.run(['admin', 'upgrade', '--release', release, '--check']);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr + result.stdout, /worker-check/);
  assert.match(result.stderr + result.stdout, /alias|别名/i);
  assert.ok(result.calls.some(call => call.command === 'upgrade-plan'));
  assert.ok(!result.calls.some(call => call.command === 'upgrade-apply'));
});

test('admin upgrade advertises the canary opt-out', async t => {
  const f = fixture(t);
  f.asRole('super');
  const result = await f.run(['admin', 'upgrade', '--help']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /--no-canary/);
});

test('T215 delivery admin forwards Super dispositions and the read-only queue check', async t => {
  const f = fixture(t);
  f.asRole('super');
  const id = '33c36233-0000-4000-8000-000000000000';
  f.responses.set('delivery-admin', args => ({ delivery: { id: args.id, status: 'queued' }, check: { status: 'ok', protectedCount: 0 } }));
  for (const action of ['mark-delivered', 'cancel', 'release', 'check']) {
    const args = action === 'check' ? [action] : [action, id, ...(action === 'release' ? [] : ['--reason', reason])];
    const result = await f.run(['admin', 'delivery', ...args, '--json']);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.calls.map(call => [call.command, call.args]), [['delivery-admin', {
      action, ...(action !== 'check' && { id }), ...(['mark-delivered', 'cancel'].includes(action) && { reason }),
    }]]);
  }
  assert.equal((await f.run(['admin', 'delivery', 'cancel', id])).code, 2);
});

test('T215 R2 R59 post-upgrade gate shares the read-only delivery check and fails until all holds are resolved', async t => {
  const f = fixture(t);
  f.asRole('super');
  const daemon = createSupervisor(f.project, { report: () => {} });
  t.after(daemon.shutdown);
  const at = Date.now();
  const ids = [1, 2, 3].map(i => `33c36233-0000-4000-8000-00000000000${i}`);
  for (const [index, id] of ids.entries()) publish(f.project, { id, target: { addr: 'leader' }, phase: 'queued', mode: 'queue',
    createdAt: at - (index ? 1000 : 61 * 60_000), stalledAt: at - 1, text: 'queued fixture' });
  daemon.prepareUpgradeQueue({ id: 'fixture-upgrade', startedAt: at, finishedAt: at });
  f.responses.set('delivery-admin', args => daemon.handle('delivery-admin', args, undefined, { external: true }));
  const check = async (command, expectedCode) => {
    const result = await f.run([...command, '--json']);
    assert.equal(result.code, expectedCode, result.stdout);
    assert.deepEqual(result.calls.map(({ command, args }) => [command, args]), [['delivery-admin', { action: 'check' }]]);
    return JSON.parse(result.stdout);
  };
  const file = join(f.project, '.project/inbox/state.json');
  const raw = readFileSync(file, 'utf8');
  const delivery = ['admin', 'delivery', 'check'];
  const post = ['admin', 'upgrade', '--post-check'];
  const blocked = await check(delivery, 4);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.check.protectedCount, 3);
  assert.equal(blocked.check.reason, 'pending-super-disposition');
  assert.deepEqual((await check(post, 4)).check, blocked.check);
  assert.equal(readFileSync(file, 'utf8'), raw);
  const invalid = await f.run([...post, '--check']);
  assert.equal(invalid.code, 2);
  assert.deepEqual(invalid.calls, []);
  for (const [i, action] of ['mark-delivered', 'cancel', 'release'].entries()) {
    const result = await f.run(['admin', 'delivery', action, ids[i], '--reason', reason]);
    assert.equal(result.code, 0, result.stdout);
  }
  for (const command of [delivery, post]) {
    const cleared = await check(command, 0);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.check.protectedCount, 0);
  }
});

test('T215 R2 upgrade post-check invokes only the read-only inbox RPC', async t => {
  const f = fixture(t);
  f.asRole('super');
  f.responses.set('delivery-admin', () => ({ check: { ok: true, status: 'ok', protectedCount: 0 } }));
  const result = await f.run(['admin', 'upgrade', '--post-check', '--json']);
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(result.calls.map(({ command, args }) => [command, args]), [['delivery-admin', { action: 'check' }]]);
});

test('invariant [idempotency] Super dispositions recover synthetic f64ca955 stalled for 159 minutes', async t => {
  const f = fixture(t);
  f.asRole('super');
  const createdAt = Date.now() - 159 * 60_000;
  const target = { addr: 'fixture-leader', provider: 'agy', backend: 'tui' };
  const journal = openJournal(join(f.runtime, 'agent-delivery'));
  journal.saveBatch([{ record: { id: 'f64ca955-0000-4000-8000-000000000002', order: 1, target: target.addr,
    sender: 'fixture', status: 'undelivered', text: 'synthetic stalled delivery', queuedAt: createdAt,
    attempts: [{ inputId: 'fixture-input', sentAt: createdAt, until: createdAt + 1, transport: 'not-sent',
      baseline: { address: target.addr, source: 'hc', cli: 'agy' } }],
  } }]);
  journal.close();
  const daemon = createSupervisor(f.project, { report: () => {} });
  t.after(daemon.shutdown);
  f.responses.set('delivery-admin', args => daemon.handle('delivery-admin', args, undefined, { external: true }));
  const results = [];
  for (const [i, action] of ['mark-delivered', 'cancel', 'release'].entries()) {
    const id = `f64ca955-0000-4000-8000-00000000000${i}`;
    publish(f.project, { id, target, phase: 'sending',
      mode: 'queue', createdAt, stalledAt: createdAt, attemptAt: createdAt, text: 'synthetic stalled delivery',
      pendingReason: 'awaiting-native-confirmation' });
    const run = text => f.run(['admin', 'delivery', action, id, '--reason', text, '--json']);
    const result = await run(reason);
    results.push([result.code, result.code ? result.stderr + result.stdout : JSON.parse(result.stdout).delivery.status]);
    if (result.code === 0) assert.equal((await run('duplicate action')).stdout, result.stdout);
  }
  assert.deepEqual(results, [[0, 'delivered'], [0, 'cancelled'], [0, 'queued']]);
  const { messages } = JSON.parse(readFileSync(join(f.project, '.project/inbox/state.json'), 'utf8'));
  assert.ok(messages.every(row => row.deliveryActions.length === 1 && row.deliveryActions[0].reason === reason));
  assert.equal(messages[2].attemptAt, undefined);
  assert.equal(messages[2].stalledAt, undefined);
});

test('invariant persistence managed alias usage is visible to status without extra delivery', async t => {
  const f = fixture(t);
  let external = 0;
  const daemon = createSupervisor(f.project, { report: () => {}, externalNotification: async () => { external++; } });
  t.after(daemon.shutdown);
  f.useDaemon((command, args) => daemon.handle(command, args));
  f.asRole('worker');
  const before = f.readNotices();
  for (const spelling of ['notifications --peek', 'notifications --peek', 'todo --json']) {
    const result = await f.run(spelling.split(' '), { tty: true });
    assert.equal(result.code, 0, result.stdout);
    assert.equal(result.stderr, '');
    assert.ok(!result.calls.some(call => /send|prompt|delivery/.test(call.command)));
  }
  const status = await f.run(['status', '--all', '--json']);
  assert.equal(status.code, 0, status.stdout);
  const { aliasUsage } = JSON.parse(status.stdout);
  assert.ok(aliasUsage, 'Status should report alias usage recorded by loomd');
  const count = Array.isArray(aliasUsage) ?
    aliasUsage.find(entry => entry.alias === 'notifications --peek' || entry.alias === 'notifications')?.count :
    aliasUsage['notifications --peek'] ?? aliasUsage.notifications;
  assert.equal(count, 2);
  assert.equal(f.readNotices(), before);
  assert.equal(external, 0);
});

test('invariant persistence todo reads share the notice state used by the TUI and pending decision reminders', async t => {
  const f = fixture(t);
  const daemon = createSupervisor(f.project, { report: () => {} });
  t.after(daemon.shutdown);
  f.useDaemon((command, args) => daemon.handle(command, args));
  const baseline = await daemon.handle('board', {});
  const displayed = baseline.notifications.last.find(row => row.id === 'notice-25');
  assert.equal(displayed?.text, 'Review item 25');
  const status = await f.run(['status', '--section', 'todos', '--json']);
  assert.equal(status.code, 0, status.stdout);
  assert.ok(JSON.parse(status.stdout).todos.some(row => row.id === displayed.id && row.text === displayed.text));

  const before = f.readNotices();
  const todo = await f.run(['todo', '--json']);
  assert.equal(todo.code, 0, todo.stdout);
  const result = JSON.parse(todo.stdout);
  assert.ok((result.todos ?? result.notifications).some(row => row.id === displayed.id &&
    (row.subject ?? row.text) === displayed.text));
  assert.equal(f.readNotices(), before);
  assert.deepEqual((await daemon.handle('board', {})).notifications, baseline.notifications);
});
