import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, readdir, lstat, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test, type TestContext } from 'node:test';
import { createRuntimeRegistry, UnsupportedOptionError, type Session } from '@botiverse/oar';
import { AppServerHost, CODEX_MODEL, codexTuiArgs, createCodexHostedRuntime, inputAttribution } from '../src/index.ts';
import { control } from '../src/ownership.ts';
import { processRecord } from '../src/process-registration.ts';
import { AppServerClient as NativeClient } from '../src/app-server-client.ts';
import { RpcError, object, type JsonObject } from '../src/protocol.ts';

const mock = fileURLToPath(new URL('./mock-app-server.ts', import.meta.url));
const bridge = fileURLToPath(new URL('../src/bridge.ts', import.meta.url));
const exec = promisify(execFile);

async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check() && Date.now() < deadline) await delay(10);
  assert.ok(check(), label);
}

// Exercise fixture administration directly on the private mock socket. Production has no test RPCs.
const AppServerClient = {
  async connect(path: string) {
    const result = await NativeClient.connect(path);
    const observed = result.client;
    return {
      ...result,
      client: {
        ...observed,
        async request(method: string, params: JsonObject) {
          if (!method.startsWith('test/')) return observed.request(method, params);
          if (method === 'test/log') await observed.request('thread/read', { threadId: randomUUID() }).catch(() => {});
          const record = JSON.parse(await readFile(path.replace(/\.sock$/, '.pid'), 'utf8')) as { entryPath: string };
          const { client } = await NativeClient.connect(record.entryPath);
          try { return await client.request(method, params); } finally { client.close(); }
        },
      },
    };
  },
};

async function setup(t: TestContext, env?: NodeJS.ProcessEnv) {
  const root = await mkdtemp('/tmp/cxh-test-');
  const opts = { project: 'alpha', cwd: root, codexHome: join(root, 'home'), stateDir: root, command: mock, env };
  const host = new AppServerHost(opts);
  const hosts = [host];
  t.after(async () => {
    for (const owned of hosts) await owned.recycle();
    await rm(root, { recursive: true });
  });
  return { host, opts, hosts };
}

async function open(t: TestContext, host: AppServerHost, resume: string): Promise<Session> {
  const runtime = createCodexHostedRuntime(host);
  const session = await runtime.session(await runtime.installation(), { cwd: host.cwd, resume });
  t.after(() => session.dispose());
  return session;
}

async function tui(t: TestContext, path: string, threadId: string) {
  const { client } = await AppServerClient.connect(path);
  t.after(() => client.close());
  const notices: JsonObject[] = [];
  client.observe(message => notices.push(message));
  await client.request('thread/resume', { threadId, model: CODEX_MODEL });
  return { client, notices };
}

async function wireLog(client: NativeClient) {
  return (await client.request('test/log', {})).received as { method: string; params: JsonObject }[];
}

function messages(input: string, threadId: string) {
  return { threadId, input: [{ type: 'text', text: input }], clientUserMessageId: randomUUID() };
}

test('detached ownership is atomic across parents, keyed by project and home, and a crashed backend restarts', async t => {
  const { host, opts, hosts } = await setup(t);
  const start = 'const { AppServerHost } = await import("./src/index.ts");\n' +
    'console.log(JSON.stringify(await new AppServerHost(JSON.parse(process.argv[1])).ensure()));';
  const args = ['--input-type=module', '-e', start, JSON.stringify(opts)];
  const results = await Promise.all([exec(process.execPath, args), exec(process.execPath, args)]);
  const recovered = await host.ensure();
  for (const result of results) assert.deepEqual(JSON.parse(result.stdout), recovered);
  const before = await host.health();
  const secondAccount = new AppServerHost({ ...opts, codexHome: join(opts.cwd, 'second') });
  const secondProject = new AppServerHost({ ...opts, project: 'beta' });
  hosts.push(secondAccount, secondProject);
  assert.notEqual((await secondAccount.ensure()).socket, recovered.socket);
  assert.notEqual((await secondProject.ensure()).socket, recovered.socket);
  assert.ok(before?.backendPid);
  process.kill(before.backendPid, 'SIGKILL');
  await until(() => {
    try { process.kill(before.backendPid!, 0); return false; } catch { return true; }
  }, 'mock backend exits');
  assert.deepEqual(await host.ensure(), recovered);
  assert.notEqual((await host.health())?.backendPid, before.backendPid);
  await assert.rejects(new AppServerHost({ ...opts, sandbox: 'read-only' }).ensure(), /different launch settings/);
});

test('host names before any seed and verifies resumability', async t => {
  const { host } = await setup(t, { MOCK_NEEDS_SEED: 'yes', MOCK_AUTO_COMPLETE: 'yes' });
  assert.equal((await host.createThread({ name: 'Unmaterialized' })).resumable, false);
  const thread = await host.createThread({ name: 'Materialized', firstPrompt: 'Reply 42' });
  assert.equal(thread.resumable, true);
  const endpoint = await host.ensure();
  assert.deepEqual(codexTuiArgs(endpoint, thread.threadId),
    ['resume', '--remote', 'unix://' + endpoint.socket, '-m', CODEX_MODEL, thread.threadId]);
  const { client } = await tui(t, endpoint.socket, thread.threadId);
  const relevant = (await wireLog(client)).filter(entry =>
    entry.params.threadId === thread.threadId && entry.method !== 'thread/read');
  assert.deepEqual(relevant.map(entry => entry.method).slice(0, 3), ['thread/name/set', 'turn/start', 'thread/resume']);
});

test('OAR and TUI share a turn, attribute inputs, interrupt each other, and resume after restart', async t => {
  const { host } = await setup(t);
  const endpoint = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Shared thread' });
  const oar = await open(t, host, threadId);
  const { client, notices } = await tui(t, endpoint.socket, threadId);
  const sent = await oar.deliver('OAR input');
  assert.equal(sent.landed, 'prompted');
  await until(() => notices.some(notice => notice.method === 'item/started' &&
    object(object(notice.params).item).clientId === sent.inputId), 'TUI receives OAR input');
  await client.request('test/finish', { threadId });
  await until(() => oar.status().value.kind === 'idle', 'first turn completes');

  const human = messages('TUI input', threadId);
  const activeId = object((await client.request('turn/start', human)).turn).id;
  await until(() => oar.status().value.kind === 'running', 'native turn enters OAR working state');
  assert.equal((await oar.deliver('Steer from OAR')).landed, 'steered');
  assert.equal((await wireLog(client)).findLast(entry => entry.method === 'turn/steer')?.params.expectedTurnId, activeId);
  assert.ok(oar.records().some(record => {
    const evidence = inputAttribution(record);
    return evidence?.source === 'human' && evidence.clientId === human.clientUserMessageId &&
      evidence.turnId === activeId && evidence.threadId === threadId &&
      oar.records().some(raw => raw.kind === 'frame' && raw.body.events.some(event =>
        event.kind === 'user_message' && event.nativeMessageId === evidence.itemId && event.input === 'TUI input'));
  }));

  assert.equal((await oar.deliver('Queue from OAR', { when: 'after_turn' })).landed, 'queued');
  const before = await host.health();
  await oar.dispose();
  assert.equal((await host.health())?.backendPid, before?.backendPid);
  const rejoined = await open(t, host, threadId);
  await until(() => rejoined.status().value.kind === 'running', 'active native event replayed to OAR');
  assert.equal((await rejoined.abort()).kind, 'accepted');
  await until(() => notices.some(notice => notice.method === 'turn/completed' &&
    object(object(notice.params).turn).id === activeId &&
    object(object(notice.params).turn).status === 'interrupted'), 'TUI receives OAR interrupt');
  await until(() => rejoined.status().value.kind === 'idle', 'OAR interrupt observed');
  assert.equal((await rejoined.deliver('Interrupt this OAR turn')).landed, 'prompted');
  await until(() => notices.filter(msg => msg.method === 'turn/started').length === 3, 'TUI sees new turn');
  const turn = object(object(notices.findLast(msg => msg.method === 'turn/started')?.params).turn);
  await client.request('turn/interrupt', { threadId, turnId: turn.id });
  await until(() => rejoined.records().some(record => record.kind === 'frame' && record.spanId === turn.id &&
    record.body.events.some(event => event.kind === 'turn_ended' && event.outcome.kind === 'aborted')), 'OAR receives TUI interrupt');

  await rejoined.dispose();
  assert.deepEqual(await host.restart(), endpoint);
  assert.notEqual((await host.health())?.backendPid, before?.backendPid);
  assert.equal((await open(t, host, threadId)).id, threadId);
});

test('an in-flight TUI turn takes precedence and OAR queues once without forwarding a second turn/start', async t => {
  const { host } = await setup(t);
  const endpoint = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Race' });
  const oar = await open(t, host, threadId);
  const { client } = await tui(t, endpoint.socket, threadId);
  await client.request('test/hold-start', {});
  const first = client.request('turn/start', messages('TUI started first', threadId));
  await wireLog(client); // Same inbound WS, after the delayed turn/start.
  assert.equal(oar.status().value.kind, 'idle');
  assert.equal((await oar.deliver('Must queue')).landed, 'queued');
  await client.request('test/release-start', {});
  await first;
  const seen = await wireLog(client);
  assert.equal(seen.filter(item => item.method === 'turn/start').length, 1);
  assert.equal(seen.filter(item => item.method === 'thread/queue/add').length, 1);
});

test('guard rejects Luna or model overrides before forwarding and the runtime rejects incompatible options', async t => {
  const { host } = await setup(t);
  const endpoint = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Model guard' });
  const { client } = await tui(t, endpoint.socket, threadId);
  const blocked = (error: unknown) => error instanceof RpcError && error.code === -32602;
  await assert.rejects(client.request('thread/start', { model: 'gpt-5.6-luna' }), blocked);
  await assert.rejects(client.request('thread/fork', { threadId, model: 'gpt-5.6-luna' }), blocked);
  await assert.rejects(client.request('turn/start', { threadId,
    collaborationMode: { settings: { model: 'gpt-5.6-luna' } } }), blocked);
  const received = await wireLog(client);
  assert.equal(received.filter(item => item.method === 'thread/start').length, 1);
  assert.equal(received.filter(item => item.method === 'thread/fork' || item.method === 'turn/start').length, 0);
  assert.equal((await host.health())?.rejected.length, 3);
  const runtime = createCodexHostedRuntime(host);
  assert.equal(createRuntimeRegistry([runtime]).require('codex-hosted').id, 'codex-hosted');
  const installation = await runtime.installation();
  const options = { cwd: host.cwd, resume: threadId };
  await assert.rejects(runtime.session(installation, { ...options, launchArgs: ['--new-flag'] }), error => error instanceof UnsupportedOptionError && error.option === 'launchArgs');
  await assert.rejects(runtime.session(installation, { ...options, resume: undefined }), error => error instanceof UnsupportedOptionError && error.option === 'resume');
  assert.equal(spawnSync(bridge, ['app-server', '--wrong', '--listen', 'stdio://'], {
    env: { ...process.env, LOOM_CODEX_HOST_SOCKET: endpoint.socket },
  }).status, 1);
});

test('off-model reroute stops the backend and prevents automatic restart', async t => {
  const { host } = await setup(t);
  const endpoint = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Reroute guard' });
  const { client } = await tui(t, endpoint.socket, threadId);
  await assert.rejects(client.request('test/reroute', { threadId }), /lost its app-server connection/);
  assert.equal((await host.health())?.modelReroute, true);
  await assert.rejects(host.ensure(), /reroute outside/);
});

test('reconnection with no continuous observer queues rather than steering at a stale turn ID', async t => {
  const { host } = await setup(t);
  const endpoint = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Observation gap' });
  const oar = await open(t, host, threadId);
  const { client } = await tui(t, endpoint.socket, threadId);
  await client.request('turn/start', messages('First active turn', threadId));
  await until(() => oar.status().value.kind === 'running', 'OAR observed the first turn');
  await oar.dispose();
  client.close();

  const { client: control } = await AppServerClient.connect(endpoint.socket);
  t.after(() => control.close());
  await control.request('test/finish', { threadId });
  await control.request('turn/start', messages('Second active turn', threadId));
  const reopened = await open(t, host, threadId);
  assert.equal(reopened.status().value.kind, 'idle');
  assert.equal((await reopened.deliver('Queue across observation gap')).landed, 'queued');
  const upstream = await wireLog(control);
  assert.equal(upstream.filter(entry => entry.method === 'turn/steer').length, 0);
  assert.equal(upstream.filter(entry => entry.method === 'turn/start').length, 2);
});


test('audit 1: a slow discovery probe never replaces a live backend', async t => {
  const { host, opts } = await setup(t);
  const endpoint = await host.ensure();
  const { client } = await AppServerClient.connect(endpoint.socket);
  t.after(() => client.close());
  const before = (await host.health())?.backendPid;
  await client.request('test/slow-initialize', {});
  assert.deepEqual(await new AppServerHost(opts).ensure(), endpoint);
  assert.equal((await host.health())?.backendPid, before);
  await wireLog(client);
});

test('audit 2: backend restart leaves an unrelated listener at the old raw name', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const old = socket.replace(/\.sock$/, '.raw');
  await unlink(old).catch(() => {});
  const other = createServer(connection => connection.end());
  await new Promise<void>((resolve, reject) => other.once('error', reject).listen(old, resolve));
  t.after(() => { other.close(); });
  const ino = (await lstat(old)).ino;
  await host.restart();
  assert.equal((await lstat(old)).ino, ino);
});

test('audit 2: a new public listener cannot receive control or be removed when the owner exits', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const health = await host.health();
  assert.ok(health?.pid);
  await rename(socket, socket + '.displaced');
  const other = createServer(connection => connection.end());
  await new Promise<void>((resolve, reject) => other.once('error', reject).listen(socket, resolve));
  const before = await lstat(socket);
  try {
    await assert.rejects(host.health(), /ownership is unconfirmed/);
    process.kill(health.pid, 'SIGTERM');
    await until(() => {
      try { process.kill(health.pid, 0); return false; }
      catch { return true; }
    }, 'fixture supervisor exits');
    assert.equal((await lstat(socket)).ino, before.ino);
  } finally {
    await new Promise<void>(resolve => other.close(() => resolve()));
  }
});

test('audit 3: a missing or torn PID record after supervisor loss requires inspection', async t => {
  const { host, opts } = await setup(t);
  const { socket } = await host.ensure();
  const health = await host.health();
  assert.ok(health?.pid && health.backendPid);
  const pid = health.backendPid;
  const registration = socket.replace(/\.sock$/, '.pid');
  const saved = await readFile(registration, 'utf8');
  process.kill(health.pid, 'SIGKILL');
  await until(() => {
    try { process.kill(health.pid, 0); return false; }
    catch { return true; }
  }, 'fixture supervisor has exited');
  try {
    await unlink(registration);
    await assert.rejects(new AppServerHost(opts).ensure(), /prior backend exit is unconfirmed/);
    await writeFile(registration, '{"pid":');
    await assert.rejects(new AppServerHost(opts).ensure(), /prior backend exit is unconfirmed/);
    assert.doesNotThrow(() => process.kill(pid, 0));
  } finally {
    process.kill(pid, 'SIGKILL');
    await writeFile(registration, saved);
  }
  await until(() => {
    try { process.kill(pid, 0); return false; }
    catch { return true; }
  }, 'fixture backend has exited');
  assert.notEqual((await host.ensure()).socket, socket);
});

test('audit 3: PID reuse needs native exit evidence before a fresh generation', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  await host.recycle();
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
  const exited = new Promise<void>(resolve => unrelated.once('close', () => resolve()));
  const livePid = unrelated.pid;
  assert.ok(livePid);
  const registration = socket.replace(/\.sock$/, '.pid');
  const saved = await readFile(registration, 'utf8');
  try {
    const observed = await processRecord(livePid);
    assert.ok(observed);
    const old = {
      ...observed,
      startedAtMs: observed.startedAtMs === null ? null : observed.startedAtMs - 2000,
      linuxStartTicks: observed.linuxStartTicks === null ? null : String(Number(observed.linuxStartTicks) - 1),
    };
    await writeFile(registration, JSON.stringify(old));
    if (process.platform === 'linux') assert.notEqual((await host.ensure()).socket, socket);
    else await assert.rejects(host.ensure(), /prior backend exit is unconfirmed/);
    assert.doesNotThrow(() => process.kill(livePid, 0));
  } finally {
    unrelated.kill('SIGKILL');
    await exited;
    await writeFile(registration, saved);
  }
});

test('audit 3: confirmed group stop includes a descendant that ignores SIGTERM', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { client } = await AppServerClient.connect(socket);
  t.after(() => client.close());
  const pid = Number((await client.request('test/descendant', {})).pid);
  assert.ok(pid > 0);
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch {} });
  await host.restart();
  const { stdout } = await exec('/bin/ps', ['-p', String(pid), '-o', 'stat=']).catch(() => ({ stdout: '' }));
  assert.ok(!stdout.trim() || stdout.trim().startsWith('Z'), 'descendant can no longer execute');
});

test('audit 4: independent inference and unknown capabilities are denied before forwarding', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { client } = await AppServerClient.connect(socket);
  t.after(() => client.close());
  for (const [method, params] of [
    ['review/start', {}], ['thread/realtime/start', {}], ['thread/compact/start', {}],
    ['future/generation', {}], ['thread/resume', { config: { 'review_model': 'fixture-model' } }],
  ] as const) {
    await assert.rejects(client.request(method, params), error => error instanceof RpcError && error.code === -32602);
  }
  assert.ok(!(await wireLog(client)).some(entry => ['review/start', 'thread/realtime/start', 'future/generation'].includes(entry.method)));
});

test('audit 4: resume refuses a persisted foreign provider before it can drain a native queue', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { client } = await AppServerClient.connect(socket);
  t.after(() => client.close());
  const { threadId } = await client.request('test/foreign-thread', {});
  await assert.rejects(client.request('thread/resume', { threadId }), /approved model and provider/);
  assert.ok(!(await wireLog(client)).some(entry => entry.method === 'thread/resume' && entry.params.threadId === threadId));
});

test('audit 4: native metadata bootstrap forwards only audited settings', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Bootstrap' });
  const { client } = await AppServerClient.connect(socket);
  t.after(() => client.close());
  const config = { features: { hooks: false, plugins: false } };
  await client.request('thread/resume', { threadId, config });
  await assert.rejects(client.request('thread/resume', { threadId, config: { features: { hooks: true } } }),
    error => error instanceof RpcError && error.code === -32602);
  await assert.rejects(client.request('model/list', { modelProvider: 'fixture-provider' }),
    error => error instanceof RpcError && error.code === -32602);
  assert.deepEqual(await client.request('account/bedrock/checkGovCloudRequirements', {}),
    { isGovCloud: false, shouldWarn: false });
  const seen = await wireLog(client);
  assert.deepEqual(seen.findLast(entry => entry.method === 'thread/resume')?.params.config, config);
  assert.ok(!seen.some(entry => entry.method === 'account/bedrock/checkGovCloudRequirements'));
});

test('audit 4: reroute latch survives supervisor recycle', async t => {
  const { host, opts } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Persistent block' });
  const { client } = await tui(t, socket, threadId);
  await assert.rejects(client.request('test/reroute', { threadId }));
  await host.recycle();
  await assert.rejects(new AppServerHost(opts).ensure(), /reroute outside/);
});

test('audit 5: TUI inputs never start a second turn while OAR is working', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Reverse order' });
  const oar = await open(t, host, threadId);
  const { client } = await tui(t, socket, threadId);
  assert.equal((await oar.deliver('OAR first')).landed, 'prompted');
  const queued = await client.request('turn/start', messages('TUI second', threadId));
  assert.equal(object(queued.turn).status, 'inProgress');
  const seen = await wireLog(client);
  assert.equal(seen.filter(entry => entry.method === 'turn/start').length, 1);
  assert.equal(seen.filter(entry => entry.method === 'thread/queue/add').length, 1);
});

test('audit 5: when_idle waits through a TUI start in flight and opens a new turn', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Wait for idle' });
  const oar = await open(t, host, threadId);
  const { client } = await tui(t, socket, threadId);
  await client.request('test/hold-start', {});
  const native = client.request('turn/start', messages('TUI first', threadId));
  await wireLog(client);
  let settled = false;
  const deferred = oar.deliver('When idle', { when: 'when_idle' }).finally(() => { settled = true; });
  await delay(150);
  const settledWhileBusy = settled;
  await client.request('test/release-start', {});
  const original = object((await native).turn).id;
  await client.request('test/finish', { threadId });
  assert.equal((await deferred).landed, 'prompted');
  assert.equal(settledWhileBusy, false);
  await until(() => oar.records().some(record => record.kind === 'frame' && record.body.type === 'turn/started' &&
    record.spanId !== original), 'OAR started a new turn after completion');
});

test('audit 6: native unsubscribe followed by idle resume does not replay the completed turn', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Unsubscribe' });
  const { client } = await tui(t, socket, threadId);
  await client.request('turn/start', messages('Before unsubscribe', threadId));
  await client.request('thread/unsubscribe', { threadId });
  await client.request('test/finish', { threadId });
  const oar = await open(t, host, threadId);
  await delay(75);
  assert.equal(oar.status().value.kind, 'idle');
  assert.equal((await oar.deliver('New turn')).landed, 'prompted');
});

test('audit 7: a queue edit by a second peer makes attribution unknown', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Queue edit' });
  const oar = await open(t, host, threadId);
  const { client } = await tui(t, socket, threadId);
  await client.request('turn/start', messages('Current turn', threadId));
  const queued = await oar.deliver('Original text', { when: 'after_turn' });
  assert.equal(queued.landed, 'queued');
  const submissions = await client.request('test/queue', { threadId });
  const first = (submissions.queue as JsonObject[])[0];
  await client.request('thread/queue/update', { threadId, queuedSubmissionId: first?.id, input: [{ type: 'text', text: 'Edited' }] });
  await client.request('test/finish', { threadId });
  const attribution = () => oar.records().map(inputAttribution).find(value => value?.clientId === queued.inputId);
  await until(() => !!attribution(), 'record includes drained queue input');
  assert.equal(attribution()?.source, 'unknown');
});

test('audit 8: explicit environment participates in launch identity without plaintext in the owner record', async t => {
  const { host, opts } = await setup(t, { MOCK_NEEDS_SEED: 'yes', MOCK_CANARY: 'fixture-private-setting' });
  const { socket } = await host.ensure();
  const changed = new AppServerHost({ ...opts, env: { MOCK_NEEDS_SEED: 'no' } });
  await assert.rejects(changed.ensure(), /different launch settings/);
  const files = await readdir(join(socket, '..'));
  const name = files.find(name => name.endsWith('.owner'));
  assert.ok(name);
  const owner = await readFile(join(socket, '..', name), 'utf8');
  assert.doesNotMatch(owner, /MOCK_CANARY|fixture-private-setting/);
});

test('audit 10: the deployed provenance record attributes the copied Orca modules to the fixed commit', async () => {
  const { readFile } = await import('node:fs/promises');
  const provenance = await readFile(new URL('../PROVENANCE.md', import.meta.url), 'utf8');
  for (const file of ['daemon-endpoint-ownership.ts', 'daemon-endpoint-probe.ts', 'daemon-pid-file-parse.ts', 'codex-shared-server-turns.ts']) {
    assert.ok(provenance.includes(file));
  }
  assert.ok(provenance.includes('833d887e'));
});


for (const canRead of [true, false]) {
  test('FIX-2 1: unanswered start ' + (canRead ? 'clears after native idle without history' : 'terminates when thread/read times out'), async t => {
    const { host } = await setup(t);
    const { socket } = await host.ensure();
    const { threadId } = await host.createThread({ name: 'Unanswered turn' });
    const { client } = await tui(t, socket, threadId);
    const { client: admin } = await AppServerClient.connect(socket);
    t.after(() => admin.close());
    await client.request('test/hold-start', {});
    const input = messages('Unanswered input', threadId);
    const pending = client.request('turn/start', input);
    void pending.catch(() => {});
    assert.ok((await wireLog(client)).some(packet => packet.params.clientUserMessageId === input.clientUserMessageId));
    client.close();
    await assert.rejects(pending);
    await delay(100);
    await admin.request('test/discard-start', {});
    const oar = await open(t, host, threadId);
    assert.equal(oar.status().value.kind, 'idle');
    if (!canRead) await admin.request('test/withhold-thread-read', {});
    try {
      const result = await Promise.race([
        oar.deliver('Start after native idle', { when: 'when_idle' }),
        delay(canRead ? 1800 : 6500, undefined, { ref: false }),
      ]);
      assert.ok(result, 'when_idle must settle before the caller deadline');
      assert.equal(result.landed, canRead ? 'prompted' : 'rejected');
      if (result.landed === 'rejected') {
        assert.match(result.reason, /could not confirm idle/i);
        const response = result.result?.response.body;
        assert.equal(object(object(response).native).code, -32074);
      }
    } finally {
      await oar.dispose();
    }
  });
}

test('FIX-2 2: attached manager can recycle after same-path executable replacement', async t => {
  const { opts, hosts } = await setup(t);
  const command = join(opts.cwd, 'codex-fixture');
  const script = '#!/bin/sh\nexec "' + mock + '" "$@"\n';
  await writeFile(command, script, { mode: 0o700 });
  const host = new AppServerHost({ ...opts, command });
  hosts.splice(0, hosts.length, host);
  await host.ensure();
  const pid = (await host.health())?.backendPid;
  await rename(command, command + '.old');
  await writeFile(command, script, { mode: 0o700 });
  try {
    await assert.rejects(new AppServerHost({ ...opts, command }).ensure(), /different launch settings/);
    assert.equal((await host.health())?.backendPid, pid);
    await host.recycle();
  } finally {
    await rename(command + '.old', command);
  }
});

test('FIX-2 3: unknown backend identity cannot authorize a stop', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { client } = await AppServerClient.connect(socket);
  t.after(() => client.close());
  const pid = (await client.request('test/withhold-process-identity', {})).pid;
  assert.ok(typeof pid === 'number' && pid > 0);
  const owner = JSON.parse(await readFile(socket.replace(/\.sock$/, '.owner'), 'utf8')) as { launchNonce: string };
  try {
    await assert.rejects(control(socket, '/stop', 'POST', 1500, owner.launchNonce), /unconfirmed/);
    assert.doesNotThrow(() => process.kill(pid, 0));
  } finally {
    try { process.kill(pid, 'SIGKILL'); } catch {}
    await until(() => {
      try { process.kill(pid, 0); return false; } catch { return true; }
    }, 'fixture backend exits for teardown');
  }
});

test('FIX-2 4: queue conversion keeps native user ID and shared client metadata', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Metadata' });
  const { client } = await tui(t, socket, threadId);
  await client.request('turn/start', messages('Running turn', threadId));
  const next = { ...messages('Queued turn', threadId), responsesapiClientMetadata: { source: 'fixture' } };
  await client.request('turn/start', next);
  const list = await client.request('thread/queue/list', { threadId });
  const [queued] = list.queuedSubmissions as JsonObject[];
  assert.equal(queued?.clientUserMessageId, next.clientUserMessageId);
  assert.deepEqual(queued?.responsesapiClientMetadata, next.responsesapiClientMetadata);
});

test('FIX-2 5: recycling removes the public socket still owned by the generation', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  await host.recycle();
  await assert.rejects(lstat(socket), { code: 'ENOENT' });
});

test('FIX-3 1: an active native read followed by an error never admits a second start', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Active without a started event' });
  const { client } = await tui(t, socket, threadId);
  const { client: admin } = await AppServerClient.connect(socket);
  t.after(() => admin.close());

  await admin.request('test/hold-start', {});
  const pending = client.request('turn/start', messages('Original input', threadId));
  void pending.catch(() => {});
  assert.equal((await wireLog(client)).filter(packet => packet.method === 'turn/start').length, 1);
  client.close();
  await assert.rejects(pending);
  await delay(100);
  await admin.request('test/release-start', {});
  const session = await open(t, host, threadId);
  assert.equal(session.status().value.kind, 'idle');
  await admin.request('test/read-then-fail', { threadId });

  const result = await session.deliver('Must not start', { when: 'when_idle' });
  assert.equal((await wireLog(admin)).filter(packet => packet.method === 'turn/start').length, 1);
  assert.equal(result.landed, 'rejected');
  assert.equal(object(object(result.result?.response.body).native).code, -32074);
});

for (const startsWhileWaiting of [false, true]) {
  test('FIX-3 2: when_idle expires ' + (startsWhileWaiting ? 'after a retry enters OAR waiting' : 'during the first OAR wait'), async t => {
    const { host } = await setup(t);
    const { socket } = await host.ensure();
    const { threadId } = await host.createThread({ name: 'Bounded when_idle' });
    const session = await open(t, host, threadId);
    const { client } = await tui(t, socket, threadId);
    if (startsWhileWaiting) await client.request('test/hold-start', {});
    const native = client.request('turn/start', messages('Original input', threadId));
    try {
      if (startsWhileWaiting) {
        await wireLog(client);
        assert.equal(session.status().value.kind, 'idle');
      } else {
        await native;
        await until(() => session.status().value.kind === 'running', 'OAR observed the active turn');
      }

      const waiting = session.deliver('Expired input', { when: 'when_idle' });
      if (startsWhileWaiting) {
        await until(() => session.records().some(record => record.kind === 'response' &&
          record.body.kind === 'rejected' && object(record.body.native).code === -32072), 'first attempt received guard busy');
        await client.request('test/release-start', {});
        await native;
        await until(() => session.status().value.kind === 'running', 'OAR became active after guard busy');
      }

      const result = await Promise.race([waiting, delay(16_500, undefined, { ref: false })]);
      assert.ok(result, 'caller receives a result at the 15s deadline');
      assert.equal(result.landed, 'rejected');
      assert.match(result.reason, /timed out/i);
      await client.request('test/finish', { threadId });
      await until(() => session.status().value.kind === 'idle', 'OAR receives the late completion');
      await delay(300);
      assert.equal((await wireLog(client)).filter(packet => packet.method === 'turn/start').length, 1);
    } finally {
      await session.dispose();
    }
  });
}

async function disconnectedStart(t: TestContext) {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Admission boundary' });
  const { client } = await tui(t, socket, threadId);
  const { client: admin } = await AppServerClient.connect(socket);
  t.after(() => admin.close());
  await admin.request('test/hold-start', {});
  const input = messages('Original input', threadId);
  const pending = client.request('turn/start', input);
  void pending.catch(() => {});
  assert.equal((await wireLog(client)).filter(packet => packet.method === 'turn/start').length, 1);
  client.close();
  await assert.rejects(pending);
  return { host, socket, threadId, admin, input };
}

for (const lateCompletion of [true, false]) {
  test('FIX-4: a held admission read cannot start an expired input after ' + (lateCompletion ? 'late completion' : 'a late idle notice'), async t => {
    const { host, threadId, admin } = await disconnectedStart(t);
    await admin.request('test/release-start', {});
    const session = await open(t, host, threadId);
    assert.equal(session.status().value.kind, 'idle');
    const inputId = randomUUID();
    const delivery = session.deliver('Expired input', { when: 'when_idle', inputId });
    await delay(12_750);
    await admin.request('test/defer-read', { threadId });
    const heldBy = Date.now() + 1000;
    while (!(await admin.request('test/read-held', {})).held && Date.now() < heldBy) await delay(20);
    assert.equal((await admin.request('test/read-held', {})).held, true);
    if (!lateCompletion) await admin.request('test/finish', { threadId, notify: false });

    const result = await Promise.race([delivery, delay(3300, undefined, { ref: false })]);
    assert.equal(result?.inputId, inputId);
    assert.equal(result?.landed, 'rejected');
    assert.match(result.reason, /timed out/i);
    assert.equal((await wireLog(admin)).filter(packet => packet.method === 'turn/start').length, 1);
    await admin.request(lateCompletion ? 'test/finish' : 'test/idle-notice', { threadId });
    await admin.request('test/release-read', {});
    await until(() => session.records().some(record => record.kind === 'response' &&
      record.body.kind === 'rejected' && object(record.body.native).code === -32075), 'the pending prompt is refused as expired');
    const expired = { ...messages('Still expired', threadId), clientUserMessageId: inputId };
    await assert.rejects(admin.request('turn/start', expired), error => error instanceof RpcError && error.code === -32075);
    const starts = (await wireLog(admin)).filter(packet => packet.method === 'turn/start');
    assert.equal(starts.filter(packet => packet.params.clientUserMessageId === inputId).length, 0);
    assert.equal(starts.length, 1);
  });
}

test('FIX-4: a disconnected client input ID stays duplicate_pending until native confirmation', async t => {
  const { socket, threadId, admin, input } = await disconnectedStart(t);
  const { client, notices } = await tui(t, socket, threadId);
  const thread = object((await admin.request('thread/read', { threadId })).thread);
  assert.equal(object(thread.status).type, 'idle');
  await assert.rejects(client.request('turn/start', input),
    error => error instanceof RpcError && error.code === -32076 && /duplicate_pending/.test(error.message));
  assert.equal((await wireLog(admin)).filter(packet => packet.method === 'turn/start').length, 1);
  await admin.request('test/release-start', {});
  await until(() => notices.some(notice => notice.method === 'item/started' &&
    object(object(notice.params).item).clientId === input.clientUserMessageId), 'native input confirms the pending start');
  await admin.request('test/finish', { threadId });
  const history = object((await admin.request('thread/read', { threadId, includeTurns: true })).thread).turns;
  assert.equal((history as JsonObject[]).length, 1);
  const retry = await client.request('turn/start', input);
  assert.equal(typeof object(retry.turn).id, 'string');
});
