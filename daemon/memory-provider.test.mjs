import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, readlinkSync,
  rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { execFileSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { inspect } from 'node:util';
import { projectCost } from '../cli/cost.mjs';
import { projectSessions } from '../cli/project.mjs';
import { projectStatus } from '../cli/status.mjs';
import { deliveryId } from '../inbox/message.mjs';
import { createSupervisor } from './supervisor.mjs';
const keyRef = 'loom-memory-extractor-deepseek';
const fixtureKey = 'synthetic-test-key';
const baseURL = 'http://127.0.0.1/fixture/v1';
const model = 'fixture-extractor';
const turnUsage = { input: 13, output: 7 };

function fakeProvider(t, { statusFor = () => 200, usage = turnUsage, proposals = () => [], networkError,
  beforeResponse } = {}) {
  const requests = [];
  const addresses = [];
  const networkAuth = [];
  async function handleRequest(req, res) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const status = statusFor(requests.length + 1);
    const auth = req.headers.authorization ?? req.headers['x-api-key'];
    const attempt = { path: req.url, method: req.method, headers: req.headers, raw, status };
    requests.push(attempt);
    const counts = typeof usage === 'function' ? usage(JSON.parse(raw), requests.length) : usage;
    const content = JSON.stringify({ proposals: proposals(requests.length) });
    if (beforeResponse) await beforeResponse(JSON.parse(raw));
    const anthropic = req.url.endsWith('/messages');
    const envelope = anthropic ? {
      id: 'msg-fixture', type: 'message', role: 'assistant', model, stop_reason: 'end_turn',
      content: [{ type: 'text', text: content }],
      usage: { input_tokens: counts.input, output_tokens: counts.output },
    } : {
      id: 'chatcmpl-fixture', object: 'chat.completion', model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: counts.input, completion_tokens: counts.output, total_tokens: counts.input + counts.output },
    };
    attempt.responseBody = JSON.stringify(status === 200 ? envelope : { error: { message: `Provider rejected ${auth}` } });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(attempt.responseBody);
  }
  async function fetch(input, init) {
    const wire = new Request(input, init);
    addresses.push(wire.url);
    assert.ok(wire.url.startsWith(baseURL + '/'), 'all HTTP must go to the configured fake provider');
    if (networkError) {
      const auth = wire.headers.get('authorization');
      networkAuth.push(auth);
      throw new TypeError('fetch failed', { cause: Object.assign(
        new Error(`Connection reset for ${auth}`), { code: 'ECONNRESET' }) });
    }
    const body = Buffer.from(await wire.arrayBuffer());
    const parsed = new URL(wire.url);
    const req = Object.assign(Readable.from([body]), {
      url: parsed.pathname + parsed.search,
      method: wire.method,
      headers: { ...Object.fromEntries(wire.headers), 'content-length': String(body.length) },
    });
    let statusCode = 200;
    let headers = {};
    const chunks = [];
    const res = {
      writeHead(code, nextHeaders = {}) { statusCode = code; headers = nextHeaders; return this; },
      end(chunk) { if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); },
    };
    await handleRequest(req, res);
    return new Response(Buffer.concat(chunks), { status: statusCode, headers });
  }
  t.mock.method(globalThis, 'fetch', fetch);
  return { requests, addresses, networkAuth, fetch };
}

function treeFiles(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true, throwIfNoEntry: false })?.flatMap(entry => {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) return [{ path, bytes: Buffer.alloc(0) }, ...treeFiles(root, path)];
    if (entry.isSymbolicLink()) return [{ path, bytes: readlinkSync(join(root, path), { encoding: 'buffer' }) }];
    return entry.isFile() ? [{ path, bytes: readFileSync(join(root, path)) }] : [];
  }) ?? [];
}

function fixture(t, { config = {}, runStage, fixtureCredential = () => fixtureKey, ...providerOptions } = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'lme-'));
  const project = join(root, 'project');
  const home = join(root, 'home');
  const env = { HOME: home, GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), XDG_CONFIG_HOME: join(home, '.config') };
  const savedEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let daemon;
  t.after(async () => {
    try { await daemon?.shutdown(); }
    finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
  mkdirSync(home);
  const provider = fakeProvider(t, providerOptions);
  const keyReads = [];
  const sessions = new Map();
  const prompts = [];
  const logs = [];
  const reports = [];
  const clock = () => Date.now();
  const policy = { delivery: { coalesceMs: 0 }, memory: { extractor: { format: 'openai', baseURL, model, keyRef, ...config } } };
  mkdirSync(join(project, '.project'), { recursive: true });
  writeFileSync(join(project, '.project/policy.json'), JSON.stringify(policy));
  writeFileSync(join(project, 'fixture.txt'), 'file-content-sentinel');

  async function open(row, _, resume) {
    const id = resume ?? randomUUID();
    const path = join(project, id + '.jsonl');
    writeFileSync(path, '', { flag: 'a' });
    let observer, active, seq = 0;
    const emit = (kind, fields = {}) => observer?.({ kind, ...fields, agentPath: [],
      sessionId: id, seq: seq++, receivedAt: clock(), spanId: active?.turnId });
    function finish(reply, { tools = false, inputTokens = 40 } = {}) {
      assert.ok(active, 'fixture turn was dispatched');
      const { input, inputId, turnId } = active;
      const timestamp = new Date(clock()).toISOString();
      const event = payload => ({ timestamp, type: 'event_msg', payload: { turn_id: turnId, ...payload } });
      const transcript = [event({ type: 'task_started' }), event({ type: 'user_message', message: input }),
        { timestamp, type: 'token_usage_record', payload: { turn_id: turnId, response_id: turnId,
          usage: { input_tokens: inputTokens, output_tokens: 10 } } }];
      if (tools) {
        const tool = { callId: 'read-fixture', toolName: 'read_file' };
        const output = 'tool-output-sentinel file-content-sentinel';
        emit('tool_call_started', { ...tool, input: { path: 'fixture.txt', metadata: 'tool-argument-sentinel' } });
        emit('tool_call_ended', { ...tool, output, exitCode: 0 });
        transcript.push(...[
          { type: 'function_call', name: tool.toolName, call_id: tool.callId, arguments: '{"path":"fixture.txt"}' },
          { type: 'function_call_output', call_id: tool.callId, output },
        ].map(payload => ({ timestamp, type: 'response_item', payload })));
      }
      transcript.push(event({ type: 'task_complete', last_agent_message: reply }));
      appendFileSync(path, transcript.map(record => JSON.stringify(record) + '\n').join(''));
      emit('text_delta', { phase: 'final_answer', text: reply });
      emit('turn_ended', { inputId, outcome: { kind: 'completed' } });
      active = undefined;
      return turnId;
    }
    sessions.set(row.addr, { finish });
    return {
      id, records: () => [], nativeSessionFile: async () => path,
      events(fn) { observer = fn; return () => { observer = undefined; }; },
      status: () => ({ value: active ? { kind: 'running', sinceSeq: active.seq, lastEventAt: clock() } : { kind: 'idle' } }),
      async prompt(input, { inputId = deliveryId(input) } = {}) {
        const requestId = randomUUID();
        active = { input, inputId, turnId: randomUUID(), seq };
        prompts.push({ addr: row.addr, input });
        emit('turn_started', { requestId, input });
        emit('turn_active', { inputId: active.inputId });
        return { kind: 'accepted', requestId, seq: seq - 1 };
      },
      async dispose() { emit('exited'); },
    };
  }

  // Proposed injection seams for the two external dependencies and the HTTP transport.
  const start = () => createSupervisor(project, { now: clock, sessionOptions: { open },
    report: message => logs.push(message), externalNotification: async (...args) => { reports.push(args); },
    memoryExtractorOptions: { fetch: provider.fetch, runStage, readKeychain(service, account) {
      keyReads.push([service, account]);
      assert.deepEqual([service, account], [keyRef, 'loom']);
      return fixtureCredential();
    } },
  });
  daemon = start();
  async function restart() {
    await daemon.shutdown();
    sessions.clear();
    daemon = start();
    await tick();
  }
  async function tick() {
    for (let i = 0; i < 3; i++) {
      await daemon.tick();
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  async function spawn(role, prompt, caller, options = {}) {
    const { session: { addr } } = await daemon.handle('spawn', { role, project, cwd: project,
      cli: 'codex', model: 'fixture-main', effort: 'high', mode: 'headless', prompt,
      task: role === 'worker' ? 'FIXTURE' : undefined, wave: 'ROOT', ...options }, caller);
    await tick();
    return addr;
  }
  const finishTurn = (addr, reply, options) => sessions.get(addr).finish(reply, options);
  async function finish(addr, reply, options) {
    const turnId = finishTurn(addr, reply, options);
    await tick();
    return turnId;
  }
  async function send(addr, text) {
    const receipt = await daemon.handle('send', { target: addr, text, mode: 'queue' }, undefined, { external: true });
    await tick();
    return receipt;
  }
  const read = path => readFileSync(join(project, path), 'utf8');
  function initGit() {
    const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: project, stdio: 'pipe' });
    git('init', '-q');
    git('-c', 'user.name=Loom fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--allow-empty', '-qm', 'Gate fixture candidate');
  }
  return { root, project, get daemon() { return daemon; }, ...provider, keyReads, logs, reports, prompts,
    tick, restart, spawn, finish, finishTurn, send, read, initGit,
    cost: () => projectCost(project, projectSessions(project), { now: clock() }),
    status: () => projectStatus(project, { now: clock() }) };
}

function assertNoFixtureKey(label, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(inspect(value, {
    depth: null, maxStringLength: null, maxArrayLength: null, getters: true,
  }));
  assert.ok(!bytes.includes(fixtureKey), `synthetic extractor credential found in ${label}`);
}

for (const scenario of [200, 401, 503, 'network error']) {
  test(`5e key stays out of state, diagnostics and the gate packet after ${scenario}`, async t => {
    const f = fixture(t, { networkError: scenario === 'network error', statusFor: () => scenario });
    f.initGit();
    const leader = await f.spawn('leader', 'Check fixture credential handling.');
    await f.spawn('auditor', 'Review fixture credential handling.');
    const responses = [];
    async function observe(command) {
      try {
        const result = await command();
        responses.push(result);
        return result;
      } catch (error) {
        responses.push(error);
      }
    }
    await observe(() => f.finish(leader, 'Fixture turn complete.'));
    await observe(() => f.tick());
    await observe(() => f.status());
    await observe(() => f.cost());
    await observe(() => f.daemon.handle('state', { target: leader }, leader));
    const packet = await observe(() => f.daemon.handle('gate-pack', {
      gate: 'KEY-CHECK', question: 'Review extraction diagnostics. '.repeat(20),
    }, leader));
    await observe(() => f.tick());
    assertNoFixtureKey('command responses and errors', responses);
    assertNoFixtureKey('daemon logs and reports', [f.logs, f.reports]);
    for (const { path, bytes } of treeFiles(f.root)) {
      assertNoFixtureKey('a state path', path);
      assertNoFixtureKey('a state file or symlink', bytes);
    }
    assert.ok(packet?.path && packet.fullPath, 'both gate packet files must exist');
    for (const path of [packet.path, packet.fullPath]) assertNoFixtureKey('gate packet', readFileSync(path));
    assert.equal(f.addresses.length, 1, 'one eligible turn attempted the provider');
    assert.ok(f.keyReads.length > 0, 'the attempt used the synthetic key reader');
    if (scenario === 'network error') {
      assert.equal(f.requests.length, 0, 'connection failed before an HTTP response could be received');
      assert.ok(f.networkAuth[0] === `Bearer ${fixtureKey}`, 'the failing connection had fixture authentication');
    } else {
      assert.equal(f.requests.length, 1);
      const [attempt] = f.requests;
      assert.equal(attempt.status, scenario);
      assert.ok(attempt.headers.authorization === `Bearer ${fixtureKey}`, 'fake service received the fixture key');
      if (scenario !== 200) assert.ok(attempt.responseBody.includes(fixtureKey), 'provider error deliberately echoed authentication');
    }
  });
}


test('提取器调用指标从 daemon 持久化回合进入 cost 和 status', async t => {
  const f = fixture(t, { config: { format: 'anthropic' } });
  const leader = await f.spawn('leader', '核对项目证据。');
  await f.finish(leader, '已核对发布签名。', { tools: true });
  const [attempt] = f.requests;
  assert.equal(f.requests.length, 1);
  assert.equal(attempt.path, '/fixture/v1/messages');
  assert.equal(attempt.headers['x-api-key'], fixtureKey);
  assert.match(attempt.raw, /read_file/u);
  assert.doesNotMatch(attempt.raw, /tool-output-sentinel|tool-argument-sentinel|file-content-sentinel/u);
  for (const { memoryExtractor } of [f.cost(), await f.status()]) {
    assert.equal(memoryExtractor.calls, 1);
    assert.equal(memoryExtractor.tokens, 20);
  }
  await f.restart();
  assert.equal(f.requests.length, 1);
  assert.equal(f.cost().memoryExtractor.calls, 1);
});
