import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, lstat, rename } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test, type TestContext } from 'node:test';
import { createRuntimeRegistry, UnsupportedOptionError, type Session } from '@botiverse/oar';
import { AppServerHost, CODEX_MODEL, codexTuiArgs, createCodexHostedRuntime } from '../src/index.ts';
import { control } from '../src/ownership.ts';
import { AppServerClient as NativeClient } from '../src/app-server-client.ts';
import { RpcError, object, type JsonObject } from '../src/protocol.ts';

const mock = fileURLToPath(new URL('./mock-app-server.ts', import.meta.url));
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
  const opts = { scope: 'alpha', cwd: root, codexHome: join(root, 'home'), stateDir: root, command: mock, env };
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

test('detached ownership is atomic across parents, keyed by scope and home, and a crashed backend restarts', async t => {
  const { host, opts, hosts } = await setup(t);
  const start = 'const { AppServerHost } = await import("./src/index.ts");\n' +
    'console.log(JSON.stringify(await new AppServerHost(JSON.parse(process.argv[1])).ensure()));';
  const args = ['--input-type=module', '-e', start, JSON.stringify(opts)];
  const results = await Promise.all([exec(process.execPath, args), exec(process.execPath, args)]);
  const recovered = await host.ensure();
  for (const result of results) assert.deepEqual(JSON.parse(result.stdout), recovered);
  const before = await host.health();
  const secondAccount = new AppServerHost({ ...opts, codexHome: join(opts.cwd, 'second') });
  const secondScope = new AppServerHost({ ...opts, scope: 'beta' });
  hosts.push(secondAccount, secondScope);
  assert.notEqual((await secondAccount.ensure()).socket, recovered.socket);
  assert.notEqual((await secondScope.ensure()).socket, recovered.socket);
  assert.ok(before?.backendPid);
  process.kill(before.backendPid, 'SIGKILL');
  await until(() => {
    try { process.kill(before.backendPid!, 0); return false; } catch { return true; }
  }, 'mock backend exits');
  assert.deepEqual(await host.ensure(), recovered);
  assert.notEqual((await host.health())?.backendPid, before.backendPid);
  await assert.rejects(new AppServerHost({ ...opts, sandbox: 'read-only' }).ensure(), /different launch settings/);
});

test('host creates and immediately names a resumable thread for the native TUI', async t => {
  const { host } = await setup(t);
  const thread = await host.createThread({ name: 'Named thread' });
  assert.equal(thread.resumable, true);
  const endpoint = await host.ensure();
  assert.deepEqual(codexTuiArgs(endpoint, thread.threadId),
    ['resume', '--remote', 'unix://' + endpoint.socket, '-m', CODEX_MODEL, thread.threadId]);
  const { client } = await tui(t, endpoint.socket, thread.threadId);
  const relevant = (await wireLog(client)).filter(entry =>
    entry.params.threadId === thread.threadId && entry.method !== 'thread/read');
  assert.deepEqual(relevant.map(entry => entry.method).slice(0, 2), ['thread/name/set', 'thread/resume']);
});

test('OAR and TUI share the native thread, steer, interrupt both ways, and reconnect', async t => {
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
  assert.ok(oar.records().some(record => record.kind === 'frame' && record.body.events.some(event =>
    event.kind === 'user_message' && event.turnId === activeId &&
    event.inputId === human.clientUserMessageId && event.input === 'TUI input')));
  assert.ok(!oar.records().some(record => record.kind === 'request' &&
    object(record.body).inputId === human.clientUserMessageId));

  assert.equal((await oar.deliver('Queue from OAR', { when: 'after_turn' })).landed, 'queued');
  assert.equal((await wireLog(client)).filter(entry => entry.method === 'thread/queue/add').length, 1);
  assert.equal((await oar.abort()).kind, 'accepted');
  await until(() => notices.some(notice => notice.method === 'turn/completed' &&
    object(object(notice.params).turn).id === activeId &&
    object(object(notice.params).turn).status === 'interrupted'), 'TUI receives OAR interrupt');
  await until(() => oar.status().value.kind === 'idle', 'OAR interrupt observed');

  const before = await host.health();
  await oar.dispose();
  assert.equal((await host.health())?.backendPid, before?.backendPid);
  const rejoined = await open(t, host, threadId);
  assert.equal(rejoined.id, threadId);
  assert.equal((await rejoined.deliver('Interrupt this OAR turn')).landed, 'prompted');
  await until(() => notices.filter(msg => msg.method === 'turn/started').length === 3, 'TUI sees new turn');
  const turn = object(object(notices.findLast(msg => msg.method === 'turn/started')?.params).turn);
  await client.request('turn/interrupt', { threadId, turnId: turn.id });
  await until(() => rejoined.records().some(record => record.kind === 'frame' && record.spanId === turn.id &&
    record.body.events.some(event => event.kind === 'turn_ended' && event.outcome.kind === 'aborted')), 'OAR receives TUI interrupt');

  await rejoined.dispose();
  assert.deepEqual(await host.restart(), endpoint);
  assert.notEqual((await host.health())?.backendPid, before?.backendPid);
  const restored = await open(t, host, threadId);
  assert.equal(restored.id, threadId);
  const { client: reader } = await AppServerClient.connect(endpoint.socket);
  t.after(() => reader.close());
  const history = object((await reader.request('thread/read', { threadId, includeTurns: true })).thread).turns;
  assert.ok(Array.isArray(history) && history.some(previous =>
    Array.isArray(object(previous).items) && (object(previous).items as JsonObject[]).some(item => item.clientId === sent.inputId)));
  assert.equal((await restored.deliver('OAR input after backend restart')).landed, 'prompted');
});

test('native app-server merges a second turn/start into the same active turn', async t => {
  const { host } = await setup(t);
  const endpoint = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Native concurrent input' });
  const oar = await open(t, host, threadId);
  const { client } = await tui(t, endpoint.socket, threadId);
  const first = await oar.deliver('OAR first');
  assert.equal(first.landed, 'prompted');
  const active = object(object(object(first.result.response.body).native).turn).id;
  const second = { ...messages('TUI second', threadId), responsesapiClientMetadata: { source: 'fixture' } };
  assert.equal(object((await client.request('turn/start', second)).turn).id, active);
  const starts = (await wireLog(client)).filter(entry => entry.method === 'turn/start');
  assert.equal(starts.length, 2);
  assert.deepEqual(starts[1]?.params.responsesapiClientMetadata, second.responsesapiClientMetadata);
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
});

test('Codex 0.174.0 TUI can list providers with empty params while provider writes stay blocked', async t => {
  const { host } = await setup(t);
  const endpoint = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Provider list' });
  const { client } = await tui(t, endpoint.socket, threadId);
  assert.equal((await client.request('modelProvider/list', {})).defaultProviderId, 'openai');
  const blocked = (error: unknown) => error instanceof RpcError && error.code === -32602;
  await assert.rejects(client.request('modelProvider/list', { modelProvider: 'openai' }), blocked);
  await assert.rejects(client.request('modelProvider/default/set', { providerId: 'other' }), blocked);
  await assert.rejects(client.request('modelProvider/config/write', {}), blocked);
  assert.deepEqual((await wireLog(client)).filter(({ method }) => method.startsWith('modelProvider/')),
    [{ method: 'modelProvider/list', params: {} }]);
});

test('a protected native resume admits only the registered route and hosted effort', async t => {
  const { host: fixture, opts, hosts } = await setup(t);
  const host = new AppServerHost({ ...opts, codexHome: join(fixture.cwd, '.codex'),
    env: { HOME: fixture.cwd }, effort: 'medium', permissionProfile: { id: 'fixture', args: ['-c', 'default_permissions="fixture"'] } });
  hosts.push(host);
  const { threadId } = await host.createThread({ name: 'Protected native TUI' });
  const { client } = await AppServerClient.connect((await host.ensure()).socket);
  t.after(() => client.close());
  const params = { threadId, model: CODEX_MODEL, modelProvider: null, sandbox: null, permissions: null,
    config: { model_reasoning_effort: 'medium', features: { hooks: false, plugins: false } }, excludeTurns: false };
  const opened = await client.request('thread/resume', params);
  assert.equal(object(opened.thread).id, threadId);
  assert.equal(object(opened.activePermissionProfile).id, 'fixture');
  const blocked = (error: unknown) => error instanceof RpcError && error.code === -32602;
  for (const override of [{ model: 'gpt-5.6-luna' }, { modelProvider: 'foreign' }, { sandbox: 'read-only' },
    { threadId: randomUUID() }, { config: { model_reasoning_effort: 'high' } },
    { config: { model_reasoning_effort: 'medium', model_provider: 'foreign' } }]) {
    await assert.rejects(client.request('thread/resume', { ...params, ...override }), blocked);
  }
  const resumes = (await wireLog(client)).filter(row => row.method === 'thread/resume');
  assert.equal(resumes.length, 2);
  assert.equal(resumes[1]?.params.modelProvider, 'openai');
  const input = messages('Native TUI standard turn', threadId);
  await assert.rejects(client.request('turn/start', { ...input, cyberAccessProgram: 'other' }), blocked);
  await client.request('turn/start', { ...input, cyberAccessProgram: 'standard' });
  const turns = (await wireLog(client)).filter(row => row.method === 'turn/start');
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.params.cyberAccessProgram, 'standard');
});

test('a supervisor never controls or removes another listener at its old socket', async t => {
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

test('model guard refuses to resume a thread saved with another provider', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  const { client } = await AppServerClient.connect(socket);
  t.after(() => client.close());
  const { threadId } = await client.request('test/foreign-thread', {});
  await assert.rejects(client.request('thread/resume', { threadId }), /approved model and provider/);
  assert.ok(!(await wireLog(client)).some(entry => entry.method === 'thread/resume' && entry.params.threadId === threadId));
});

test('off-model reroute blocks the backend and stays blocked after recycle', async t => {
  const { host, opts } = await setup(t);
  const { socket } = await host.ensure();
  const { threadId } = await host.createThread({ name: 'Persistent block' });
  const { client } = await tui(t, socket, threadId);
  await assert.rejects(client.request('test/reroute', { threadId }));
  assert.equal((await host.health())?.modelReroute, true);
  await host.recycle();
  await assert.rejects(new AppServerHost(opts).ensure(), /reroute outside/);
});

test('unknown backend identity cannot authorize a stop', async t => {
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

test('recycle removes the socket belonging to the exiting generation', async t => {
  const { host } = await setup(t);
  const { socket } = await host.ensure();
  await host.recycle();
  await assert.rejects(lstat(socket), { code: 'ENOENT' });
});
