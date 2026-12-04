import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pty from '../../packages/pty-holder/node_modules/node-pty/lib/index.js';
import xterm from '../../packages/pty-holder/node_modules/@xterm/headless/lib-headless/xterm-headless.js';
import { codexTuiArgs } from '../../packages/codex-hosted/src/index.ts';
import { assert, check, log, join, delay, codexExe, codexHost, preflight, cubeRuntimes,
  openHist, createCubeState, until, nativeTurns, nativeRecords, latestSeq, turnEnded, prompt, replayRecords, replayState, safeError } from './common.mjs';

const script = fileURLToPath(import.meta.url);
const [mode, directoryArg, baseArg, id, inputId] = process.argv.slice(2);
const directory = directoryArg;
assert.ok(directory);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const base = baseArg ?? mkdtempSync('/tmp/cl-cx-');
const host = codexHost(base, 'cube');
const historyPath = join(directory, 'hist.sqlite');
let hist = openHist(historyPath);
const open = async thread => {
  const runtime = cubeRuntimes({ codex: host, history: hist }).require('codex-hosted');
  return runtime.session(await runtime.installation(), { cwd: host.cwd, resume: thread });
};
const thread = async tag => (await host.createThread({ name: 'Cube live ' + tag })).threadId;
const ledger = join(directory, 'attempts.jsonl');
const key = nativeId => ({ runtime: 'codex-hosted', nativeId });

if (mode === 'start-active') {
  process.once('disconnect', () => process.exit(3));
  const session = await open(id);
  const sent = await prompt(session, '逐行数到5000。', inputId, ledger);
  const started = await until('native started', () => nativeRecords(session, 'turn/started', sent.before)[0]);
  const health = await host.health();
  process.send({ turnId: started.body.native.turn.id, backendPid: health.backendPid, pid: process.pid });
  await delay(30000);
  process.exit(3);
}
if (mode === 'redeliver') {
  const session = await open(id);
  try {
    const before = latestSeq(session);
    const nativeBefore = await nativeTurns(host, session.id);
    const result = await session.deliver('回复 OK-1', { when: 'when_idle', inputId });
    await delay(500);
    const requests = session.records().filter(row => row.seq > before && row.kind === 'request' && row.body.inputId === inputId);
    assert.equal(result.landed, 'prompted');
    assert.equal(requests.length, 0);
    assert.deepEqual(await nativeTurns(host, session.id), nativeBefore, 'Replay changed native turns');
    const state = createCubeState(hist);
    try {
      await state.ready;
      await replayState(hist, state, key(id), { status: 'idle', outcome: 'completed' });
    } finally { await state.close(); }
    log('codex.replay.child', { pid: process.pid, landed: result.landed, newRequests: requests.length, requestId: result.result.requestId });
    process.send({ requestId: result.result.requestId });
  } finally { await session.dispose(); hist.close(); }
  process.exit(0);
}

function child(...args) {
  const proc = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  assert.ok(proc.pid && proc.pid !== 26721);
  return proc;
}
async function childMessage(proc) {
  return Promise.race([
    once(proc, 'message', { signal: AbortSignal.timeout(14000) }).then(([message]) => message),
    once(proc, 'exit').then(([code, signal]) => { throw new Error('Child exited ' + code + ' ' + signal); }),
  ]);
}

async function startTui(threadId) {
  // The npm node-pty prebuild may unpack without executable permission on macOS.
  if (process.platform === 'darwin') {
    const ptyRoot = new URL('../../packages/pty-holder/node_modules/node-pty/', import.meta.url);
    for (const dir of ['build/Release', 'build/Debug', 'prebuilds/darwin-' + process.arch]) {
      const helper = new URL(dir + '/spawn-helper', ptyRoot);
      const entry = statSync(helper, { throwIfNoEntry: false });
      if (entry?.isFile() && !(entry.mode & 0o100)) chmodSync(helper, (entry.mode & 0o777) | 0o100);
    }
  }
  const tuiHome = join(base, 'tui-home');
  const tuiLog = join(base, 'tui-trace');
  mkdirSync(tuiHome);
  mkdirSync(tuiLog);
  writeFileSync(join(tuiHome, 'config.toml'), 'daybreak = false\ninclude_collaboration_mode_instructions = false\n[features]\ncli_daybreak = false\ncollaboration_modes = false\n');
  const terminal = new xterm.Terminal({ cols: 140, rows: 30, scrollback: 300 });
  const args = codexTuiArgs(await host.ensure(), threadId);
  args.splice(-1, 0, '-c', 'log_dir=' + JSON.stringify(tuiLog), '--disable', 'hooks', '--disable', 'plugins');
  const proc = pty.spawn(codexExe, args, { name: 'xterm-256color', cols: 140, rows: 30,
    cwd: host.cwd, env: { HOME: tuiHome, CODEX_HOME: tuiHome, PATH: process.env.PATH, TERM: 'xterm-256color', RUST_LOG: 'trace' } });
  proc.onData(data => terminal.write(data));
  let exit;
  proc.onExit(value => { exit = value; });
  return {
    async screen() {
      if (exit) throw new Error('Native TUI exited ' + JSON.stringify(exit));
      const buffer = terminal.buffer.active;
      return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true)).join('\n');
    },
    async close() {
      if (!exit) proc.kill();
      await until('native TUI exited', () => exit, 3000).catch(() => {});
      terminal.dispose();
    },
  };
}

async function peekState(state, nativeId, outcome) {
  await until('state idle ' + outcome, () => {
    const row = state.get(key(nativeId));
    return row?.status === 'idle' && row.lastTurnOutcome?.kind === outcome;
  }, 6000);
  return state.get(key(nativeId));
}
let state;
let session;
let nativeTui;
try {
  await preflight(host);
  state = createCubeState(hist);
  await state.ready;
  const mainId = await thread('short and TUI');
  session = await open(mainId);
  await check('codex.remote-connect', async () => {
    nativeTui = await startTui(mainId);
    await until('TUI composer', async () => /›|\? for shortcuts/u.test(await nativeTui.screen()), 11000);
    return { threadId: mainId };
  });
  const short = await check('codex.short.1', async () => {
    const token = 'OK-1';
    const inputId = randomUUID();
    const sent = await prompt(session, '回复 ' + token, inputId, ledger);
    const done = await turnEnded(session, sent.before);
    assert.equal(done.body.native.turn.status, 'completed');
    const item = nativeRecords(session, 'item/completed', sent.before)
      .map(row => row.body.native.item).find(item => item.type === 'agentMessage' && item.phase === 'final_answer');
    assert.equal(item?.text.trim(), token);
    await replayState(hist, state, key(mainId), { status: 'idle', outcome: 'completed' });
    return { inputId, requestId: sent.response.requestId, nativeTurn: done.body.native.turn.id,
      endMs: Math.round(performance.now() - sent.started), final: item.text.trim() };
  });
  if (nativeTui) {
    await check('codex.remote-visible', async () => {
      const screen = await until('final visible in native TUI', async () => {
        const lines = (await nativeTui.screen()).split('\n');
        return lines.find(line => /^\s*•\s+OK-1\s*$/u.test(line));
      }, 10000);
      return { rendered: screen.trim() };
    });
    await nativeTui.close();
    nativeTui = undefined;
  }
  if (mode !== 'tui') {
    await session.dispose();
    session = undefined;
    await state.close();
    state = undefined;
    hist.close();
    hist = undefined;
    if (short) await check('codex.replay', async () => {
      const proc = child('redeliver', directory, base, mainId, short.inputId);
      const exited = once(proc, 'exit');
      const repeated = await childMessage(proc);
      const [code] = await exited;
      assert.equal(code, 0);
      assert.equal(repeated.requestId, short.requestId);
      const turns = await nativeTurns(host, mainId);
      const matching = turns.flatMap(turn => turn.items).filter(item => item.type === 'userMessage' &&
        item.content?.some(part => part.text === '回复 OK-1'));
      assert.equal(matching.length, 1);
      return { nativeWrites: matching.length, childPid: proc.pid, requestId: repeated.requestId };
    });

    hist = openHist(historyPath);
    state = createCubeState(hist);
    await state.ready;
    const controlId = await thread('steer and interrupt');
    session = await open(controlId);
    await check('codex.steer', async () => {
      const sent = await prompt(session, '逐行数到5000。', randomUUID(), ledger);
      const started = await until('native started', () => nativeRecords(session, 'turn/started', sent.before)[0]);
      const steerInput = randomUUID();
      const result = await session.deliver('改为只回复 29。', { inputId: steerInput });
      assert.equal(result.landed, 'steered');
      const echoed = await until('steer echo', () => nativeRecords(session, 'item/started', sent.before)
        .find(row => row.body.native.item.clientId === steerInput));
      const done = await turnEnded(session, sent.before, started.body.native.turn.id);
      assert.equal(echoed.spanId, started.spanId);
      assert.equal(done.body.native.turn.status, 'completed');
      await replayState(hist, state, key(controlId), { status: 'idle', outcome: 'completed' });
      return { landed: result.landed, nativeTurn: echoed.spanId, outcome: done.body.native.turn.status };
    });
    await check('codex.interrupt', async () => {
      const sent = await prompt(session, '逐行数到5000。', randomUUID(), ledger);
      const started = await until('native started', () => nativeRecords(session, 'turn/started', sent.before)[0]);
      assert.equal((await session.abort()).kind, 'accepted');
      const done = await turnEnded(session, sent.before, started.body.native.turn.id);
      assert.equal(done.body.native.turn.status, 'interrupted');
      const stateRow = await peekState(state, controlId, 'aborted');
      await replayState(hist, state, key(controlId), { status: 'idle', outcome: 'aborted' });
      return { nativeTurn: done.body.native.turn.id, nativeStatus: 'interrupted', state: stateRow.status, outcome: stateRow.lastTurnOutcome.kind };
    });
    await session.dispose();
    session = undefined;

    await state.close();
    state = undefined;
    hist.close();
    hist = undefined;
    const restartId = await thread('host restart');
    await check('codex.active-host-restart', async () => {
      const proc = child('start-active', directory, base, restartId, randomUUID());
      const exited = once(proc, 'exit');
      let previous;
      try { previous = await childMessage(proc); }
      finally { proc.kill('SIGKILL'); await exited; }
      hist = openHist(historyPath);
      state = createCubeState(hist);
      await state.ready;
      session = await open(restartId);
      const after = latestSeq(session);
      const active = await until('adopted state running', () => state.get(key(restartId))?.status === 'running', 5000);
      assert.ok(active);
      assert.equal((await host.health()).backendPid, previous.backendPid);
      assert.equal((await session.abort()).kind, 'accepted');
      const done = await turnEnded(session, after, previous.turnId);
      assert.equal(done.body.native.turn.status, 'interrupted');
      const stateRow = await peekState(state, restartId, 'aborted');
      await replayState(hist, state, key(restartId), { status: 'idle', outcome: 'aborted' });
      return { originalHostPid: previous.pid, replacementHostPid: process.pid, backendPid: previous.backendPid,
        nativeTurn: previous.turnId, outcome: stateRow.lastTurnOutcome.kind };
    });
    if (!hist) hist = openHist(historyPath);
    if (!state) { state = createCubeState(hist); await state.ready; }
    await check('codex.hist-replay', async () => {
      const replay = createCubeState(hist);
      try {
        await replay.ready;
        const samples = [mainId, controlId, restartId].map(nativeId => {
          const live = state.get(key(nativeId));
          const recovered = replay.get(key(nativeId));
          const records = replayRecords(hist, key(nativeId));
          assert.ok(records.length);
          assert.deepEqual(recovered, live);
          const nativeEnds = records.filter(row => row.kind === 'frame' && row.body.type === 'turn/completed');
          return { nativeId, historyRecords: records.length, cursor: recovered.cursor, state: recovered.status,
            outcome: recovered.lastTurnOutcome?.kind, nativeEnds: nativeEnds.map(row => row.body.native.turn.status) };
        });
        assert.deepEqual(samples[0].nativeEnds, ['completed']);
        return { samples };
      } finally { await replay.close(); }
    });
  }
} catch (error) { log('codex.fatal', { reason: safeError(error) }); process.exitCode = 1; }
finally {
  await nativeTui?.close();
  await session?.dispose();
  await state?.close();
  const health = await host.health().catch(() => null);
  log('codex.final-guard', { modelReroute: health?.modelReroute, rejected: health?.rejected });
  hist?.close();
  if (health && ![health.pid, health.backendPid].includes(26721)) {
    await check('codex.cleanup', () => host.recycle());
  }
}
