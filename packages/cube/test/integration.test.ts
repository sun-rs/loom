import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { access, readFile, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { after, test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { RequestBody, Runtime } from '@botiverse/oar';
import { openHist } from '@loom/cube-hist';
import { createCubeState, type SessionState } from '@loom/cube-state';
import { DaemonClient, getDaemonSocketPath, getDaemonTokenPath } from '@loom/pty-holder';
import { openChatSwitch } from '@loom/cube-switch';
import { AppServerHost } from 'agent-codex-host';
import { isTuiSession } from 'agent-tui-runtime';
import { cubeRuntimes, upstreamVersions } from '../src/index.ts';
import startupRecordings from '../../pty-holder-write/fixtures/claude4-startup.json' with { type: 'json' };
import shortRecording from '../../pty-holder-write/fixtures/claude5-short.json' with { type: 'json' };

const exec = promisify(execFile);
const takeoverClient = fileURLToPath(new URL('./takeover-client.ts', import.meta.url));
const service = new URL('../../pty-holder/dist/service.js', import.meta.url);
const fixture = fileURLToPath(new URL('./fake-tui.ts', import.meta.url));
const codexFixture = fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url));
const historyDir = mkdtempSync('/tmp/cube-test-history-');
process.env.CUBE_HIST_PATH = join(historyDir, 'hist.sqlite');
after(() => rm(historyDir, { recursive: true, force: true }));

async function until(check: () => boolean, message: string) {
  const expires = Date.now() + 5000;
  while (!check() && Date.now() < expires) await delay(20);
  assert.ok(check(), message);
}

async function available(runtime: Runtime) {
  const installation = await runtime.installation?.();
  assert.ok(installation?.kind === 'available');
  return installation;
}

function promptInputId(body: RequestBody) {
  assert.ok(body.kind === 'prompt' && body.inputId);
  return body.inputId;
}

async function setup(t: TestContext) {
  const cwd = await realpath(await mkdtemp('/tmp/cube-'));
  const codex = new AppServerHost({ scope: 'cube', cwd, codexHome: join(cwd, 'coder'),
    stateDir: cwd, command: codexFixture });
  t.after(async () => { await codex.recycle(); await rm(cwd, { recursive: true, force: true }); });
  return { cwd, codex };
}

async function startHolder(t: TestContext, cwd: string) {
  const runtimeDir = join(cwd, 'h');
  const daemon = spawn(process.execPath, ['--input-type=module', '-e', `
    import { serve } from ${JSON.stringify(service.href)};
    const server = await serve(process.argv[1]);
    process.on('message', async () => { await server.shutdown(); process.exit(0); });
  `, runtimeDir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(daemon, 'exit');
  t.after(async () => {
    if (daemon.connected) daemon.send('stop');
    const force = setTimeout(() => daemon.kill('SIGKILL'), 5000).unref();
    try { await exited; } finally { clearTimeout(force); }
  });
  assert.equal((await once(daemon, 'message', { signal: AbortSignal.timeout(5000) }))[0].type, 'ready');
  return runtimeDir;
}

for (const agent of ['claude', 'agy'] as const) test(`registry ${agent} through an external v68 holder`, { timeout: 20000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const history = openHist(join(cwd, 'history.sqlite'));
  t.after(() => history.close());
  const make = () => cubeRuntimes({ codex, history, tui: () => ({
    runtimeDir, agent, executable: [process.execPath, fixture, agent, ...(agent === 'agy' ? ['--fake-agy-1.5.24'] : [])],
    claudeHome: join(cwd, 'claude'), agyDataDir: join(cwd, 'agy'),
  }) }).require('tui').withPlacement('auto');
  const runtime = make();
  let session = await runtime.session(await available(runtime), { cwd });
  t.after(() => session.dispose());
  assert.ok(isTuiSession(session));
  await until(() => isTuiSession(session) && session.nativeStatus().state === 'idle', 'agent starts in verified idle');
  const sent = await session.prompt('answer normally');
  assert.equal(sent.kind, 'accepted', JSON.stringify(sent.response.body));
  assert.equal((await session.awaitTurnEnd(sent.seq, promptInputId(sent.request.body), 5000)).kind, 'ended');
  const approval = await session.prompt('approval replay');
  assert.equal(approval.kind, 'accepted');
  await until(() => session.records().some(row => row.kind === 'frame' && row.body.type === 'tui/approval'), 'native permission produces approval fact');
  assert.equal(session.nativeStatus().state, 'blocked');
  const promptFacts = session.records().filter(row => row.kind === 'frame' && row.body.type === 'tui/approval');
  assert.equal(promptFacts.length, 1);
  assert.match(JSON.stringify(promptFacts[0]), /ls -la fixture/);
  const terminal = session.nativeStatus().snapshot!.binding;
  const client = new DaemonClient({ socketPath: getDaemonSocketPath(runtimeDir), tokenPath: getDaemonTokenPath(runtimeDir) });
  try {
    await client.ensureConnected();
    await client.request('createOrAttach', { sessionId: terminal.address, attachOnly: true, cols: 240, rows: 30 });
    await client.request('write', { sessionId: terminal.address, data: '1' });
  } finally { client.disconnect(); }
  assert.equal((await session.awaitTurnEnd(approval.seq, promptInputId(approval.request.body), 5000)).kind, 'ended');
  assert.equal(session.records().filter(row => row.kind === 'frame' && row.body.type === 'tui/approval-closed').length, 1);
  const nativeId = session.id;
  const firstOpenId = session.openId;
  const historyKey = { runtime: 'tui', nativeId };
  const path = (await session.nativeSessionFile?.())!;
  const offset = (await stat(path)).size;
  assert.ok(offset > 0);
  await until(() => [...history.read({ key: historyKey })].some(row =>
    row.source === 'native-pointer' && JSON.stringify(row.body) === JSON.stringify({ path, offset })),
  'history records the authorized transcript path and byte offset');
  const pid = session.nativeStatus().snapshot?.binding.pid;
  await session.dispose();
  const reopened = make();
  await assert.rejects(reopened.session(await available(reopened), { cwd, resume: 'foreign-session' }), /no matching authorized/);
  session = await reopened.session(await available(reopened), { cwd, resume: nativeId });
  assert.ok(isTuiSession(session));
  await until(() => isTuiSession(session) && session.nativeStatus().state === 'idle', 'managed root survives reconnect');
  assert.equal(session.nativeStatus().snapshot?.binding.pid, pid);
  assert.equal(history.sessions()[0].segments, 2);
  const segments = new Set([...history.read({ key: historyKey })].map(row => row.key.openId));
  assert.deepEqual(segments, new Set([firstOpenId, session.openId]));
  const active = await session.prompt('wait for escape');
  assert.equal(active.kind, 'accepted', JSON.stringify(active.response.body));
  await until(() => isTuiSession(session) && session.nativeStatus().state === 'working', 'hook reports working');
  if (agent === 'agy') {
    const interrupted = await takeover(cwd, agent, 'abort', nativeId);
    assert.equal(interrupted.binding.pid, pid);
    assert.equal(interrupted.abortKind, 'accepted', interrupted.abortReason);
  } else assert.equal((await session.abort()).kind, 'accepted');
  const end = await session.awaitTurnEnd(active.seq, promptInputId(active.request.body), 5000);
  assert.ok(end.kind === 'ended');
  assert.equal(end.outcome.kind, 'aborted');
  if (agent === 'agy') {
    const state = createCubeState(history);
    t.after(() => state.close());
    await state.ready;
    await until(() => isTuiSession(session) && session.nativeStatus().state === 'idle', 'canceled agent returns idle');
    const background = await session.prompt('background timer');
    assert.equal(background.kind, 'accepted', JSON.stringify(background.response.body));
    assert.equal((await session.awaitTurnEnd(background.seq, promptInputId(background.request.body), 7000)).kind, 'ended');
    assert.equal(session.nativeStatus().snapshot?.reason, '本轮已结束·等待后台');
    await until(() => state.get(historyKey)?.status === 'waiting-background', 'foreground ended with background work');
    await until(() => state.get(historyKey)?.status === 'idle', 'background continuation converges to idle');
    await session.refresh();
    const confirmed = session.turnEndAfter(background.seq, promptInputId(background.request.body));
    assert.equal(confirmed.kind, 'ended', JSON.stringify(confirmed));
    await session.dispose();
    const replay = createCubeState(history);
    await replay.ready;
    await until(() => state.get(historyKey)?.cursor === replay.get(historyKey)?.cursor, 'state reached the final history cursor');
    assert.deepEqual(replay.get(historyKey), state.get(historyKey));
    assert.equal(replay.get(historyKey)?.lastTurnOutcome?.kind, 'completed');
    await replay.close();
  }
});

const handoffInputId = '92ba7437-0ac5-48dc-ac34-c87c999c7861';

type ClientReport = {
  clientPid: number;
  binding: NonNullable<ReturnType<import('agent-tui-runtime').TuiSession['nativeStatus']>['snapshot']>['binding'];
  path: string;
  outcome?: string;
  actionId?: string;
  write?: unknown;
  abortKind?: string;
  abortReason?: string;
  nextOutcome?: string;
};

async function takeover(cwd: string, agent: string, phase: string, resume?: string, mode = 'hooks', inputId = handoffInputId, input?: string): Promise<ClientReport> {
  const env = { ...process.env, CUBE_HIST_PATH: join(cwd, 'takeover.sqlite') };
  const { stdout } = await exec(process.execPath, [takeoverClient, cwd, agent, phase, inputId, resume ?? '', mode,
    ...(input === undefined ? [] : [input])], { timeout: 15000, env });
  return JSON.parse(stdout);
}

function assertSamePty(before: ClientReport, after: ClientReport) {
  assert.notEqual(after.clientPid, before.clientPid);
  assert.deepEqual(after.binding, before.binding);
  assert.equal(after.path, before.path);
}

for (const agent of ['claude', 'agy']) test(`cross-process ${agent} retry reuses the holder receipt without writing`, { timeout: 25000 }, async t => {
  const { cwd } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const started = await takeover(cwd, agent, 'unacknowledged');
  const db = new DatabaseSync(join(runtimeDir, 'write-receipts.sqlite'), { readOnly: true });
  t.after(() => db.close());
  const entered = db.prepare("SELECT action_id, written FROM write_receipt WHERE session_id = ? AND stage = 'submit' AND outcome = 'full'");
  const actions = () => entered.all(started.binding.address);
  await until(() => actions().length === 1, 'first Enter has a durable receipt');
  const [original] = actions();
  const replay = await takeover(cwd, agent, 'retry', started.binding.nativeId);
  assertSamePty(started, replay);
  assert.equal(replay.outcome, 'accepted');
  assert.equal((await readFile(started.path, 'utf8')).split('input=' + handoffInputId + ' ').length - 1, 1,
    'the native CLI saw just one input with the retried ID');
  assert.equal(replay.actionId, original.action_id);
  assert.equal(original.written, 1);
  assert.equal(replay.nextOutcome, 'accepted', 'the same restarted client can submit a new input after replay');
  assert.equal(actions().length, 2, 'one Enter for each distinct input, including the new input after replay');
});

test('cross-process Claude takeover interrupts an already working native round', { timeout: 25000 }, async t => {
  const { cwd } = await setup(t);
  await startHolder(t, cwd);
  const started = await takeover(cwd, 'claude', 'leave-working', undefined, 'screen-history');
  const resumed = await takeover(cwd, 'claude', 'abort', started.binding.nativeId, 'screen-history');
  assertSamePty(started, resumed);
  assert.equal(resumed.abortKind, 'accepted', resumed.abortReason);
  const rows = (await readFile(started.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(rows[0]?.uuid);
  assert.equal(rows[1]?.interruptedMessageId, rows[0].uuid);
  assert.equal(rows[1]?.message.content, '[Request interrupted by user]');
});

for (const scenario of ['first short input', 'early cross-process Esc']) test(`Claude PTY replay settles ${scenario}`, { timeout: 25000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const history = openHist(join(cwd, 'history.sqlite'));
  const state = createCubeState(history);
  t.after(async () => { await state.close(); history.close(); });
  const runtime = cubeRuntimes({ codex, history, tui: () => ({
    runtimeDir, agent: 'claude', executable: [process.execPath, fixture, 'claude',
      ...(scenario === 'first short input' ? ['--fake-trust-dialog'] : [])],
    claudeHome: join(cwd, 'claude'), hooks: false,
  }) }).require('tui');
  const session = await runtime.session(await available(runtime), { cwd });
  assert.ok(isTuiSession(session));
  t.after(() => session.dispose());
  if (scenario === 'first short input') {
    await until(() => session.nativeStatus().state === 'blocked', 'trust dialog');
    process.kill(session.nativeStatus().snapshot!.binding.pid, 'SIGUSR2');
  }
  await until(() => session.nativeStatus().state === 'idle', 'first painted idle');
  // claude3/run-short: 206-byte paste at the first idle had no readable draft or Enter.
  const first = await session.prompt('answer normally once.');
  assert.equal(first.kind, 'accepted', JSON.stringify(first.response.body));
  assert.equal((await session.awaitTurnEnd(first.seq, promptInputId(first.request.body), 5000)).kind, 'ended');
  if (scenario === 'first short input') return;
  const active = await session.prompt('early wait for escape');
  assert.equal(active.kind, 'accepted', JSON.stringify(active.response.body));
  await until(() => session.nativeStatus().state === 'working', 'attributed working round');
  const stopped = await takeover(cwd, 'claude', 'abort', session.id, 'screen-early', promptInputId(active.request.body));
  assert.equal(stopped.abortKind, 'accepted', stopped.abortReason);
  assert.deepEqual(stopped.binding, session.nativeStatus().snapshot?.binding);
  const end = await session.awaitTurnEnd(active.seq, promptInputId(active.request.body), 2500);
  assert.ok(end.kind === 'ended', JSON.stringify(end));
  assert.equal(end.outcome.kind, 'aborted');
  const key = { runtime: runtime.id, nativeId: session.id };
  await until(() => state.get(key)?.lastTurnOutcome?.kind === 'aborted' && state.get(key)?.status === 'idle', 'Hist converges after Esc');
});

for (const run of ['run-1', 'run-short'] as const) test(`Claude claude4/${run} startup and staged draft recovery`, { timeout: 25000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const runtime = cubeRuntimes({ codex, tui: () => ({
    runtimeDir, agent: 'claude', executable: [process.execPath, fixture, 'claude', '--fake-trust-dialog', `--recorded-startup=${run}`],
    claudeHome: join(cwd, 'claude'), hooks: false,
  }) }).require('tui');
  const session = await runtime.session(await available(runtime), { cwd });
  assert.ok(isTuiSession(session));
  t.after(() => session.dispose());
  await until(() => session.nativeStatus().state === 'blocked', 'recorded trust prompt');
  process.kill(session.nativeStatus().snapshot!.binding.pid, 'SIGUSR2');
  await until(() => session.nativeStatus().state === 'idle', 'recorded first idle');

  const recording = startupRecordings[run];
  const bytes = recording.pasteWrites.reduce((sum, written) => sum + written);
  const bodyBytes = bytes - 185;
  const prefix = run === 'run-1' ? 'recorded line\n'.repeat(18) : '';
  const firstText = prefix.padEnd(bodyBytes, 'x');
  const first = await session.prompt(firstText);
  assert.equal(first.kind, 'accepted', JSON.stringify(first.response.body));
  assert.equal((await session.awaitTurnEnd(first.seq, promptInputId(first.request.body), 5000)).kind, 'ended');
  if (run === 'run-1') return;

  const delayed = await session.prompt('delayed draft');
  assert.equal(delayed.kind, 'accepted', JSON.stringify(delayed.response.body));
  assert.equal((await session.awaitTurnEnd(delayed.seq, promptInputId(delayed.request.body), 5000)).kind, 'ended');
  const inputId = randomUUID();
  const refused = await session.promptVerified('altered draft', { inputId });
  assert.equal(refused.kind, 'rejected', JSON.stringify(refused));
  assert.equal(refused.reason, 'submit_preflight_failed_draft_cleared');
  const db = new DatabaseSync(join(runtimeDir, 'write-receipts.sqlite'), { readOnly: true });
  t.after(() => db.close());
  const writes = db.prepare('SELECT action_id, stage, outcome, written FROM write_receipt ORDER BY rowid');
  const beforeRetry = writes.all();
  assert.equal(beforeRetry.length, 8);
  assert.equal(beforeRetry[0].written, bytes);
  assert.deepEqual(beforeRetry.slice(-4).map(({ stage, outcome, written }) => [stage, outcome, written]),
    [['paste', 'full', 198], ['submit', 'zero', 0], ['paste', 'full', 198], ['submit', 'zero', 0]]);
  const repeated = await session.promptVerified('altered draft', { inputId });
  assert.equal(repeated.kind, 'rejected');
  assert.deepEqual(writes.all(), beforeRetry);
  const next = await session.prompt('clean draft');
  assert.equal(next.kind, 'accepted', JSON.stringify(next.response.body));
  assert.equal((await session.awaitTurnEnd(next.seq, promptInputId(next.request.body), 5000)).kind, 'ended');
  const transcript = await readFile((await session.nativeSessionFile?.())!, 'utf8');
  const inputs = transcript.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'user');
  assert.deepEqual(inputs.map(row => row.message.content.replace(/^\[tui-oar:[^\n]+\]\n/, '')),
    [firstText, 'delayed draft', 'clean draft']);
});

for (const scenario of ['retry-succeeds', 'clear-ignored', 'second-preflight-fails']) {
  test(`Claude claude5/run-short recovery: ${scenario}`, { timeout: 25000 }, async t => {
    const { cwd, codex } = await setup(t);
    const runtimeDir = await startHolder(t, cwd);
    const runtime = cubeRuntimes({ codex, tui: () => ({
      runtimeDir, agent: 'claude', executable: [process.execPath, fixture, 'claude',
        '--fake-trust-dialog', `--recorded-preflight=${scenario}`],
      claudeHome: join(cwd, 'claude'), hooks: false,
    }) }).require('tui');
    const installation = await available(runtime);
    const session = await runtime.session(installation, { cwd });
    assert.ok(isTuiSession(session));
    t.after(() => session.dispose());
    await until(() => session.nativeStatus().state === 'blocked', 'recorded trust prompt');
    const input = 'x'.repeat(shortRecording.pasteBytes - 185);
    const inputId = randomUUID();
    const blocked = await session.promptVerified(input, { inputId: randomUUID() });
    assert.equal(blocked.kind, 'rejected');
    assert.match(JSON.stringify(blocked.response.body), /trustworthy native idle required/);
    process.kill(session.nativeStatus().snapshot!.binding.pid, 'SIGUSR2');
    await until(() => session.nativeStatus().state === 'idle', 'recorded first idle');

    const result = await session.promptVerified(input, { inputId });
    const path = join(cwd, 'recorded-input.log');
    const recorded = await readFile(path, 'utf8');
    const writes: { kind: string; bytes: number }[] = recorded.trim().split('\n').map(line => JSON.parse(line));
    const byKind = (kind: string) => writes.filter(write => write.kind === kind).map(write => write.bytes);
    const bytes = shortRecording.residualDraftBytes;
    assert.deepEqual(writes.slice(0, 3), [{ kind: 'paste', bytes },
      ...shortRecording.postPasteWrites.map(({ bytes }) => ({ kind: 'terminal-reply', bytes }))]);
    assert.equal(byKind('clear').at(-1), scenario === 'clear-ignored' ? bytes : 0, recorded);
    assert.deepEqual(byKind('paste'), scenario === 'clear-ignored' ? [bytes] : [bytes, bytes]);
    if (scenario === 'retry-succeeds') {
      assert.equal(result.kind, 'accepted', JSON.stringify(result.response.body));
      assert.equal((await session.awaitTurnEnd(result.seq, inputId, 5000)).kind, 'ended');
      assert.deepEqual(byKind('enter'), [bytes]);
      const native = await readFile((await session.nativeSessionFile?.())!, 'utf8');
      const inputs = native.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'user');
      assert.equal(inputs.length, 1);
      assert.match(inputs[0].message.content, new RegExp(` input=${inputId} `));
      assert.equal(inputs[0].message.content.split('\n').at(-1), input);
    } else {
      assert.equal(result.kind, 'rejected', JSON.stringify(result));
      assert.deepEqual(byKind('enter'), []);
      assert.equal(byKind('enter').length, shortRecording.modelEnterWrites);
      assert.match(JSON.stringify(result.response.body), scenario === 'clear-ignored'
        ? /submit_preflight_failed_draft_unconfirmed/ : /submit_preflight_failed_draft_cleared/);
    }
    assert.deepEqual((await session.promptVerified(input, { inputId })).response.body, result.response.body);
    await session.dispose();
    const replay = await takeover(cwd, 'claude', 'receipt-only', session.id, 'screen', inputId, input);
    assert.equal(replay.outcome, result.kind);
    const native = (result.response.body as { native?: { write?: unknown } }).native;
    assert.ok(native?.write);
    assert.deepEqual(replay.write, native.write);
    assert.equal(await readFile(path, 'utf8'), recorded);
  });
}

test('agy recorded full-paste zero-Enter failure safely retries once and releases the next input', { timeout: 20000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const runtime = cubeRuntimes({ codex, tui: () => ({
    runtimeDir, agent: 'agy', executable: [process.execPath, fixture, 'agy', '--recorded-preflight=agy-preflight'],
    agyDataDir: join(cwd, 'agy'),
  }) }).require('tui');
  const session = await runtime.session(await available(runtime), { cwd });
  assert.ok(isTuiSession(session));
  t.after(() => session.dispose());
  await until(() => session.nativeStatus().state === 'idle', 'agy fixture is idle');
  const inputId = randomUUID();
  const input = ('Worker DONE: ' + 'x'.repeat(48) + '\n').repeat(10).padEnd(645, 'x');
  const result = await session.promptVerified(input, { inputId });
  assert.equal(result.kind, 'accepted', JSON.stringify(result.response.body));
  assert.equal((await session.awaitTurnEnd(result.seq, inputId, 5000)).kind, 'ended');
  const log = join(cwd, 'recorded-input.log');
  const recorded = await readFile(log, 'utf8');
  assert.deepEqual(recorded.trim().split('\n').map(line => JSON.parse(line).kind), ['paste', 'clear', 'paste', 'enter']);
  assert.deepEqual((await session.promptVerified(input, { inputId })).response.body, result.response.body);
  assert.equal(await readFile(log, 'utf8'), recorded);
  const next = await session.prompt('next Worker notification');
  assert.equal(next.kind, 'accepted', JSON.stringify(next.response.body));
  assert.equal((await session.awaitTurnEnd(next.seq, promptInputId(next.request.body), 5000)).kind, 'ended');
});

test('Claude without hooks completes, retries and interrupts across clients', { timeout: 25000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const runtime = cubeRuntimes({ codex, tui: () => ({
    runtimeDir, agent: 'claude', executable: [process.execPath, fixture, 'claude'],
    claudeHome: join(cwd, 'claude'), hooks: false,
  }) }).require('tui');
  const session = await runtime.session(await available(runtime), { cwd });
  assert.ok(isTuiSession(session));
  t.after(() => session.dispose());
  await until(() => session.nativeStatus().state === 'idle', 'Claude screen proves idle');
  const sent = await session.prompt('confirm delivery once', { inputId: handoffInputId });
  assert.equal(sent.kind, 'accepted', JSON.stringify(sent.response.body));
  const ended = await session.awaitTurnEnd(sent.seq, handoffInputId, 5000);
  assert.ok(ended.kind === 'ended', JSON.stringify(ended));
  assert.equal(ended.text, 'native response');
  assert.ok(session.inputStatus(handoffInputId)?.receipt);
  const transcript = await session.nativeSessionFile?.();
  assert.ok(transcript);
  const before = await readFile(transcript, 'utf8');
  await session.dispose();

  const repeated = await takeover(cwd, 'claude', 'retry', session.id, 'screen');
  assert.equal(repeated.outcome, 'accepted');
  assert.equal(repeated.nextOutcome, 'accepted');
  assert.equal((await readFile(transcript, 'utf8')).split('input=' + handoffInputId + ' ').length, 2);
  assert.ok((await readFile(transcript, 'utf8')).startsWith(before));

  const interruptId = randomUUID();
  const active = await takeover(cwd, 'claude', 'leave-working', session.id, 'screen', interruptId);
  const stopped = await takeover(cwd, 'claude', 'abort', session.id, 'screen', interruptId);
  assertSamePty(active, stopped);
  assert.equal(stopped.abortKind, 'accepted', stopped.abortReason);
});

test('Cube history and state track two Claude sessions across trust, turns, restart and a corrupt row', { timeout: 25000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const path = join(cwd, 'history.sqlite');
  const history = openHist(path, { ttlMs: 500 });
  const state = createCubeState(history);
  t.after(async () => { await state.close(); history.close(); });
  await state.ready;
  const runtime = cubeRuntimes({ codex, history, tui: () => ({
    runtimeDir, agent: 'claude', executable: [process.execPath, fixture, 'claude', '--fake-trust-dialog'],
    claudeHome: join(cwd, 'claude'), hooks: false,
  }) }).require('tui');
  const session = await runtime.session(await available(runtime), { cwd });
  t.after(() => session.dispose());
  assert.ok(isTuiSession(session));
  const other = await runtime.session(await available(runtime), { cwd });
  t.after(() => other.dispose());
  const key = { runtime: runtime.id, nativeId: session.id };
  await until(() => session.nativeStatus().state === 'blocked', 'trust prompt is blocked');
  assert.equal((await session.prompt('do not send this')).kind, 'rejected');
  await assert.rejects(access(join(cwd, 'claude')), /ENOENT/);
  await until(() => state.snapshot().filter(row => row.status === 'blocked').length === 2, 'both trust dialogs reached Hist');
  await delay(1100);
  const reader = openHist(path, { readOnly: true });
  const replay = createCubeState(reader);
  t.after(async () => { await replay.close(); reader.close(); });
  await replay.ready;
  assert.equal(replay.get(key)?.status, 'blocked', 'the active trust dialog survives TTL and read-only replay');
  process.kill(session.nativeStatus().snapshot!.binding.pid, 'SIGUSR2');
  await until(() => state.get(key)?.status === 'idle', 'the trust dialog cleared');
  assert.equal(state.get({ ...key, nativeId: other.id })?.status, 'blocked');
  assert.equal((await session.prompt('answer normally')).kind, 'accepted');
  await until(() => state.get(key)?.lastTurnOutcome?.kind === 'completed', 'normal turn reached the tail');
  assert.equal((await session.prompt('wait for escape')).kind, 'accepted');
  await until(() => state.get(key)?.status === 'running' && session.nativeStatus().state === 'working', 'second turn started');
  assert.equal((await session.abort()).kind, 'accepted');
  await until(() => state.get(key)?.lastTurnOutcome?.kind === 'aborted', 'interruption reached the tail');
  await until(() => history.sessions().every(row => state.get(row.key)?.cursor === row.lastCursor), 'tail caught up');

  const snapshot = Object.fromEntries(state.snapshot().map(row => [row.nativeId, row]));
  await state.close();
  history.close();
  const restart = async (): Promise<Record<string, SessionState>> => JSON.parse((await exec(process.execPath, ['--input-type=module', '-e', `
    import { openHist } from ${JSON.stringify(import.meta.resolve('@loom/cube-hist'))};
    import { createCubeState } from ${JSON.stringify(import.meta.resolve('@loom/cube-state'))};
    const hist = openHist(process.argv[1], { readOnly: true });
    const state = createCubeState(hist);
    await state.ready;
    console.log(JSON.stringify(Object.fromEntries(state.snapshot().map(row => [row.nativeId, row]))));
    await state.close();
    hist.close();
  `, path], { timeout: 7000 })).stdout);
  const saved = await restart();
  assert.deepEqual(saved, JSON.parse(JSON.stringify(snapshot)));
  const db = new DatabaseSync(path);
  db.prepare("UPDATE entries SET body = x'ff' WHERE runtime = ? AND native_id = ? AND cursor = 1").run(key.runtime, key.nativeId);
  db.close();
  const repaired = await restart();
  assert.equal(repaired[session.id].gap?.reason, 'corrupt');
  assert.equal(repaired[session.id].lastTurnOutcome?.kind, 'aborted');
  assert.deepEqual(repaired[other.id], saved[other.id]);
});

test('registry Codex uses the native app-server prompt, steer and interrupt', { timeout: 15000 }, async t => {
  const { cwd, codex } = await setup(t);
  const id = (await codex.createThread({ name: 'Cube integration' })).threadId;
  const history = openHist(join(cwd, 'history.sqlite'));
  t.after(() => history.close());
  const registry = cubeRuntimes({ codex, history, tui: () => { throw new Error('This test has no TUI'); } });
  const runtime = registry.require('codex-hosted');
  const session = await runtime.session(await available(runtime), { cwd, resume: id });
  t.after(() => session.dispose());
  assert.equal((await session.prompt('start a fake turn')).kind, 'accepted');
  await until(() => session.status().value.kind === 'running', 'fake app-server is in a turn');
  assert.ok(session.steer);
  assert.equal((await session.steer('add a note')).kind, 'accepted');
  assert.equal((await session.abort()).kind, 'accepted');
  await until(() => session.status().value.kind === 'idle', 'native abort completed');
  await session.dispose();
  const entries = [...history.read({ key: { runtime: 'codex-hosted', nativeId: id } })];
  assert.deepEqual(entries.filter(row => row.source === 'oar-record').map(row => row.body), session.records());
  assert.ok(entries.some(row => row.source === 'oar-event'));
});

test('new Codex client interrupts the active native turn it did not start', { timeout: 15000 }, async t => {
  const { cwd, codex } = await setup(t);
  const thread = await codex.createThread({ name: 'Active Codex takeover' });
  const config = { scope: 'cube', cwd, codexHome: codex.codexHome, stateDir: cwd, command: codexFixture };
  const child = fileURLToPath(new URL('./codex-takeover-client.ts', import.meta.url));
  const env = { ...process.env, CUBE_HIST_PATH: join(cwd, 'takeover.sqlite') };
  const run = async (phase: string) => JSON.parse((await exec(process.execPath, [
    child, phase, JSON.stringify(config), thread.threadId,
  ], { timeout: 9000, env })).stdout) as { pid: number; status: string; turn?: string };
  const nativeTurns = async () => (JSON.parse(await readFile(join(codex.codexHome, 'mock-rollouts.json'), 'utf8')) as {
    id: string; turn?: { id: string; status: string }; history?: { id: string; status: string }[];
  }[]).find(value => value.id === thread.threadId)!;
  const first = await run('start');
  const active = (await nativeTurns()).turn;
  assert.equal(active?.status, 'inProgress');
  const second = await run('abort');
  assert.notEqual(second.pid, first.pid);
  assert.equal(second.status, 'running');
  assert.equal(second.turn, active.id);
  assert.deepEqual((await nativeTurns()).history?.map(({ id, status }) => ({ id, status })),
    [{ id: active.id, status: 'interrupted' }]);
});

test('same-chat switch crosses the fake Claude, Codex and agy Cube runtimes', { timeout: 25000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = await startHolder(t, cwd);
  const registry = (agent: 'claude' | 'agy') => cubeRuntimes({ codex, tui: () => ({
    runtimeDir, agent, executable: [process.execPath, fixture, agent],
    claudeHome: join(cwd, 'claude'), agyDataDir: join(cwd, 'agy'),
  }) });
  const claudeRuntime = registry('claude').require('tui');
  const claude = await claudeRuntime.session(await available(claudeRuntime), { cwd });
  t.after(() => claude.dispose());
  assert.ok(isTuiSession(claude));
  await until(() => claude.nativeStatus().state === 'idle', 'fake Claude starts idle');
  const original = await claude.prompt('original Claude question');
  assert.equal(original.kind, 'accepted');
  assert.equal((await claude.awaitTurnEnd(original.seq, promptInputId(original.request.body), 5000)).kind, 'ended');
  await until(() => claude.nativeStatus().state === 'idle', 'fake Claude completed its turn');

  const chat = openChatSwitch(join(cwd, 'switch.json'), { runtimeId: 'tui', profile: 'claude', session: claude }, async target => {
    const runtime = registry(target.profile === 'agy' ? 'agy' : 'claude').require(target.runtimeId);
    const installation = await available(runtime);
    const resume = target.runtimeId === 'codex-hosted' ? (await codex.createThread({ name: 'Switch integration' })).threadId : undefined;
    const session = await runtime.session(installation, { cwd, resume });
    t.after(() => session.dispose());
    if (isTuiSession(session)) await until(() => session.nativeStatus().state === 'idle', 'fake agy starts idle');
    return session;
  });
  const codexRequest = { switchId: 'codex', runtimeId: 'codex-hosted', input: 'continue using Codex' };
  assert.equal((await chat.switchAgent(codexRequest)).kind, 'accepted');
  assert.ok(chat.session.records().some(row => row.kind === 'request' && row.body.kind === 'prompt' &&
    row.body.input.includes('original Claude question')));
  assert.equal((await chat.session.abort()).kind, 'accepted');
  await until(() => chat.session.status().value.kind === 'idle', 'fake Codex stopped');

  const agyRequest = { switchId: 'agy', runtimeId: 'tui', profile: 'agy', input: 'continue using agy' };
  const result = await chat.switchAgent(agyRequest);
  assert.ok(result.kind === 'accepted', JSON.stringify({
    result, writes: chat.session.records().filter(row => row.kind === 'frame' && row.body.type === 'tui/input'),
  }));
  const agy = chat.session;
  assert.ok(isTuiSession(agy));
  const sent = agy.records().find(row => row.kind === 'request' && row.body.kind === 'prompt');
  assert.ok(sent?.kind === 'request' && sent.body.kind === 'prompt');
  assert.match(sent.body.input, /continue using Codex/);
  assert.ok(sent.body.input.endsWith(agyRequest.input));
  assert.equal((await agy.awaitTurnEnd(sent.seq, result.segment.inputId!, 5000)).kind, 'ended');
});

test('upstream metadata reports the resolved OAR version and package provenance', async () => {
  const metadata = upstreamVersions();
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(metadata.oar, lock.packages['node_modules/@botiverse/oar'].version);
  const holder = await readFile(new URL('../../pty-holder/PROVENANCE.md', import.meta.url), 'utf8');
  assert.equal(metadata.orca, holder.match(/stablyai\/orca@([a-f0-9]{40})/)?.[1]);
  assert.ok(Number.isFinite(Date.parse(metadata.syncedAt)));
  assert.equal(metadata.packages.cube, 'packages/cube/PROVENANCE.md');
  await Promise.all(Object.values(metadata.packages).map(path => access(new URL('../../../' + path, import.meta.url))));
});
