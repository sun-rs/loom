import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { cubeRuntimes, openHist } from '../../packages/cube/src/index.ts';
import { createCubeState } from '../../packages/cube-state/src/index.ts';
import { DaemonClient, getDaemonSocketPath, getDaemonTokenPath } from '../../packages/pty-holder/dist/index.js';
import { serve } from '../../packages/pty-holder/dist/service.js';
import { classifyAgyScreen } from '../../packages/tui-runtime-agy/src/agy/screen.ts';
import { long, recovered, occurrences, readReceipts, spoolEvidence } from './agy-evidence.mjs';
import { takeTurn } from './budget.mjs';
import { check, replayState as verifyState } from './common.mjs';
import { foldEntry } from '../../packages/cube-state/src/project.ts';
import xterm from '../../packages/pty-holder/node_modules/@xterm/headless/lib-headless/xterm-headless.js';

const script = fileURLToPath(import.meta.url);
const [mode, runArg, baseArg, resume, pidArg, addressArg, extra] = process.argv.slice(2);
const run = runArg;
const scratch = realpathSync(run);
const base = baseArg ?? mkdtempSync(join(scratch, 'agy-'));
const cwd = join(base, 'cwd');
const runtimeDir = join(base, 'h');
const isolatedHome = join(base, 'home');
const geminiHome = join(isolatedHome, '.gemini');
const data = join(geminiHome, 'antigravity-cli');
const launcher = join(base, 'launch');
const statPath = join(run, 'hist.sqlite');
const settings = '/Users/sun/.gemini/antigravity-cli/magpie-settings.json';
const routing = ['--settings', settings, '--model', 'magpie/deepseek/deepseek-flash'];
const client = () => new DaemonClient({ socketPath: getDaemonSocketPath(runtimeDir), tokenPath: getDaemonTokenPath(runtimeDir) });
const log = (label, data = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), label, pid: process.pid, ...data }));
const safe = text => text.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
  .replace(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
  .replace(/https?:\/\/[^\s"']+/g, '[url]');
const errorText = error => safe(String(error?.message ?? error)).slice(0, 600);


async function until(label, read, timeout = 7000, interval = 65) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(interval);
  } while (Date.now() < end);
  throw new Error('Timeout: ' + label);
}

function open(id, record = true, onAgyReady) {
  const history = record ? openHist(statPath) : false;
  const cube = cubeRuntimes({ history, tui: () => ({
    runtimeDir, agent: 'agy', onAgyReady, executable: [launcher, ...routing], agyDataDir: data,
  }) });
  const runtime = cube.require('tui');
  return { history, key: { runtime: runtime.id, nativeId: id }, async session() {
    try {
      return await runtime.session(await runtime.installation(), { cwd, resume: id });
    } catch (error) {
      history?.close?.();
      throw error;
    }
  } };
}

async function view(reader, address) {
  const { agent, snapshot } = await reader.request('getSnapshot', { sessionId: address, scrollbackRows: 0 });
  if (!snapshot?.snapshotAnsi) return { agent, snapshot, screen: '', kind: 'empty' };
  const term = new xterm.Terminal({ cols: snapshot.cols, rows: snapshot.rows, scrollback: 0, allowProposedApi: true });
  try {
    await new Promise(resolve => term.write(snapshot.snapshotAnsi, resolve));
    const b = term.buffer.active;
    const lines = Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? '');
    return { agent, snapshot, screen: lines.join('\n'), kind: classifyAgyScreen(lines).kind };
  } finally { term.dispose(); }
}

function traceScreen(label, current) {
  const lines = current.screen.split('\n').map(line => line.trim()).filter(line =>
    /workspace|trust|folder|project|No, exit|Navigate|shortcuts|esc to cancel|esc to dismiss|Sign.in|\[Pasted|CUBEAGY_|\[\d\d:\d\d:\d\d\].*(?:running|completed)|^Error|^⚠|magpie\/deepseek|Running command|timer\.done/i.test(line) || line === cwd);
  log(label, { kind: current.kind, tail: lines.slice(-16).map(line => safe(line).slice(0, 260)),
    state: current.agent?.snapshots.at(-1)?.state, reason: current.agent?.snapshots.at(-1)?.reason });
}

function trustSelected(screen) {
  if (!screen.includes('Accessing workspace:') || !screen.split('\n').some(line => line.trim() === cwd) ||
      !screen.includes('Do you trust the contents of this project?') || !screen.includes('No, exit') ||
      !screen.includes('Yes, I trust this folder')) return '';
  if (/^\s*[>❯›]\s+Yes, I trust this folder\s*$/m.test(screen)) return 'yes';
  if (/^\s*[>❯›]\s+No, exit\s*$/m.test(screen)) return 'no';
  return '';
}

async function startup(reader) {
  let readyAddress;
  let readyAt;
  const work = open(undefined, true, address => {
    readyAddress = address;
    readyAt = Date.now();
    log('startup.cube-composer', { address });
  });
  const opening = work.session().then(session => ({ session }), error => ({ error }));
  const pane = await until('test PTY', async () => {
    const { sessions } = await reader.request('listSessions', undefined);
    return sessions.find(item => item.cwd === cwd && item.isAlive);
  });
  const attached = await reader.request('createOrAttach', {
    sessionId: pane.sessionId, attachOnly: true, cols: 240, rows: 30,
  });
  assert.equal(attached.isNew, false);
  assert.equal(attached.pid, pane.pid);
  assert.notEqual(attached.pid, 26721);
  let actedTrust = false;
  let choseTheme = false;
  let telemetryOptedOut = false;
  let onboardingDone = false;
  let navigatedDone = 0;
  let dismissed = false;
  let previous;
  let bootSent = false;
  const first = Date.now();
  while (Date.now() < first + 18000) {
    const current = await view(reader, pane.sessionId);
    const trust = trustSelected(current.screen);
    const status = current.agent?.snapshots.at(-1)?.state;
    const onboarding = current.screen.includes('Terms of Service & Data Use');
    const choice = current.screen.split('\n').map(line => line.trim()).find(line => />\s+(?:\[[x ]\] Yes, I agree|Previous|Done)/.test(line));
    const fingerprint = [current.kind, trust, status, choice].join('/');
    if (previous !== fingerprint) {
      previous = fingerprint;
      traceScreen('startup.screen', current);
      if (onboarding) log('startup.onboarding', { choice, lines: current.screen.split('\n').map(line => line.trim())
        .filter(line => /agree to help improve|\[Previous\]|\[Done\]|Navigate/.test(line)) });
    }
    if (!choseTheme && current.screen.includes('Welcome to Antigravity CLI!') &&
        current.screen.includes('Choose your color scheme:') && /^\s*> terminal\s/m.test(current.screen) &&
        current.screen.includes('[Next]')) {
      const data = current.snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[13u' : '\r';
      await reader.request('write', { sessionId: pane.sessionId, data });
      choseTheme = true;
      log('startup.theme', { theme: 'terminal', activeCwd: cwd });
    }
    if (onboarding) {
      const data = current.snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[13u' : '\r';
      if (!telemetryOptedOut && /^> \[x\] Yes, I agree to help improve/m.test(current.screen.replace(/^ +/gm, ''))) {
        await reader.request('write', { sessionId: pane.sessionId, data });
        telemetryOptedOut = true;
      } else if (telemetryOptedOut && !onboardingDone) {
        if (/>\s+Done(?:\s|$)/.test(choice ?? '')) {
          await reader.request('write', { sessionId: pane.sessionId, data });
          onboardingDone = true;
        } else if (navigatedDone < 2) {
          const key = navigatedDone++ === 0 ? 'B' : 'C';
          const data = (current.snapshot.modes.applicationCursor ? '\x1bO' : '\x1b[') + key;
          await reader.request('write', { sessionId: pane.sessionId, data });
          await delay(200);
        }
      }
    }
    if (trust === 'yes' && !actedTrust) {
      const data = current.snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[13u' : '\r';
      await reader.request('write', { sessionId: pane.sessionId, data });
      actedTrust = true;
      log('startup.trust', { cwd });
    }
    if (current.kind === 'announcement' && !dismissed && /esc to dismiss/i.test(current.screen)) {
      const data = current.snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[27u' : '\x1b';
      await reader.request('write', { sessionId: pane.sessionId, data });
      dismissed = true;
      log('startup.announcement');
    }
    if (resume === 'exercise' && readyAddress === pane.sessionId && current.kind === 'composer' &&
        !current.agent && !bootSent && Date.now() >= readyAt + 1200 && current.screen.includes(routing[3])) {
      assert.deepEqual(spoolEvidence(runtimeDir, pane.sessionId), []);
      assert.deepEqual(existsSync(join(data, 'brain')) ? readdirSync(join(data, 'brain')) : [], []);
      log('startup.before-first-input', { nativeHooks: 0, holderBound: false, quietMs: Date.now() - readyAt });
      const text = 'Reply with exactly CUBEAGY_BOOT. Do not use tools.';
      recordAttempt({ label: 'native-bootstrap', bytes: Buffer.byteLength(text) });
      await reader.request('write', { sessionId: pane.sessionId, data: text });
      await reader.request('write', { sessionId: pane.sessionId, data: current.snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[13u' : '\r' });
      log('startup.native-bootstrap');
      bootSent = true;
    }
    if (status === 'idle' && current.kind === 'composer') {
      const result = await opening;
      log('startup.bound', { nativeId: current.agent.binding.nativeId, path: current.agent.path,
        firstHook: spoolEvidence(runtimeDir, pane.sessionId)[0], openedInOriginalCall: !!result.session });
      if (result.error) {
        const attached = open(current.agent.binding.nativeId);
        return { session: await attached.session(), history: attached.history, address: pane.sessionId };
      }
      return { session: result.session, history: work.history, address: pane.sessionId };
    }
    if (['auth', 'failure'].includes(current.kind)) break;
    await delay(55);
  }
  const result = await opening;
  await result.session?.dispose();
  work.history?.close?.();
  const artifacts = ['spool', 'gemini', 'gemini/antigravity-cli', 'gemini/config/hooks.json'];
  log('startup.evidence', { paths: Object.fromEntries(artifacts.map(path => [path, existsSync(join(runtimeDir, pane.sessionId, path))])),
    launch: existsSync(join(base, 'launch.ok')), holderBound: !!result.session,
    nativeHooks: spoolEvidence(runtimeDir, pane.sessionId) });
  throw result.error ?? new Error('Startup did not reach a verified composer');
}

function setup() {
  for (const path of [cwd, runtimeDir, data, isolatedHome]) mkdirSync(path, { recursive: true, mode: 0o700 });
  writeFileSync(launcher, `#!/bin/sh
set -eu
test "$#" = 8
test "$1" = --settings
test "$2" = '${settings}'
test "$3" = --model
test "$4" = magpie/deepseek/deepseek-flash
test "$5" = --gemini-dir
test "$7" = --app-data-dir
test "$8" = '${data}'
case "$6" in '${runtimeDir}'/*/gemini) ;; *) exit 64 ;; esac
/bin/mkdir -p '${geminiHome}/config'
/bin/ln -s "$6/config/hooks.json" '${geminiHome}/config/hooks.json'
: > '${base}/launch.ok'
export HOME='${isolatedHome}'
export GEMINI_HOME='${geminiHome}'
export GEMINI_API_KEY=magpie-agy
export GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3425
unset GOOGLE_API_KEY GOOGLE_APPLICATION_CREDENTIALS GEMINI_API_KEY_FILE
exec /Users/sun/.local/bin/agy "$1" "$2" "$3" "$4"
`, { mode: 0o700 });
}

function child(...args) {
  const proc = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  assert.ok(proc.pid && proc.pid !== 26721);
  const messages = [];
  proc.on('message', message => messages.push(message));
  const exit = new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return { proc, exit, messages };
}

const timerCommand = 'sleep 35 && /usr/bin/touch timer.done';
const waitingReason = '本轮已结束·等待后台';

function recordAttempt(row) {
  takeTurn('agy', row.label);
  const entry = JSON.stringify({ ...row, run, pid: process.pid, at: new Date().toISOString() }) + '\n';
  appendFileSync(join(run, 'attempts.jsonl'), entry, { mode: 0o600 });
}

function linesOf(current) {
  return current.screen.split('\n').map(line => line.trim());
}

function streamingNumbers(current, start) {
  const lines = linesOf(current);
  const numbers = lines.flatMap(line => {
    const match = /^(?:[●✦⏺*]\s*)?(\d+)$/.exec(line);
    return match ? [Number(match[1])] : [];
  });
  const first = numbers.findIndex(n => n >= start && n < start + 100);
  if (first < 0 || numbers[first + 1] !== numbers[first] + 1) return [];
  return numbers.slice(first);
}

function nativeRows(path) {
  const input = readFileSync(path, 'utf8');
  return input.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function summarizeNative(path) {
  return nativeRows(path).map(row => ({
    step: Number(row.step_index), type: row.type, source: row.source, status: row.status,
    ...(row.error === 'context canceled by user' ? { canceled: row.error } : {}),
    ...(typeof row.content === 'string' && row.content.includes('timer.done') ? { timerMention: true } : {}),
  }));
}

const keyFor = session => ({ runtime: 'tui', nativeId: session.id });

async function runTurn(ctx, scenario, worker) {
  const { session, state, reader, address } = ctx;
  const { label, text, marker, firstNumber } = scenario;
  await until(label + ' holder idle', () => session.nativeStatus().state === 'idle', 9000);
  const inputId = randomUUID();
  const begin = performance.now();
  const ms = () => Math.round(performance.now() - begin);
  const timeline = [];
  const seen = {};
  let approved = false;
  let finished = false;
  let monitorError;
  let sent;
  const monitor = (async () => {
    while (!finished) {
      const current = await view(reader, address);
      const latest = current.agent?.snapshots.at(-1);
      const projected = state.get(keyFor(session));
      const lines = linesOf(current);
      const timerDone = existsSync(join(cwd, 'timer.done'));
      const shape = { viewport: current.kind, holder: latest?.state, reason: latest?.reason,
        state: projected?.status, outcome: projected?.lastTurnOutcome?.kind, timerDone };
      const prior = timeline.at(-1);
      if (!prior || JSON.stringify(prior.shape) !== JSON.stringify(shape)) {
        timeline.push({ ms: ms(), cursor: projected?.cursor, seq: latest?.seq, shape });
      }
      if (marker && seen.replyMs === undefined && lines.some(line => line.replace(/^[●✦⏺*]\s*/, '') === marker)) {
        seen.replyMs = ms();
        traceScreen(label + '.reply-screen', current);
      }
      if (seen.replyMs !== undefined && seen.replyIdleMs === undefined && shape.state === 'idle' &&
          shape.holder === 'idle' && shape.viewport === 'composer') seen.replyIdleMs = ms();
      if (label === 'long' && !seen.folded) {
        seen.folded = lines.some(line => /\[Pasted (?:text|Content)|Pasted \d+ lines/i.test(line));
      }
      if (worker && seen.streamMs === undefined && current.kind === 'busy' && latest?.state === 'working') {
        const numbers = streamingNumbers(current, firstNumber);
        if (numbers.length) {
          seen.streamMs = ms();
          log(label + '.streaming', { inputId, ms: seen.streamMs, numbers: numbers.slice(0, 8), holder: latest.state,
            viewport: current.kind });
          worker.proc.send('esc');
        }
      }
      if (label === 'background') {
        if (current.kind === 'permission' && !approved) {
          const choice = lines.map(line => /^(?:[>❯]\s+)?([1-9])\.\s+(?:(?:allow|run|yes)(?: this time| once| this command)|yes, run command)$/i.exec(line)).find(Boolean);
          if (choice && lines.includes(timerCommand) && lines.includes('Run this command?')) {
            assert.ok(cwd === join(base, 'cwd') && base.startsWith(join(scratch, 'agy-')));
            approved = true;
            await reader.request('write', { sessionId: address, data: choice[1] });
            log('background.allow-once', { cwd, command: timerCommand, option: choice[0], ms: ms() });
          } else {
            traceScreen('background.unapproved-permission', current);
            throw new Error('Unrecognized permission prompt');
          }
        }
        if (seen.trayMs === undefined && lines.some(line => /^[●○]\s+\[\d\d:\d\d:\d\d\].*sleep 35.*running/i.test(line))) {
          seen.trayMs = ms();
          traceScreen('background.tray-screen', current);
        }
        if (!timerDone && shape.reason === waitingReason && shape.state === 'waiting-background' && seen.waitingMs === undefined) {
          seen.waitingMs = ms();
          log('background.waiting', { ms: seen.waitingMs, cursor: projected.cursor, outcome: shape.outcome });
        }
        if (timerDone && seen.timerMs === undefined) {
          seen.timerMs = ms();
          log('background.timer.done', { ms: seen.timerMs });
        }
        if (timerDone && seen.waitingMs !== undefined && latest?.state === 'working' && current.kind === 'busy' && seen.resumeMs === undefined) {
          seen.resumeMs = ms();
          log('background.continuation', { ms: seen.resumeMs, cursor: projected?.cursor });
        }
        if (seen.resumeMs !== undefined && shape.holder === 'idle' && shape.viewport === 'composer' && seen.nativeIdleMs === undefined) {
          seen.nativeIdleMs = ms();
          log('background.native-idle', { ms: seen.nativeIdleMs, state: shape.state });
        }
      }
      await delay(worker ? 32 : 60);
    }
  })().catch(error => { monitorError = errorText(error); });
  try {
    recordAttempt({ label, inputId, bytes: Buffer.byteLength(text) });
    sent = await session.promptVerified(text, { inputId });
    const write = sent.response.body.native?.write;
    log(label + '.write', { ms: ms(), inputId, seq: sent.seq, kind: sent.kind, reason: sent.reason, write });
    if (sent.kind !== 'accepted') return { label, inputId, sent, pass: false };
    const end = await session.awaitTurnEnd(sent.seq, inputId, 20000);
    const endMs = ms();
    if (label === 'background') {
      log('background.foreground-end', { ms: endMs, outcome: end.outcome?.kind, text: end.text?.trim().slice(0, 120) });
      await until('timer, auto-continuation and Cube idle', () => seen.nativeIdleMs !== undefined &&
        state.get(keyFor(session))?.status === 'idle', 50000, 75).catch(error => log('background.wait-limit', { error: errorText(error) }));
      await delay(600);
    } else {
      await until(label + ' composer idle', () => session.nativeStatus().state === 'idle' &&
        (worker || seen.replyIdleMs !== undefined), 5500).catch(error => log(label + '.wait-limit', { error: errorText(error) }));
      await delay(200);
    }
    if (worker && worker.proc.connected && seen.streamMs === undefined) worker.proc.send('stop');
    const childExit = worker && await worker.exit;
    const status = session.inputStatus(inputId);
    const latestEnd = session.turnEndAfter(sent.seq, inputId);
    const rootStep = Number(status?.receipt?.nativeMessageId?.replace(/^step:/, ''));
    const raw = summarizeNative(await session.nativeSessionFile());
    const currentRows = raw.slice(raw.findIndex(row => row.step === rootStep));
    const nativeCancel = currentRows.find(row => row.canceled && row.step > rootStep);
    const holderCancel = (await view(reader, address)).agent?.snapshots.find(snap =>
      snap.agy?.terminal?.inputStep === rootStep && snap.agy.terminal.kind === 'aborted')?.agy.terminal;
    const nativeInputs = await occurrences(session, text);
    const projected = state.get(keyFor(session));
    const historyVerified = !projected?.gap && !!status?.receipt && nativeInputs === 1;
    const expectedOutcome = worker ? 'aborted' : 'completed';
    const completed = end.kind === 'ended' && end.outcome.kind === expectedOutcome &&
      latestEnd.kind === 'ended' && latestEnd.outcome.kind === expectedOutcome &&
      (!marker || end.text?.trim() === marker);
    const writesFull = write?.paste.outcome === 'full' && write?.submit.outcome === 'full';
    const projectionVerified = worker ? projected?.status === 'idle' && projected?.lastTurnOutcome?.kind === 'aborted'
      : label !== 'background' ? seen.replyIdleMs !== undefined && seen.replyIdleMs - seen.replyMs <= 2000 &&
        (label !== 'long' || seen.folded)
      : approved && seen.trayMs !== undefined && seen.waitingMs !== undefined &&
        seen.timerMs !== undefined && seen.resumeMs !== undefined && seen.nativeIdleMs !== undefined &&
        projected?.status === 'idle' && projected?.lastTurnOutcome?.kind === 'completed';
    const interruptVerified = !worker || (childExit.code === 0 && seen.streamMs !== undefined && (nativeCancel || holderCancel));
    const pass = !!(completed && writesFull && historyVerified && projectionVerified && interruptVerified && !monitorError);
    log(label + '.result', { pass, inputId, rootStep, writesFull, endMs, outcome: end.outcome?.kind, endReason: end.reason,
      currentEnd: latestEnd.kind, currentOutcome: latestEnd.outcome?.kind, currentReason: latestEnd.reason, nativeInputs,
      nativeCancel, holderCancel, childExit, approved, ...seen, projection: projected, monitorError });
    return { label, inputId, sent, pass, expectedOutcome, outcome: end.outcome?.kind, endKind: end.kind, childExit,
      completedForeground: end.outcome?.kind === 'completed' && end.text?.trim() === marker };
  } finally {
    finished = true;
    await monitor;
    log(label + '.timeline', { inputId, timeline, ...seen, monitorError });
  }
}

async function replayState(ctx, captured, turns, afterRelease) {
  const { session, history, state } = ctx;
  const key = keyFor(session);
  const rows = [...history.read({ key })];
  await until('live projection reached latest Hist cursor', () => state.get(key)?.cursor === rows.at(-1)?.cursor);
  const live = state.get(key);
  const readOnly = openHist(statPath, { readOnly: true });
  const replay = createCubeState(readOnly);
  try {
    await replay.ready;
    const replayed = replay.get(key);
    let fold;
    const mismatches = [];
    const ends = [];
    const startIds = new Set();
    const conflicts = [];
    for (const row of rows) {
      fold = foldEntry(fold, row);
      if (captured.has(row.cursor)) {
        try { assert.deepEqual(fold.state, captured.get(row.cursor)); }
        catch { mismatches.push(row.cursor); }
      }
      if (row.source !== 'oar-record' || row.body.kind !== 'frame') continue;
      const body = row.body.body;
      if (body.type === 'tui/input-conflict') {
        conflicts.push({ cursor: row.cursor, reason: body.native?.evidence?.reason, inputId: body.native?.evidence?.inputId });
      }
      for (const event of body.events) {
        if (event.kind === 'user_message' && event.evidence === 'conversation') startIds.add(event.inputId);
        if (event.kind === 'turn_ended') ends.push({ cursor: row.cursor, inputId: event.inputId, outcome: event.outcome?.kind });
      }
    }
    const background = turns.find(turn => turn.label === 'background');
    const foregroundEnd = ends.find(end => end.inputId === background?.inputId && end.outcome === 'completed');
    const rewritten = foregroundEnd && [...captured.values()].filter(s => s.cursor >= foregroundEnd.cursor && s.lastTurnOutcome?.kind !== 'completed')
      .map(s => ({ cursor: s.cursor, outcome: s.lastTurnOutcome?.kind }));
    let equal = true;
    try { assert.deepEqual(replayed, live); } catch { equal = false; }
    const endIds = new Set(ends.map(end => end.inputId));
    const endMatches = turns.every(turn => turn.endKind === 'ended' &&
      ends.some(end => end.inputId === turn.inputId && end.outcome === turn.outcome));
    const cursorsContinuous = rows.every((row, index) => row.cursor === index + 1);
    const verified = equal && mismatches.length === 0 && !live?.gap && cursorsContinuous &&
      endMatches && endIds.size === ends.length && ends.length === turns.length &&
      ends.every(end => !!end.inputId && startIds.has(end.inputId)) && !conflicts.length;
    const backgroundPreserved = !background || (background.completedForeground && foregroundEnd && !rewritten.length);
    const pass = !!(verified && backgroundPreserved &&
      replayed?.lastTurnOutcome?.kind === turns.at(-1)?.outcome && (!afterRelease || replayed.status === 'released'));
    log('hist.replay', { pass, afterRelease, rows: rows.length, observedCursors: captured.size, equal, mismatches,
      cursorsContinuous, openIds: [...new Set(rows.map(row => row.key.openId))], conflicts, ends,
      startIds: [...startIds], foregroundEnd, rewritten, live, replayed });
    writeFileSync(join(run, afterRelease ? 'state-after-release.json' : 'state-before-release.json'),
      JSON.stringify({ captured: [...captured.values()], live, replayed }, null, 2) + '\n', { mode: 0o600 });
    return pass;
  } finally {
    await replay.close();
    readOnly.close();
  }
}

async function abortWorker(reader) {
  const work = open(resume, false);
  const session = await work.session();
  try {
    const binding = await until('second process bound to current PTY', () => session.nativeStatus().snapshot?.binding);
    assert.equal(binding.pid, Number(pidArg));
    assert.notEqual(binding.pid, 26721);
    assert.equal(binding.address, addressArg);
    const request = new Promise(resolve => process.once('message', resolve));
    process.send({ type: 'esc-ready' });
    if (await request !== 'esc') { process.exitCode = 2; return; }
    const screen = await view(reader, addressArg);
    const numbers = streamingNumbers(screen, Number(extra));
    assert.equal(screen.kind, 'busy');
    assert.ok(numbers.length, 'no numerical output in the busy viewport at Esc');
    const stop = await session.abort();
    log('esc.other-process', { agyPid: binding.pid, address: binding.address, nativeId: session.id,
      viewport: screen.kind, numbers: numbers.slice(0, 8), kind: stop.kind, effect: stop.response.body.native?.kind, reason: stop.reason });
    assert.equal(stop.kind, 'accepted');
    assert.equal(stop.response.body.native?.kind, 'accepted');
  } finally {
    await session.dispose();
  }
}

async function primary(reader) {
  const { session, address, history } = await startup(reader);
  const state = createCubeState(history);
  const captured = new Map();
  const turns = [];
  const ctx = { session, state, history, reader, address };
  await state.ready;
  const unset = state.subscribe(({ current }) => captured.set(current.cursor, current));
  const first = state.get(keyFor(session));
  if (first) captured.set(first.cursor, first);
  try {
    const binding = session.nativeStatus().snapshot.binding;
    assert.equal(binding.address, address);
    assert.ok(binding.pid > 0 && binding.pid !== 26721);
    const processLine = execFileSync('/bin/ps', ['-ww', '-p', String(binding.pid), '-o', 'ppid=,command='], { encoding: 'utf8' }).trim();
    assert.deepEqual([...processLine.matchAll(/(?:^|\s)(--[A-Za-z][\w-]*)/g)].map(m => m[1]), ['--settings', '--model']);
    assert.ok(processLine.includes(routing[3]));
    log('launch.verified', { agyPid: binding.pid, holderPid: Number(processLine.match(/^\d+/)[0]), address, nativeId: session.id });
    async function measured(scenario, worker) {
      let result;
      await check('agy.' + scenario.label, async () => {
        result = await runTurn(ctx, scenario, worker);
        if (result.endKind === 'ended') turns.push(result);
        assert.ok(result.pass, 'See ' + scenario.label + '.result in agy log');
        return { outcome: result.outcome, inputId: result.inputId };
      });
      return result;
    }
    const short = await measured(shortScenario);
    await measured(long);
    const worker = child('esc', run, base, session.id, String(binding.pid), address, '1');
    try {
      await until('second process armed', () => worker.messages.find(message => message.type === 'esc-ready'));
      await measured({ label: 'cross-process-esc', firstNumber: 1,
        text: '从 1 到 400 逐行输出所有整数，每行只写一个数字。立即开始，不写说明，不用 Markdown，不使用任何工具。' }, worker);
    } finally {
      if (worker.proc.connected) worker.proc.send('stop');
      await worker.exit;
    }
    await measured(backgroundScenario);
    await session.refresh();
    await check('agy.hist-state', async () => {
      const live = await replayState(ctx, captured, turns, false);
      await session.dispose();
      const released = await replayState(ctx, captured, turns, true);
      assert.ok(live && released, 'Hist or State did not converge');
      return { live, released };
    });
    await new Promise(resolve => process.send({ nativeId: session.id, address, agyPid: binding.pid,
      shortId: short?.pass ? short.inputId : undefined }, undefined, undefined, resolve));
  } finally {
    unset();
    await session.dispose();
    await state.close();
    history.close();
  }
}

const shortScenario = { label: 'short', marker: 'CUBEAGY_SHORT3',
  text: '只回复这一行纯文本，不加标点，不要用工具：CUBEAGY_SHORT3' };
const backgroundScenario = { label: 'background', marker: 'CUBEAGY_BG_READY',
  text: '用 run_command 在当前工作目录启动一个非 daemon 的 35 秒后台任务。命令是 ' + timerCommand +
    '，请使用最短可用的 WaitMsBeforeAsync。启动后不要等结束，不要查看输出，不再调用工具，立刻只回复 CUBEAGY_BG_READY。' };

async function resumeWorker(reader) {
  const work = open(resume);
  const session = await work.session();
  const state = createCubeState(work.history);
  const ctx = { session, history: work.history, state, reader, address: addressArg };
  try {
    await state.ready;
    const binding = await until('same PTY rebound', () => session.nativeStatus().snapshot?.binding);
    assert.equal(binding.pid, Number(pidArg));
    assert.equal(binding.address, addressArg);
    assert.equal(session.id, resume);
    await check('agy.replay', async () => {
      assert.ok(extra, 'No successful original input to replay');
      const before = readReceipts(runtimeDir, addressArg);
      const transcript = summarizeNative(await session.nativeSessionFile());
      takeTurn('agy', 'replay-attempt');
      const result = await session.promptVerified(shortScenario.text, { inputId: extra });
      await delay(500);
      assert.deepEqual(readReceipts(runtimeDir, addressArg), before, 'Replay wrote to PTY');
      assert.deepEqual(summarizeNative(await session.nativeSessionFile()), transcript, 'Replay added native transcript rows');
      assert.equal(await occurrences(session, shortScenario.text), 1);
      return { newWrites: 0, receipt: result.kind };
    });
    await check('agy.reattach', async () => {
      const result = await runTurn(ctx, recovered);
      assert.ok(result.pass, 'Recovered reply did not converge');
      await verifyState(work.history, state, keyFor(session), { status: 'idle', outcome: 'completed' });
      return { nativeId: session.id, agyPid: binding.pid, outcome: result.outcome };
    });
    const raw = summarizeNative(await session.nativeSessionFile());
    const nativeTurns = raw.filter(row => row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT');
    writeFileSync(join(run, 'native-transcript-summary.json'), JSON.stringify(raw, null, 2) + '\n', { mode: 0o600 });
    log('native.turn-count', { count: nativeTurns.length, steps: nativeTurns.map(row => row.step) });
  } finally {
    try { await session.dispose(); } finally { await state.close(); work.history.close(); }
  }
}

async function act() {
  log('run', { base, cwd, runtimeDir });
  setup();
  const hold = child('holder', run, base);
  try {
    await until('holder ready', () => hold.messages.find(message => message.type === 'ready'));
    const host = child('primary', run, base, 'exercise');
    const result = await host.exit;
    log('host.exit', { hostPid: host.proc.pid, ...result });
    if (result.code !== 0) process.exitCode = 1;
    const meta = host.messages.find(message => message.nativeId);
    if (meta) {
      const next = child('resume', run, base, meta.nativeId, String(meta.agyPid), meta.address, meta.shortId ?? '');
      const reopened = await next.exit;
      log('host.resume-exit', { hostPid: next.proc.pid, ...reopened });
      if (reopened.code !== 0) process.exitCode = 1;
    }
  } finally {
    if (hold.proc.connected) hold.proc.send('stop');
    const timeout = setTimeout(() => hold.proc.kill('SIGKILL'), 6500).unref();
    const closed = await hold.exit;
    log('holder.exit', closed);
    clearTimeout(timeout);
    assert.equal(closed.code, 0);
  }
}

try {
  if (mode === 'holder') {
    const daemon = await serve(runtimeDir);
    process.once('message', async () => { await daemon.shutdown(); process.exit(0); });
    process.once('disconnect', async () => { await daemon.shutdown(); process.exit(0); });
  } else if (['primary', 'esc', 'resume'].includes(mode)) {
    const reader = client();
    try {
      await reader.ensureConnected();
      if (mode === 'primary') await primary(reader);
      else if (mode === 'esc') await abortWorker(reader);
      else await resumeWorker(reader);
    } finally {
      reader.disconnect();
    }
  } else {
    assert.ok(run, 'run path required');
    await act();
  }
} catch (error) {
  log('fatal', { mode, error: errorText(error) });
  process.exitCode = 1;
}
if (['primary', 'esc', 'resume'].includes(mode)) {
  if (process.connected) process.disconnect();
  process.exit(process.exitCode ?? 0);
}
