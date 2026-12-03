import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { RawEvent, Session } from '@botiverse/oar';
import { AppServerHost, CODEX_MODEL, codexTuiArgs, createCodexHostedRuntime, inputAttribution, type HostedEndpoint } from '../src/index.ts';
import { AppServerClient, object } from '../src/protocol.ts';

if (process.argv[2] !== '--default-pro') throw new Error('Use --default-pro for the isolated live acceptance test');

const exec = promisify(execFile);
const root = await mkdtemp('/tmp/cxh-live-');
const logs = join(root, 'log');
await mkdir(logs);
const codexHome = join(homedir(), '.codex');
const options = {
  project: 'live-acceptance', cwd: root, stateDir: root, codexHome,
  sandbox: 'read-only' as const, effort: 'low' as const,
  disabledFeatures: ['hooks', 'plugins'], disableWebSearch: true,
  env: { OPENAI_API_KEY: undefined, OPENAI_BASE_URL: undefined, CODEX_API_KEY: undefined },
};
const host = new AppServerHost(options);
const terminal = 'cxh-' + process.pid;
let tui = false;
let session: Session | undefined;

async function hc(...args: string[]): Promise<string> {
  return (await exec('hc', args, { timeout: 8000 })).stdout;
}

async function closeTui(): Promise<void> {
  if (!tui) return;
  await hc('kill', terminal).catch(() => {});
  await hc('rm', terminal);
  tui = false;
}

async function startTui(endpoint: HostedEndpoint, thread: string): Promise<void> {
  const args = codexTuiArgs(endpoint, thread);
  args.splice(args.length - 1, 0, '-c', 'log_dir=' + JSON.stringify(logs),
    '--disable', 'hooks', '--disable', 'plugins');
  await hc('run', '--bg', '--no-notify', '--name', terminal, '--cwd', root, '--', '/usr/bin/env',
    '-u', 'OPENAI_API_KEY', '-u', 'OPENAI_BASE_URL', '-u', 'CODEX_API_KEY',
    'RUST_LOG=trace', 'CODEX_HOME=' + codexHome, 'codex', ...args);
  tui = true;
  await screen(text => /gpt[- ]?6\.2(?:[- ]+sol)?|\? for shortcuts/i.test(text), 'ready model in TUI');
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
    await checkGuard();
    await delay(200);
  }
  const errors = text.split('\n').filter(line => /error|Usage|failed|unexpected|permission|thread id|gpt|codex|shortcuts|acceptance/i.test(line));
  throw new Error('HC screen did not show ' + label + '\n' + errors.join('\n'));
}

async function typeTui(text: string): Promise<void> {
  await hc('keys', terminal, ...[...text].map(char => char === ' ' ? 'space' : char));
  await hc('keys', terminal, 'enter');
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

const countPrompt = 'list numbers from 1 to 450 separated by comma';
try {
  const endpoint = await host.ensure();
  const { client } = await AppServerClient.connect(endpoint.socket, 'host');
  try {
    const account = object((await client.request('account/read', { refreshToken: false })).account);
    assert.equal(account.type, 'chatgpt');
    assert.equal(account.planType, 'pro');
    const models = (await client.request('model/list', { limit: 100 })).data;
    assert.ok(Array.isArray(models) && models.some(model => object(model).model === CODEX_MODEL));
    report('account', { type: account.type, plan: account.planType, model: CODEX_MODEL, version: endpoint.version });
  } finally {
    client.close();
  }

  const named = await host.createThread({ name: 'Hosted Codex acceptance' });
  assert.equal(named.resumable, true);
  const runtime = createCodexHostedRuntime(host);
  const open = async () => runtime.session(await runtime.installation(), { cwd: host.cwd, resume: named.threadId });
  session = await open();
  await startTui(endpoint, named.threadId);
  report('pre-named-empty-tui', named);

  let after = lastSeq(session);
  const first = await session.deliver('What is 12 times 8? Reply with only the number.');
  assert.equal(first.landed, 'prompted');
  await record(session, after, 'turn/completed', data => object(data.turn).status === 'completed');
  await screen(text => /\b96\b/.test(text), '96 from OAR');
  report('oar-to-native-tui', first.landed);

  after = lastSeq(session);
  await typeTui('reply only 43');
  await record(session, after, 'turn/completed', data => object(data.turn).status === 'completed');
  const human = session.records().flatMap(raw => inputAttribution(raw) ?? [])
    .find(value => value.source === 'human');
  assert.ok(human);
  assert.ok(session.records().some(raw => raw.kind === 'frame' && raw.body.events.some(event =>
    event.kind === 'user_message' && event.input === 'reply only 43' && event.inputId === human.clientId &&
    event.nativeMessageId === human.itemId && event.turnId === human.turnId)));
  report('native-tui-to-oar', human);

  after = lastSeq(session);
  await typeTui(countPrompt);
  await record(session, after, 'turn/started');
  const steered = await session.deliver('Switch to replying with the single number 29.');
  assert.equal(steered.landed, 'steered');
  const echo = await record(session, after, 'item/started', data => object(data.item).clientId === steered.inputId);
  const response = steered.result.request;
  assert.equal(response.body.kind, 'steer');
  await record(session, after, 'turn/completed');
  report('while-tui-working', { landed: steered.landed, turnId: echo.spanId, inputId: steered.inputId });

  after = lastSeq(session);
  assert.equal((await session.deliver(countPrompt)).landed, 'prompted');
  const began = await record(session, after, 'turn/started');
  await screen(text => text.includes('esc to interrupt') || text.includes('esc to stop'), 'working TUI');
  await hc('keys', terminal, 'esc');
  const tuiStop = await record(session, after, 'turn/completed', data => object(data.turn).status === 'interrupted');
  assert.equal(tuiStop.spanId, began.spanId);
  report('native-tui-interrupts-oar', { turnId: tuiStop.spanId });

  after = lastSeq(session);
  await typeTui(countPrompt);
  await record(session, after, 'turn/started');
  assert.equal((await session.abort()).kind, 'accepted');
  const oarStop = await record(session, after, 'turn/completed', data => object(data.turn).status === 'interrupted');
  report('oar-interrupts-native-tui', { turnId: oarStop.spanId });

  await session.dispose();
  session = undefined;
  const replacement = new AppServerHost(options);
  const beforeRestart = await replacement.health();
  assert.equal((await replacement.ensure()).socket, endpoint.socket);
  await typeTui('reply only 71');
  await screen(text => text.split('\n').some(line => /•\s+71\b/.test(line)), '71 after OAR detaches');
  session = await open();
  assert.equal(session.id, named.threadId);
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
  await screen(text => /\b71\b/.test(text), 'same thread history after app-server restart');
  session = await open();
  after = lastSeq(session);
  assert.equal((await session.deliver('Reply with only the number 83.')).landed, 'prompted');
  await record(session, after, 'turn/completed', data => object(data.turn).status === 'completed');
  await screen(text => /\b83\b/.test(text), '83 after app-server restart');
  report('app-server-restart', { from: beforeRestart?.backendPid, to: restoredHealth?.backendPid });
  await checkGuard();
  report('model-guard', { auxiliaryOpens: 0, reroutes: 0 });
} finally {
  try {
    await session?.dispose();
  } finally {
    try {
      await closeTui();
    } finally {
      await host.recycle();
      await rm(root, { recursive: true, force: true });
    }
  }
}
