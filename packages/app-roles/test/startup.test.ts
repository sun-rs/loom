import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openHist } from '@loom/cube';
import { appP1Candidate, createLoomApp } from '@loom/app-roles/orchestrator';
import { DaemonClient, OrcaPtyHost } from '../../pty-holder/dist/index.js';

test('managed TUI launch pins Claude, preserves agy argv and verifies the native recovery source', async t => {
  const cwd = fs.realpathSync(fs.mkdtempSync('/tmp/app-start-'));
  const entry = '/Users/sun/.local/bin/claude';
  const access = fs.accessSync;
  t.mock.method(fs, 'accessSync', (path, mode) => { if (path !== entry) access(path, mode); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); fs.rmSync(cwd, { recursive: true, force: true }); });
  const requests = [], natives = new Map(), observers = new Map();
  const startupSent = Promise.withResolvers<{ actionId: string; text: string }>();
  const advance = (native, fields) => {
    native.snapshot = { ...native.snapshot, ...fields, seq: native.snapshot.seq + 1, observedAt: Date.now() };
    observers.get(native.snapshot.binding.nativeId)?.({ kind: 'event', snapshot: native.snapshot });
  };
  t.mock.method(DaemonClient.prototype, 'ensureConnected', async () => {});
  t.mock.method(DaemonClient.prototype, 'request', async (method, args) => {
    requests.push({ method, args });
    if (method === 'listSessions') return { sessions: [...natives.keys()].map(sessionId => ({ sessionId, cwd, isAlive: true })) };
    if (method === 'getSnapshot') return { agent: natives.get(args.sessionId) };
    assert.equal(method, 'createOrAttach');
    const id = args.sessionId, profile = args.shellOverride === entry ? 'claude' : 'agy';
    const binding = { nativeId: id, address: id, cwd, profile, coreId: 'fake-holder', programEpoch: 'original', pid: 42, createdMs: 1 };
    const path = join(cwd, profile === 'claude' ? `${id}.jsonl` : 'transcript.jsonl');
    fs.writeFileSync(path, '');
    natives.set(id, { binding, path, snapshot: snapshot(binding) });
  });
  const snapshot = binding => ({ binding, seq: 0, turn: 0, connection: 1, state: 'idle' });
  t.mock.method(OrcaPtyHost.prototype, 'status', async function () { return natives.get(this.binding.nativeId).snapshot; });
  t.mock.method(OrcaPtyHost.prototype, 'subscribe', function (observe) {
    observers.set(this.binding.nativeId, observe);
    observe({ kind: 'snapshot', snapshot: natives.get(this.binding.nativeId).snapshot });
    return () => observers.delete(this.binding.nativeId);
  });
  t.mock.method(OrcaPtyHost.prototype, 'nativeSessionFile', async function () { return natives.get(this.binding.nativeId).path; });
  const missing = { outcome: 'unknown', requested: null, written: null, reason: 'receipt_missing' };
  t.mock.method(OrcaPtyHost.prototype, 'getSendReceipt', async (_, actionId) => ({ actionId, paste: missing, submit: missing }));
  const send = t.mock.method(OrcaPtyHost.prototype, 'send', async (_, actionId, text) => {
    startupSent.resolve({ actionId, text });
    return { actionId, outcome: 'submitted', paste: { outcome: 'full', requested: Buffer.byteLength(text), written: Buffer.byteLength(text) },
      submit: { outcome: 'full', requested: 1, written: 1 } };
  });

  const history = openHist(':memory:');
  const charterSha256 = 'b'.repeat(64), project = 'managed';
  const command = ['/usr/bin/env', 'FIXTURE_ROUTE=magpie', 'agy', '--model', 'fixture'] as const;
  const approval = { project, charterSha256, candidate: appP1Candidate, runtimes: {
    worker: { runtime: 'agy', mode: 'tui' }, leader: { runtime: 'agy', mode: 'tui' },
  } } as const;
  const tui = { runtimeDir: cwd, agy: { executable: command, agyDataDir: cwd } };
  const options = { project, approval, currentCharterSha256: () => charterSha256, history, tui, delivery: { db: ':memory:' },
    oa: { directory: cwd, sender: { runtime: 'test', nativeId: 'app' } } };
  const override = { executable: ['claude-alias', '--resume'] };
  assert.throws(() => createLoomApp({ ...options, tui: { ...tui, ...override } }), /startup configuration/);
  assert.throws(() => createLoomApp({ ...options, approval: { ...approval, runtimes: {
    leader: { runtime: 'agy', mode: 'tui', permissionMode: 'dangerously-skip-permissions' },
  } } }), /skip-permissions requires the managed role sandbox/);
  const app = createLoomApp(options);
  t.after(async () => { await app.close(); history.close(); });
  const audit = { id: 'audit', role: 'auditor' } as const;
  await assert.rejects(app.roles.start(audit, { cwd, ...override }), /startup configuration/);
  await assert.rejects(app.roles.start(audit, { cwd, resume: 'unregistered' }), /recovery source/);
  assert.equal(requests.length, 0);
  const caller = await app.roles.start(audit, { cwd });
  const nativeId = caller.key.nativeId;
  assert.equal(requests[0].args.shellOverride, entry);
  assert.deepEqual(requests[0].args.terminalShellArgs, ['--session-id', nativeId]);
  await app.roles.stop(audit.id);
  const resumed = await app.roles.start(audit, { cwd, resume: nativeId });
  assert.notEqual(resumed.key.openId, caller.key.openId);
  assert.equal(send.mock.callCount(), 0);
  await app.roles.stop(audit.id);
  natives.get(nativeId).binding.programEpoch = 'replacement';
  await assert.rejects(app.roles.start(audit, { cwd, resume: nativeId }), /recovery source/);
  assert.equal(send.mock.callCount(), 0);
  const { id: runId } = app.core.createRun({ objective: 'Fake agy launch' });
  await app.roles.start({ id: 'worker', role: 'worker', runId }, { cwd });
  const starts = requests.filter(({ method }) => method === 'createOrAttach');
  assert.equal(starts.length, 2);
  assert.equal(starts[1].args.shellOverride, command[0]);
  assert.deepEqual(starts[1].args.terminalShellArgs.slice(0, command.length - 1), command.slice(1));
  const opening = app.roles.start({ id: 'leader', role: 'leader', runId }, { cwd }, 'Review the approved fixture');
  const { text } = await startupSent.promise;
  const native = [...natives.values()].at(-1);
  advance(native, { state: 'working' });
  assert.equal(app.roles.show().some(role => role.id === 'leader'), false);
  assert.equal(app.core.getRun(runId)?.coordinator_orca_session_id, null);
  advance(native, { state: 'blocked', approval: { summary: 'ls -la fixture' } });
  assert.equal(app.status().decisions.count, 1);
  const decision = app.readPorts.statusSection({ section: 'decisions' }).items[0];
  assert.equal(decision.owner, 'user');
  assert.match(decision.text, /ls -la fixture/);
  advance(native, { state: 'working', turn: 1, approval: undefined });
  assert.equal(app.status().decisions.count, 0);
  assert.equal(app.oa.show(decision.id)?.status, 'done');
  const created_at = new Date().toISOString();
  fs.appendFileSync(native.path, [
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: text, step_index: 0 },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'Ready', step_index: 1,
      input_tokens: 2549, cache_read_tokens: 13426, output_tokens: 70 },
  ].map(row => JSON.stringify({ ...row, created_at }) + '\n').join(''));
  advance(native, { state: 'done', turn: 2, agy: { fullyIdle: true, backgroundBusy: false,
    terminal: { nativeId: native.binding.nativeId, inputStep: 0, finalStep: 1, kind: 'completed', terminationReason: 'NO_TOOL_CALL' } } });
  await delay(5);
  assert.equal(app.roles.show().some(role => role.id === 'leader'), false);
  advance(native, { state: 'idle', agy: undefined });
  const leader = await opening;
  assert.equal(app.roles.who(leader)?.role, 'leader');
  assert.equal(send.mock.callCount(), 1);
  const usage = app.usage().byRole.find(role => role.role === 'leader');
  assert.deepEqual([usage.rawTokens, usage.uncachedTokens, usage.requests], [16045, 2619, 1]);
  assert.equal(app.usage().turns.find(turn => turn.role === 'leader')?.source.tokenSource, 'agy-transcript-jsonl');
  const leaderStart = requests.filter(({ method }) => method === 'createOrAttach').at(-1)!;
  assert.deepEqual(leaderStart.args.terminalShellArgs.slice(0, command.length + 1),
    [...command.slice(1), '--mode', 'auto']);
});
