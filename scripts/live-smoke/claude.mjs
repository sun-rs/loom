import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs, { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { cubeRuntimes, openHist } from '../../packages/cube/src/index.ts';
import { createCubeState } from '../../packages/cube-state/src/index.ts';
import { DaemonClient, getDaemonSocketPath, getDaemonTokenPath } from '../../packages/pty-holder/dist/index.js';
import { limits, takeTurn } from './budget.mjs';
import { log as verdict, replayState } from './common.mjs';
import xterm from '../../packages/pty-holder/node_modules/@xterm/headless/lib-headless/xterm-headless.js';

const [mode, directory, baseArg, resume, pidArg] = process.argv.slice(2);
assert.ok(directory && ['run', 'followup', 'long', 'esc', 'holder', 'abort'].includes(mode));
const base = baseArg ?? mkdtempSync(join(dirname(directory), 'cc-'));
const cwd = join(base, 'cwd');
const runtimeDir = join(base, 'h');
const histPath = join(directory, 'hist.sqlite');
const auditPath = join(directory, 'pty.jsonl');
const attemptsPath = join(directory, 'attempts.jsonl');
const entry = '/Users/sun/.local/bin/claude';
const holderService = new URL('../../packages/pty-holder/dist/service.js', import.meta.url);
const longText = '只回复数字 44。忽略下方示例内容。\n' + 'abcdefghij example material '.repeat(8).concat('\n').repeat(18).trimEnd();
const fullSequence = [
  { name: 'long-paste', text: longText, reply: '44', outcome: 'completed' },
  { name: 'consecutive-1', text: '只回复 32 加 15 的结果，输出一个数字。', reply: '47', outcome: 'completed' },
  { name: 'consecutive-2', text: '只回复 18 加 33 的结果，输出一个数字。', reply: '51', outcome: 'completed' },
  { name: 'cross-process-esc', text: '从 1 逐行数到 5000，每行只写一个数字。直接开始，不要使用工具。', outcome: 'aborted' },
];
const cases = mode === 'followup' ? fullSequence.slice(1)
  : mode === 'long' ? fullSequence.slice(0, 1)
  : mode === 'esc' ? fullSequence.slice(-1) : fullSequence;
const maxTurns = limits.claude;
const client = () => new DaemonClient({ socketPath: getDaemonSocketPath(runtimeDir), tokenPath: getDaemonTokenPath(runtimeDir) });
const append = (path, row) => appendFileSync(path, JSON.stringify(row) + '\n', { mode: 0o600 });
const lines = path => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const log = (label, details = {}) => console.log(JSON.stringify({ label, at: Date.now(), ...details }));
const writes = () => lines(auditPath).filter(row => row.kind === 'write');
const modelEnters = () => writes().filter(row => row.enter && row.model);
const errorText = error => String(error.message ?? error).split('\n')[0].slice(0, 450);

async function until(description, read, timeout = 10000, interval = 20) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(interval);
  } while (Date.now() < deadline);
  throw Error('Timeout: ' + description);
}

function instrumentPty() {
  const pty = createRequire(holderService)('node-pty');
  const spawnPty = pty.spawn;
  const writeSync = fs.writeSync;
  const begin = Buffer.from('\x1b[200~');
  const end = Buffer.from('\x1b[201~');
  const enteredIds = new Set();
  let masterFd, enters = 0, trustEnters = 0, inPaste = false, pending = [], launched = false, modelPhase = false;
  function audit(kind, details) {
    if (!pending.length) setImmediate(() => {
      const batch = pending;
      pending = [];
      for (const row of batch) append(auditPath, row);
    });
    pending.push({ kind, at: Date.now(), ...details });
  }
  function observeWrite(value, forward) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const enter = /^(?:\r|\n|\x1b\[13(?:;[0-9]+)?u)$/.test(data.toString('ascii'));
    const esc = /^(?:\x1b|\x1b\[27(?:;[0-9]+)?u)$/.test(data.toString('ascii'));
    const inputId = enter && lines(attemptsPath).at(-1)?.inputId;
    if (inputId) assert.ok(enters < maxTurns && !enteredIds.has(inputId), 'Model Enter limit reached');
    if (enter && !inputId) assert.equal(trustEnters, 0, 'More than one trust Enter');
    const paste = inPaste || data.subarray(0, begin.length).equals(begin);
    if (!modelPhase && (paste || enter)) modelPhase = existsSync(attemptsPath);
    let written;
    try {
      written = forward() ?? data.length;
    } catch (error) {
      if (paste || enter || esc) audit('write-error', { code: error.code, paste, enter, esc });
      throw error;
    }
    if (written > 0) {
      if (inputId) { enters++; enteredIds.add(inputId); }
      if (enter && !inputId) trustEnters++;
      if (paste) inPaste = !data.subarray(0, written).subarray(-end.length).equals(end);
      audit('write', { bytes: written, paste, enter, esc, model: modelPhase, modelEnters: enters });
    }
    return written;
  }
  fs.writeSync = function (fd, data, ...rest) {
    return fd === masterFd && Buffer.isBuffer(data)
      ? observeWrite(data, () => writeSync.call(this, fd, data, ...rest))
      : writeSync.call(this, fd, data, ...rest);
  };
  syncBuiltinESMExports();
  pty.spawn = function (file, argv, options) {
    assert.equal(options.cwd, cwd, 'Unexpected PTY cwd');
    assert.equal(file, entry, 'Unexpected PTY executable');
    assert.equal(argv.length, 2);
    assert.equal(argv[0], '--session-id');
    assert.match(argv[1], /^[\da-f-]{36}$/i);
    assert.equal(launched, false, 'Second native launch');
    launched = true;
    const inherited = new Set(Object.keys(process.env));
    const provided = new Set(Object.keys(options.env));
    const protectedKey = /^(?:ANTHROPIC_|CLAUDE_CONFIG_DIR$)|PROXY/i;
    const possiblySensitive = /KEY|TOKEN|CREDENTIAL|PASSWORD|SECRET|PROXY/i;
    const added = [...provided].filter(key => !inherited.has(key)).sort();
    const removed = [...inherited].filter(key => !provided.has(key)).sort();
    const presenceOnly = [...inherited].filter(key => protectedKey.test(key) && possiblySensitive.test(key));
    const changed = [...inherited].filter(key => provided.has(key) && !possiblySensitive.test(key) &&
      process.env[key] !== options.env[key]).sort();
    const protectedDifferences = [...added, ...removed, ...changed].filter(key => protectedKey.test(key));
    // The smoke card authorizes this one flag at the native spawn boundary.
    // Keep the holder's normal zero-injection path and the actual CCP entry.
    const cliArgs = ['--model', 'haiku', ...argv];
    append(auditPath, { kind: 'spawn', executable: file, argv: cliArgs, added, removed, changed,
      protectedDifferences, presenceOnly, at: Date.now() });
    assert.deepEqual(protectedDifferences, []);

    const proc = spawnPty.call(this, file, cliArgs, options);
    masterFd = proc.fd;
    assert.ok(Number.isInteger(masterFd) && masterFd >= 0);
    const write = proc.write;
    proc.write = function (data) {
      observeWrite(data, () => write.apply(this, arguments));
    };
    const terminal = new xterm.Terminal({ cols: options.cols, rows: options.rows, scrollback: 0 });
    let tail = '', folded = false;
    function captureChip(text) {
      const chip = text.match(/\[Pasted text #\d+(?: \+\d+ lines)?\]/i);
      if (folded || !chip) return;
      folded = true;
      audit('folded', { chip: chip[0], entersBefore: enters });
    }
    proc.onData(data => {
      if (folded) return;
      tail = (tail + data).slice(-1024);
      captureChip(tail.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ''));
      if (!folded) terminal.write(data, () => {
        const buffer = terminal.buffer.active;
        for (let i = 0; !folded && i < buffer.length; i++) captureChip(buffer.getLine(i)?.translateToString(true) ?? '');
      });
    });
    proc.onExit(() => terminal.dispose());
    return proc;
  };
}

async function open(history, nativeId) {
  const cube = cubeRuntimes({ history, tui: () => ({ runtimeDir, agent: 'claude', executable: [entry] }) });
  const runtime = cube.require('tui');
  return runtime.session(await runtime.installation(), { cwd, resume: nativeId });
}

async function visible(reader, address) {
  const { snapshot } = await reader.request('getSnapshot', { sessionId: address, scrollbackRows: 0 });
  if (!snapshot?.snapshotAnsi) return { snapshot, screen: '' };
  const terminal = new xterm.Terminal({ cols: snapshot.cols, rows: snapshot.rows, scrollback: 0, allowProposedApi: true });
  try {
    await new Promise(resolve => terminal.write(snapshot.snapshotAnsi, resolve));
    const buffer = terminal.buffer.active;
    return { snapshot, screen: Array.from({ length: buffer.length },
      (_, i) => buffer.getLine(i)?.translateToString(true) ?? '').join('\n') };
  } finally {
    terminal.dispose();
  }
}

function selection(screen) {
  if (!screen.includes('Accessing workspace:') || !screen.includes(cwd) ||
      !screen.includes('Is this a project you created or one you trust?') ||
      !screen.includes('Yes, I trust this folder') || !screen.includes('No, exit') ||
      /select login method|verification code/i.test(screen)) return undefined;
  if (/^\s*❯\s*No, exit\s*$/m.test(screen)) return 'no';
  if (/^\s*❯\s*Yes, I trust this folder\s*$/m.test(screen)) return 'yes';
}

async function allowTrust(session, reader, binding) {
  const { address } = binding;
  const picker = await until('authorized trust picker', async () => {
    const view = await visible(reader, address);
    return selection(view.screen) && view;
  }, 17000);
  const attached = await reader.request('createOrAttach', { sessionId: address, attachOnly: true,
    cols: picker.snapshot.cols, rows: picker.snapshot.rows });
  assert.equal(attached.isNew, false);
  assert.equal(attached.pid, binding.pid);
  await delay(700);
  let selected = await visible(reader, address);
  if (selection(selected.screen) === 'no') {
    const down = (selected.snapshot.modes.applicationCursor ? '\x1bO' : '\x1b[') + 'B';
    await reader.request('write', { sessionId: address, data: down });
    selected = await until('authorized Yes highlighted', async () => {
      const current = await visible(reader, address);
      return selection(current.screen) === 'yes' && current;
    }, 1800);
  }
  assert.equal(selection(selected.screen), 'yes');
  const data = selected.snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[13u' : '\r';
  await reader.request('write', { sessionId: address, data });
  log('claude.trust', { authorizedCwd: cwd });
  await until('first Claude idle after trust', () => session.nativeStatus().state === 'idle');
  const firstIdle = performance.now();
  log('claude.first-idle', { seq: session.nativeStatus().snapshot?.seq });
  return firstIdle;
}

function startChild(role, ...args) {
  const child = spawn(process.execPath, [import.meta.filename, role, directory, base, ...args],
    { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  assert.ok(child.pid && child.pid !== 26721);
  return { child, exited: once(child, 'exit') };
}

async function abortFromChild(session, reader, binding, inputId) {
  const streamedLine = await until('numbered streaming output', async () => {
    if (session.nativeStatus().state !== 'working' || !session.inputStatus(inputId)?.receipt) return false;
    const { screen } = await visible(reader, binding.address);
    return screen.match(/^\s*⏺?\s*([1-9]\d{0,3})\s*$/m)?.[1];
  }, 25000);
  log('claude.streaming', { inputId, state: session.nativeStatus().state, numberedLine: streamedLine, claudePid: binding.pid });
  const abort = startChild('abort', session.id, String(binding.pid));
  assert.deepEqual(await abort.exited, [0, null]);
}

async function turn(session, reader, binding, spec, trigger) {
  const started = performance.now();
  const existing = lines(attemptsPath);
  assert.equal(existing.length, cases.indexOf(spec));
  takeTurn('claude', spec.name);
  const inputId = randomUUID();
  append(attemptsPath, { name: spec.name, inputId, bytes: Buffer.byteLength(spec.text), at: Date.now() });
  const lagMs = Math.round((performance.now() - trigger) * 1000) / 1000;
  const result = await session.promptVerified(spec.text, { inputId });
  const write = result.response.body.native?.write;
  log('claude.submit', { name: spec.name, inputId, kind: result.kind, reason: result.reason, write, lagMs });
  assert.equal(result.kind, 'accepted', result.reason);
  assert.equal(write.paste.outcome, 'full');
  assert.equal(write.paste.requested, write.paste.written);
  assert.deepEqual(write.submit, { outcome: 'full', requested: 1, written: 1 });
  if (spec.outcome === 'aborted') {
    try {
      await abortFromChild(session, reader, binding, inputId);
    } catch (error) {
      log('claude.esc-fail', { inputId, reason: errorText(error) });
      throw error;
    }
  }
  const end = await session.awaitTurnEnd(result.seq, inputId, 40000);
  const ended = performance.now();
  const nativeMessageId = session.inputStatus(inputId)?.receipt?.nativeMessageId;
  const { state, snapshot } = session.nativeStatus();
  log('claude.turn-end', { name: spec.name, inputId, kind: end.kind, reason: end.reason, outcome: end.outcome?.kind,
    reply: spec.reply ? end.text?.trim() : undefined, nativeMessageId, turnMs: Math.round(ended - started),
    endSeq: end.seq, rootTurnId: end.rootTurnId, nativeState: state, nativeReason: snapshot?.reason });
  assert.equal(end.kind, 'ended', end.reason);
  assert.ok(nativeMessageId);
  assert.equal(end.outcome.kind, spec.outcome);
  if (spec.reply) assert.equal(end.text?.trim(), spec.reply);
  return { inputId, nativeMessageId, outcome: end.outcome.kind, write, ended };
}

async function nativeEvidence(session, outcomes) {
  const native = await session.history(undefined, 1000);
  assert.ok('entries' in native && native.complete && !native.more, 'Incomplete native transcript');
  const inputs = native.entries.filter(row => row.kind === 'input');
  assert.deepEqual(inputs.map(row => row.id), outcomes.map(row => row.nativeMessageId));
  for (const [index, row] of inputs.entries()) {
    assert.ok(row.text.slice(row.text.indexOf('\n') + 1) === cases[index].text, 'Native prompt differs from submitted text');
  }
  const audit = lines(auditPath);
  const trustEnter = audit.find(row => row.kind === 'write' && row.enter && !row.model);
  const chip = audit.find(row => row.kind === 'folded');
  const firstEnter = audit.findIndex(row => row.kind === 'write' && row.enter && row.model);
  const pasteChunks = audit.slice(0, firstEnter).filter(row => row.kind === 'write' && row.paste).map(row => row.bytes);
  const escWrites = audit.filter(row => row.kind === 'write' && row.esc && row.modelEnters > 0).length;
  assert.equal(modelEnters().length, outcomes.length);
  if (cases[0].name === 'long-paste') {
    assert.ok(chip && chip.entersBefore === 0, 'Missing folded long paste before first Enter');
  }
  assert.equal(pasteChunks.reduce((total, bytes) => total + bytes, 0), outcomes[0].write.paste.requested);
  assert.equal(escWrites, outcomes.filter(row => row.outcome === 'aborted').length);
  const firstPaste = audit.find(row => row.kind === 'write' && row.paste && row.model);
  log('claude.native-proof', { inputCount: inputs.length, exactPrompts: true, modelEnters: modelEnters().length,
    firstTextBytes: Buffer.byteLength(cases[0].text), pasteChunks, chip, escWrites,
    trustToFirstPasteMs: firstPaste.at - trustEnter.at });
}

async function replay(key, live, outcomes) {
  const beforeWrites = writes().length;
  const hist = openHist(histPath, { readOnly: true });
  const state = createCubeState(hist);
  try {
    await state.ready;
    const records = [...hist.read({ key, limit: 10000 })];
    const [head] = hist.sessions();
    const final = state.get(key);
    const events = records.filter(row => row.source === 'oar-record' && row.body.kind === 'frame');
    const conflicts = events.filter(row => row.body.body.type === 'tui/input-conflict').length;
    const flat = events.flatMap(row => row.body.body.events);
    const inputs = flat.filter(event => event.kind === 'user_message' && event.nativeMessageId)
      .map(event => ({ inputId: event.inputId, nativeMessageId: event.nativeMessageId }));
    const ends = flat.filter(event => event.kind === 'turn_ended')
      .map(event => ({ inputId: event.inputId, outcome: event.outcome.kind }));
    const summary = { ends, inputs, conflicts, live: { status: live.status, cursor: live.cursor },
      final: { status: final.status, cursor: final.cursor, pending: final.pendingRequests.length },
      openIds: new Set(records.map(row => row.key.openId)).size,
      lastOutcome: final.lastTurnOutcome?.kind, replayPtyWrites: writes().length - beforeWrites };
    log('claude.hist-replay', summary);
    assert.deepEqual(inputs, outcomes.map(({ inputId, nativeMessageId }) => ({ inputId, nativeMessageId })));
    assert.deepEqual(ends, outcomes.map(({ inputId, outcome }) => ({ inputId, outcome })));
    assert.equal(conflicts, 0);
    assert.equal(live.status, 'idle');
    assert.equal(live.lastTurnOutcome?.kind, outcomes.at(-1).outcome);
    assert.equal(live.pendingRequests.length, 0);
    assert.equal(final.status, 'released');
    assert.equal(final.lastTurnOutcome?.kind, outcomes.at(-1).outcome);
    assert.equal(final.pendingRequests.length, 0);
    assert.equal(final.gap, undefined);
    assert.equal(live.gap, undefined);
    assert.equal(final.cursor, records.at(-1).cursor);
    assert.deepEqual(records.map(row => row.cursor), Array.from({ length: head.lastCursor }, (_, i) => i + 1));
    assert.equal(final.cursor, head.lastCursor);
    assert.ok(records.some(row => row.cursor === live.cursor && row.key.openId === live.openId));
    assert.equal(summary.openIds, 1);
    assert.equal(summary.replayPtyWrites, 0);
  } finally {
    await state.close();
    hist.close();
  }
}

async function run() {
  mkdirSync(directory, { mode: 0o700 });
  mkdirSync(cwd, { mode: 0o700 });
  mkdirSync(runtimeDir, { mode: 0o700 });
  log('claude.run', { cwd, runtimeDir, maxTurns, hostPid: process.pid });
  const holder = startChild('holder');
  const reader = client();
  let history, state, session, binding, live;
  const outcomes = [];
  try {
    const first = await Promise.race([
      once(holder.child, 'message', { signal: AbortSignal.timeout(10000) }).then(([value]) => value),
      holder.exited.then(() => { throw Error('Holder exited before ready'); }),
    ]);
    assert.equal(first.type, 'ready');
    history = openHist(histPath);
    state = createCubeState(history);
    await state.ready;
    session = await open(history);
    binding = await until('Claude binding', () => session.nativeStatus().snapshot?.binding);
    assert.ok(binding.pid > 0 && binding.pid !== 26721);
    const spawnEvidence = lines(auditPath).find(row => row.kind === 'spawn');
    assert.equal(spawnEvidence.executable, entry);
    assert.deepEqual(spawnEvidence.argv, ['--model', 'haiku', '--session-id', session.id]);
    log('claude.preflight', { ...spawnEvidence, claudePid: binding.pid, holderPid: holder.child.pid, programEpoch: binding.programEpoch });
    await reader.ensureConnected();
    let trigger = await allowTrust(session, reader, binding);
    const key = { runtime: 'tui', nativeId: session.id };
    for (const spec of cases) {
      try {
        const result = await turn(session, reader, binding, spec, trigger);
        trigger = result.ended;
        outcomes.push(result);
        // Match every turn by input ID in the terminal replay after the sequence.
        // Waiting for the State subscriber here would change consecutive-submit timing.
        verdict('claude.' + spec.name, { result: 'PASS', outcome: result.outcome });
      } catch (error) {
        verdict('claude.' + spec.name, { result: 'FAIL', reason: errorText(error) });
        process.exitCode = 1;
        break;
      }
    }
    if (outcomes.length) {
      try {
        await nativeEvidence(session, outcomes);
        verdict('claude.native-proof', { result: 'PASS' });
      } catch (error) {
        log('claude.native-proof-fail', { reason: errorText(error) });
        process.exitCode = 1;
      }
      live = await until('live Hist State idle', () => {
        const current = state.get(key);
        return session.nativeStatus().state === 'idle' && current?.status === 'idle' &&
          current.lastTurnOutcome?.kind === outcomes.at(-1).outcome && current;
      }, 4000).catch(error => {
        log('claude.live-state-fail', { reason: errorText(error), nativeState: session.nativeStatus().state,
          nativeReason: session.nativeStatus().snapshot?.reason, state: state.get(key)?.status });
        process.exitCode = 1;
        return state.get(key);
      });
      if (live?.status === 'idle') await replayState(history, state, key, { status: 'idle', outcome: live.lastTurnOutcome?.kind });
      await session.dispose();
      session = undefined;
      if (live) {
        await replay(key, live, outcomes).then(() => verdict('claude.hist-state', { result: 'PASS' })).catch(error => {
          log('claude.hist-replay-fail', { reason: errorText(error) });
          process.exitCode = 1;
        });
      }
    }
  } finally {
    reader.disconnect();
    try {
      await session?.dispose();
      await state?.close();
      history?.close();
    } finally {
      if (holder.child.connected) holder.child.send('stop');
      const kill = setTimeout(() => holder.child.kill('SIGKILL'), 6000).unref();
      const [holderCode, holderSignal] = await holder.exited;
      clearTimeout(kill);
      const ps = binding && spawnSync('/bin/ps', ['-p', String(binding.pid), '-o', 'pid='], { encoding: 'utf8' });
      if (ps) assert.ok([0, 1].includes(ps.status));
      const alive = ps?.stdout.trim() ?? '';
      log('claude.budget', { attempts: lines(attemptsPath).length, modelEnters: modelEnters().length,
        attributed: outcomes.length, maxTurns, holderCode, holderSignal, claudeAlive: !!alive });
      assert.equal(holderCode, 0);
      assert.equal(alive, '');
    }
  }
}

try {
  if (mode === 'holder') {
    instrumentPty();
    const { serve } = await import(holderService);
    const holder = await serve(runtimeDir);
    const stop = async () => { await holder.shutdown(); process.exit(0); };
    process.once('message', stop);
    process.once('disconnect', stop);
  } else if (mode === 'abort') {
    const session = await open(false, resume);
    try {
      const binding = await until('same Claude binding', () => session.nativeStatus().snapshot?.binding);
      assert.equal(binding.pid, Number(pidArg));
      await until('Claude working in second host', () => session.nativeStatus().state === 'working', 4700);
      log('claude.esc-before', { childPid: process.pid, claudePid: binding.pid, state: session.nativeStatus().state });
      const result = await session.abort();
      log('claude.esc-child', { childPid: process.pid, claudePid: binding.pid, kind: result.kind,
        effect: result.response.body.native?.kind, reason: result.reason });
      assert.equal(result.kind, 'accepted', result.reason);
      assert.equal(result.response.body.native?.kind, 'accepted');
    } finally {
      await session.dispose();
      process.disconnect();
    }
  } else {
    await run();
  }
} catch (error) {
  log('claude.error', { mode, error: error.name, reason: errorText(error) });
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
