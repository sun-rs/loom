import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { RawEvent, Session } from '@botiverse/oar';
import { AppServerHost, CODEX_MODEL, codexTuiArgs, createCodexHostedRuntime, type HostedEndpoint } from '../src/index.ts';
import { AppServerClient } from '../src/app-server-client.ts';
import { object, rpcMessage } from '../src/protocol.ts';
import { acceptUnixWebSocket, connectUnixWebSocket } from '../src/unix-websocket.ts';

const fixture = process.argv[2] === '--mock-native';
if (!fixture && process.argv[2] !== '--default-pro') {
  throw new Error('Use --default-pro for live acceptance or --mock-native for an offline native TUI');
}

const exec = promisify(execFile);
const root = await mkdtemp('/tmp/cxh-live-');
const logs = join(root, 'log');
await mkdir(logs);
const codexHome = fixture ? join(root, 'mock-home') : join(homedir(), '.codex');
const tuiHome = join(root, 'tui-home');
await mkdir(tuiHome);
await writeFile(join(tuiHome, 'config.toml'), [
  'daybreak = false', 'include_collaboration_mode_instructions = false',
  '[features]', 'cli_daybreak = false', 'collaboration_modes = false', '',
].join('\n'), { mode: 0o600 });
const nativeExe = (await exec('/usr/bin/which', ['codex'])).stdout.trim();
const serverLog = join(logs, 'app-server.jsonl');
const traceRoot = join(root, 'native-traces');
const backendTraces = join(traceRoot, 'backend');
const tuiTraces = join(traceRoot, 'tui');
const launcher = join(root, 'native-backend');
if (!fixture) {
  await mkdir(backendTraces, { recursive: true });
  await mkdir(tuiTraces, { recursive: true });
  // Keep the same executable, PID, and process group. Capture only Codex's native diagnostic stream.
  await writeFile(launcher, [
    '#!/bin/sh',
    `exec "$CXH_NATIVE_EXE" "$@" -c 'daybreak=false' -c 'include_collaboration_mode_instructions=false' -c 'otel.exporter="none"' -c 'otel.log_user_prompt=false' 2>>"$CXH_NATIVE_LOG"`,
    '',
  ].join('\n'), { mode: 0o700 });
}
const options = {
  project: 'live-acceptance', cwd: root, stateDir: root, codexHome,
  sandbox: 'read-only' as const, effort: 'low' as const,
  disabledFeatures: ['hooks', 'plugins'], disableWebSearch: true,
  command: fixture ? fileURLToPath(new URL('./mock-app-server.ts', import.meta.url)) : launcher,
  env: {
    OPENAI_API_KEY: undefined, OPENAI_BASE_URL: undefined, CODEX_API_KEY: undefined,
    ...(fixture ? { MOCK_AUTO_COMPLETE: 'delayed' } : {
      CXH_NATIVE_EXE: nativeExe, CXH_NATIVE_LOG: serverLog, LOG_FORMAT: 'json',
      RUST_LOG: 'off,codex_otel.trace_safe=info', CODEX_ROLLOUT_TRACE_ROOT: backendTraces,
    }),
  },
};
const host = new AppServerHost(options);
const terminal = 'cxh-' + process.pid;
let tui = false;
let session: Session | undefined;
const observedTurns = new Map<string, string>();
let nativeWire: ReturnType<typeof observeTuiWire> | undefined;

function observeTuiWire(endpoint: HostedEndpoint) {
  const socket = join(root, 'tui-wire');
  const requests: object[] = [];
  const server = createServer();
  server.on('upgrade', (req, peer, head) => {
    const front = acceptUnixWebSocket(req, peer, head);
    if (!front) return;
    void connectUnixWebSocket(endpoint.socket).then(upstream => {
      if (!front.alive) { upstream.close(); return; }
      upstream.onClose(() => front.close());
      front.onClose(() => upstream.close());
      upstream.read(line => front.send(line));
      front.read(line => {
        const { method, params: value } = rpcMessage(line);
        if (typeof method === 'string' && /^(turn\/|thread\/(start|resume|fork|settings|queue))/.test(method)) {
          const params = object(value);
          const config = object(params.config);
          const settings = object(object(params.collaborationMode).settings);
          requests.push({
            method, fields: Object.keys(params), nonnull: Object.keys(params).filter(key => params[key] != null),
            config: Object.keys(config), features: Object.keys(object(config.features)),
            collaborationSettings: Object.keys(settings).filter(key => settings[key] != null),
          });
        }
        return upstream.send(line);
      });
    }).catch(() => front.close(1011));
  });
  const ready = new Promise<void>((resolve, reject) => server.once('error', reject).listen(socket, resolve));
  return { socket, requests, ready, close: () => server.close() };
}

async function hc(...args: string[]): Promise<string> {
  return (await exec('hc', args, { timeout: 8000 })).stdout;
}

async function closeTui(): Promise<void> {
  if (!tui) return;
  await hc('kill', terminal).catch(() => {});
  await hc('rm', terminal);
  tui = false;
}

async function startTui(endpoint: HostedEndpoint, thread: string, prompt?: string): Promise<void> {
  const args = codexTuiArgs(nativeWire ?? endpoint, thread);
  args.splice(args.length - 1, 0, '-c', 'log_dir=' + JSON.stringify(logs),
    '--disable', 'hooks', '--disable', 'plugins');
  if (prompt) args.push(prompt);
  const env = ['-i', 'HOME=' + root, 'TERM=xterm-256color', 'PATH=' + (process.env.PATH ?? '/usr/bin:/bin')];
  await hc('run', '--bg', '--no-notify', '--name', terminal, '--cwd', root, '--', '/usr/bin/env',
    ...env, 'CODEX_HOME=' + tuiHome,
    ...(fixture ? ['RUST_LOG=trace'] : ['CODEX_ROLLOUT_TRACE_ROOT=' + tuiTraces, 'RUST_LOG=off,codex_otel.trace_safe=info']),
    nativeExe, ...args);
  tui = true;
  await screen(text => !/^Error:/m.test(text) && /\? for shortcuts|›/u.test(text), 'ready composer in TUI');
  await checkGuard();
}

async function checkGuard(): Promise<void> {
  const health = await host.health();
  assert.equal(health?.modelReroute, false);
  assert.deepEqual(health?.rejected.filter(event => event.method === 'thread/start' || event.method === 'thread/fork'), []);
}

async function screen(check: (text: string) => boolean, label: string): Promise<string> {
  let text = '';
  for (let attempt = 0; attempt < 55; attempt++) {
    text = await hc('read', terminal);
    if (check(text)) return text;
    if (/^Error:/m.test(text)) break;
    await checkGuard();
    await delay(200);
  }
  const health = await host.health();
  if (fixture) console.log('offline-screen', text.split('\n').filter(line => line.trim()).slice(-12).join('\n'));
  throw new Error('TUI did not show ' + label + '. Refused RPCs: ' +
    [...new Set(health?.rejected.map(event => event.role + '/' + event.method) ?? [])].join(', '));
}

async function submitFromTui(endpoint: HostedEndpoint, thread: string, text: string): Promise<void> {
  await closeTui();
  await startTui(endpoint, thread, text);
}

function lastSeq(current: Session): number {
  return current.records().at(-1)?.seq ?? -1;
}

function record(
  current: Session, after: number, method: string, check: (data: ReturnType<typeof object>) => boolean = () => true,
): Promise<RawEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('OAR did not observe ' + method));
    }, 20_000);
    const consume = (raw: RawEvent) => {
      if (raw.seq > after && raw.kind === 'frame' && raw.sessionId === current.id &&
          raw.body.type === method && check(object(raw.body.native))) {
        clearTimeout(timer);
        resolve(raw);
        return true;
      }
      return false;
    };
    if (current.records().some(consume)) return;
    const unsubscribe = current.rawEvents(raw => { if (consume(raw)) queueMicrotask(() => unsubscribe()); });
  });
}

function report(name: string, fields: unknown): void {
  console.log(name, JSON.stringify(fields));
}

function observeTurn(label: string, event: RawEvent): void {
  assert.ok(event.spanId, label + ' must identify the native turn');
  observedTurns.set(label, event.spanId);
}

async function reportNativeModels(verified: boolean): Promise<void> {
  const log = await readFile(serverLog, 'utf8').catch(() => '');
  const events = new Map<string, number>();
  for (const line of log.split('\n')) {
    try {
      const fields = object(object(JSON.parse(line)).fields);
      const event = fields['event.name'];
      if (event !== 'codex.api_request' && event !== 'codex.websocket_request') continue;
      const model = typeof fields.model === 'string' && /^[a-z0-9.-]+$/i.test(fields.model) ? fields.model : '<missing>';
      if (event === 'codex.api_request' && model === '<missing>' && !/responses/.test(String(fields.endpoint))) continue;
      const key = event + '/' + model;
      events.set(key, (events.get(key) ?? 0) + 1);
    } catch { /* Native startup diagnostics may be plain text. */ }
  }
  const files = (await readdir(traceRoot, { recursive: true })).filter(path => path.endsWith('/trace.jsonl'));
  const inference = new Map<string, number>();
  const modelTurns = new Set<string>();
  let partialLines = 0;
  for (const file of files) {
    for (const line of (await readFile(join(traceRoot, file), 'utf8')).split('\n')) {
      if (!line) continue;
      try {
        const row = object(JSON.parse(line));
        const body = object(row.payload);
        if (body.type !== 'inference_started' && body.type !== 'compaction_request_started') continue;
        const model = body.model;
        if (typeof body.codex_turn_id === 'string') modelTurns.add(body.codex_turn_id);
        const key = file.split('/')[0] + '/' + body.type + '/' +
          (typeof model === 'string' && /^[a-z0-9.-]+$/i.test(model) ? model : '<absent>');
        inference.set(key, (inference.get(key) ?? 0) + 1);
      } catch { partialLines++; }
    }
  }
  const matched = [...observedTurns].filter(([, id]) => modelTurns.has(id)).map(([label]) => label);
  report('native-model-log', {
    events: Object.fromEntries(events), inference: Object.fromEntries(inference), bundles: files.length, partialLines, matched,
  });
  if (!verified) return;
  assert.ok(events.size, 'Native request log must contain outbound events');
  assert.ok(inference.size, 'Native traces must record inference starts');
  assert.equal(partialLines, 0);
  for (const key of [...inference.keys(), ...events.keys()]) {
    assert.ok(key.endsWith('/' + CODEX_MODEL), 'Unexpected or unobserved request model in native logs');
  }
  for (const label of ['oar-to-tui', 'tui-to-oar', 'steer', 'after-restart']) {
    assert.ok(matched.includes(label), label + ' must match an inference start in the native trace');
  }
}

const countPrompt = 'Write the numbers from 1 through 450 separated by commas. Do not use tools.';
const interruptPrompt = 'Write the numbers from 1 through 1200 separated by commas. Do not use tools.';
let verified = false;
try {
  const endpoint = await host.ensure();
  if (!fixture) {
    nativeWire = observeTuiWire(endpoint);
    await nativeWire.ready;
  }
  const { client } = await AppServerClient.connect(endpoint.socket, 'host');
  try {
    const account = object((await client.request('account/read', { refreshToken: false })).account);
    if (!fixture) {
      assert.equal(account.type, 'chatgpt');
      assert.equal(account.planType, 'pro');
    }
    const models = (await client.request('model/list', { limit: 100 })).data;
    assert.ok(Array.isArray(models) && models.some(model => object(model).model === CODEX_MODEL));
    report(fixture ? 'offline-fixture' : 'account', { type: account.type, plan: account.planType, model: CODEX_MODEL, version: endpoint.version });
  } finally {
    client.close();
  }

  let named = await host.createThread({ name: 'Hosted Codex acceptance' });
  assert.equal(named.resumable, true);
  const runtime = createCodexHostedRuntime(host);
  const open = async () => runtime.session(await runtime.installation(), { cwd: host.cwd, resume: named.threadId });
  const switchScenario = async (name: string) => {
    await session?.dispose();
    await closeTui();
    named = await host.createThread({ name });
    assert.equal(named.resumable, true);
    return open();
  };
  session = await open();
  await startTui(endpoint, named.threadId);
  report('pre-named-empty-tui', named);

  let after = lastSeq(session);
  const first = await session.deliver('What is 12 times 8? Reply with only the number.');
  assert.equal(first.landed, 'prompted');
  observeTurn('oar-to-tui', await record(session, after, 'turn/completed', data => object(data.turn).status === 'completed'));
  const firstAnswer = '96';
  await screen(text => /•\s+96\b/.test(text) && !/esc to (interrupt|stop)/i.test(text), firstAnswer + ' from OAR');
  report('oar-to-native-tui', first.landed);

  if (fixture) {
    const before = await host.health();
    await session.dispose();
    session = await open();
    assert.equal(session.id, named.threadId);
    assert.equal((await host.health())?.backendPid, before?.backendPid);
    await session.dispose();
    session = undefined;
    await closeTui();
    const restarted = await host.restart();
    const restored = await host.health();
    assert.equal(restarted.socket, endpoint.socket);
    assert.notEqual(restored?.backendPid, before?.backendPid);
    await startTui(restarted, named.threadId);
    await screen(text => /•\s+96\b/.test(text), 'fixture answer recovered from native history');
    report('offline-reconnect', { sameEndpoint: true, sameThread: true, restoredHistory: true });
  } else {
    after = lastSeq(session);
    await submitFromTui(endpoint, named.threadId, 'reply only 43');
    observeTurn('tui-to-oar', await record(session, after, 'turn/completed', data => object(data.turn).status === 'completed'));
    const records = session.records();
    const human = records.flatMap(raw => raw.kind === 'frame' ? raw.body.events : [])
      .find(event => event.kind === 'user_message' && event.input === 'reply only 43');
    assert.ok(human && human.kind === 'user_message');
    assert.ok(!human.inputId || !records.some(raw => raw.kind === 'request' && object(raw.body).inputId === human.inputId));
    report('native-tui-to-oar', { inputId: human.inputId, itemId: human.nativeMessageId, turnId: human.turnId });

    session = await switchScenario('Hosted Codex steer');
    after = lastSeq(session);
    await submitFromTui(endpoint, named.threadId, countPrompt);
    const tuiTurn = await record(session, after, 'turn/started');
    observeTurn('steer', tuiTurn);
    const steered = await session.deliver('Switch to replying with the single number 29.');
    assert.equal(steered.landed, 'steered');
    const echo = await record(session, after, 'item/started', data => object(data.item).clientId === steered.inputId);
    assert.equal(echo.spanId, tuiTurn.spanId);
    const response = steered.result.request;
    assert.equal(response.body.kind, 'steer');
    await record(session, after, 'turn/completed');
    report('while-tui-working', { landed: steered.landed, turnId: echo.spanId, inputId: steered.inputId });

    after = lastSeq(session);
    assert.equal((await session.deliver(interruptPrompt)).landed, 'prompted');
    const began = await record(session, after, 'turn/started');
    await screen(text => text.includes('esc to interrupt') || text.includes('esc to stop'), 'working TUI');
    await hc('keys', terminal, 'esc');
    const tuiStop = await record(session, after, 'turn/completed', data => object(data.turn).status === 'interrupted');
    observeTurn('tui-interrupt', tuiStop);
    assert.equal(tuiStop.spanId, began.spanId);
    report('native-tui-interrupts-oar', { turnId: tuiStop.spanId });

    session = await switchScenario('Hosted Codex interrupt');
    after = lastSeq(session);
    await submitFromTui(endpoint, named.threadId, interruptPrompt);
    const interrupted = await record(session, after, 'turn/started');
    assert.equal((await session.abort()).kind, 'accepted');
    const oarStop = await record(session, after, 'turn/completed', data => object(data.turn).status === 'interrupted');
    observeTurn('oar-interrupt', oarStop);
    assert.equal(oarStop.spanId, interrupted.spanId);
    report('oar-interrupts-native-tui', { turnId: oarStop.spanId });

    session = await switchScenario('Hosted Codex recovery');
    await startTui(endpoint, named.threadId);
    await session.dispose();
    session = undefined;
    const replacement = new AppServerHost(options);
    const beforeRestart = await replacement.health();
    assert.equal((await replacement.ensure()).socket, endpoint.socket);
    await screen(text => text.includes(named.name), 'same TUI after OAR detaches');
    await submitFromTui(endpoint, named.threadId, 'reply only 71');
    const detachedAnswer = '71';
    await screen(text => new RegExp('•\\s+' + detachedAnswer + '\\b').test(text), detachedAnswer + ' after OAR detaches');
    session = await open();
    assert.equal(session.id, named.threadId);
    assert.equal((await host.health())?.backendPid, beforeRestart?.backendPid);
    await checkGuard();
    report('model-guard-before-restart', beforeRestart?.rejected ?? []);
    report('oar-detach-and-reattach', { pid: beforeRestart?.pid, backend: beforeRestart?.backendPid });

    await session.dispose();
    session = undefined;
    await closeTui();
    const restarted = await host.restart();
    const restoredHealth = await host.health();
    assert.equal(restarted.socket, endpoint.socket);
    assert.equal(restoredHealth?.pid, beforeRestart?.pid);
    assert.notEqual(restoredHealth?.backendPid, beforeRestart?.backendPid);
    await startTui(restarted, named.threadId);
    await screen(text => new RegExp('•\\s+' + detachedAnswer + '\\b').test(text), 'same thread history after app-server restart');
    session = await open();
    after = lastSeq(session);
    assert.equal((await session.deliver('Reply with only the number 83.')).landed, 'prompted');
    observeTurn('after-restart', await record(session, after, 'turn/completed', data => object(data.turn).status === 'completed'));
    const restoredAnswer = '83';
    await record(session, after, 'item/completed', data => {
      const item = object(data.item);
      return item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim() === restoredAnswer;
    });
    await screen(text => new RegExp('•\\s+' + restoredAnswer + '\\b').test(text), restoredAnswer + ' after app-server restart');
    report('app-server-restart', { from: beforeRestart?.backendPid, to: restoredHealth?.backendPid });
  }
  await checkGuard();
  const guard = await host.health();
  report('model-guard', { modelReroute: guard?.modelReroute, rejected: guard?.rejected });
  verified = true;
} catch (error) {
  if (nativeWire) {
    report('tui-wire', nativeWire.requests);
    report('model-guard-failure', (await host.health().catch(() => null))?.rejected);
  }
  if (fixture) {
    if (tui) report('fixture-screen', (await hc('read', terminal)).split('\n').filter(line => line.trim()).slice(-12));
    const endpoint = await host.ensure();
    const { entryPath } = JSON.parse(await readFile(endpoint.socket.replace(/\.sock$/, '.pid'), 'utf8')) as { entryPath: string };
    const { client } = await AppServerClient.connect(entryPath);
    try {
      const received = (await client.request('test/log')).received;
      report('fixture-wire', (received as { method: string; params: object }[]).slice(-22)
        .map(entry => [entry.method, Object.keys(entry.params)]));
      report('fixture-refusals', (await host.health())?.rejected);
    } finally { client.close(); }
  }
  throw error;
} finally {
  try {
    await session?.dispose();
  } finally {
    try {
      await closeTui();
    } finally {
      nativeWire?.close();
      try {
        await host.recycle();
        if (!fixture) await reportNativeModels(verified);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  }
}
