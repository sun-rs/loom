import assert from 'node:assert/strict';
import fs, { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { statusTui } from '../cli/status-tui.mjs';
import { deliveryId, payloadDigest, wireText } from '../inbox/message.mjs';
import { inbox } from '../inbox/engine.mjs';
import { publish } from '../inbox/store.mjs';
import { roleCore, skillRoot } from '../lib/role-skill.mjs';
import { estimateTokens } from '../lib/agent-memory/lib/token-budget.mjs';
import { hostToolDenial } from '../lib/host-tool-guard.mjs';
import { legacyMemoryLibrary } from '../lib/project-memory-library.mjs';
import { printStatusSummary } from '../cli/status-summary.mjs';
import { createAgentState } from '../lib/agent-state/index.mjs';
import { oscEvent } from '../lib/agent-state/state.mjs';
import { agentStateDirectory } from './agent-status.mjs';
import { createSupervisor } from './supervisor.mjs';
import { projectDelivery } from './delivery-service.mjs';
import { hostWorkerEnvironment } from './host-worker.mjs';
import { projectIndex, socketPath } from '../cli/project.mjs';
import { readArtifacts } from '../cli/artifacts.mjs';
import { recordSeniorToolDenial } from '../lib/senior-tool-guard.mjs';
import { seniorToolEvents, seniorToolLog } from './senior-tools.mjs';
import { authorizeSocketCommand, socketCapabilities } from './socket-auth.mjs';
import { projectNotifications } from './notifications.mjs';
import { rulingsVersion } from './state-gate.mjs';
import { withClaudeTranscriptStops } from '../relay/sources.mjs';
import { openStore as openReminderStore } from '../lib/agent-reminders/store.mjs';

function fixture(t, options) {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loomd-test-'));
  const supervisors = new Set();
  t.after(async () => {
    try { await Promise.all([...supervisors].map(stop => stop())); }
    finally { rmSync(project, { recursive: true, force: true }); }
  });
  mkdirSync(join(project, '.project'));
  const agyDir = join(project, '.project', 'agy');
  mkdirSync(agyDir);
  const agyProfile = { cli: 'agy', accountRef: 'fixture-agy', configDir: agyDir, models: ['model'], authAccount: 'target@example.test' };
  const policy = settings => writeFileSync(join(project, '.project/policy.json'), JSON.stringify({ ...settings,
    accounts: { profiles: [agyProfile], ...settings.accounts } }));
  policy({ preferred: [], deny: [] });
  const sessions = new Map();
  const prompts = [];
  const resumes = [];
  const read = part => JSON.parse(readFileSync(join(project, '.project', part), 'utf8'));

  async function open(row, _, resume, capability) {
    if (row.role === 'worker' && options?.failWorkerLaunch) throw new Error('fixture worker launch failed');
    if (resume) resumes.push(resume);
    const id = resume ?? randomUUID();
    const path = join(project, `.project/${id}.jsonl`);
    writeFileSync(path, '', { flag: 'a' });
    let seq = 0;
    let nativeStep = 0;
    let observer;
    let active;
    const records = [];
    const nativeStops = [];
    const session = {
      id,
      records: () => records,
      status: () => ({ value: active ? { kind: 'running', sinceSeq: active.sinceSeq, lastEventAt: active.at } : { kind: 'idle' } }),
      events: notify => { observer = notify; return () => { observer = undefined; }; },
      nativeSessionFile: async () => path,
      async dispose() { await options?.beforeDispose?.(row); emit('exited'); },
      async prompt(input, { inputId = deliveryId(input) } = {}) {
        const bodyId = deliveryId(input);
        const requestId = randomUUID();
        active = { input, inputId, sinceSeq: seq, spanId: randomUUID(), at: Date.now() };
        prompts.push({ addr: row.addr, input });
        emit('turn_started', { requestId, input });
        if (row.cli === 'agy') emit('tool_call_started', { callId: 'fixture-call' });
        else emit('turn_active', { inputId });
        if (bodyId !== inputId) emit('user_message', { input, inputId: bodyId });
        const prompt = input.replace(/\n\n\[agent-delivery:[^\]]+\]$/, '').split('\n').slice(1).join('\n').split('\n\n## Loom task conventions', 1)[0]
          .split('\n\n## Startup request\n').at(-1);
        const body = prompt;
        if (!input.includes('HANDOVER-ACK') && !/^(?:Loom Super message\n\n)?HOLD/.test(body) &&
            !(row.role === 'auditor' && body.startsWith('Read gate packet') && body.includes('人工抽查')) &&
            (row.role !== 'leader' || body.includes('波次') || body.includes('续作批次') || body.endsWith('replacement')) &&
            (row.task != null || body.startsWith('RETURN '))) {
          finish(body.startsWith('RETURN ') ? body.slice(7) :
            row.role === 'auditor' && /^(?:Read gate packet|Loom red escalation)/.test(body) ?
              options?.auditVerdict?.(project, body) ?? '合入批准，候选已核对。' : row.task);
        }
        return { kind: 'accepted', requestId, seq: seq - 1 };
      },
      async abort() {
        emit('turn_ended', { outcome: { kind: 'aborted' } });
        active = undefined;
        return { kind: 'accepted', requestId: randomUUID(), seq: seq - 1 };
      },
    };
    if (options?.steer !== undefined) session.steer = async (input, { inputId }) => {
      assert.match(input, new RegExp('\\[agent-delivery:' + inputId + '\\]$'));
      options.steer.push(inputId);
      emit('user_message', { inputId: options.confirmSteer ? inputId : randomUUID() });
      return { kind: 'accepted', requestId: randomUUID(), seq: seq - 1 };
    };
    function emit(kind, data = {}, receivedAt = Date.now()) {
      observer?.({ kind, ...data, agentPath: [], sessionId: id, seq: seq++, receivedAt, spanId: active?.spanId });
    }
    function finish(body, outcome = { kind: 'completed' }, at = Date.now()) {
      if (row.cli === 'codex') {
        const timestamp = new Date(at).toISOString();
        const turn_id = active.spanId;
        const rows = [{ type: 'task_started', turn_id }, { type: 'task_complete', turn_id, last_agent_message: body }];
        appendFileSync(path, rows.map(payload => JSON.stringify({ type: 'event_msg', timestamp, payload }) + '\n').join(''));
      } else if (row.cli === 'agy') {
        const rows = [
          { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: active.input },
          { source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: body },
        ];
        appendFileSync(path, rows.map(value =>
          JSON.stringify({ ...value, step_index: nativeStep++, created_at: new Date().toISOString() }) + '\n').join(''));
      } else if (row.cli === 'opencode') {
        nativeStops.push({ session_id: id, deliveryId: active.inputId, hook_event_name: 'Stop', last_assistant_message: body });
      }
      emit('text_delta', { phase: 'final_answer', text: body }, at);
      emit('turn_ended', { inputId: active.inputId, outcome }, at);
      active = undefined;
    }
    function check(command, duration, exitCode, end = Date.now()) {
      const callId = randomUUID();
      emit('tool_call_started', { callId, toolName: 'exec_command', input: { cmd: command } }, end - duration);
      emit('tool_call_ended', { callId, toolName: 'exec_command', exitCode }, end);
    }
    const context = tokens => emit('usage', { usage: { context: { tokens, contextWindow: 300_000 } } });
    const compact = () => {
      emit('compaction_started');
      emit('compaction_ended', { outcome: 'completed' });
    };
    function question(text, at) {
      const requestId = randomUUID();
      records.push({ kind: 'request', id: requestId, body: { native: { questions: [
        { question: text, options: ['one', 'two'] },
      ] } } });
      emit('app_request', { requestId, type: 'item/tool/requestUserInput' }, at);
      return () => emit('app_answered', { requestId });
    }
    sessions.set(row.addr, { finish, check, context, compact, emit, session, question, capability, nativeStops, loseEnd: () => { active = undefined; } });
    return session;
  }

  const daemon = () => {
    const supervisor = createSupervisor(project, { report: () => {}, externalNotification: async () => {},
      accountOptions: { autoRefresh: { enabled: false } }, reminderOptions: { repeatMs: [] },
      ...options, sessionOptions: { open, exportOpenCode: async row => ({ events: sessions.get(row.addr).nativeStops }), ...options?.sessionOptions } });
    let closing;
    const shutdown = () => closing ??= supervisor.shutdown().finally(() => supervisors.delete(shutdown));
    supervisors.add(shutdown);
    return { ...supervisor, shutdown, handle: (command, args, caller, identity = { external: !caller }) =>
      supervisor.handle(command, args, caller, identity) };
  };
  const spawn = (d, role, task, parent, fields = {}) => d.handle('spawn', {
    role, task, wave: role === 'worker' ? 'W' : 'ROOT', cli: 'codex', model: 'model', effort: 'high',
    cwd: project, project, mode: 'headless', prompt: fields['handover-from'] ? nextWork : 'start', ...fields,
  }, parent);
  const barrier = (d, task, parent, fields = {}) => spawn(d, 'worker', task, parent,
    { deliver: 'barrier', barrier: fields.wave ?? 'W', ...fields });
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: project, encoding: 'utf8' }).trim();
  return { daemon, spawn, barrier, read, policy, git, sessions, prompts, resumes, project };
}

for (const scenario of ['normalized acknowledgement', 'verified business turn', 'delivery grace', 'retiring write fence', 'the verified Claude slot']) {
  test(`role-name rotation uses ${scenario}`, async t => {
    let advance = 0;
    let keepOld = false;
    let old;
    const f = fixture(t, { now: () => Date.now() + advance, beforeDispose(row) {
      if (keepOld && row.addr === old?.addr) throw Object.assign(new Error('Close outcome unknown'), { code: 'close-unknown' });
    } });
    const claude = scenario === 'the verified Claude slot';
    const profiles = ['first', 'second'].map(accountRef => ({ cli: 'claude', accountRef,
      configDir: join(f.project, accountRef), models: ['model'], expectedEmail: accountRef + '@example.test' }));
    const select = accountRef => f.policy({ accounts: { profiles, activeProfiles: { claude: accountRef } } });
    if (claude) {
      const previousHome = process.env.HOME;
      process.env.HOME = join(f.project, 'home');
      t.after(() => { process.env.HOME = previousHome; });
      const entry = join(process.env.HOME, '.local/bin/claude');
      mkdirSync(dirname(entry), { recursive: true });
      writeFileSync(entry, `#!/bin/sh
[ "$*" = "auth status --json" ] || exit 1
printf '{"loggedIn":true,"authMethod":"claude.ai","email":"%s@example.test"}\\n' "\${CLAUDE_CONFIG_DIR##*/}"
`, { mode: 0o700 });
      for (const { configDir } of profiles) mkdirSync(configDir);
      select('first');
    }
    const d = f.daemon();
    ({ session: old } = await f.spawn(d, 'leader', 'OLD', undefined, { prompt: 'HOLD startup', ...(claude && { cli: 'claude' }) }));
    await d.tick();
    f.sessions.get(old.addr).finish('Ready.');
    await d.tick();
    await assert.rejects(d.handle('rotate', { target: 'leader' }, old.addr), { code: 'invalid-arguments' });
    if (claude) select('second');
    const pending = d.handle('rotate', { target: 'leader' }).catch(error => ({ error }));
    if (scenario === 'delivery grace') advance = 16 * 60_000;
    for (let i = 0; i < 12 && f.sessions.size === 1; i++) {
      await nextTurn();
      await d.tick();
    }
    assert.equal(f.sessions.size, 2, (await Promise.race([pending, nextTurn()]))?.error?.message);
    const next = [...f.sessions.keys()].find(addr => addr !== old.addr);
    if (claude) {
      const [previous, successor] = [old.addr, next].map(addr => f.read(`loomd/sessions/${addr}.json`));
      for (const key of ['accountRef', 'accountDir', 'claudeConfigDir', 'claudeIdentity']) assert.equal(successor[key], previous[key], key);
    }
    for (let i = 0; i < 8 && !f.prompts.some(item => item.addr === next); i++) await d.tick();
    const wire = f.prompts.find(item => item.addr === next).input;
    const ack = wire.match(/^HANDOVER-ACK [a-f0-9]+$/m)[0];
    assert.equal((await d.handle('state', { target: 'leader' })).addr, old.addr);
    assert.equal(d.liveCaller(next), undefined);
    keepOld = scenario === 'retiring write fence';
    const digest = wire.match(/^Brief SHA-256: ([a-f0-9]{64})$/m)[1];
    f.sessions.get(next).finish(scenario === 'verified business turn' ?
      `Brief SHA-256: ${digest}\nRulings SHA-256: ${rulingsVersion(f.project)}\nDONE reviewed rotation readiness` : `Received.\n> **${ack.toLowerCase()}**。`);
    await d.tick();
    const result = await pending;
    assert.equal(result.rotation?.action, keepOld ? 'reconcile' : 'rotated', result.error?.message ?? JSON.stringify(result.rotation));
    assert.equal((await d.handle('state', { target: 'leader' })).addr, next);
    assert.equal(d.liveCaller(old.addr), undefined);
    assert.equal(d.liveCaller(next)?.addr, next);
    if (keepOld) {
      assert.equal(result.rotation.state, 'retiring');
      await assert.rejects(d.handle('send', { target: next, text: 'HOLD stale write' }, old.addr), { code: 'permission-denied' });
      await assert.rejects(d.handle('rotation-policy', { action: 'scope', phase: 'P' }, old.addr), { code: 'permission-denied' });
      assert.match(recordSeniorToolDenial(seniorToolLog(f.project, old.addr), f.project, old.cwd, 'Write',
        { file_path: join(old.cwd, 'proof.md') }), /写入和新决策已冻结/);
      const sent = await d.handle('send', { target: old.addr, text: 'HOLD route to incumbent', mode: 'queue' });
      await d.tick();
      assert.equal(f.prompts.find(item => deliveryId(item.input) === sent.id)?.addr, next);
      keepOld = false;
      assert.equal((await d.handle('rotate', { target: 'leader' })).rotation.action, 'rotated');
    }
    const status = await d.handle('state', { target: old.addr });
    assert.equal(status.state, 'exited');
  });
}

test('role budget records default shadow rotation once without a wake or successor', async t => {
  const diagnostics = [];
  let advance = 0;
  const f = fixture(t, { report: line => diagnostics.push(line), now: () => Date.now() + advance });
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'OLD', undefined, { prompt: 'HOLD startup' });
  await d.tick();
  const runtime = f.sessions.get(leader.addr);
  const transcript = await runtime.session.nativeSessionFile();
  appendFileSync(transcript, [1, 2, 3].map(offset =>
    JSON.stringify({ type: 'compacted', timestamp: new Date(Date.now() + offset).toISOString() }) + '\n').join(''));
  runtime.finish('Ready.');
  advance = 31_000;
  await d.tick();
  await d.tick();
  const { notifications } = await d.handle('notifications', { history: true });
  const shadow = notifications.filter(event => event.type === 'rotation-shadow');
  assert.equal(shadow.length, 1, diagnostics.join('\n'));
  assert.equal(shadow[0].status, 'warning');
  assert.equal(shadow[0].reason, 'compaction-pressure');
  assert.equal(shadow[0].logOnly, true);
  assert.equal(f.sessions.size, 1);
  assert.equal(f.prompts.length, 1);
});

test('module overflow is journaled and the next ordinary delivery drains it', async t => {
  const log = [];
  const f = fixture(t, { report: line => log.push(line) });
  mkdirSync(join(f.project, '.project/loomd'), { recursive: true });
  const notices = projectNotifications(f.project);
  for (const type of ['needs-decision', 'blocked-escalation', 'delivery-uncertain']) {
    notices.add({ id: type, project: f.project, type, at: Date.now(), text: type });
  }
  const d = f.daemon();
  t.after(d.shutdown);
  const { session } = await f.spawn(d, 'super', 'S');
  for (let i = 0; i < 3; i++) await d.tick();
  const inbox = () => f.read('inbox/state.json').messages;
  const original = inbox().find(message => message.projectEvents?.includes('delivery-uncertain'));
  assert.deepEqual(original.skillModules, ['needs-decision', 'escalation']);
  assert.deepEqual(original.skillDeferred, ['delivery-uncertain']);
  assert.match(original.wireBody, /另有模块 delivery-uncertain 未附/);
  assert.equal(log.filter(line => line.includes(`modules deferred for ${original.id}`)).length, 1);
  for (const expected of [['delivery-uncertain'], undefined]) {
    const { id } = await d.handle('send', { target: session.addr, mode: 'queue', text: 'ordinary turn' });
    await d.tick();
    const message = inbox().find(item => item.id === id);
    assert.deepEqual(message.skillModules, expected);
    assert.deepEqual(message.skillDeferred, []);
  }
});

test('continuing a blocked Worker records and rechecks the resume baseline', async t => {
  const f = fixture(t);
  f.git('init', '-q');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '--allow-empty', '-qm', 'baseline');
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: worker, deliveryId: startup } = await f.spawn(d, 'worker', 'RESUME', leader.addr,
    { prompt: 'RETURN BLOCKED RESUME\nMissing approval.' });
  for (let i = 0; i < 3; i++) await d.tick();
  const messages = () => f.read('inbox/state.json').messages;
  const prior = messages().find(message => message.id === startup);
  assert.match(prior.completion.body, /^BLOCKED RESUME/);
  mkdirSync(join(f.project, '.project/evidence'), { recursive: true });
  writeFileSync(join(f.project, '.project/evidence/phase3-denial.json'), JSON.stringify({
    addr: worker.addr, endedAt: prior.completion.at, verification: { sandboxDenials: 1 },
  }));
  const { id } = await d.handle('send', { target: worker.addr, mode: 'queue', text: 'HOLD approval granted' }, leader.addr);
  await d.tick();
  const resumed = messages().find(message => message.id === id);
  assert.deepEqual(resumed.skillModules, ['worker-resume', 'worker-denied']);
  assert.match(resumed.wireBody, /续作基线.*\[loom-skill:worker-resume\]/s);
  const check = await d.handle('worker-check', {}, worker.addr);
  assert.deepEqual([check.firstReportCheck.source, check.firstReportCheck.deliveryId], ['resume', id]);
  writeFileSync(join(f.project, 'changed.txt'), 'unexpected WIP');
  await assert.rejects(d.handle('worker-check', {}, worker.addr), { code: 'worker-first-report-mismatch' });
});

test('an authenticated Auditor can attach reject routing through an active send', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await d.tick();
  f.sessions.get(leader.addr).finish('DONE');
  const { id } = await d.handle('send', { target: 'leader', mode: 'queue', text: 'REJECT\nCARD-7 loses its evidence.' }, auditor.addr);
  await d.tick();
  const delivered = f.read('inbox/state.json').messages.find(message => message.id === id);
  assert.match(delivered.wireBody, /\[loom-skill:reject-routing\]/);
});

test('only Leader and Auditor get a bounded project memory block on spawn', async t => {
  const f = fixture(t);
  writeFileSync(join(f.project, 'proof.txt'), 'proof');
  writeFileSync(join(f.project, '.project/charter.md'), '## 红线\n- Require approval\n');
  writeFileSync(join(f.project, '.project/rulings.md'), '## 1\n> Record decisions\n');
  for (let n = 0; n < 6; n++) {
    legacyMemoryLibrary(f.project).writeMemory({ id: `fact-${n}`, scope: 'project', owner: 'leader', source: 'proof.txt',
      verified: '2025-01-01', title: '记'.repeat(125) + n, body: 'Confirmed.' });
  }
  const daemon = f.daemon();
  const { session: leader } = await f.spawn(daemon, 'leader', 'L');
  const { session: auditor } = await f.spawn(daemon, 'auditor', 'A');
  const { session: worker } = await f.spawn(daemon, 'worker', 'W', leader.addr);
  await daemon.tick();
  for (const { addr, role } of [leader, auditor]) {
    const prompt = f.prompts.find(item => item.addr === addr).input;
    assert.ok(prompt.endsWith('\n\n## Startup request\nstart'));
    assert.ok(prompt.includes(roleCore(role)));
    const memory = prompt.slice(0, prompt.indexOf('## Loom role guidance'));
    assert.ok(estimateTokens(memory) <= 400);
    assert.match(memory, /charter\.md.*Require approval.*rulings\.md.*items\/fact-0\.md/s);
    assert.doesNotMatch(memory, /fact-5\.md/);
  }
  const auditorPrompt = f.prompts.find(item => item.addr === auditor.addr).input;
  assert.match(auditorPrompt, /每次定点读原件或 diff ≤200 行/);
  assert.match(auditorPrompt, /测试、构建、广域搜索与施工交 Worker/);
  assert.doesNotMatch(f.prompts.find(item => item.addr === worker.addr).input, /项目记忆|memory\/items/);
});

async function cliFor(t, f, daemon, caller, { external = false } = {}) {
  const state = mkdtempSync(join(realpathSync(tmpdir()), 'loom-cli-auth-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const capabilities = socketCapabilities(f.project, { XDG_STATE_HOME: state });
  const capability = caller ? capabilities.ensureSession(caller).token : '';
  const server = createServer(socket => socket.once('data', async body => {
    const request = JSON.parse(body);
    try {
      const d = daemon();
      const actor = capabilities.identify(request.capability, d.liveCaller);
      authorizeSocketCommand(request.command, request.args, actor);
      socket.end(JSON.stringify({ ok: true, ...await d.handle(request.command, request.args, actor?.addr, { external: actor?.external }) }));
    }
    catch (error) { socket.end(JSON.stringify({ ok: false, error: { code: error.code, message: error.message } })); }
  })).listen(socketPath(f.project));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const loom = new URL('../bin/loom', import.meta.url);
  const runAs = (asCaller, ...args) => promisify(execFile)(process.execPath, [loom.pathname, ...args], {
    env: { ...process.env, LOOM_PROJECT: f.project, LOOM_ADDR: asCaller ?? '',
      LOOM_CAPABILITY: asCaller ? capabilities.ensureSession(asCaller).token : external ? undefined : '',
      LOOM_EXTERNAL_SUPER: external ? '1' : '', XDG_STATE_HOME: state, HC_TERMINAL_ID: '' },
  });
  return Object.assign((...args) => runAs(caller, ...args), { as: runAs });
}

test('senior overrides cap output, keep reasons, and permit emergency retries past the gate budget', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance, failWorkerLaunch: true });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const cli = await cliFor(t, f, () => d, leader.addr);
  await d.tick();
  const command = '/usr/bin/seq 1 65';
  writeFileSync(join(f.project, 'sample.txt'), 'line1\nline2\n');
  const target = ['--file', 'sample.txt', '--lines', '1-65'];
  const retry = (...flags) => cli('senior-tool', ...target, '--reason', 'inspect candidate during this exception', ...flags, '--', `/usr/bin/seq  "1" '65'`);
  const requiresDenial = error => JSON.parse(error.stdout).error.code === 'senior-override-needs-denial';
  await assert.rejects(retry('--json'), requiresDenial);
  const log = seniorToolLog(f.project, leader.addr);
  const receipt = recordSeniorToolDenial(log, f.project, f.project, 'Bash', { command });
  assert.equal(receipt.includes('\n'), false);
  assert.match(receipt, /^禁止：.+；改为：.+$/);
  await assert.rejects(cli('senior-tool', '--json', '--reason', 'inspect candidate during this exception', '--', command),
    error => JSON.parse(error.stdout).error.code === 'invalid-arguments');
  await assert.rejects(cli('senior-tool', '--json', '--file', 'sample.txt', '--lines', '1-201', '--reason', 'inspect candidate during this exception', '--', command),
    error => JSON.parse(error.stdout).error.code === 'senior-override-range-exceeded');
  for (const reason of ['', 'probe', 'true', 'just checking']) {
    await assert.rejects(cli('senior-tool', '--json', ...target, '--reason', reason, '--', command),
      error => JSON.parse(error.stdout).error.code === 'senior-override-required');
  }
  const { stdout } = await retry();
  assert.match(stdout, /final 40 lines.*\n26\n.*\n65\n$/s);
  assert.doesNotMatch(stdout, /^25$/m);
  await assert.rejects(retry('--json'), requiresDenial);
  await assert.rejects(f.spawn(d, 'worker', 'FAILED-LAUNCH', leader.addr), /fixture worker launch failed/);
  advance = 100;
  await d.tick();
  for (let i = 0; i < 4; i++) await cli('senior-tool', ...target, '--', `/usr/bin/seq ${i + 1} 2`);
  const history = (await d.handle('notifications', { history: true })).notifications;
  assert.equal(history.filter(event => event.type === 'senior-override-budget').length, 1);
  const status = JSON.parse((await cli('status', '--all', '--json')).stdout);
  assert.deepEqual(status.seniorTools.map(item => [item.type, item.count]), [['senior-tool-denied', 1], ['senior-override', 5]]);
  assert.equal(status.seniorTools[1].reasons.at(-1).reason, 'worker-unavailable');
  assert.equal(status.seniorTools[1].reasons.at(-1).file, 'sample.txt');
  assert.equal(status.seniorTools[1].reasons.at(-1).lines, '1-65');
  f.sessions.get(leader.addr).finish('DONE');
  await d.tick();
  const nativeHistory = JSON.parse((await cli('hist', '--role', 'leader', '--json')).stdout);
  assert.ok(nativeHistory.turns[0].seniorTools.some(event => event.reason === 'inspect candidate during this exception' && event.file === 'sample.txt' && event.lines === '1-65'));
});

test('senior denial receipts bind one exact command and its work directory to the issuing session and gate', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const cli = await cliFor(t, f, () => d, leader.addr);
  const cwd = join(f.project, 'nested');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'proof file.txt'), 'local proof\n');
  writeFileSync(join(cwd, 'other.txt'), 'other\n');
  const command = '/bin/cat "proof file.txt" | /usr/bin/head -n 1';
  const deny = () => recordSeniorToolDenial(seniorToolLog(f.project, leader.addr), f.project, f.project, 'exec_command',
    { command: ['/bin/sh', '-lc', command], workdir: 'nested' });
  const receipt = deny();
  assert.equal(receipt.includes('\n'), false);
  assert.match(receipt, /^禁止：.+；改为：.+$/);
  const [, id] = /--retry ([a-f0-9-]+)/.exec(receipt);
  const reason = 'verify single file candidate proof line';
  assert.ok(!receipt.includes('proof file.txt'));
  const args = { retryId: id, command, reason, workdir: cwd, file: 'proof file.txt', lines: '1-1' };
  await assert.rejects(d.handle('senior-override', args, auditor.addr), { code: 'senior-override-needs-denial' });
  await assert.rejects(d.handle('senior-override', { ...args, command: undefined }, leader.addr), { code: 'senior-override-needs-denial' });
  await assert.rejects(d.handle('senior-override', { ...args, workdir: undefined }, leader.addr), { code: 'senior-override-needs-denial' });
  await assert.rejects(d.handle('senior-override', { ...args, file: undefined }, leader.addr), { code: 'senior-override-target-required' });
  await assert.rejects(d.handle('senior-override', { ...args, lines: '1-201' }, leader.addr), { code: 'senior-override-range-exceeded' });
  await assert.rejects(d.handle('senior-override', { ...args, file: 'other.txt' }, leader.addr), { code: 'senior-override-target-required' });
  await assert.rejects(cli('senior-tool', '--json', '--retry', id, '--workdir', cwd, '--file', 'proof file.txt', '--lines', '1-1', '--reason', 'probe', '--', command),
    error => JSON.parse(error.stdout).error.code === 'senior-override-required');
  await assert.rejects(cli('senior-tool', '--json', '--retry', id, '--file', 'proof file.txt', '--file', 'other.txt', '--lines', '1-1', '--reason', reason, '--', command),
    error => JSON.parse(error.stdout).error.code === 'invalid-arguments');
  await assert.rejects(cli('senior-tool', '--json', '--retry', id, '--file', 'proof file.txt', '--lines', '1-1', '--reason', reason, '--', '/bin/pwd'),
    error => JSON.parse(error.stdout).error.code === 'senior-override-needs-denial');
  const results = await Promise.allSettled([
    cli('senior-tool', '--json', '--retry', id, '--workdir', cwd, '--file', 'proof file.txt', '--lines', '1-1', '--reason', reason, '--', command),
    cli('senior-tool', '--json', '--retry', id, '--workdir', cwd, '--file', 'proof file.txt', '--lines', '1-1', '--reason', reason, '--', command),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const success = results.find(result => result.status === 'fulfilled').value;
  assert.deepEqual(JSON.parse(success.stdout), { ok: true, output: 'local proof\n', truncated: false });
  assert.equal(success.stderr, '');
  assert.equal(JSON.parse(results.find(result => result.status === 'rejected').reason.stdout).error.code, 'senior-override-needs-denial');
  const second = /--retry ([a-f0-9-]+)/.exec(deny())[1];
  advance = 1_000;
  await d.handle('notifications', { gateComplete: 'new-gate' }, leader.addr);
  await assert.rejects(d.handle('senior-override', { ...args, retryId: second }, leader.addr),
    { code: 'senior-override-needs-denial' });
});

test('Leader gate rotation waits for a card and publishes no Auditor wake', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  f.policy({ roles: { leader: { rotateAt: 'gate', maxContextTokens: 999_999 } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await d.tick();
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr, { prompt: 'HOLD worker' });
  await d.tick();
  const notices = async () => (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'leader-rotation-proposed');
  await d.handle('notifications', { gateComplete: 'SAFE' }, leader.addr);
  assert.deepEqual(await notices(), []);
  f.sessions.get(worker.addr).finish('DONE W');
  f.sessions.get(leader.addr).finish('Waiting');
  advance = 31_000;
  await d.tick();
  const [proposal] = await notices();
  assert.deepEqual([proposal.gate, proposal.reason, proposal.logOnly], ['SAFE', 'gate', true]);
  await d.handle('notifications', { gateComplete: 'SAFE' }, leader.addr);
  assert.equal((await notices()).length, 1);
  assert.equal(f.prompts.filter(item => item.addr === auditor.addr).length, 1);
});

async function nativeCost(f, row, at, inputTokens, contextTokens = inputTokens) {
  const id = randomUUID();
  const records = [
    { type: 'event_msg', payload: { type: 'task_started', turn_id: id } },
    { type: 'token_usage_record', payload: { response_id: id, usage: { input_tokens: inputTokens, output_tokens: 10 } } },
    { type: 'event_msg', payload: { type: 'token_count',
      info: { model_context_window: 300_000, last_token_usage: { total_tokens: contextTokens } } } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: id, last_agent_message: 'done' } },
  ];
  const path = await f.sessions.get(row.addr).session.nativeSessionFile();
  appendFileSync(path, records.map(record => JSON.stringify({ ...record, timestamp: new Date(at).toISOString() }) + '\n').join(''));
}

test('consumption drift warms up before reaching Super and a restart preserves the one-hour throttle', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  advance = 31_000;
  await nativeCost(f, auditor, Date.now(), 80, 120);
  await d.tick();
  const ledger = async () => (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'consumption-pyramid');
  const delivery = event => f.read('inbox/state.json').messages.filter(message => message.projectEvents?.includes(event.id));
  assert.deepEqual(await ledger(), []);
  const warmBoard = await d.handle('board', {});
  assert.equal(warmBoard.pyramids[0].byRole.worker.modelCalls, 0);
  assert.equal(warmBoard.roles.find(role => role.addr === auditor.addr).contextPercent, 100 * 120 / 300_000);
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr, { prompt: 'HOLD worker' });
  async function addSample() {
    for (const [row, calls, tokens] of [[auditor, 4, 80], [leader, 3, 60], [worker, 3, 50]]) {
      for (let i = 0; i < calls; i++) await nativeCost(f, row, Date.now() + advance - 1_000, tokens);
    }
  }
  advance += 31_000;
  await addSample();
  await d.tick();
  const initial = await ledger();
  assert.equal(initial.length, 1);
  assert.deepEqual(delivery(initial[0]).map(item => item.target.addr), [superSession.addr]);
  await d.shutdown();
  d = f.daemon();
  advance += 59 * 60_000;
  await d.tick();
  assert.equal((await ledger()).length, 1);
  advance += 120_000;
  await addSample();
  await d.tick();
  const afterThrottle = await ledger();
  assert.equal(afterThrottle.length, 2);
  assert.ok(afterThrottle[1].at - afterThrottle[0].at >= 3_600_000);
  assert.deepEqual(delivery(afterThrottle[1]).map(item => item.target.addr), [superSession.addr]);
});

test('the board uses the latest native input and the reported or estimated model window for senior roles', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L', undefined, { cli: 'agy', model: 'gemini-4-neon' });
  const { session: auditor } = await f.spawn(d, 'auditor', 'A', undefined, { cli: 'claude', model: 'sonnet' });
  const timestamp = new Date().toISOString();
  async function record(session, rows) {
    const path = await f.sessions.get(session.addr).session.nativeSessionFile();
    appendFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  await record(leader, [
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Check the queue.' },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-xhigh', input_tokens: 100_000, content: 'Checking' },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-xhigh', input_tokens: 8192,
      cache_read_tokens: 57_344, status: 'DONE', content: 'Checked.' },
  ].map((row, step_index) => ({ ...row, step_index, created_at: timestamp })));
  await record(auditor, [
    { type: 'user', message: { role: 'user', content: 'Check the verdict.' } },
    { type: 'assistant', message: { role: 'assistant', id: 'msg_fixture', model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: 'Checked.' }], stop_reason: 'end_turn',
      usage: { input_tokens: 5000, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 5000 } } },
    { type: 'result', modelUsage: { 'claude-sonnet-5-5': { contextWindow: 200_000 } } },
  ].map(row => ({ ...row, timestamp })));
  await d.tick();
  const { roles } = await d.handle('board', {});
  const context = role => {
    const { contextTokens, contextWindow, contextPercent, contextEstimated } = roles.find(item => item.role === role);
    return [contextTokens, contextWindow, contextPercent, contextEstimated];
  };
  assert.deepEqual(context('leader'), [65_536, 512_000, 12.8, true]);
  assert.deepEqual(context('auditor'), [50_000, 200_000, 25, false]);
});

test('Auditor wake overruns notify Super once per gate without proposing a rotation', async t => {
  let time = Date.now();
  const f = fixture(t, { now: () => time });
  f.policy({ roles: { auditor: { maxWakesPerGate: 1 } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await d.tick();
  const events = async () => (await d.handle('notifications', { history: true })).notifications;
  const budgets = async () => (await events()).filter(event => event.type === 'auditor-budget-exceeded');
  time += 31_000;
  await nativeCost(f, auditor, time - 2, 290_000);
  await nativeCost(f, auditor, time - 1, 295_000);
  await d.tick();
  const [first] = await budgets();
  assert.ok(first.usage.wakes > first.usage.maxWakesPerGate);
  assert.equal(first.sampledAt, time);
  assert.deepEqual(f.read('inbox/state.json').messages.filter(message => message.projectEvents?.includes(first.id))
    .map(message => message.target.addr), [superSession.addr]);
  time += 31_000;
  await nativeCost(f, auditor, time - 1, 296_000);
  await d.tick();
  assert.equal((await budgets()).length, 1);
  assert.equal((await budgets())[0].id, first.id);
  assert.equal((await budgets())[0].sampledAt, first.sampledAt);
  assert.deepEqual((await budgets())[0].usage, first.usage);
  assert.equal(f.read('inbox/state.json').messages.filter(message => message.projectEvents?.includes(first.id)).length, 1);
  await d.handle('notifications', { gateComplete: 'G1' }, leader.addr);
  assert.ok((await events()).some(event => event.type === 'gate-completed' && event.gate === 'G1'));
  assert.equal((await budgets())[0].gate, 'G1');
  assert.equal((await events()).filter(event => event.type.endsWith('-rotation-proposed')).length, 0);
  time += 31_000;
  await nativeCost(f, auditor, time - 2, 299_000);
  await nativeCost(f, auditor, time - 1, 299_000);
  await d.tick();
  assert.equal((await budgets()).length, 2);
  assert.notEqual((await budgets())[1].id, first.id);
  assert.equal((await budgets())[1].afterGate, 'G1');
  assert.equal((await budgets())[1].sampledAt, time);
});

test('a Codex percentage threshold cannot propose rotation at an idle card boundary', async t => {
  let time = Date.now();
  const f = fixture(t, { now: () => time });
  f.policy({ roles: { leader: { maxContextFraction: 0.6 } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L', undefined, { prompt: 'HOLD initial turn' });
  await d.tick();
  time += 31_000;
  await nativeCost(f, leader, time - 1, 180_000);
  const proposals = async () => (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'leader-rotation-proposed');
  await d.tick();
  assert.deepEqual(await proposals(), []);
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr, { prompt: 'HOLD worker' });
  f.sessions.get(leader.addr).finish('Initial turn complete');
  time += 31_000;
  await d.tick();
  assert.deepEqual(await proposals(), []);
  f.sessions.get(worker.addr).finish('DONE W');
  time += 31_000;
  await d.tick();
  assert.deepEqual(await proposals(), []);
});

function checkoutGateCandidate(f) {
  f.git('init', '-q');
  f.git('fetch', '-q', '--no-tags', fileURLToPath(new URL('..', import.meta.url)), 'HEAD');
  f.git('checkout', '-q', '--detach', 'FETCH_HEAD');
  return { base: f.git('rev-parse', 'HEAD^'), candidate: f.git('rev-parse', 'HEAD') };
}

test('gate pack snapshots scoped evidence into one compact file and enqueues one pointer across restart', async t => {
  const f = fixture(t, { auditVerdict: (project, prompt) => auditReceipt(project, prompt, 'REJECT', 'The candidate loses its evidence.') });
  const commit = name => f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '-qm', name);
  f.git('init', '-q');
  writeFileSync(join(f.project, 'fixture.mjs'), 'old\n');
  f.git('add', 'fixture.mjs');
  commit('base');
  const base = f.git('rev-parse', 'HEAD');
  writeFileSync(join(f.project, 'fixture.mjs'), 'new\n');
  f.git('add', 'fixture.mjs');
  commit('candidate');
  const candidate = f.git('rev-parse', 'HEAD');
  let d = f.daemon();
  t.after(() => d.shutdown());
  f.policy({ roles: { auditor: { maxWakesPerGate: 1 } } });
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready for worker evidence');
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr, { wave: 'GATE', prompt: 'HOLD work' });
  await assert.rejects(f.spawn(d, 'reviewer', 'R', leader.addr, { wave: 'GATE' }), { code: 'invalid-arguments' });
  await assert.rejects(f.spawn(d, 'reviewer', 'R', undefined, { parent: auditor.addr, wave: 'GATE' }), { code: 'invalid-arguments' });
  await d.tick();
  f.sessions.get(worker.addr).check('npm test', 5, 0);
  f.sessions.get(worker.addr).finish('DONE W');
  for (let i = 0; i < 3; i++) await d.tick();
  writeFileSync(join(f.project, '.project', 'evidence', 'red-fixture.json'), JSON.stringify({
    addr: worker.addr, card: 'Planned safeguards', git: { head: candidate, protectedHits: [{ path: 'fence.md' }],
      tests: [{ path: 'case.test.mjs', changes: { removedAssertions: 1, rewrittenAssertions: 0, addedSkip: 1 } }] },
  }));
  writeFileSync(join(f.project, '.project', 'evidence', 'historical-red.json'), JSON.stringify({
    addr: worker.addr, card: 'Historical safeguards', git: { head: base, scopeHits: ['old-fence.md'] },
  }));
  await assert.rejects(d.handle('gate-pack', { gate: '../elsewhere' }, leader.addr), { code: 'invalid-arguments' });
  await assert.rejects(d.handle('gate-pack', { gate: 'GATE' }, worker.addr), { code: 'invalid-arguments' });
  const packet = await d.handle('gate-pack', { gate: 'GATE', base, candidate, question: '答'.repeat(1900) }, leader.addr);
  assert.equal(packet.round, 1);
  assert.equal(packet.path, join(f.project, '.project', 'gates', `GATE.r1.${packet.deliveryId}.md`));
  const contents = readFileSync(packet.path, 'utf8');
  assert.ok(Buffer.byteLength(contents) <= 2048);
  assert.match(contents, /Evidence cards.*\.project\/evidence\/.*Diff --stat.*fixture\.mjs.*files? changed.*Test summary.*1 passed.*Open questions.*答.*Pointers/s);
  assert.match(contents, /Red facts.*protected-file.*fence\.md.*assertion.*case\.test\.mjs.*skip-only/s);
  assert.doesNotMatch(contents, /Reviewer verdicts|Gate has no reviewer/);
  assert.match(contents, /Full: .*\.full\.md#open-questions/);
  const full = readFileSync(packet.fullPath, 'utf8');
  assert.ok(full.includes('答'.repeat(1900)));
  assert.doesNotMatch(contents + full, /historical-red\.json|old-fence\.md/);
  assert.equal(packet.warnings, undefined);
  await d.shutdown();
  d = f.daemon();
  await assert.rejects(d.handle('gate-pack', { gate: 'GATE', round: 1 }, leader.addr), { code: 'gate-round-exists' });
  const retry = await d.handle('gate-pack', { gate: 'GATE', round: 1, reuse: true }, leader.addr);
  assert.equal(retry.deliveryId, packet.deliveryId);
  assert.equal(readFileSync(packet.path, 'utf8'), contents);
  for (let i = 0; i < 3; i++) await d.tick();
  await assert.rejects(f.spawn(d, 'reviewer', 'RETIRED', auditor.addr, { wave: 'GATE' }), { code: 'invalid-arguments' });
  const auditMessages = f.read('inbox/state.json').messages.filter(message => message.target.addr === auditor.addr && !message.startup);
  const gateMessages = auditMessages.filter(message => message.gatePacket);
  assert.deepEqual(gateMessages.map(message => message.text), [`Read gate packet ${packet.path}`]);
  assert.deepEqual(gateMessages[0].skillModules, ['gate-judgment']);
  assert.equal(gateMessages[0].wireBody.split('[loom-skill:gate-judgment]').length, 2);
  assert.equal(auditMessages.filter(message => message.waveBatch).length, 1);
  assert.equal(f.prompts.filter(message => message.addr === auditor.addr && message.input.includes(packet.path)).length, 1);
  const related = f.read('inbox/state.json').messages.filter(message => message.replyTo === packet.deliveryId);
  assert.deepEqual(related.map(message => message.target.addr), [leader.addr]);
  assert.deepEqual(related[0].skillModules, ['reject-routing']);
  assert.match(related[0].wireBody, /Read \.project\/replies\/.*\[loom-skill:reject-routing\]/s);
  const budget = await d.handle('notifications', { gateComplete: 'GATE', history: true }, leader.addr);
  assert.ok([2, 3].includes(budget.notifications.find(event => event.type === 'auditor-budget-exceeded').usage.wakes),
    'the independent result copy may have reached Auditor alongside the gate traffic');
  assert.ok(budget.notifications.some(event => event.gate === 'GATE' && event.type === 'gate-completed'));
  writeFileSync(join(f.project, '.project/evidence/next-round.json'), JSON.stringify({
    addr: worker.addr, card: 'New round evidence', git: { head: candidate },
  }));
  const next = await d.handle('gate-pack', { gate: 'GATE', candidate, question: 'Latest question' }, leader.addr);
  assert.equal(next.round, 2);
  assert.notEqual(next.deliveryId, packet.deliveryId);
  const nextText = readFileSync(next.path, 'utf8');
  assert.match(nextText, /Latest question/);
  assert.doesNotMatch(nextText, /Reviewer verdicts/);
  assert.match(nextText + (next.fullPath ? readFileSync(next.fullPath, 'utf8') : ''), /next-round\.json/);
  assert.equal(readFileSync(packet.path, 'utf8'), contents);

  const missing = await d.handle('gate-pack', { gate: 'MISSING', candidate }, leader.addr);
  assert.equal(missing.warnings, undefined);
  assert.doesNotMatch(readFileSync(missing.path, 'utf8'), /Gate has no reviewer conclusion\./);
  assert.equal((await d.handle('gate-pack', { gate: 'MISSING', reuse: true }, leader.addr)).deliveryId, missing.deliveryId);
  await d.shutdown();
  d = f.daemon();
  await assert.rejects(f.spawn(d, 'reviewer', 'RESTART', auditor.addr, { wave: 'GATE' }), { code: 'invalid-arguments' });
});

test('Super sees one completion per phase and a plain Auditor decision across daemon restart', async t => {
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await assert.rejects(d.handle('notifications', { phase: 'goal-3' }, auditor.addr), { code: 'invalid-arguments' });
  await assert.rejects(d.handle('notifications', { decision: 'mixed', kind: 'decision', auditEscalation: 'major-risk' }, auditor.addr),
    { code: 'invalid-arguments' });
  await d.handle('notifications', { complete: 'finished goal 3', phase: 'goal-3' }, auditor.addr);
  await d.handle('notifications', { complete: 'finished goal 4', phase: 'goal-4' }, auditor.addr);
  await d.handle('notifications', { decision: 'choose a default', kind: 'decision' }, auditor.addr);
  await d.tick();
  const pushes = f.read('inbox/state.json').messages.filter(message => message.projectEvents);
  assert.ok(pushes.every(push => push.target.addr === superSession.addr));
  assert.match(pushes.map(push => push.text).join('\n'), /\[goal-3\] finished goal 3.*\[goal-4\] finished goal 4.*choose a default/s);
  await d.shutdown();
  d = f.daemon();
  await assert.rejects(d.handle('notifications', { complete: 'duplicate summary', phase: 'goal-3' }, auditor.addr), { code: 'id-conflict' });
  const { notifications } = await d.handle('notifications', { take: true }, superSession.addr);
  assert.deepEqual(notifications.map(({ type, phase, kind, reason, text }) => [type, phase, kind, reason, text]), [
    ['project-completed', 'goal-3', undefined, undefined, 'finished goal 3'],
    ['project-completed', 'goal-4', undefined, undefined, 'finished goal 4'],
    ['needs-decision', undefined, 'decision', undefined, 'choose a default'],
  ]);
  assert.deepEqual((await d.handle('notifications', {}, superSession.addr)).notifications, []);
});

test('pilot goal 3 and 4 unphased CLI completions each persist and enter Super’s durable inbox', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const first = 'pilot-2 完成：记忆 v1 一阶段已合入 pilot-2(1cdbd1bf)，未合 main';
  const goal3 = '追加目标3完成：记忆v1必修a–g已合入 pilot-2(85bd8eee)，未合 main，472 测试全过。';
  const goal4 = '目标4完成:a–e已合入pilot-2(2c2349e3),全量582过0失败,未进main。报告 .project/goal4-final-report.md,含5项待你定。';
  const complete = async text => JSON.parse((await cli('notifications', '--project', f.project, '--complete', text)).stdout);
  const accepted = [];
  for (const text of [first, goal3, goal4]) accepted.push(await complete(text));
  const history = JSON.parse((await cli('notifications', '--project', f.project, '--history', '--json')).stdout);
  const events = history.notifications.filter(event => event.type === 'project-completed');
  assert.deepEqual(events.map(event => event.text), [first, goal3, goal4]);
  assert.deepEqual(accepted.map(result => result.completion.id), events.map(event => event.id));
  const deliveries = f.read('inbox/state.json').messages.filter(message => message.projectEvents);
  assert.ok(events.every(event => deliveries.some(message => message.target.addr === superSession.addr && message.projectEvents.includes(event.id))));
  assert.equal((await complete(goal4)).completion.id, accepted.at(-1).completion.id);
});

test('completion without a working Super route exits nonzero and remains retryable', async t => {
  const f = fixture(t, { externalNotification: async () => { throw new Error('banner failed'); } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const complete = () => cli('notifications', '--project', f.project, '--complete', 'recoverable completion', '--json');
  await assert.rejects(complete(), error => JSON.parse(error.stdout).error.code === 'notification-pending');
  const [prior] = f.read('loomd/notifications.json').filter(event => event.type === 'project-completed');
  assert.equal(prior.pushRoute, undefined);
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  const recovered = JSON.parse((await complete()).stdout).completion;
  assert.equal(recovered.id, prior.id);
  assert.equal(recovered.pushRoute, superSession.addr);
  const retried = JSON.parse((await complete()).stdout).completion;
  const completionIds = f.read('loomd/notifications.json').filter(event => event.type === 'project-completed').map(event => event.id);
  const deliveredIds = f.read('inbox/state.json').messages.filter(message => message.target.addr === superSession.addr)
    .flatMap(message => message.projectEvents ?? []).filter(id => completionIds.includes(id));
  assert.deepEqual({ retried: retried.id, completionIds, deliveredIds }, {
    retried: prior.id, completionIds: [prior.id], deliveredIds: [prior.id],
  });
});

test('an ambiguous old delivery stays quarantined after target exit and restart', async t => {
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const id = randomUUID();
  const attemptAt = Date.now();
  publish(f.project, { id, text: 'pending proof', phase: 'sending', issue: 'uncertain', attemptAt, createdAt: attemptAt,
    requestedMode: 'queue', mode: 'queue', target: { addr: leader.addr, backend: leader.backend, provider: leader.cli, createdAt: leader.startedAt } });
  await d.tick();
  assert.equal(f.read('inbox/state.json').messages.find(item => item.id === id).upgradeHold.reason, 'legacy-write-uncertain');
  assert(!(await d.handle('ls', {})).pendingDeliveries.some(message => message.id === id));
  await d.handle('stop', { target: leader.addr });
  assert(!(await d.handle('ls', {})).pendingDeliveries.some(message => message.id === id));
  await d.shutdown();
  d = f.daemon();
  await d.tick();
  const state = await d.handle('state', { target: leader.addr });
  const delivery = state.deliveries.find(message => message.id === id);
  assert.equal(delivery.phase, 'upgrade-held');
  assert.equal(delivery.deliveryStatus, 'upgrade-held');
  assert.equal(delivery.upgradeHold.reason, 'legacy-write-uncertain');
  assert(!(await d.handle('ls', {})).pendingDeliveries.some(message => message.id === id));
});

test('Auditor dispatch admits only user messages and one Leader gate or red escalation per gate', async t => {
  const f = fixture(t);
  checkoutGateCandidate(f);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  await d.tick();
  const note = 'DONE G4-MERGE：条件全部满足，已快进合入 pilot-2。记录路径：.project/goal4-fulltest.md';
  const invalid = await d.handle('send', { target: auditor.addr, mode: 'interrupt', text: note }, leader.addr);
  assert.equal(invalid.issue, 'auditor-wake-filtered');
  assert.equal(invalid.reason, 'auditor-wake-filtered');
  assert.equal(invalid.nextWakeDigest, true);
  assert.equal(invalid.status, 'refused');
  const legacy = randomUUID();
  publish(f.project, { id: legacy, createdAt: Date.now(), requestedMode: 'queue', mode: 'queue', phase: 'queued',
    target: { addr: auditor.addr, backend: 'headless', provider: auditor.cli, createdAt: auditor.startedAt },
    text: 'Legacy drift', superPriority: true, orgEvents: ['legacy'] });
  const args = { gate: 'G1', reason: 'confirmed-fact-miss', evidence: 'I checked the claimed SHA against the Git object database.' };
  await assert.rejects(d.handle('escalate', { ...args, reason: 'ordinary-failure' }, leader.addr), { code: 'invalid-arguments' });
  await assert.rejects(d.handle('escalate', { ...args, evidence: '' }, leader.addr), { code: 'invalid-arguments' });
  await assert.rejects(d.handle('escalate', args, superSession.addr), { code: 'invalid-arguments' });
  const red = await d.handle('escalate', args, leader.addr);
  assert.equal(red.wakeQueued, true);
  assert.match(readFileSync(red.path, 'utf8'), /Red facts.*confirmed-fact-miss.*Git object database/s);
  await d.shutdown();
  d = f.daemon();
  assert.equal((await d.handle('escalate', args, leader.addr)).wakeQueued, false);
  assert.equal((await d.handle('gate-pack', { gate: 'G1', reuse: true }, leader.addr)).deliveryId, red.deliveryId);
  const gate = await d.handle('gate-pack', { gate: 'G2' }, leader.addr);
  const followup = await d.handle('escalate', { ...args, gate: 'G2', reason: 'protected-file' }, leader.addr);
  assert.equal(followup.deliveryId, gate.deliveryId);
  assert.equal(followup.wakeQueued, false);
  assert.equal(readFileSync(join(f.project, followup.evidencePath), 'utf8'), args.evidence);
  const user = await d.handle('send', { target: auditor.addr, mode: 'queue', text: 'RETURN user decision' }, superSession.addr);
  for (let i = 0; i < 6; i++) await d.tick();
  const messages = f.read('inbox/state.json').messages;
  assert.equal(messages.find(message => message.id === legacy).issue, 'auditor-wake-filtered');
  assert.deepEqual(new Set(f.prompts.filter(message => message.addr === auditor.addr).slice(1)
    .map(message => deliveryId(message.input))), new Set([red.deliveryId, gate.deliveryId, user.deliveryId]));
  assert.equal(f.prompts.filter(message => message.addr === auditor.addr).length, 4);
  const digestPrompts = f.prompts.filter(message => message.addr === auditor.addr && message.input.includes(note));
  assert.equal(digestPrompts.length, 1);
  assert.match(digestPrompts[0].input, /Loom Auditor next-wake digest/);
  assert.equal(messages.some(message => message.replyTo === user.deliveryId), false);
  assert.equal((await d.handle('notifications', { history: true })).notifications.filter(event => event.type === 'red-escalation').length, 2);
  assert.equal(messages.some(message => message.target.addr === superSession.addr && message.skillRedNotices), false);
  const { id: wake } = await d.handle('send', { target: superSession.addr, mode: 'queue', text: 'HOLD current status' });
  await d.tick();
  const redWake = f.read('inbox/state.json').messages.find(message => message.id === wake);
  assert.deepEqual(redWake.skillModules, ['escalation']);
  assert.match(redWake.wireBody, /Loom 红色事实[\s\S]*G2 · protected-file/);
  const { projectStatus } = await import('../cli/status.mjs');
  const status = await projectStatus(f.project);
  assert.deepEqual(status.routing.filtered.map(item => item.id), [invalid.deliveryId, legacy]);
  assert.equal(status.routing.filtered[0].digest, 'received');
});

for (const confirmSteer of [true, false]) {
  test(`agent-state OAR urgent steer ${confirmSteer ? 'confirms the native input' : 'not confirmed by its current working state'}`, async t => {
    const steer = [];
    const sessionOptions = {};
    const f = fixture(t, { sessionOptions, steer, confirmSteer, deliveryOptions: { confirmMs: 35 } });
    sessionOptions.agentState = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
    const d = f.daemon();
    const { session: leader } = await f.spawn(d, 'leader', 'L');
    await d.tick();
    const { session: worker } = await f.spawn(d, 'worker', 'STEER', leader.addr, { prompt: 'HOLD active work' });
    await d.tick();
    await d.tick();
    const row = () => sessionOptions.agentState.lookup(`oar:${worker.addr}`);
    const turn = row().turn;
    assert.equal(row().state, 'working');
    const normal = await d.handle('send', { target: worker.addr, mode: 'steer', text: 'Ordinary update' }, leader.addr);
    assert.equal(normal.mode, 'queue');
    const { id, mode } = await d.handle('send', { target: worker.addr, mode: 'steer', urgent: true, text: 'Adjust active work' });
    assert.equal(mode, 'steer');
    await d.tick();
    const entry = () => f.read('inbox/state.json').messages.find(message => message.id === id);
    await new Promise(resolve => setTimeout(resolve, 95));
    await d.tick();
    await d.tick();
    assert.equal(steer.length, 1);
    assert.deepEqual([row().state, row().turn], ['working', turn]);
    assert.equal(entry().phase, confirmSteer ? 'received' : 'sending');
    assert.equal(entry().received?.inputId, confirmSteer ? steer[0] : undefined);
    assert.equal(f.prompts.some(prompt => deliveryId(prompt.input) === id), false);
  });
}

for (const [scenario, expected] of [['without login evidence', 'unverified'], ['legacy without a log', 'unverified'],
  ['legacy with bound launch evidence', 'verified'], ['mismatch', 'mismatch']]) {
  test(`agy account observation allows TUI delivery: ${scenario}`, async t => {
    let terminal, log, addr;
    const sent = [];
    const sessionOptions = {
      async openPane(job, row) {
        addr = row.addr;
        log = job.agyAuthLog;
        const account = expected === 'verified' ? 'target@example.test' : 'other@example.test';
        if (log && scenario !== 'without login evidence') writeFileSync(log,
          'I1201 12:17:42.123456     109 server_oauth.go:226] OAuth: authenticated successfully as ' + account + '\n');
        terminal = { address: 't1', cwd: row.cwd, pid: 101, created_ms: 1, state: 'live', status: { state: 'idle' },
          argv: ['/usr/bin/env', 'ANTIGRAVITY_APP_DATA_DIR=' + join(row.cwd, '.project/agy'), '/test/agy', '--log-file', log] };
        return { terminal };
      },
      getPane: async () => terminal,
      async callHc(command, ...args) {
        if (command === 'get') return terminal;
        if (command === 'read') return { how: 'screen', complete: true, text: '──────────\n>\n──────────\n? for shortcuts' };
        if (command === 'send') sent.push(args[1]);
        return { started: true, turn: 0 };
      },
    };
    const f = fixture(t, { sessionOptions });
    const legacy = scenario.startsWith('legacy');
    const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
    const agent = { ...table, hcOnline: () => true, lookup: address => address === 't1' ?
      { address, loomAddr: addr, cli: 'agy', pid: 101, created: 1, state: 'idle', turn: 0, seq: 1 } : table.lookup(address) };
    if (!legacy) sessionOptions.agentState = agent;
    let d = f.daemon();
    t.after(() => d.shutdown());
    const { session: leader, deliveryId: id } = await f.spawn(d, 'leader', 'AGY-ACCOUNT', undefined, { cli: 'agy', mode: 'tui' });
    if (legacy) {
      await d.shutdown();
      const file = `loomd/sessions/${leader.addr}.json`;
      const record = f.read(file);
      delete record.account;
      delete record.accountDir;
      if (scenario === 'legacy without a log') delete record.agyAuthLog;
      writeFileSync(join(f.project, '.project', file), JSON.stringify(record));
      sessionOptions.agentState = agent;
      d = f.daemon();
    }
    await d.tick();
    const status = async () => (await d.handle('status', { summary: true })).sessions.find(row => row.addr === leader.addr);
    const observed = await status();
    assert.equal(observed.agyAuth, expected);
    assert.deepEqual(sent.map(deliveryId), [id]);
    assert.equal(observed.state, 'idle');
    assert.equal(observed.reason, undefined);
    const { notifications } = await d.handle('notifications', { history: true });
    assert.equal(notifications.some(event => event.addr === leader.addr && event.reason === 'needs-you'), false);
    if (expected === 'mismatch') {
      writeFileSync(log, 'I1201 12:17:42.123456   12345 oauth.go:100] OAuth: Authenticated successfully as target@example.test\n');
      await d.tick();
      assert.equal((await status()).agyAuth, 'verified');
      assert.deepEqual(sent.map(deliveryId), [id]);
    }
  });
}

test('invariant [idempotency] the broker surfaces one working queue and blocks unreported bindings', async t => {
  let terminal, addr, observation;
  const sent = [];
  const sessionOptions = {
    async openPane(_job, row) {
      addr = row.addr;
      terminal = { address: 't1', cwd: row.cwd, pid: 101, created_ms: 1, state: 'live' };
      return { terminal };
    },
    getPane: async () => terminal,
    async callHc(command, _pane, text) {
      if (command === 'get') return terminal;
      assert.equal(command, 'send');
      sent.push(deliveryId(text));
      return { started: true, turn: 0 };
    },
  };
  const f = fixture(t, { sessionOptions, deliveryOptions: { longQueueMs: 5 } });
  f.policy({ delivery: { stallMs: 0, workingQueueMs: 0 } });
  const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  sessionOptions.agentState = { ...table, hcOnline: () => true, lookup: () => observation };
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader, deliveryId: first } = await f.spawn(d, 'leader', 'QUEUED', undefined, { mode: 'tui' });
  await d.tick();
  const status = () => d.handle('status', { summary: true });
  assert.equal((await status()).sessions.find(row => row.addr === addr).state, 'unreported');
  assert.deepEqual(sent, []);
  observation = { address: 't1', loomAddr: addr, cli: 'codex', pid: 101, created: 1,
    state: 'working', since: Date.now() - 95 * 60_000, turn: 0, seq: 1 };
  const queued = await d.handle('send', { target: leader.addr, mode: 'steer', text: 'FIFO' });
  assert.deepEqual([queued.requestedMode, queued.mode], ['steer', 'queue']);
  await d.tick();
  await d.tick();
  assert.deepEqual(sent, []);
  const state = await status();
  const queues = state.health.workingQueues;
  assert.equal(queues.length, 1);
  assert.equal(queues[0].text, '2 条投递排队：t1 working 已 95m');
  const lines = [];
  printStatusSummary({ ...state, project: f.project }, Date.now(), line => lines.push(line));
  assert.equal(lines.filter(line => line.includes(queues[0].text)).length, 1);
  assert.ok(Buffer.byteLength(lines.join('\n')) <= 1024);
  const automatic = (await d.handle('todo', { action: 'list' })).todos.filter(item => item.kind === 'long-queue');
  assert.equal(automatic.length, 0, 'a long-running turn alone does not age new deliveries');
  observation = { ...observation, state: 'idle', seq: 2 };
  terminal.status = { app: 'codex', state: 'unknown' };
  await d.tick();
  await new Promise(resolve => setTimeout(resolve, 120));
  await d.tick();
  assert.deepEqual(sent, [], 'an unknown terminal snapshot must override a writable observation');
  terminal.status = { app: 'codex', state: 'idle' };
  await new Promise(resolve => setTimeout(resolve, 1_050));
  await d.tick();
  observation = { ...observation, state: 'working', seq: 3 };
  await d.tick();
  await d.tick();
  assert.deepEqual(sent, [first]);
});

test('agent-state reports working and blocked alongside existing watch stuck notices', async t => {
  const sessionOptions = {};
  const f = fixture(t, { sessionOptions });
  const table = sessionOptions.agentState = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  f.policy({ delivery: { stallMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'PARALLEL');
  await d.tick();
  const summary = async () => (await d.handle('status', {})).sessions.find(row => row.addr === leader.addr);
  const observation = table.lookup(`oar:${leader.addr}`);
  assert.equal((await summary()).state, 'working');
  const since = Date.now();
  f.sessions.get(leader.addr).question('Choose a route', since);
  table.observeHost(leader.addr, 'codex', { ...observation, state: 'blocked', kind: 'question',
    since, eventAt: since, seq: observation.seq + 100 });
  appendFileSync(join(f.project, '.project/watch/events.jsonl'), JSON.stringify({
    type: 'stuck', incidentId: 'legacy-watch', at: Date.now(), addr: leader.addr, reason: 'fixture-stalled',
  }) + '\n');
  await d.tick();
  const blocked = await summary();
  assert.equal(blocked.state, 'blocked');
  assert.deepEqual(blocked.userPrompt, { kind: 'awaiting-choice', since, summary: 'question' });
  assert.equal((await d.handle('ls', {})).awaitingUser[0]?.kind, 'awaiting-choice');
  const { notifications } = await d.handle('notifications', { history: true });
  assert.equal(notifications.filter(event => event.addr === leader.addr && event.type === 'target-awaiting-user').length, 1);
  assert(notifications.some(event => event.id === 'legacy-watch' && event.type === 'stuck'));
});

test('the delivery observer retires a confirmed stopped role without dropping a temporarily offline role', () => {
  const target = { address: 't1', source: 'hc', state: 'blocked', kind: 'question', seq: 1 };
  let observed = [target];
  const session = { addr: 'worker', endedAt: null };
  const delivery = projectDelivery('/fixture', {
    agentState: { hcOnline: () => true, subscribe(listener) { listener({ type: 'snapshot' }); return () => {}; } },
    deliverySnapshot: () => observed,
    deliveryStatus: row => ({ ...row, address: session.addr }),
    deliveryRow: address => address === session.addr ? session : undefined,
  });
  const events = [];
  const unsubscribe = delivery.state.subscribe(event => events.push(event));
  assert.equal(events[0].row.kind, 'question');
  observed = [];
  delivery.setDispatchGate(() => false);
  assert.equal(events.some(event => event.type === 'removed'), false);
  session.endedAt = Date.now();
  delivery.setDispatchGate(() => false);
  delivery.setDispatchGate(() => false);
  assert.deepEqual(events.filter(event => event.type === 'removed'), [{ type: 'removed', address: session.addr }]);
  unsubscribe();
});

test('agent-state startup blocker notice uses the reported reason and start time', async t => {
  let terminal, addr, advance = 0;
  const at = Date.now();
  const sessionOptions = {
    async openPane(_job, row, _project, _temporary, recordBinding) {
      addr = row.addr;
      recordBinding({ transport: 'loom-pty', socket: join(row.cwd, 'unused.sock'), incarnation: randomUUID() });
      terminal = { address: 't1', cwd: row.cwd, pid: 101, created_ms: 1, state: 'live', status: { state: 'idle' } };
      return { terminal };
    },
    getPane: async () => terminal,
    async callHc(command) {
      assert.equal(command, 'get');
      return terminal;
    },
  };
  const f = fixture(t, { sessionOptions, now: () => at + advance });
  const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  sessionOptions.agentState = { ...table, hcOnline: () => true, lookup: address => address === 't1' ?
    { address, loomAddr: addr, cli: 'agy', pid: 101, created: 1, state: 'blocked', kind: 'unknown', since: at } : table.lookup(address) };
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'STARTUP-BLOCKED', undefined, { cli: 'agy', mode: 'tui' });
  await d.tick();
  advance = 61_000;
  await d.tick();
  const { notifications } = await d.handle('notifications', { history: true });
  assert(notifications.some(event => event.addr === leader.addr && event.type === 'needs-decision' && event.reason === 'unknown'));
});

test('pilot-cell TUI 404 reaches the current Auditor and external Super and appears once in status', async t => {
  const recorded = JSON.parse(readFileSync(new URL(
    '../lib/agent-reminders/test/fixtures/pilot-cell-agy-404.json', import.meta.url)));
  const listeners = new Set();
  let terminal, address, observed;
  const sessionOptions = {
    async openPane(_job, row) {
      address = row.addr;
      terminal = { address: recorded.terminal, cwd: row.cwd, pid: 101, created_ms: 1,
        state: 'live', status: { state: 'idle', app: 'antigravity' } };
      return { terminal };
    },
    getPane: async () => terminal,
    async callHc(command) {
      if (command === 'get') return terminal;
      if (command === 'read') return { text: recorded.errorMessage };
      throw new Error('unexpected fixture HC command ' + command);
    },
  };
  const f = fixture(t, { sessionOptions });
  const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  sessionOptions.agentState = { ...table, hcOnline: () => true,
    lookup: addr => addr === recorded.terminal ? observed : table.lookup(addr),
    subscribe(listener) {
      listeners.add(listener);
      const close = table.subscribe(listener);
      return () => { listeners.delete(listener); close(); };
    },
  };
  let seq = 0;
  function reportStatus(payload, age = 0) {
    const status = Object.fromEntries(payload.split(':').map(field => field.split(/=(.*)/).slice(0, 2)));
    const at = Date.now() - age;
    terminal.status = status;
    const event = oscEvent({ address: terminal.address, status, status_ms: at, turn: 7 });
    observed = { ...event, loomAddr: address, cli: event.provider, pid: terminal.pid, created: terminal.created_ms,
      seq: ++seq, since: at, observedAt: at };
    for (const listener of listeners) listener({ type: 'status', row: observed });
  }
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'OA-LEADER', undefined, { cli: 'agy', mode: 'tui' });
  const { session: auditor } = await f.spawn(d, 'auditor', 'OA-AUDITOR');
  await d.tick();
  reportStatus(recorded.precedingIdleOsc, 3_200_000);
  reportStatus(recorded.lastWorkingBeforeError, 3_030_000);
  reportStatus(recorded.errorOsc, 3_000_000);
  assert.equal(observed.kind, null);
  const sent = [];
  for (const _ of recorded.queuedAt) sent.push((await d.handle('send', {
    target: leader.addr, mode: 'queue', text: 'queued on 404',
  }, auditor.addr)).id);
  for (let i = 0; i < 4; i++) { await d.tick(); await nextTurn(); }
  const cli = await cliFor(t, f, () => d, undefined, { external: true });
  const status = await todoCommand(cli('status'));
  assert.equal(status.split('\n').filter(line => /^Needs attention.*error 1.*leader/.test(line)).length, 1, status);
  const { deliveries } = JSON.parse(await todoCommand(cli('status', '--section', 'deliveries', '--json')));
  assert.equal(deliveries.filter(row => sent.includes(row.id)).length, 5);
  assert.equal(f.prompts.filter(({ addr, input }) => addr === auditor.addr && input.includes('Leader 运行出错')).length, 1);
  const { notifications } = await d.handle('notifications', { history: true });
  assert.equal(notifications.filter(row => row.type === 'delivery-health' && row.externalOnly &&
    row.text.includes('Leader 运行出错')).length, 1);
  reportStatus(recorded.recoveryOsc);
  await nextTurn();
  const history = (await d.handle('todo', { action: 'list', all: true })).todos.filter(row => row.kind === 'monitor-error');
  assert.equal(history.length, 2);
  assert.ok(history.every(row => row.resolvedAt != null && row.reminders === 1));
});

test('OpenCode export failure leaves the reported agent state intact until the reply evidence recovers', async t => {
  const sessionOptions = {};
  let terminal, addr;
  const logs = [];
  const f = fixture(t, { report: message => logs.push(message), sessionOptions });
  const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  Object.assign(sessionOptions, {
    agentState: { ...table, hcOnline: () => true, lookup: address => address === 't1' ?
      { address, loomAddr: addr, cli: 'opencode', pid: 101, created: 1, state: 'idle', turn: 0, seq: 1 } : table.lookup(address) },
    async openPane(_job, row) {
      addr = row.addr;
      terminal = { address: 't1', cwd: row.cwd, pid: 101, created_ms: 1, status_ms: 1, state: 'live', status: { state: 'idle' } };
      return { terminal };
    },
    getPane: async () => terminal,
    async callHc(command) {
      if (command === 'get') return terminal;
      if (command === 'read') return { text: 'idle' };
      throw new Error('Unexpected fixture hc command');
    },
  });
  const binary = join(f.project, 'opencode');
  const broken = join(f.project, 'export-broken');
  mkdirSync(join(f.project, '.project', 'relay', 'events'), { recursive: true });
  writeFileSync(binary, `#!${process.execPath}
import { existsSync } from 'node:fs';
if (existsSync(${JSON.stringify(broken)})) process.exit(4);
console.log(JSON.stringify({ info: { id: process.argv[4] }, messages: [], padding: 'x'.repeat(9 * 1024 * 1024) }));
`, { mode: 0o700 });
  const previous = process.env.LOOM_OPENCODE_BIN;
  process.env.LOOM_OPENCODE_BIN = binary;
  t.after(() => {
    if (previous === undefined) delete process.env.LOOM_OPENCODE_BIN;
    else process.env.LOOM_OPENCODE_BIN = previous;
  });
  const d = f.daemon();
  const { session } = await f.spawn(d, 'super', 'OPENCODE-EXPORT', undefined, { cli: 'opencode', mode: 'tui' });
  const state = () => d.handle('state', { target: session.addr });
  const job = () => f.read(`loomd/sessions/${session.addr}.json`);
  writeFileSync(broken, '');
  for (let n = 1; n <= 3; n++) {
    await d.tick();
    assert.equal(job().exportFailure.count, n);
    assert.equal((await state()).state, 'idle');
  }
  assert.equal((await state()).notifications.some(event => event.reason === 'opencode-export-failed'), false);
  assert.equal(logs.filter(value => value.includes('OpenCode export failed 3 times')).length, 1);
  rmSync(broken);
  await d.tick();
  assert.equal(job().exportFailure, undefined, JSON.stringify(logs));
  assert.equal((await state()).state, 'idle');
  assert.match(readFileSync(join(f.project, '.project/relay/events', session.addr + '.jsonl'), 'utf8'), /SessionStart/);
});

test('an explicit barrier spans tracking waves and delivers its whole set once across daemon recovery', async t => {
  const f = fixture(t);
  const daemon = f.daemon();
  const { session: leader } = await f.spawn(daemon, 'leader', 'L');
  await daemon.tick();
  const { session: first, deliver, barrier } = await f.barrier(daemon, 'T1', leader.addr, { wave: 'W-A', barrier: 'W' });
  assert.deepEqual([deliver, barrier], ['barrier', 'W']);
  await daemon.tick();
  await daemon.tick();
  assert.equal(Object.values(f.read('relay/state.json').waves)[0].deadline, null);
  const { session: second } = await f.barrier(daemon, 'T2', leader.addr, { wave: 'W-B', barrier: 'W', prompt: 'HOLD second' });
  await daemon.tick();
  await daemon.tick();
  assert.equal(f.prompts.filter(item => item.input.includes('波次 W')).length, 0);
  f.sessions.get(leader.addr).finish('leader first turn');
  await daemon.tick();
  assert.equal(f.read('inbox/state.json').messages.filter(message => message.waveBatch).length, 0);
  f.sessions.get(second.addr).finish('DONE T2');
  await daemon.tick();

  const before = f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.equal(before.length, 1);
  assert.equal(before[0].phase, 'queued');
  assert.match(before[0].text, /T1.*证据.*T2.*证据/s);
  await daemon.shutdown();

  const recovered = f.daemon();
  await recovered.tick();
  await recovered.tick();
  const after = f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.deepEqual(f.resumes.sort(), [leader.sessionId, first.sessionId, second.sessionId].sort());
  assert.equal(after.length, 1);
  assert.equal(after[0].id, before[0].id);
  assert.equal(after[0].phase, 'received');
  assert.equal(f.prompts.filter(item => item.input.includes('波次 W')).length, 1);
  assert.ok(f.read('relay/state.json').outbox.length === 0);
});

test('streams a fast result after the default 45 seconds and lets Leader refill the same tracking wave', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = fixture(t, { watchOptions: { busyMs: 120_000 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  const held = { prompt: 'HOLD worker' };
  const fast = await f.spawn(d, 'worker', 'FAST', leader, held);
  const slow = await f.spawn(d, 'worker', 'SLOW', leader, held);
  const slower = await f.spawn(d, 'worker', 'SLOWER', leader, held);
  assert.equal(fast.deliver, 'stream');
  await assert.rejects(f.spawn(d, 'worker', 'NEXT', leader, held), { code: 'worker-capacity' });
  await d.tick();
  f.sessions.get(leader).finish('dispatch ended');
  await d.tick();
  // Keep the Worker result outside the Leader's completed turn.
  t.mock.timers.tick(1);
  f.sessions.get(fast.session.addr).finish('DONE FAST');
  await d.tick();
  const wakes = () => f.prompts.filter(row => row.addr === leader && row.input.includes('波次 W'));
  assert.equal(wakes().length, 0);
  t.mock.timers.tick(43_000);
  await d.tick();
  assert.equal(wakes().length, 0);
  t.mock.timers.tick(3_000);
  await d.tick();
  assert.equal(wakes().length, 1);
  assert.match(wakes()[0].input, /DONE FAST/);
  assert.doesNotMatch(wakes()[0].input, /SLOW/);
  for (const worker of [slow, slower]) {
    assert.equal((await d.handle('state', { target: worker.session.addr })).state, 'working');
  }
  const next = await f.spawn(d, 'worker', 'NEXT', leader, held);
  await d.tick();
  assert.equal((await d.handle('state', { target: next.session.addr })).state, 'working');
  assert.equal((await d.handle('state', { target: fast.session.addr })).state, 'idle-warm');
  await d.handle('send', { target: fast.session.addr, mode: 'queue', text: 'RETURN DONE FAST follow-up' }, leader);
  await d.tick();
  assert.equal(f.prompts.filter(row => row.addr === fast.session.addr).length, 1);
  f.sessions.get(slow.session.addr).finish('DONE SLOW');
  await d.tick();
  assert.equal(f.prompts.filter(row => row.addr === fast.session.addr).length, 2);
});

test('coalesces results within the configured window and joins a busy Leader backlog across windows and restart', async t => {
  const start = Date.now();
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  const f = fixture(t);
  f.policy({ delivery: { coalesceMs: 10_000 } });
  const d = f.daemon();
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  const held = { prompt: 'HOLD worker' };
  const one = (await f.spawn(d, 'worker', 'ONE', leader, held)).session.addr;
  const two = (await f.spawn(d, 'worker', 'TWO', leader, held)).session.addr;
  await d.tick();
  f.sessions.get(leader).finish('dispatch ended');
  await d.tick();
  await d.tick();
  clock = start + 100;
  const finish = (addr, body) => f.sessions.get(addr).finish(body, undefined, Date.now());
  const wakes = () => f.prompts.filter(row => row.addr === leader && row.input.includes('波次 W'));
  finish(one, 'DONE ONE');
  await d.tick();
  clock = start + 4_000;
  finish(two, 'BLOCKED TWO');
  await d.tick();
  assert.equal(wakes().length, 0);
  clock = start + 12_000;
  await d.tick();
  assert.equal(wakes().length, 1);
  assert.match(wakes()[0].input, /DONE ONE.*BLOCKED TWO/s);
  await d.tick();
  await d.handle('send', { target: leader, mode: 'queue', text: 'HOLD leader' });
  await d.tick();
  const three = (await f.spawn(d, 'worker', 'THREE', leader, held)).session.addr;
  const four = (await f.spawn(d, 'worker', 'FOUR', leader, held)).session.addr;
  await d.tick();
  finish(three, 'DONE THREE');
  await d.tick();
  clock = start + 27_000;
  finish(four, 'FAILED FOUR');
  await d.tick();
  assert.equal(wakes().length, 1);
  finish(leader, 'Leader finished');
  await d.shutdown();
  const recovered = f.daemon();
  t.after(recovered.shutdown);
  await recovered.tick();
  await recovered.tick();
  assert.equal(wakes().length, 2);
  assert.match(wakes()[1].input, /DONE THREE.*FAILED FOUR/s);
  const records = f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.equal(records.length, 4);
  assert.ok(records.every(message => message.phase === 'received'));
  assert.equal(new Set(records.map(message => message.received.inputId)).size, 2);
});

test('reports a streamed worker timeout and late result once without replaying an already delivered peer', async t => {
  let advance = 0;
  const f = fixture(t, { window: 30_000, now: () => Date.now() + advance,
    watchOptions: { busyMs: 120_000 } });
  f.policy({ delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  const auditor = (await f.spawn(d, 'auditor', 'A')).session.addr;
  await d.tick();
  const fast = (await f.spawn(d, 'worker', 'FAST', leader, { prompt: 'HOLD worker' })).session.addr;
  const slow = (await f.spawn(d, 'worker', 'SLOW', leader, { prompt: 'HOLD worker' })).session.addr;
  await d.tick();
  f.sessions.get(leader).finish('dispatch ended');
  f.sessions.get(fast).finish('FAILED FAST');
  await d.tick();
  await d.tick();
  const batches = () => f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.deepEqual(new Set(batches().map(message => message.target.addr)), new Set([leader, auditor]));
  assert.equal(f.prompts.filter(message => message.addr === auditor).length, 2);
  advance = 31_000;
  await d.tick();
  await d.tick();
  const [timeout] = batches().filter(message => message.waveKind === 'timeout' && message.target.addr === leader);
  assert.equal(timeout.target.addr, leader);
  assert.match(timeout.text, /SLOW.*STUCK.*最近活动/s);
  assert.doesNotMatch(timeout.text, /FAILED FAST/);
  f.sessions.get(slow).finish('DONE SLOW', undefined, Date.now() + advance);
  await d.tick();
  await d.tick();
  assert.deepEqual(batches().filter(message => message.target.addr === leader).map(message => message.waveKind),
    ['stream', 'timeout', 'late']);
  assert.match(batches().at(-1).text, /DONE SLOW/);
  assert.equal((await d.handle('notifications', { history: true })).notifications.filter(item => item.type === 'wave-timeout').length, 1);
});

test('uses native agy activity to interrupt an in-flight queue delivery and continue', async t => {
  const f = fixture(t);
  const daemon = f.daemon();
  const { session, deliveryId: first } = await daemon.handle('spawn', {
    role: 'leader', task: 'L', wave: 'W', cli: 'agy', model: 'model', effort: 'high',
    cwd: f.project, project: f.project, mode: 'headless', prompt: 'start',
  });
  await daemon.tick();
  const receipt = await daemon.handle('send', { target: session.addr, text: 'replacement', mode: 'interrupt' });
  for (let i = 0; i < 4; i++) await daemon.tick();
  const { messages } = f.read('inbox/state.json');
  assert.equal(messages.find(message => message.id === first).completion.outcome.kind, 'aborted');
  const replacement = messages.find(message => message.id === receipt.id).completion;
  assert.equal(replacement.body, 'L');
  assert.equal(replacement.replySource, 'native transcript');
  assert.equal(replacement.unconfirmed, undefined);
  assert.equal(f.prompts.length, 2);
});

test('counts Chinese per character and clips English by the approximate token budget', async () => {
  const { clipTokens } = await import('../lib/agent-memory/lib/token-budget.mjs');
  assert.equal(estimateTokens('甲乙abcd'), 3);
  for (const budget of [300, 1500]) {
    const chinese = clipTokens('字'.repeat(budget + 1), budget);
    assert.equal(estimateTokens(chinese), budget);
    assert.equal(Array.from(chinese).length, budget);
    const english = clipTokens('abcd'.repeat(budget + 1), budget);
    assert.equal(estimateTokens(english), budget);
    assert.ok(english.length > budget);
  }
});

test('index membership ignores edited Markdown and seal fallback plus partial window queue the timeout until the Leader turn ends', async t => {
  let advance = 0;
  const f = fixture(t, { sealWindow: 100_000, window: 600_000, partialWindow: 20_000, uncertainWindow: 800_000,
    now: () => Date.now() + advance });
  const d = f.daemon();
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  await f.barrier(d, 'FAST', leader, { prompt: 'RETURN DONE FAST' });
  const slow = await f.barrier(d, 'SLOW', leader, { prompt: 'HOLD worker' });
  writeFileSync(join(f.project, '.project', 'workers.md'), 'FAKE | t777 | codex | dispatched | | wave=W\n');
  await d.tick();
  await d.tick();
  let wave = Object.values(f.read('relay/state.json').waves)[0];
  assert.equal(wave.deadline, null);
  assert.equal(wave.members.length, 2);
  assert.equal(f.prompts.filter(row => row.input.includes('波次 W')).length, 0);

  advance = 130_000;
  await d.tick();
  await d.tick();
  wave = Object.values(f.read('relay/state.json').waves)[0];
  assert.equal(wave.deadline - wave.sealedAt, 20_000);
  const timeouts = f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.equal(timeouts.length, 1);
  assert.match(timeouts[0].text, /FAST.*DONE.*SLOW.*STUCK.*最近活动/s);
  assert.doesNotMatch(timeouts[0].text, /FAKE/);
  assert.equal(f.prompts.filter(row => row.input.includes('波次 W')).length, 0);
  f.sessions.get(leader).finish('Leader current work finished');
  await d.tick();
  await d.tick();
  assert.equal(f.prompts.filter(row => row.input.includes('波次 W')).length, 1);
  assert.ok((await d.handle('state', { target: leader })).notifications.some(event => event.type === 'wave-timeout'));
  await assert.rejects(f.barrier(d, 'EXTRA', leader), { code: 'wave-sealed' });
  const replacement = await f.barrier(d, 'SLOW', leader, { wave: 'W2', prompt: 'RETURN DONE SLOW new wave' });
  f.sessions.get(slow.session.addr).finish('DONE SLOW old wave');
  for (let i = 0; i < 4; i++) await d.tick();
  assert.match(readFileSync(join(f.project, '.project/workers.md'), 'utf8'), /SLOW .*superseded.*wave=W/);
  assert.equal(f.prompts.filter(row => row.input.includes('DONE SLOW old wave')).length, 0);
  assert.ok(f.prompts.some(row => row.input.includes('DONE SLOW new wave') && row.addr !== replacement.session.addr));
});

test('a blocked barrier escalates once while holding the set and keeps FAILED/MISMATCH with the Leader', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance, uncertainWindow: 800_000 });
  f.policy({ roles: { leader: { maxActiveWorkers: 4 } } });
  const d = f.daemon();
  const auditor = (await f.spawn(d, 'auditor', 'AUDIT')).session.addr;
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  await f.barrier(d, 'BLOCK1', leader, { prompt: 'RETURN BLOCKED BLOCK1' });
  await f.barrier(d, 'BLOCK2', leader, { prompt: 'RETURN BLOCKED BLOCK2' });
  await f.barrier(d, 'FAILED', leader, { prompt: 'RETURN FAILED FAILED' });
  const tail = (await f.barrier(d, 'TAIL', leader, { prompt: 'HOLD TAIL' })).session.addr;
  for (let i = 0; i < 3; i++) await d.tick();
  const batches = () => f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.equal(batches().length, 0);
  f.sessions.get(leader).finish('dispatch ended');
  await assert.rejects(f.barrier(d, 'CROSS', leader), { code: 'wave-sealed' });
  advance = 61_000;
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal(batches().length, 0);
  const blocked = (await d.handle('notifications', { history: true })).notifications.filter(item => item.type === 'blocked-escalation');
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].text, /波次 W（阻塞）.*BLOCKED BLOCK1.*BLOCKED BLOCK2/s);
  assert.doesNotMatch(blocked[0].text, /FAILED/);
  assert.equal(Object.values(f.read('relay/state.json').waves)[0].closed, undefined);
  f.sessions.get(tail).finish('DONE TAIL');
  await d.shutdown();
  const recovered = f.daemon();
  for (let i = 0; i < 4; i++) await recovered.tick();
  const finished = batches().filter(message => message.target.addr === leader);
  assert.equal(finished.length, 1);
  assert.match(finished[0].text, /BLOCKED BLOCK1.*BLOCKED BLOCK2.*FAILED FAILED.*DONE TAIL/s);
  const copies = batches().filter(message => message.target.addr === auditor);
  assert.equal(copies.length, 1);
  assert.equal(f.prompts.filter(row => row.addr === leader && deliveryId(row.input) === finished[0].id).length, 1);
  if (f.sessions.get(leader).session.status().value.kind === 'running') f.sessions.get(leader).finish('Wave read.');
  await recovered.handle('stop', { target: tail });
  await f.barrier(recovered, 'MISMATCH', leader, { wave: 'M', prompt: 'RETURN DONE MISMATCH\n全绿，通过 8 项' });
  for (let i = 0; i < 4; i++) await recovered.tick();
  const mismatch = batches().find(message => message.target.addr === leader && /波次 M.*证据 MISMATCH/s.test(message.text));
  assert.ok(mismatch);
  assert.ok(f.prompts.some(row => row.addr === leader && deliveryId(row.input) === mismatch.id));
  assert.equal(f.prompts.filter(row => row.addr === auditor).length, 3);
});

test('a sealed wave whose BLOCKED members and final result arrive within the window wakes Leader once', async t => {
  let advance = 0;
  const f = fixture(t, { blockedWindow: 10_000, now: () => Date.now() + advance });
  const d = f.daemon();
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  await f.barrier(d, 'B1', leader, { prompt: 'RETURN BLOCKED B1' });
  await f.barrier(d, 'B2', leader, { prompt: 'RETURN BLOCKED B2' });
  const tail = (await f.barrier(d, 'FAST', leader, { prompt: 'HOLD FAST' })).session.addr;
  f.sessions.get(leader).finish('dispatch ended');
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal(f.read('inbox/state.json').messages.filter(message => message.waveBatch).length, 0);
  f.sessions.get(tail).finish('DONE FAST');
  for (let i = 0; i < 3; i++) await d.tick();
  advance = 11_000;
  await d.tick();
  const received = f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.equal(received.length, 1);
  assert.match(received[0].text, /BLOCKED B1.*BLOCKED B2.*DONE FAST/s);
  assert.deepEqual(received[0].skillModules, ['needs-decision']);
  assert.equal(f.prompts.filter(row => row.addr === leader && row.input.includes('波次 W')).length, 1);
});

test('continuation batch reports in acceptance order and does not separately forward member completions', async t => {
  const f = fixture(t);
  const d = f.daemon();
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  f.sessions.get(leader).finish('ready');
  await d.tick();
  const a = (await f.spawn(d, 'worker', 'A', leader)).session.addr;
  const b = (await f.spawn(d, 'worker', 'B', leader)).session.addr;
  for (let i = 0; i < 4; i++) await d.tick();
  const batch = randomUUID(), batchSize = 2;
  const first = await d.handle('send', { target: a, mode: 'queue', text: 'HOLD A', batch, batchSize }, leader);
  const second = await d.handle('send', { target: b, mode: 'queue', text: 'RETURN DONE B', batch, batchSize }, leader);
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal(f.read('inbox/state.json').messages.some(message => message.continuationBatch), false);
  f.sessions.get(a).finish('DONE A');
  for (let i = 0; i < 3; i++) await d.tick();
  const messages = f.read('inbox/state.json').messages;
  const work = messages.filter(message => message.continuationBatch === batch);
  assert.equal(work.length, 1);
  assert.equal(work[0].target.addr, leader);
  assert.match(work[0].text, /DONE A.*DONE B/s);
  assert.equal(messages.some(message => [first.id, second.id].includes(message.replyTo)), false);
});

test('headless agent-state keeps quiet work active and notifies once for quota across restart', async t => {
  let advance = 0;
  const sessionOptions = {};
  const f = fixture(t, { now: () => Date.now() + advance, watchOptions: { busyMs: 25 }, sessionOptions });
  sessionOptions.agentState = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  advance = 1000;
  await d.tick();
  await d.tick();
  const headless = await d.handle('state', { target: leader.addr });
  assert.equal(headless.state, 'working');
  assert.equal(headless.reason, undefined);
  f.sessions.get(leader.addr).finish('', { kind: 'failed', failure: 'rate_limited' });
  await d.tick();
  await d.tick();
  await d.shutdown();
  const resumed = f.daemon();
  t.after(resumed.shutdown);
  await resumed.tick();
  const notices = (await resumed.handle('notifications', { take: true })).notifications;
  assert.deepEqual(notices.filter(row => row.reason != null).map(row => row.reason), ['quota-wait']);
  assert.ok(notices.some(row => row.type === 'delivery-health'));
  assert.deepEqual((await resumed.handle('notifications', { take: true })).notifications, []);
});

test('ordinary late result gets one supplement across restart under the original registration', async t => {
  let advance = 0;
  const f = fixture(t, { window: 200_000, partialWindow: 30_000, now: () => Date.now() + advance });
  const d = f.daemon();
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  await f.barrier(d, 'FAST', leader, { prompt: 'RETURN DONE FAST' });
  const late = await f.barrier(d, 'LATE', leader, { prompt: 'HOLD worker' });
  f.sessions.get(leader).finish('dispatch ended');
  for (let i = 0; i < 3; i++) await d.tick();
  advance = 35_000;
  for (let i = 0; i < 3; i++) await d.tick();
  const initial = f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.equal(initial.length, 1);
  assert.match(initial[0].text, /LATE.*STUCK/);
  f.sessions.get(late.session.addr).finish('DONE LATE');
  await d.tick();
  await d.shutdown();
  const recovered = f.daemon();
  for (let i = 0; i < 4; i++) await recovered.tick();
  const deliveries = f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  assert.equal(deliveries.length, 2);
  assert.equal(deliveries[0].id, initial[0].id);
  assert.match(deliveries[1].text, /波次 W（补投）[\s\S]*DONE LATE/);
  assert.equal(f.prompts.filter(({ input }) => input.includes('波次 W（补投）')).length, 1);
});

test('a stale headless interrupt leaves the successor root running', async t => {
  const f = fixture(t);
  const d = f.daemon();
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  await d.tick();
  const pending = await d.handle('send', { mode: 'interrupt', target: leader, text: 'must not run' });
  const target = f.sessions.get(leader);
  target.finish('first root complete');
  await target.session.prompt('[loom:' + randomUUID() + ']\nHOLD successor');
  await d.tick();
  const state = await d.handle('state', { target: leader });
  assert.equal(state.state, 'working');
  const result = state.deliveries.find(delivery => delivery.id === pending.id);
  assert.equal(result.deliveryStatus, 'refused');
  assert.equal(result.issue, 'target-turn-ended');
  assert.equal(f.prompts.some(({ input }) => input.endsWith('must not run')), false);
});

for (const explicit of [true, false]) {
  test(`${explicit ? 'explicit' : 'streaming'} worker continuations coalesce BLOCKED into one early wake and one remainder`, async t => {
    let advance = 0;
    const f = fixture(t, { blockedWindow: 10_000, now: () => Date.now() + advance });
    f.policy({ delivery: { coalesceMs: 10_000 }, roles: { leader: { maxActiveWorkers: 4 } } });
    const d = f.daemon();
    const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
    await d.tick();
    const tasks = ['BLOCK1', 'BLOCK2', 'FINISHED', 'TAIL'];
    const workers = [];
    for (const task of tasks) workers.push((await f.barrier(d, task, leader)).session.addr);
    f.sessions.get(leader).finish('dispatch done');
    for (let i = 0; i < 4; i++) await d.tick();
    const fields = explicit ? { batch: randomUUID(), batchSize: tasks.length } : {};
    const messages = ['RETURN BLOCKED BLOCK1', 'RETURN BLOCKED BLOCK2', 'RETURN DONE FINISHED', 'HOLD TAIL'];
    for (const [i, target] of workers.entries()) await d.handle('send', { target, mode: 'queue', text: messages[i], ...fields }, leader);
    for (let i = 0; i < 3; i++) await d.tick();
    const wakes = () => f.read('inbox/state.json').messages.filter(message => message.continuationBatch);
    assert.equal(wakes().length, explicit ? 0 : 3);
    advance = 11_000;
    await d.tick();
    await d.tick();
    assert.equal(wakes().length, explicit ? 1 : 3);
    const continuations = () => f.prompts.filter(row => row.addr === leader && row.input.includes('续作批次'));
    const firstWake = await t.waitFor(async () => {
      await d.tick();
      const [first] = continuations();
      assert.ok(first, 'first continuation reached the Leader');
      return first.input;
    }, { timeout: 15_000 });
    assert.match(firstWake, /BLOCKED BLOCK1.*BLOCKED BLOCK2.*DONE FINISHED/s);
    assert.doesNotMatch(firstWake, /TAIL/);
    f.sessions.get(workers[3]).finish('DONE TAIL');
    for (let i = 0; i < 4; i++) await d.tick();
    assert.equal(wakes().length, explicit ? 2 : 4);
    assert.match(wakes().at(-1).text, /DONE TAIL/);
    assert.doesNotMatch(wakes().at(-1).text, /BLOCKED|DONE FINISHED/);
    await t.waitFor(async () => {
      await d.tick();
      assert.equal(continuations().length, 2);
    }, { timeout: 15_000 });
  });
}

test('pushes a coalesced BLOCKED wave and explicit project events once to the managed Super', async t => {
  const external = [];
  const f = fixture(t, { externalNotification: async (_, events) => external.push(events) });
  const d = f.daemon();
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await d.tick();
  for (const task of ['B1', 'B2']) await f.barrier(d, task, leader.addr, { prompt: 'RETURN BLOCKED ' + task });
  f.sessions.get(leader.addr).finish('dispatch complete');
  await d.tick();
  await d.tick();
  const pushed = () => f.read('inbox/state.json').messages.filter(message => message.projectEvents);
  assert.equal(pushed().length, 1);
  assert.equal(pushed()[0].target.addr, superSession.addr);
  assert.match(pushed()[0].text, /BLOCKED B1.*BLOCKED B2/s);

  await assert.rejects(d.handle('notifications', { decision: 'ordinary review' }, auditor.addr), { code: 'invalid-arguments' });
  await assert.rejects(d.handle('notifications', { take: true }, leader.addr), { code: 'invalid-arguments' });
  await d.handle('notifications', { decision: 'blocking audit evidence', auditEscalation: 'major-risk' }, auditor.addr);
  await d.handle('notifications', { complete: 'controlled project complete' });
  const seen = (await d.handle('notifications', {})).notifications;
  assert.deepEqual(seen.map(event => event.type).sort(), ['blocked-escalation', 'needs-decision', 'project-completed']);
  assert.deepEqual((await d.handle('notifications', {})).notifications, seen);
  assert.equal((await d.handle('notifications', { take: true }, superSession.addr)).notifications.length, 3);
  assert.deepEqual((await d.handle('notifications', {})).notifications, []);
  await d.tick();
  await d.tick();
  assert.equal(pushed().length, 2);
  assert.match(pushed()[1].text, /blocking audit evidence.*controlled project complete/s);
  await d.shutdown();
  const recovered = f.daemon();
  await recovered.tick();
  assert.equal(pushed().length, 2);
  assert.equal((await recovered.handle('notifications', { history: true })).notifications.length, 3);
  const id = randomUUID();
  const attemptAt = Date.now() - 361_000;
  publish(f.project, { id, text: 'unconfirmed test input', phase: 'sending', issue: 'uncertain', attemptAt,
    createdAt: attemptAt, requestedMode: 'queue', mode: 'queue',
    target: { addr: auditor.addr, backend: auditor.backend, provider: auditor.cli, createdAt: auditor.startedAt } });
  await recovered.tick();
  const uncertain = (await recovered.handle('board', {})).todos.filter(item => item.stage === 'upgrade-delivery' && item.subject === id);
  assert.equal(uncertain.length, 1);
  assert.equal(uncertain[0].owner, 'super');
  assert.equal(pushed().length, 2);
  assert.deepEqual(external.flat(), []);
  await recovered.shutdown();
});

function fixtureRulingsReceipt(project) {
  let content = '';
  try { content = readFileSync(join(project, '.project/rulings.md'), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return 'rulingsVersion: ' + payloadDigest(content);
}

const gateReceipt = (project, packet, verdict = 'PASS', detail = '') =>
  [verdict, detail, 'Evidence: ' + packet, fixtureRulingsReceipt(project)].filter(Boolean).join('\n');
const auditReceipt = (project, prompt, verdict = 'PASS', detail = '') =>
  gateReceipt(project, /Read gate packet ([^\n]+)/.exec(prompt)[1], verdict, detail);

function handoverBrief(f, addr) {
  const { input } = f.prompts.find(message => message.addr === addr);
  const [, path, digest] = /Read (\.project\/replies\/([a-f0-9]{64})\.txt) \(SHA-256\)/.exec(input);
  const brief = readFileSync(join(f.project, path), 'utf8');
  const ack = brief.trimEnd().split('\n').at(-1);
  assert.equal(payloadDigest(brief), digest);
  assert.match(ack, /^HANDOVER-ACK [0-9a-f-]+$/);
  assert.ok(!input.includes(ack));
  return { brief, ack };
}

async function acceptedHandover(f, d, addr, extra = '') {
  const { brief, ack } = handoverBrief(f, addr);
  const job = f.read(`loomd/sessions/${addr}.json`);
  const { rules } = (await d.handle('status', {})).sessions.find(row => row.addr === addr);
  const facts = Object.entries(job.rotationFacts).map(([name, value]) => `${name}: ${value}`);
  return [ack, ...facts, `Brief SHA-256: ${payloadDigest(brief)}`, `ruleVersion: ${rules.ruleVersion}`,
    `rulingsVersion: ${rules.rulingsVersion}`, `DONE ${job.handoverItems[0]}`, extra].filter(Boolean).join('\n');
}

const nextWork = '## Do now\n- Reconcile the pending work against the handover evidence.';

test('rotation reports missing, oversized and overlong handoff notes', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session } = await f.spawn(d, 'leader', 'L');
  const rotate = (prepare = false) => d.handle('rotate', { self: true, prepare }, session.addr);
  const { rotation: { notePath } } = await rotate(true);
  await assert.rejects(rotate(), /handoff document is missing/i);
  writeFileSync(notePath, '文'.repeat(4097));
  await assert.rejects(rotate(), /12 KiB size limit/);
  const sixtyLines = nextWork + '\n## Background' + '\nReviewed.'.repeat(57);
  writeFileSync(notePath, sixtyLines + '\nReviewed.\n');
  await assert.rejects(rotate(), /61\/60 lines/);
  writeFileSync(notePath, sixtyLines + '.'.repeat(12 * 1024 - Buffer.byteLength(sixtyLines)));
  assert.equal((await rotate()).rotation.status, 'scheduled');
});

test('holds queued input and worker results until the Leader’s native briefing turn acknowledges the complete file', async t => {
  const f = fixture(t);
  writeFileSync(join(f.project, '.project/charter.md'), '## 目标\n- 验证交接\n');
  writeFileSync(join(f.project, '.project/rulings.md'), '## 3\n> 先看原件。\n');
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const { session: worker, deliveryId: workerFirst } = await f.spawn(d, 'worker', 'W1', leader.addr, { prompt: 'HOLD FIRST' });
  await d.tick();
  const continuation = await d.handle('send', { target: worker.addr, text: 'RETURN DONE W1 continued', mode: 'queue' }, leader.addr);
  const input = { target: leader.addr, text: 'an unattempted request', mode: 'queue', id: randomUUID() };
  await d.handle('send', input);
  const tail = '交接剩余内容'.repeat(4000);
  const { session: successor, retired, deliveryId } = await f.spawn(d, 'leader', 'NEXT', undefined, {
    'handover-from': leader.addr, prompt: 'start replacement\n' + tail + '\n\n' + nextWork,
  });
  assert.equal(retired, undefined);
  const during = { target: 'leader', text: 'queued by role during handover', mode: 'queue', id: randomUUID() };
  assert.equal((await d.handle('send', during)).addr, leader.addr);
  const urgent = await d.handle('send', { target: 'leader', text: 'held interrupt during handover', mode: 'interrupt' });
  assert.deepEqual([urgent.mode, urgent.downgraded], ['queue', true]);
  await d.tick();
  assert.equal(f.prompts.find(message => message.addr === successor.addr).input.startsWith('[loom:' + deliveryId + ']'), true);
  const { brief, ack } = handoverBrief(f, successor.addr);
  assert.match(brief, new RegExp(leader.addr + '.*start replacement', 's'));
  assert.match(brief, /## 项目章程\n\.project\/charter\.md\n目标 · 验证交接/);
  assert.match(brief, /## 裁决账本\n\.project\/rulings\.md\n裁决 3\n> 先看原件。/);
  assert.ok(brief.includes(tail) && brief.includes(input.id) && brief.includes(continuation.id));
  assert.match(brief, /## 项目文件\n- \.project\/policy\.json.*## 开放卡片和波次\n- W1 · 波次 W/s);

  f.sessions.get(leader.addr).finish('Waiting for handover');
  f.sessions.get(worker.addr).finish('DONE W1 first wave');
  await d.tick();
  await d.tick();
  assert.notEqual((await d.handle('state', { target: leader.addr })).state, 'exited');
  assert.equal(f.prompts.filter(item => item.addr === leader.addr || item.addr === successor.addr).length, 2);
  const waiting = f.read('inbox/state.json').messages.find(message => message.id === during.id);
  assert.equal(waiting.target.addr, leader.addr);
  assert.equal(waiting.phase, 'queued');
  assert.equal(waiting.typedAt, undefined);
  assert.equal(f.read('inbox/state.json').messages.find(message => message.id === urgent.id).typedAt, undefined);
  assert.equal((await d.handle('ls', {})).pendingContinuations[0]?.parent ?? leader.addr, leader.addr);
  f.sessions.get(successor.addr).finish(await acceptedHandover(f, d, successor.addr));
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal((await d.handle('state', { target: leader.addr })).state, 'exited');
  await d.tick();
  const messages = f.read('inbox/state.json').messages;
  assert.equal(messages.find(message => message.id === input.id).target.addr, successor.addr);
  assert.equal(messages.find(message => message.id === during.id).target.addr, successor.addr);
  assert.equal(messages.find(message => message.id === urgent.id).target.addr, successor.addr);
  assert.equal((await d.handle('send', during)).id, during.id);
  assert.equal(messages.find(message => message.id === workerFirst).waveParent, leader.addr);
  assert.equal(messages.find(message => message.waveBatch).target.addr, successor.addr);
  assert.equal(messages.find(message => message.continuationMembers?.includes(continuation.id)).target.addr, successor.addr);
  assert.equal((await d.handle('send', input)).id, input.id);
  await d.shutdown();
});

for (const cli of ['claude', 'agy', 'codex', 'opencode']) test(`a long ${cli} TUI handover fits one holder write and preserves the full briefing`, async t => {
  const terminal = { address: 't1', pid: 101, created_ms: 1, status_ms: 1, state: 'live' };
  const f = fixture(t, { sessionOptions: { getPane: async () => terminal, openPane: async () => ({ terminal }) } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: old } = await f.spawn(d, 'auditor', 'OLD');
  const prompt = '交接内容。'.repeat(120);
  const { pasteChunk } = await import('../tui/holder-paste.mjs');
  const { session: next, deliveryId } = await f.spawn(d, 'auditor', 'NEXT', undefined, {
    cli, mode: 'tui', 'handover-from': old.addr, prompt: prompt + '\n\n' + nextWork,
  });
  const { text } = f.read('inbox/state.json').messages.find(item => item.id === deliveryId);
  assert.ok(Buffer.byteLength('\x1b[200~' + wireText(deliveryId, text) + '\x1b[201~') <= pasteChunk);
  f.prompts.push({ addr: next.addr, input: text });
  const { brief } = handoverBrief(f, next.addr);
  assert.ok(brief.includes(prompt));
  assert.match(brief, /Loom role guidance/);
  assert.ok(brief.includes(roleCore('auditor')));
  assert.match(text, /\[loom-skill:successor\].*首行原样写 HANDOVER-ACK/s);
  assert.ok(brief.includes(old.addr));
});

test('a role delivery waits for the acknowledgement even if the predecessor has exited', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: old } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const { session: next } = await f.spawn(d, 'leader', 'NEXT', undefined, { 'handover-from': old.addr, prompt: nextWork });
  const delivery = await d.handle('send', { target: 'leader', mode: 'queue', text: 'Queued before the slot becomes vacant' });
  await d.handle('stop', { target: old.addr });
  await assert.rejects(d.handle('send', { target: 'leader', mode: 'queue', text: 'During the vacant slot' }), { code: 'not-found' });
  const saved = () => f.read('inbox/state.json').messages.find(message => message.id === delivery.id);
  await d.tick();
  assert.deepEqual([saved().target.addr, saved().phase, saved().typedAt], [old.addr, 'queued', undefined]);
  f.sessions.get(next.addr).finish(await acceptedHandover(f, d, next.addr));
  await d.tick();
  await d.tick();
  assert.equal(saved().target.addr, next.addr);
});

for (const [role, cli] of [['leader', 'agy'], ['auditor', 'claude']]) test(`${role} self-rotation uses a normal wake and waits for idle and acknowledgement`, async t => {
  const state = mkdtempSync(join(realpathSync(tmpdir()), 'loom-rotation-auth-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const sessionOptions = {};
  const f = fixture(t, { sessionOptions });
  const capabilities = sessionOptions.capabilities = socketCapabilities(f.project, { XDG_STATE_HOME: state });
  f.policy({ roles: { [role]: { rotateAt: 'gate' } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: old } = await f.spawn(d, role, 'OLD', undefined, { cli, model: 'same-model', effort: 'low', prompt: 'HOLD startup' });
  const oldCapability = f.sessions.get(old.addr).capability;
  assert.equal(capabilities.identify(oldCapability, d.liveCaller)?.addr, old.addr);
  await d.tick();
  const prior = f.read('inbox/state.json').messages.length;
  await d.handle('notifications', { gateComplete: 'ROT-SELF' });
  assert.equal(f.read('inbox/state.json').messages.length, prior);
  const existing = await d.handle('send', { target: role, text: 'HOLD existing delivery', mode: 'queue' });
  f.sessions.get(old.addr).finish('Startup finished.');
  await d.tick();
  let wire = f.prompts.find(item => deliveryId(item.input) === existing.id);
  assert.match(wire.input, /换班提示.*\[loom-skill:rotation\].*role rotate self/s);
  await assert.rejects(d.handle('rotate', { self: true, model: 'override' }, old.addr), { code: 'invalid-arguments' });
  const { rotation: { notePath } } = await d.handle('rotate', { self: true, prepare: true }, old.addr);
  const note = 'Keep the accepted gate. Review only the next candidate.';
  writeFileSync(notePath, note + '\n\n' + nextWork);
  const first = await d.handle('rotate', { self: true, reason: 'handoff readiness' }, old.addr);
  assert.equal((await d.handle('rotate', { self: true }, old.addr)).rotation.requestId, first.rotation.requestId);
  await d.tick();
  assert.equal(f.sessions.size, 1);
  f.sessions.get(old.addr).finish('Ready to hand over.');
  await d.tick();
  await d.tick();
  const next = (await d.handle('state', { target: old.addr })).rotations[0].successor;
  const nextCapability = f.sessions.get(next).capability;
  assert.ok(nextCapability && nextCapability !== oldCapability);
  assert.equal(capabilities.identify(nextCapability, d.liveCaller), undefined);
  assert.equal(capabilities.identify(oldCapability, d.liveCaller)?.addr, old.addr);
  const { brief, ack } = handoverBrief(f, next);
  assert.ok(brief.includes(note) && brief.includes(notePath) && brief.includes('handoff readiness'));
  const job = f.read(`loomd/sessions/${next}.json`);
  assert.deepEqual([job.row.cli, job.row.model, job.row.effort, job.row.backend, job.row.cwd],
    [old.cli, old.model, old.effort, old.backend, old.cwd]);
  assert.equal((await d.handle('state', { target: role })).addr, old.addr);
  f.sessions.get(next).finish(await acceptedHandover(f, d, next));
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal(capabilities.identify(oldCapability, d.liveCaller), undefined);
  assert.equal(capabilities.identify(oldCapability, d.liveCaller), undefined);
  assert.equal(capabilities.identify(nextCapability, d.liveCaller)?.addr, next);
  assert.equal((await d.handle('state', { target: role })).addr, next);
  assert.equal((await d.handle('state', { target: old.addr })).state, 'exited');
  const history = (await d.handle('notifications', { history: true })).notifications;
  const success = history.find(event => event.type === `${role}-rotation-completed`);
  assert.equal(success.addr, next);
  assert.equal(Boolean(success.logOnly), role === 'leader');
});

test('Leader self-rotation lists active work and reports completion on the Auditor’s next ordinary delivery', async t => {
  const f = fixture(t);
  f.policy({ roles: { leader: { rotateAt: 'gate' } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: auditor } = await f.spawn(d, 'auditor', 'AUD');
  const { session: leader } = await f.spawn(d, 'leader', 'LEAD', undefined, { prompt: 'HOLD Leader startup' });
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready.');
  const { session: worker } = await f.spawn(d, 'worker', 'OPEN-CARD', leader.addr, { prompt: 'HOLD active work' });
  await d.tick();
  await d.handle('notifications', { gateComplete: 'GATE-WITH-ACTIVE-CARD' });
  const original = await d.handle('send', { target: 'leader', mode: 'queue', text: 'HOLD ordinary Leader delivery' });
  await d.tick();
  assert.doesNotMatch(f.prompts.find(item => deliveryId(item.input) === original.id).input, /换班提示/);
  f.sessions.get(leader.addr).finish('Ready to hand over.');
  const { rotation: { notePath, inFlight } } = await d.handle('rotate', { self: true, prepare: true }, leader.addr);
  assert.deepEqual(inFlight.map(item => item.addr), [worker.addr]);
  writeFileSync(notePath, 'Wait for the integration result.\n\n' + nextWork);
  await assert.rejects(d.handle('rotate', { self: true }, leader.addr), { code: 'rotation-work-unlisted' });
  writeFileSync(notePath, 'Wait for the integration result from OPEN-CARD.\n\n' + nextWork);
  await d.handle('rotate', { self: true }, leader.addr);
  await d.tick();
  await d.tick();
  const next = (await d.handle('state', { target: leader.addr })).rotations[0].successor;
  const { brief, ack } = handoverBrief(f, next);
  assert.match(brief, /开放卡片和波次[\s\S]*OPEN-CARD/);
  f.sessions.get(next).finish(await acceptedHandover(f, d, next));
  await d.tick();
  assert.equal(f.read('inbox/state.json').messages.filter(item => item.target.addr === auditor.addr).length, 1);
  const sent = await d.handle('send', { target: 'auditor', mode: 'queue', text: 'HOLD next gate' });
  await d.tick();
  const input = f.prompts.find(item => deliveryId(item.input) === sent.id).input;
  assert.ok(input.includes(`Loom leader 换班完成：${leader.addr} → ${next}`));
});

for (const bound of ['time', 'turns']) test(`an unanswered Leader rotation signal escalates to the Auditor at the ${bound} bound`, async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  f.policy({ roles: { leader: { rotateAt: 'gate' } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: auditor } = await f.spawn(d, 'auditor', 'AUD');
  const { session: leader } = await f.spawn(d, 'leader', 'LEAD');
  await d.handle('notifications', { gateComplete: 'OVERDUE-GATE' });
  await d.tick();
  assert.equal(f.read('inbox/state.json').messages.filter(item => item.target.addr === auditor.addr).length, 1);
  if (bound === 'time') {
    advance = 15 * 60_000;
  } else {
    f.sessions.get(leader.addr).finish('Startup finished.');
    await d.tick();
    for (let i = 0; i < 3; i++) {
      await d.handle('send', { target: 'leader', mode: 'queue', text: 'HOLD ordinary delivery ' + i });
      await d.tick();
      f.sessions.get(leader.addr).finish('Continuing.');
      await d.tick();
    }
  }
  await d.tick();
  await d.tick();
  const history = (await d.handle('notifications', { history: true })).notifications;
  const overdue = history.filter(event => event.type === 'needs-decision' && event.reason === 'self-rotation-overdue');
  assert.equal(overdue.length, 1);
  assert.equal(overdue[0].addr, leader.addr);
  assert.equal(overdue[0].pushRoute, auditor.addr);
});

test('invariant [retry] failed self-rotation stops overdue notices and hands off to Super after two failures', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: old } = await f.spawn(d, 'auditor', 'OLD');
  await d.tick();
  const { rotation: { notePath } } = await d.handle('rotate', { self: true, prepare: true }, old.addr);
  writeFileSync(notePath, 'Keep the current gate and wait for the next candidate.\n\n' + nextWork);
  const overdueId = `self-rotation:${old.addr}:overdue`;
  const histories = async () => (await d.handle('notifications', { history: true })).notifications;
  for (let attempt = 0; attempt < 2; attempt++) {
    await d.handle('rotate', { self: true }, old.addr);
    await d.tick();
    await d.tick();
    const next = (await d.handle('state', { target: old.addr })).rotations.at(-1).successor;
    f.sessions.get(next).finish('The fixture omitted the acknowledgement.');
    await d.tick();
    assert.equal((await d.handle('state', { target: 'auditor' })).addr, old.addr);
    const pushed = (await histories()).filter(event => event.id.startsWith('self-rotation:') && event.type === 'needs-decision');
    assert.equal(pushed.filter(event => event.id.endsWith(':retry-exhausted')).length, attempt);
    if (attempt) break;
    const existing = await d.handle('send', { target: 'auditor', text: 'HOLD ordinary input', mode: 'queue' });
    await d.tick();
    assert.match(f.prompts.find(row => deliveryId(row.input) === existing.id).input,
      /first-turn-missing-acknowledgement.*role rotate self/s);
    f.sessions.get(old.addr).finish('Preparing the retry.');
    advance += 16 * 60_000;
    await d.tick();
    assert.ok((await histories()).some(event => event.id === overdueId && event.resolvedAt == null));
  }
  await assert.rejects(d.handle('rotate', { self: true }, old.addr), { code: 'rotation-retry-exhausted' });
  await assert.rejects(d.handle('rotate', { self: true, prepare: true }, old.addr), { code: 'rotation-retry-exhausted' });
  advance += 16 * 60_000;
  await d.tick();
  const rows = await todoById(d);
  assert.ok(isClosedTodo(rows.get('decision:' + overdueId)));
  const takeover = rows.get(`decision:self-rotation:${old.addr}:retry-exhausted`);
  assert.deepEqual([takeover?.owner, takeover?.stage, takeover?.resolvedAt ?? null], ['super', 'takeover', null]);
  assert.match(takeover.text, /Super/);
  assert.equal((await d.handle('rotate', { target: old.addr })).rotation.status, 'scheduled');
});

test('an overdue agy TUI handover closes only its successor pane and retries persisted cleanup', async t => {
  let advance = 0;
  const panes = new Map(), kills = [], sends = [];
  const sessionOptions = {
    async openPane(_job, row) {
      const pid = 20 + panes.size;
      const terminal = { address: `t${pid}`, cwd: row.cwd, pid, created_ms: Date.now(),
        state: 'live', status: { state: 'idle' }, status_ms: Date.now() };
      panes.set(row.addr, terminal);
      return { terminal };
    },
    async getPane(_job, row) { return panes.get(row.addr); },
    async callHc(command, address) {
      const term = [...panes.values()].find(pane => pane.address === address);
      if (command === 'get') return term;
      if (command === 'read') return { how: 'screen', complete: true, text: '──────────\n>\n──────────\n? for shortcuts' };
      if (command === 'send') { sends.push(address); return; }
      assert.equal(command, 'kill');
      kills.push(address);
      if (kills.length === 1) throw new Error('fixture hc temporarily unavailable');
      Object.assign(term, { state: 'finished', finished_ms: Date.now() });
    },
  };
  const f = fixture(t, { now: () => Date.now() + advance, sessionOptions });
  const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  sessionOptions.agentState = { ...table, hcOnline: () => true, lookup(address) {
    const first = panes.entries().next().value;
    if (!first) return;
    const [addr, pane] = first;
    if (pane.address !== address || pane.state !== 'live') return;
    return { address, loomAddr: addr, source: 'hc', cli: 'agy', created: pane.created_ms, pid: pane.pid,
      state: 'idle', seq: 1, turn: 1, since: pane.created_ms, observedAt: Date.now() };
  } };
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: old } = await f.spawn(d, 'leader', 'OLD', undefined, { cli: 'agy', mode: 'tui' });
  const events = join(f.project, '.project', 'relay', 'events');
  mkdirSync(events, { recursive: true });
  appendFileSync(join(events, `${old.addr}.jsonl`), JSON.stringify({ cwd: f.project, receivedAt: Date.now(),
    conversationId: randomUUID(), hook_event_name: 'SessionStart' }) + '\n');
  await d.tick();
  const { rotation: { notePath } } = await d.handle('rotate', { self: true, prepare: true }, old.addr);
  writeFileSync(notePath, 'Continue verification at the next project boundary.\n\n' + nextWork);
  await d.handle('rotate', { self: true }, old.addr);
  await d.tick();
  const next = (await d.handle('state', { target: old.addr })).rotations[0].successor;
  const nextPane = panes.get(next);
  advance = 15 * 60_000;
  await d.tick();
  assert.deepEqual(kills, []);
  advance += 121_000;
  await d.tick();
  assert.deepEqual(kills, [nextPane.address]);
  assert.ok(!sends.includes(nextPane.address));
  assert.equal((await d.handle('state', { target: 'leader' })).addr, old.addr);
  await d.shutdown();
  // Releases before this fix could persist the failure without marking the job stopping.
  const jobPath = `loomd/sessions/${next}.json`;
  const job = f.read(jobPath);
  assert.equal(job.handoverFailure.reason, 'handover-delivery-timeout');
  delete job.stopping;
  writeFileSync(join(f.project, '.project', jobPath), JSON.stringify(job));
  d = f.daemon();
  await d.tick();
  await d.tick();
  assert.deepEqual(kills, [nextPane.address, nextPane.address]);
  assert.equal(nextPane.state, 'finished');
  assert.equal((await d.handle('state', { target: next })).state, 'closed');
  assert.equal((await d.handle('state', { target: 'leader' })).addr, old.addr);
});

for (const [role, startsWork] of [['auditor', true], ['auditor', false], ['leader', false]]) test(
  `handover Do now ${role} ${startsWork ? 'settles on its first work receipt' : 'leaves verification open without a nudge'}`, async t => {
    let advance = 0;
    const f = fixture(t, { now: () => Date.now() + advance });
    const d = f.daemon();
    t.after(d.shutdown);
    await f.spawn(d, role === 'leader' ? 'auditor' : 'super', 'UPSTREAM');
    const { session: old } = await f.spawn(d, role, 'OLD', undefined, { prompt: 'HOLD old turn' });
    await d.tick();
    f.sessions.get(old.addr).finish('Ready');
    const { rotation: { notePath } } = await d.handle('rotate', { self: true, prepare: true }, old.addr);
    writeFileSync(notePath, '## Do now\n- Verify completion for phase `goal5`.\n\n## Background\nAccepted evidence.');
    await d.handle('rotate', { self: true }, old.addr);
    await d.tick();
    await d.tick();
    const next = (await d.handle('state', { target: old.addr })).rotations[0].successor;
    const { brief, ack } = handoverBrief(f, next);
    assert.match(brief, /## Do now\n- Verify completion for phase `goal5`\.[\s\S]*## Background\nAccepted evidence/);
    assert.equal(brief.match(/^## Do now$/gm).length, 1);
    const startup = f.prompts.find(item => item.addr === next).input;
    assert.match(startup, /\[loom-skill:successor\].*接管生效/s);
    assert.equal(f.read('inbox/state.json').messages.some(message => message.target.addr === next && message.rotationActivation), false);
    await assert.rejects(d.handle('notifications', { complete: 'Unverified.', phase: 'goal5' }, next), { code: 'permission-denied' });
    f.sessions.get(next).finish(startsWork ? await acceptedHandover(f, d, next) : ack);
    await d.tick();
    advance += 6 * 60_000 + 100;
    await d.tick();
    assert.equal((await d.handle('state', { target: role })).addr, startsWork ? next : old.addr);
    assert.deepEqual(f.prompts.filter(item => item.addr === next).map(item => item.input), [startup]);
    assert.equal((await todoRows(d)).filter(row => row.kind === 'handover-verify' && row.resolvedAt == null).length, startsWork ? 0 : 1);
  });

test('external Super sends to the live role and receives project notification receipts and replies', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: retired } = await f.spawn(d, 'leader', 'OLD');
  await d.handle('stop', { target: retired.addr });
  const { session: leader } = await f.spawn(d, 'leader', 'LIVE');
  await d.tick();
  f.sessions.get(leader.addr).finish('Startup finished.');
  const cli = await cliFor(t, f, () => d);
  assert.equal(JSON.parse((await cli('state', 'leader')).stdout).addr, leader.addr);
  await assert.rejects(d.handle('send', { target: 'leader', from: 'super', mode: 'queue', text: 'spoof' }, leader.addr),
    { code: 'invalid-arguments' });
  const accepted = await d.handle('send', { target: 'leader', from: 'super', mode: 'queue', expectReply: true, text: 'HOLD request' });
  assert.equal(accepted.addr, leader.addr);
  await d.tick();
  assert.deepEqual(f.read('inbox/state.json').messages.find(item => item.id === accepted.id).from,
    { addr: 'super', role: 'super', external: true });
  f.sessions.get(leader.addr).finish('The requested answer.');
  await d.tick();
  const history = (await d.handle('notifications', { history: true })).notifications.filter(event => event.deliveryId === accepted.id);
  assert.deepEqual(history.map(event => event.type), ['super-delivery-receipt', 'super-delivery-reply']);
  assert.equal(history[1].text, 'The requested answer.');
  const { notifications } = await d.handle('board', {});
  assert.equal(notifications.routineReceipts, 1);
  assert.ok(notifications.last.some(event => event.id === history[1].id));
  assert.ok(notifications.last.every(event => event.id !== history[0].id));
  assert.equal((await todoById(d)).get('decision:' + history[1].id)?.owner, 'super');
});

test('invariant [idempotency] a project reply reaches the external Super todo and notification without a pane', async t => {
  const pushed = [];
  const f = fixture(t, { externalNotification: async (_, batch) => pushed.push(...batch) });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'LIVE');
  const args = { target: 'super', mode: 'queue', text: 'Please review the evidence.', expectReply: true, id: randomUUID() };
  await assert.rejects(d.handle('send', args, undefined, { external: false }), { code: 'forbidden' });
  const first = await d.handle('send', args, leader.addr);
  assert.equal(first.status, 'recorded');
  assert.deepEqual(await d.handle('send', args, leader.addr), first);
  await assert.rejects(d.handle('send', { ...args, text: 'Changed' }, leader.addr), { code: 'id-conflict' });
  await assert.rejects(d.handle('send', { ...args, target: leader.addr }, leader.addr), { code: 'id-conflict' });
  await d.tick();
  for (const view of ['status', 'board']) {
    const rows = (await d.handle(view, {})).todos.filter(todo => todo.id === first.todoId);
    assert.deepEqual(rows.map(({ owner, text }) => [owner, text]), [['super', args.text]]);
  }
  assert.equal(pushed.filter(event => 'decision:' + event.id === first.todoId).length, 1);
});

test('integration is a headless worker profile and Loom records the suite in the evidence card', async t => {
  const f = fixture(t);
  f.policy({ delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await assert.rejects(f.spawn(d, 'auditor', 'BAD', undefined, { integration: true }), { code: 'invalid-arguments' });
  await assert.rejects(f.spawn(d, 'worker', 'TUI', leader.addr, { mode: 'tui', integration: true }), { code: 'invalid-arguments' });
  const { session: worker, workerProfile } = await f.spawn(d, 'worker', 'INTEGRATE', leader.addr, {
    integration: true, prompt: 'HOLD full suite',
  });
  assert.equal(workerProfile, 'integration');
  assert.equal(f.read(`loomd/sessions/${worker.addr}.json`).integration, true);
  await d.tick();
  assert.match(f.prompts.find(item => item.addr === worker.addr).input, /\[loom-skill:worker-integration\].*TMPDIR.*制品记录/s);
  f.sessions.get(leader.addr).finish('Ready for integration evidence.');
  f.sessions.get(worker.addr).check('npm test', 10, 0);
  f.sessions.get(worker.addr).finish('DONE INTEGRATE\nnpm test exited 0');
  await d.tick();
  const checks = readArtifacts(f.project).cards(worker.addr).flatMap(card => card.data.verification.commands);
  assert.ok(checks.some(check => check.command === 'npm test' && check.result === 'passed'));
  await d.tick();
  const result = f.read('inbox/state.json').messages.find(message => message.resultWorkers?.includes(worker.addr));
  assert.deepEqual(result?.skillModules, ['gate-pack']);
  assert.match(result.wireBody, /\[loom-skill:gate-pack\].*--candidate/s);
});

test('named worker tiers preserve the existing launch profiles across providers', async t => {
  for (const cli of ['codex', 'agy', 'claude', 'opencode']) await t.test(cli, async t => {
    const f = fixture(t);
    const d = f.daemon();
    t.after(d.shutdown);
    const { session: leader } = await f.spawn(d, 'leader', 'L');
    const baseline = await f.spawn(d, 'worker', 'BASE', leader.addr, { cli });
    const extended = await f.spawn(d, 'worker', 'EXTENDED', leader.addr, { cli, tier: 'integration' });
    assert.equal(baseline.workerTier, 'sandbox');
    assert.equal(extended.workerTier, 'integration');
    assert.equal(extended.workerProfile, 'integration');
    assert.equal(f.read(`loomd/sessions/${baseline.session.addr}.json`).integration, undefined);
    assert.equal(f.read(`loomd/sessions/${extended.session.addr}.json`).integration, true);
    const { workers } = await d.handle('board', {});
    assert.deepEqual(workers.map(row => row.workerTier), ['sandbox', 'integration']);
    await assert.rejects(f.spawn(d, 'worker', 'CONFLICT', leader.addr, { cli, tier: 'sandbox', integration: true }),
      { code: 'invalid-arguments' });
    await assert.rejects(f.spawn(d, 'worker', 'HOST', leader.addr, { cli, tier: 'host' }),
      { code: 'host-grant-required' });
    f.policy({ deny: [], preferred: [], roles: { worker: { tiers: { W: 'host' } } } });
    const host = await f.spawn(d, 'worker', 'HOST', leader.addr, { cli, tier: 'host', prompt: 'HOLD for host evidence' });
    assert.equal(host.workerTier, 'host');
    assert.deepEqual(host.hostGrant.write, []);
    assert.equal(f.read(`loomd/sessions/${host.session.addr}.json`).isolatedWorkerHome, false);
    assert.ok((await d.handle('board', {})).workers.some(row => row.addr === host.session.addr && row.workerTier === 'host'));
  });
});

test('the grant CLI still routes explicit Leader requests to Super', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: superRow } = await f.spawn(d, 'super', 'S');
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr);
  const run = await cliFor(t, f, () => d, leader.addr);
  const reason = 'Read-only account health check';
  const write = [join(f.project, 'output-a'), join(f.project, 'output-b')];
  const { stdout } = await run('grant', 'T-1', 'host', '--request', '--reason', reason, '--ttl', '30m',
    '--write', write[0], '--write', write[1], '--uses', '3');
  const { requested, notificationId } = JSON.parse(stdout);
  assert.deepEqual(requested, { target: 'T-1', tier: 'host', reason, uses: 3, ttlMs: 1_800_000, write, wave: false });
  const { notifications } = await d.handle('notifications', { history: true });
  const notice = notifications.find(item => item.id === notificationId);
  assert.deepEqual(notice.workerTierRequest, requested);
  assert.equal(notice.requestOriginVerified, true);
  assert.match(notice.text, /3 次/);
  const defaultRequest = await run('grant', 'W', 'host', '--request', '--wave', '--reason', reason);
  assert.equal(JSON.parse(defaultRequest.stdout).requested.uses, 1);
  for (const caller of [worker.addr, undefined]) {
    await assert.rejects(d.handle('grant', { target: 'T-1', tier: 'host', reason }, caller, { external: false }), { code: 'forbidden' });
  }
  const issued = await d.handle('grant', { target: 'T-1', tier: 'host', reason }, superRow.addr);
  assert.equal(issued.grant.remaining, 1);
  assert.match(issued.warning, /not fail-closed for Codex tool paths/);
  await assert.rejects(d.handle('grant', { target: 'T-1', tier: 'host', reason, request: true }, worker.addr),
    { code: 'forbidden' });
  const spec = { target: 'T-1', tier: 'host', reason, request: true };
  for (const invalid of [{ ttl: '0' }, { uses: '0' }, { uses: '-1' }, { uses: '1.5' }, { uses: '9007199254740992' },
    { uses: null }, { write: ['relative/path'] }, { wave: true, write }]) {
    await assert.rejects(d.handle('grant', { ...spec, ...invalid }, leader.addr), { code: 'invalid-arguments' });
  }
  for (const tiers of [{ '*': 'host' }, { W: 'full' }, { W: { tier: 'host', write } }]) {
    f.policy({ deny: [], preferred: [], roles: { worker: { tiers } } });
    await assert.rejects(f.spawn(d, 'worker', 'BADPOLICY', leader.addr), { code: 'invalid-policy' });
  }
});

test('the active Leader can self-sign an external host write and Super receives one informational notice', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: superRow } = await f.spawn(d, 'super', 'S');
  const cli = await cliFor(t, f, () => d, leader.addr);
  const target = 'LEADER-HOST';
  const outside = '/Users/sun/Code/exp-relay/x';
  const write = process.platform === 'darwin' && fs.existsSync(dirname(outside)) ? outside : join(f.project, '..', 'x');
  const reason = 'Write granted test output';
  const { stdout } = await cli('grant', 'host', target, '--write', write, '--reason', reason, '--uses', '2', '--ttl', '8h');
  const { grant } = JSON.parse(stdout);
  assert.deepEqual(grant.write, [write]);
  assert.equal(grant.issuedBy, leader.addr);
  assert.equal(grant.expiresAt, undefined);
  assert.equal(grant.remaining, undefined);
  assert.deepEqual(f.read('loomd/host-grants.json').grants.map(({ id }) => id), [grant.id]);
  await d.tick();
  await d.tick();
  assert.ok(!(await todoRows(d)).some(row => row.subject === grant.id && row.owner === 'super'));
  const { notifications } = await d.handle('notifications', { history: true });
  const [notice, ...duplicates] = notifications.filter(event => event.grantId === grant.id);
  assert.equal(notice.type, 'host-tier-grant');
  assert.equal(notice.pushRoute, superRow.addr);
  assert.ok(notice.text.includes(write));
  assert.equal(duplicates.length, 0);
  assert.ok(!notifications.some(event => event.type === 'needs-decision' && event.text.includes(target)));
  const notices = f.read('inbox/state.json').messages.filter(message => message.projectEvents?.includes(notice.id));
  assert.deepEqual(notices.map(message => message.target.addr), [superRow.addr]);
  const { hostGrant } = await f.spawn(d, 'worker', target, leader.addr, { tier: 'host', prompt: 'HOLD' });
  assert.deepEqual(hostGrant.write, [write]);
});

test('Leader card host grants ignore legacy limits and enforce role and path checks', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr);
  const cli = await cliFor(t, f, () => d, leader.addr);
  const args = ['grant', 'host', 'LIMITS', '--reason', 'Test card authorization', '--json'];
  const errorCode = code => error => JSON.parse(error.stdout).error.code === code;
  for (const caller of [worker.addr, undefined]) await assert.rejects(cli.as(caller, ...args), errorCode('forbidden'));
  await assert.rejects(cli(...args, '--wave'), errorCode('invalid-arguments'));
  await assert.rejects(cli(...args, '--write', join(f.project, 'home', '.codex', 'auth.json')), errorCode('invalid-arguments'));
  f.policy({ roles: { leader: { hostGrantMaxUses: 1 } } });
  const write = join(dirname(f.project), 'other', '.project', 'notes');
  const { stdout } = await cli(...args, '--uses', '60', '--ttl', '24h', '--write', write);
  const { grant } = JSON.parse(stdout);
  assert.equal(grant.uses, undefined);
  assert.equal(grant.expiresAt, undefined);
  assert.deepEqual(grant.write, [write]);
  assert.deepEqual(f.read('loomd/host-grants.json').grants.map(({ id }) => id), [grant.id]);
});

test('the active Auditor can self-sign standard host grants and notify Super once per grant', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const { session: superRow } = await f.spawn(d, 'super', 'S');
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const issue = async (target, ...options) => {
    const { stdout } = await cli('grant', 'host', target, '--reason', 'Validate audit evidence', ...options);
    return JSON.parse(stdout).grant;
  };
  const ordinary = await issue('AUDIT-HOST');
  assert.deepEqual(ordinary.write, []);
  assert.equal(ordinary.remaining, undefined);
  assert.equal(ordinary.expiresAt, undefined);

  const outside = mkdtempSync(join(dirname(f.project), 'loom-audit-output-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const write = join(outside, 'evidence.txt');
  const target = 'AUDIT-HOST-WRITE';
  const external = await issue(target, '--write', write, '--uses', '3', '--ttl', '8h');
  assert.deepEqual(external.write, [write]);
  assert.equal(external.remaining, undefined);
  assert.equal(external.expiresAt, undefined);

  const ledger = f.read('loomd/host-grants.json').grants;
  assert.deepEqual(ledger.map(({ id, issuedBy }) => [id, issuedBy]),
    [ordinary, external].map(({ id }) => [id, auditor.addr]));
  await d.tick();
  await d.tick();
  const { notifications } = await d.handle('notifications', { history: true });
  const todos = await todoRows(d);
  for (const grant of [ordinary, external]) {
    assert.equal(grant.issuedBy, auditor.addr);
    const notices = notifications.filter(event => event.grantId === grant.id);
    assert.equal(notices.length, 1);
    const [notice] = notices;
    assert.equal(notice.type, 'host-tier-grant');
    assert.equal(notice.pushRoute, superRow.addr);
    assert.ok(notice.text.includes(`self-signed by Auditor ${auditor.addr}`));
    if (grant === external) assert.ok(notice.text.includes(write));
    assert.ok(!todos.some(row => row.subject === grant.id && row.owner === 'super'));
    const deliveries = f.read('inbox/state.json').messages.filter(message => message.projectEvents?.includes(notice.id));
    assert.deepEqual(deliveries.map(message => message.target.addr), [superRow.addr]);
  }
  const { hostGrant } = await f.spawn(d, 'worker', target, leader.addr, { tier: 'host', prompt: 'HOLD' });
  assert.deepEqual(hostGrant.write, [write]);
});

test('Auditor card host grants exclude protected paths while Worker issuance is denied', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr);
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const args = ['grant', 'host', 'AUDIT-LIMITS', '--reason', 'Test audit grant limits', '--json'];
  const errorCode = code => error => JSON.parse(error.stdout).error.code === code;
  await assert.rejects(cli.as(worker.addr, ...args, '--write', join(f.project, '..', 'audit-worker-output')),
    errorCode('forbidden'));
  const protectedPath = join(f.project, 'other', 'solars');
  mkdirSync(protectedPath, { recursive: true });
  const link = join(f.project, 'linked-output');
  fs.symlinkSync(protectedPath, link, 'dir');
  for (const path of [protectedPath, join(link, 'evidence.txt')]) {
    await assert.rejects(cli(...args, '--write', path), errorCode('invalid-arguments'));
  }
  await assert.rejects(cli(...args, '--unconfined'), errorCode('forbidden'));
  const { stdout } = await cli(...args, '--uses', '50', '--ttl', '24h');
  const { grant } = JSON.parse(stdout);
  assert.equal(grant.uses, undefined);
  assert.deepEqual(f.read('loomd/host-grants.json').grants.map(({ id }) => id), [grant.id]);
});

test('a running card can receive supplemental host grants and resume its native Worker with them', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const task = 'MIDCARD';
  const { session: worker } = await f.spawn(d, 'worker', task, leader.addr, { prompt: 'HOLD' });
  const cli = await cliFor(t, f, () => d, leader.addr);
  const resume = async () => JSON.parse((await cli('card', 'resume', worker.addr, '--tier', 'host', '--json')).stdout);
  await assert.rejects(resume(), error => JSON.parse(error.stdout).error.code === 'host-grant-required');
  const write = ['first', 'second'].map(name => join(f.project, 'output', name));
  const grant = (caller, path) => d.handle('grant', { target: task, tier: 'host', reason: 'Mid-card evidence', write: [path] }, caller);
  await grant(leader.addr, write[0]);
  const first = await resume();
  assert.deepEqual(first.hostGrant.write, [write[0]]);
  const env = hostWorkerEnvironment(f.project, { ...first.session, hostGrant: first.hostGrant });
  assert.equal(hostToolDenial('exec_command', { command: 'true' }, env), undefined);
  await grant(auditor.addr, write[1]);
  await d.tick();
  assert.equal(d.liveCaller(worker.addr)?.addr, worker.addr);
  const resumed = await resume();
  assert.equal(resumed.session.sessionId, worker.sessionId);
  assert.equal(resumed.workerTier, 'host');
  assert.deepEqual(resumed.hostGrant.write, write);
  await d.handle('stop', { target: worker.addr }, leader.addr);
  assert.equal(hostToolDenial('exec_command', { command: 'true' }, env), 'The host grant expired');
});

test('a reused Worker can take a mid-card host grant scoped to the new card ID', async t => {
  const f = fixture(t);
  f.policy({ delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready');
  const { session: worker } = await f.spawn(d, 'worker', 'ORIGINAL', leader.addr, { prompt: 'HOLD first card' });
  await d.tick();
  f.sessions.get(worker.addr).context(90_000);
  f.sessions.get(worker.addr).finish('DONE ORIGINAL');
  for (let i = 0; i < 3; i++) await d.tick();
  const { id } = await d.handle('send', { target: worker.addr, mode: 'queue', text: 'HOLD second card',
    nextCard: true, reason: 'Same area and worktree' }, leader.addr);
  for (let i = 0; i < 3; i++) await d.tick();
  assert.ok(f.read('inbox/state.json').messages.find(message => message.id === id).received);
  const spec = { target: id, tier: 'host', reason: 'Second-card evidence' };
  const { grant } = await d.handle('grant', spec, leader.addr);
  const result = await d.handle('resume', { target: worker.addr, tier: 'host' }, leader.addr);
  assert.equal(result.hostGrant.id, grant.id);
  assert.equal(result.session.sessionId, worker.sessionId);
  await d.handle('stop', { target: worker.addr }, leader.addr);
  await assert.rejects(d.handle('grant', spec, leader.addr), { code: 'host-grant-expired' });
});

test('completed and abandoned sandbox cards revoke all matching host grants', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  for (const task of ['COMPLETED', 'ABANDONED']) {
    const { session } = await f.spawn(d, 'worker', task, leader.addr, { prompt: 'HOLD' });
    const spec = { target: task, tier: 'host', reason: 'Card evidence' };
    const { grant } = await d.handle('grant', spec, leader.addr);
    const { grant: supplemental } = await d.handle('grant', spec, leader.addr);
    if (task === 'COMPLETED') {
      await d.tick();
      f.sessions.get(session.addr).finish(`DONE ${task}`);
      await d.tick();
    } else await d.handle('stop', { target: session.addr }, leader.addr);
    await assert.rejects(f.spawn(d, 'worker', task, leader.addr, { tier: 'host', prompt: 'HOLD' }), { code: 'host-grant-expired' });
    await assert.rejects(d.handle('grant', spec, leader.addr), { code: 'host-grant-expired' });
    const { notifications } = await d.handle('notifications', { history: true });
    for (const id of [grant.id, supplemental.id]) {
      assert.equal(notifications.filter(event => event.grantId === id && /card-(?:ended|abandoned)/.test(event.text)).length, 1);
    }
  }
});

test('host grants debit before launch, expire on conclusion, and save all observed shell commands', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const spec = { target: 'PROBE', tier: 'host', reason: 'Read-only fixture', write: [join(f.project, 'output')] };
  const { grant } = await d.handle('grant', spec);
  const { session } = await f.spawn(d, 'worker', spec.target, undefined, { tier: 'host', prompt: 'HOLD' });
  await assert.rejects(f.spawn(d, 'worker', spec.target, undefined, { tier: 'host' }), { code: 'host-grant-exhausted' });
  assert.deepEqual(f.read('loomd/host-grants.json').grants[0].claims.map(claim => claim.addr), [session.addr]);
  await d.tick();
  f.sessions.get(session.addr).check('/usr/bin/true', 10, 0);
  f.sessions.get(session.addr).finish('DONE PROBE');
  await d.tick();
  const history = (await d.handle('notifications', { history: true })).notifications.filter(event => event.grantId === grant.id);
  assert.deepEqual(history.map(event => event.type), ['host-tier-grant', 'host-tier-used', 'host-tier-refused', 'host-tier-expired']);
  assert.match(history[0].text, /not fail-closed for Codex tool paths/);
  const evidence = f.read(`evidence/PROBE-host-${session.addr}.json`);
  assert.equal(evidence.verification.host.grantId, grant.id);
  assert.deepEqual(evidence.verification.host.commands.map(({ command, exitCode }) => [command, exitCode]), [['/usr/bin/true', 0]]);
  await assert.rejects(f.spawn(d, 'worker', spec.target, undefined, { tier: 'host' }), { code: 'host-grant-expired' });
});

test('unconfined host grants require Super and surface unconfined in receipts, notices, status and board', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: superRow } = await f.spawn(d, 'super', 'S');
  const { session: worker } = await f.spawn(d, 'worker', 'W', leader.addr);
  const cli = await cliFor(t, f, () => d, leader.addr);
  const reason = 'Run nested srt and PTY isolation check';
  const req = JSON.parse((await cli('grant', 'CELL-1', 'host', '--request', '--unconfined', '--reason', reason)).stdout);
  assert.equal(req.requested.unconfined, true);
  assert.match((await d.handle('notifications', { history: true })).notifications.find(n => n.id === req.notificationId).text, /host \(unconfined\)/);
  await assert.rejects(cli('grant', 'CELL-1', 'host', '--unconfined', '--reason', reason, '--json'),
    error => JSON.parse(error.stdout).error.code === 'forbidden');
  for (const caller of [leader.addr, worker.addr, undefined]) {
    await assert.rejects(d.handle('grant', { target: 'CELL-1', tier: 'host', reason, unconfined: true }, caller, { external: false }),
      { code: 'forbidden' });
  }
  await assert.rejects(cli.as(superRow.addr, 'grant', 'CELL-1', 'host', '--unconfined', '--json'),
    error => JSON.parse(error.stdout).error.code === 'invalid-arguments');
  await assert.rejects(d.handle('grant', { target: 'CELL-1', tier: 'host', reason, unconfined: 'yes' }, superRow.addr),
    { code: 'invalid-arguments' });
  const { stdout } = await cli.as(superRow.addr, 'grant', 'CELL-1', 'host', '--unconfined', '--reason', reason);
  const issued = JSON.parse(stdout);
  assert.equal(issued.grant.unconfined, true);
  assert.equal(issued.grant.remaining, 1);
  assert.match(issued.warning, /unconfined/i);
  const spawned = await f.spawn(d, 'worker', 'CELL-1', leader.addr, { cli: 'agy', tier: 'host', prompt: 'HOLD' });
  assert.equal(spawned.workerTier, 'host');
  assert.equal(spawned.unconfined, true);
  assert.equal(spawned.hostGrant.unconfined, true);
  const state = await d.handle('state', { target: spawned.session.addr });
  assert.equal(state.workerTier, 'host');
  assert.equal(state.unconfined, true);
  const board = await d.handle('board', {});
  assert.ok(board.workers.some(row => row.addr === spawned.session.addr && row.workerTier === 'host' && row.unconfined === true));
  const statusRpc = await d.handle('status', {});
  assert.ok(statusRpc.sessions.some(row => row.addr === spawned.session.addr && row.workerTier === 'host' && row.unconfined === true));
  const { projectStatus, printStatus } = await import('../cli/status.mjs');
  const status = await projectStatus(f.project);
  assert.ok(status.sessions.some(row => row.addr === spawned.session.addr && row.workerTier === 'host' && row.unconfined === true));
  const lines = [];
  const origLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { printStatus({ ...status, project: f.project }, { all: true }); } finally { console.log = origLog; }
  assert.match(lines.join('\n'), /Elevated workers · .*host\/unconfined · CELL-1/);
  await assert.rejects(f.spawn(d, 'worker', 'CELL-1', leader.addr, { cli: 'agy', tier: 'host' }), { code: 'host-grant-exhausted' });
  await d.tick();
  f.sessions.get(spawned.session.addr).finish('DONE CELL-1');
  await d.tick();
  const history = (await d.handle('notifications', { history: true })).notifications.filter(event => event.grantId === issued.grant.id);
  assert.deepEqual(history.map(event => event.type), ['host-tier-grant', 'host-tier-used', 'host-tier-refused', 'host-tier-expired']);
  for (const event of history) {
    assert.equal(event.unconfined, true);
    assert.match(event.text, /Host \(unconfined\)/);
  }
  const evidence = f.read(`evidence/CELL-1-host-${spawned.session.addr}.json`);
  assert.equal(evidence.verification.host.unconfined, true);
});

const standingKinds = ['full-test', 'eval', 'proof'];
const hourMs = 3_600_000;
const renewStanding = { message: /向\s*Super\s*申请续签|renew.*Super|Super.*renew/i };

function standingFixture(t, options) {
  let time = Date.now();
  const f = fixture(t, { ...options, now: () => time });
  let d = f.daemon();
  t.after(() => d.shutdown());
  const spec = { tier: 'host', standing: true, project: f.project, kinds: standingKinds, ttl: '48h', uses: '3',
    reason: 'Allow the pilot to run acceptance checks' };
  const useSpec = (target, kind = 'full-test') => ({ tier: 'host', unconfined: true, target, kind, reason: 'Run acceptance checks' });
  async function grant(caller, args) {
    const actor = d.liveCaller(caller);
    authorizeSocketCommand('grant', args, actor);
    return d.handle('grant', args, actor?.addr);
  }
  return { ...f, get d() { return d; }, now: () => time, advance: ms => { time += ms; }, spec, useSpec, grant,
    issue: overrides => d.handle('grant', { ...spec, ...overrides }).then(({ grant }) => grant),
    use: (caller, target, kind, overrides) => grant(caller, { ...useSpec(target, kind), ...overrides }),
    role: (role, parent) => f.spawn(d, role, role.toUpperCase(), parent).then(({ session }) => session.addr),
    async restart() {
      await d.shutdown();
      d = f.daemon();
      await d.reattach([]);
    },
    async status(id) {
      const { standingHostGrants } = await d.handle('status', {});
      assert.ok(Array.isArray(standingHostGrants), 'status must expose standing host grants');
      const entry = standingHostGrants.find(grant => grant.id === id);
      assert.ok(entry, `standing host grant ${id} is missing from status`);
      return entry;
    },
  };
}

test('GRANT-SELF-1 Super issues a standing grant through the canonical CLI with explicit scope, TTL and quota', async t => {
  const f = standingFixture(t);
  const superAddr = await f.role('super');
  const cli = await cliFor(t, f, () => f.d, superAddr);
  const good = { '--kinds': standingKinds.join(','), '--project': f.project, '--ttl': '48h', '--uses': '3', '--reason': f.spec.reason };
  const issue = flags => cli('grant', 'host', '--standing', '--json', ...Object.entries(flags).flat());
  const result = await issue(good).catch(error => assert.fail(error.stdout || error.message));
  const { grant } = JSON.parse(result.stdout);
  assert.ok(grant.id);
  assert.equal(grant.project, f.project);
  assert.deepEqual(new Set(grant.kinds), new Set(standingKinds));
  assert.equal(grant.expiresAt, f.now() + 48 * hourMs);
  assert.equal(grant.remaining, 3);
  for (const flag of Object.keys(good)) {
    const { [flag]: omitted, ...incomplete } = good;
    await assert.rejects(issue(incomplete), error => JSON.parse(error.stdout).error.code === 'invalid-arguments', `${flag} is required`);
  }
  for (const invalid of [{ '--kinds': 'full-test,development' }, { '--ttl': '0' }, { '--uses': '0' }, { '--reason': ' ' }]) {
    await assert.rejects(issue({ ...good, ...invalid }), error => JSON.parse(error.stdout).error.code === 'invalid-arguments');
  }
});

test('GRANT-SELF-1 standing issuance and revocation require Super, and self-signing requires a live Leader', async t => {
  const f = standingFixture(t);
  const superAddr = await f.role('super');
  const leader = await f.role('leader');
  const auditor = await f.role('auditor');
  const worker = await f.role('worker', leader);
  for (const caller of [leader, auditor, worker, undefined]) {
    await assert.rejects(f.grant(caller, f.spec), { code: 'forbidden' });
  }
  const { grant } = await f.grant(superAddr, f.spec);
  const revoke = { tier: 'host', revoke: grant.id };
  for (const caller of [leader, auditor, worker, undefined]) {
    await assert.rejects(f.grant(caller, revoke), { code: 'forbidden' });
  }
  for (const caller of [auditor, worker, undefined]) {
    await assert.rejects(f.use(caller, 'ROLE-BOUNDARY'), { code: 'forbidden' });
  }
  await f.d.handle('stop', { target: leader }, superAddr);
  await assert.rejects(f.use(leader, 'STALE-LEADER'), { code: 'forbidden' });
  assert.equal((await f.status(grant.id)).remaining, 3);
});

test('GRANT-SELF-1 an authenticated Leader without a standing grant is directed to Super for renewal', async t => {
  const f = standingFixture(t);
  const leader = await f.role('leader');
  await assert.rejects(f.use(leader, 'NO-STANDING-GRANT'), renewStanding);
});

test('GRANT-SELF-1 Leader can self-sign all three allowed card kinds with one-use receipts tied to the standing grant', async t => {
  const f = standingFixture(t);
  const standing = await f.issue();
  const leader = await f.role('leader');
  const cli = await cliFor(t, f, () => f.d, leader);
  const ids = new Set();
  await assert.rejects(f.spawn(f.d, 'worker', 'ACCEPT-FULL-TEST', leader, { tier: 'host' }), { code: 'host-grant-required' });
  for (const [index, kind] of standingKinds.entries()) {
    const card = `ACCEPT-${kind.toUpperCase()}`;
    const result = await cli('grant', 'host', card, '--unconfined', '--kind', kind, '--reason', 'Run acceptance checks');
    const { grant } = JSON.parse(result.stdout);
    assert.equal(grant.target, card);
    assert.equal(grant.unconfined, true);
    assert.equal(grant.uses, 1);
    assert.equal(grant.standingGrantId, standing.id);
    assert.ok(grant.id && grant.id !== standing.id && !ids.has(grant.id));
    ids.add(grant.id);
    assert.equal((await f.status(standing.id)).remaining, 2 - index);
    const spawned = await f.spawn(f.d, 'worker', card, leader, { tier: 'host', prompt: 'HOLD acceptance check' });
    assert.equal(spawned.hostGrant.id, grant.id);
    await assert.rejects(f.spawn(f.d, 'worker', card, leader, { tier: 'host' }), { code: 'host-grant-exhausted' });
    await f.d.tick();
    f.sessions.get(spawned.session.addr).finish(`DONE ${card}`);
    await f.d.tick();
  }
  await assert.rejects(f.use(leader, 'NO-QUOTA', 'eval'), renewStanding);
});

test('GRANT-SELF-1 an out-of-scope purpose cannot spend quota or elevate a development card', async t => {
  const f = standingFixture(t);
  const standing = await f.issue({ kinds: ['eval'] });
  const leader = await f.role('leader');
  for (const [task, kind] of [['UNSCOPED-FULL', 'full-test'], ['UNSCOPED-PROOF', 'proof'], ['DEV', 'development']]) {
    await assert.rejects(f.use(leader, task, kind), renewStanding);
  }
  for (const overrides of [{ kind: undefined }, { wave: true }, { uses: '2' }, { unconfined: false }]) {
    await assert.rejects(f.use(leader, 'INVALID-SCOPE', 'eval', overrides), { code: 'invalid-arguments' });
  }
  await assert.rejects(f.spawn(f.d, 'worker', 'DEV', leader, { tier: 'host' }), { code: 'host-grant-required' });
  const development = await f.spawn(f.d, 'worker', 'DEV', leader);
  assert.equal(development.workerTier, 'sandbox');
  assert.equal(development.hostGrant, undefined);
  assert.equal(f.read(`loomd/sessions/${development.session.addr}.json`).isolatedWorkerHome, true);
  assert.equal((await f.status(standing.id)).remaining, 3);
});

test('GRANT-SELF-1 standing use and full-test queues are scoped to the project', async t => {
  const a = standingFixture(t);
  const b = standingFixture(t);
  const standing = await a.issue();
  const aLeader = await a.role('leader');
  const bLeader = await b.role('leader');
  await assert.rejects(b.use(bLeader, 'FULL-B'), renewStanding);
  await assert.rejects(a.use(aLeader, 'FULL-B', 'full-test', { project: b.project }), renewStanding);
  assert.equal((await a.status(standing.id)).remaining, 3);
  await a.use(aLeader, 'FULL-A');
  const other = await b.issue();
  const { grant, queued } = await b.use(bLeader, 'FULL-B');
  assert.equal(queued, undefined);
  assert.equal(grant.standingGrantId, other.id);
  assert.equal((await a.status(standing.id)).remaining, 2);
  assert.equal((await b.status(other.id)).remaining, 2);
});

test('GRANT-SELF-1 expiry excludes new self-signs and bounds the lifetime of a derived receipt', async t => {
  const f = standingFixture(t);
  const standing = await f.issue({ ttl: '10s' });
  const leader = await f.role('leader');
  f.advance(9_999);
  const { grant } = await f.use(leader, 'BEFORE-EXPIRY', 'eval', { ttl: '1h' });
  assert.ok(grant.expiresAt > f.now() && grant.expiresAt <= standing.expiresAt);
  f.advance(1);
  await assert.rejects(f.use(leader, 'AT-EXPIRY', 'eval'), renewStanding);
  await assert.rejects(f.spawn(f.d, 'worker', 'BEFORE-EXPIRY', leader, { tier: 'host' }), { code: 'host-grant-expired' });
});

test('invariant [persistence] GRANT-SELF-1 revocation survives restart and rejects outstanding and later use', async t => {
  const f = standingFixture(t);
  const standing = await f.issue();
  const leader = await f.role('leader');
  const superAddr = await f.role('super');
  const cli = await cliFor(t, f, () => f.d, superAddr);
  const { grant } = await f.use(leader, 'BEFORE-REVOKE', 'proof');
  await f.use(leader, 'ACTIVE-AT-REVOKE', 'eval');
  const { session } = await f.spawn(f.d, 'worker', 'ACTIVE-AT-REVOKE', leader, { tier: 'host', prompt: 'HOLD acceptance check' });
  await cli('grant', 'host', '--revoke', standing.id, '--project', f.project);
  await assert.rejects(f.use(leader, 'AFTER-REVOKE', 'proof'), renewStanding);
  await assert.rejects(f.spawn(f.d, 'worker', grant.target, leader, { tier: 'host' }), { code: 'host-grant-expired' });
  await f.d.tick();
  assert.equal((await f.d.handle('state', { target: session.addr })).state, 'closed');
  await f.restart();
  await assert.rejects(f.use(leader, 'AFTER-RESTART', 'proof'), renewStanding);
  await assert.rejects(f.spawn(f.d, 'worker', grant.target, leader, { tier: 'host' }), { code: 'host-grant-expired' });
});

test('invariant [retry] GRANT-SELF-1 queues a concurrent full-test request until the active card finishes', async t => {
  const f = standingFixture(t);
  const standing = await f.issue();
  const leader = await f.role('leader');
  const targets = ['FULL-FIRST', 'FULL-SECOND'];
  const results = await Promise.all(targets.map(target => f.use(leader, target)));
  const admitted = results.findIndex(result => result.grant);
  assert.notEqual(admitted, -1, 'one request must receive a grant');
  const { grant } = results[admitted];
  const queuedTarget = targets[1 - admitted];
  const { queued, grant: premature } = results[1 - admitted];
  assert.equal(premature, undefined);
  assert.equal(queued.target, queuedTarget);
  assert.ok(Number.isFinite(queued.waitMs) && queued.waitMs > 0 && queued.waitMs <= grant.expiresAt - f.now());
  assert.equal((await f.status(standing.id)).remaining, 2);
  await assert.rejects(f.spawn(f.d, 'worker', queuedTarget, leader, { tier: 'host' }), { code: 'host-grant-required' });
  const { session } = await f.spawn(f.d, 'worker', grant.target, leader, { tier: 'host', prompt: 'HOLD full suite' });
  await f.d.tick();
  f.sessions.get(session.addr).finish(`DONE ${grant.target}`);
  await f.d.tick();
  const retry = await f.use(leader, queuedTarget);
  assert.equal(retry.grant.target, queuedTarget);
  assert.equal(retry.grant.standingGrantId, standing.id);
  assert.equal((await f.status(standing.id)).remaining, 1);
});

test('invariant [persistence] GRANT-SELF-1 queued full tests keep their place after restart and advance at expiry', async t => {
  const f = standingFixture(t);
  const standing = await f.issue();
  const leader = await f.role('leader');
  const { grant } = await f.use(leader, 'RUNNING', 'full-test', { ttl: '10s' });
  const { queued } = await f.use(leader, 'WAITING');
  assert.equal(queued.target, 'WAITING');
  assert.equal((await f.status(standing.id)).remaining, 2);
  await f.restart();
  const later = await f.use(leader, 'LATER');
  assert.equal(later.queued.target, 'LATER');
  assert.equal((await f.status(standing.id)).remaining, 2);
  f.advance(grant.expiresAt - f.now());
  await f.d.tick();
  const retry = await f.use(leader, 'WAITING');
  assert.equal(retry.grant.target, 'WAITING');
  assert.equal(retry.grant.standingGrantId, standing.id);
  assert.equal((await f.use(leader, 'LATER')).queued.target, 'LATER');
  assert.equal((await f.status(standing.id)).remaining, 1);
});

test('invariant [idempotency] GRANT-SELF-1 concurrent and restarted retries recover the original receipt without a second debit', async t => {
  const f = standingFixture(t);
  const standing = await f.issue({ uses: '1' });
  const leader = await f.role('leader');
  const redeem = () => f.use(leader, 'ONCE', 'eval').then(({ grant }) => grant);
  const [first, concurrent] = await Promise.all([redeem(), redeem()]);
  assert.equal(concurrent.id, first.id);
  assert.equal((await f.status(standing.id)).remaining, 0);
  await f.restart();
  const retry = await redeem();
  assert.equal(retry.id, first.id);
  assert.equal(retry.standingGrantId, standing.id);
  const saved = await f.status(standing.id);
  assert.equal(saved.remaining, 0);
  assert.equal(saved.expiresAt, standing.expiresAt);
  assert.deepEqual(saved.recentUses.map(use => [use.target, use.receiptId]), [['ONCE', first.id]]);
  await assert.rejects(f.use(leader, 'OTHER', 'eval'), renewStanding);
});

test('invariant [egress] GRANT-SELF-1 self-signed receipts preserve credential, network and CCP restrictions', async t => {
  const f = standingFixture(t);
  const standing = await f.issue();
  const leader = await f.role('leader');
  for (const path of ['.ssh', 'ccp', 'solars']) {
    await assert.rejects(f.use(leader, 'PROTECTED', 'proof', { write: [join(f.project, path)] }), { code: 'invalid-arguments' });
  }
  assert.equal((await f.status(standing.id)).remaining, 3);
  const { grant } = await f.use(leader, 'GUARDED', 'proof');
  const { session, hostGrant } = await f.spawn(f.d, 'worker', grant.target, leader, { tier: 'host', prompt: 'HOLD guard check' });
  assert.deepEqual(hostGrant.write, []);
  const env = hostWorkerEnvironment(f.project, { ...session, hostGrant });
  const deny = command => hostToolDenial('exec_command', { command }, env);
  assert.match(deny('cat /fixture/.ssh/private'), /excludes credentials/i);
  assert.match(deny('curl https://example.invalid'), /host egress/i);
  assert.match(deny('/fixture/.local/share/claude/versions/1.2.3 -p fixture'), /through the CCP entry/i);
  assert.equal(deny('/usr/bin/true'), undefined);
});

test('GRANT-SELF-1 expanded status shows the deadline, remaining quota and most recent consumption in CLI output', async t => {
  const f = standingFixture(t);
  const standing = await f.issue();
  const leader = await f.role('leader');
  const cli = await cliFor(t, f, () => f.d, leader);
  await f.use(leader, 'OLDER-PROBE', 'eval');
  f.advance(1_000);
  const { grant } = await f.use(leader, 'RECENT-PROBE', 'proof');
  const json = JSON.parse((await cli('status', '--all', '--json')).stdout);
  const entry = json.standingHostGrants.find(item => item.id === standing.id);
  assert.equal(entry.remaining, 1);
  assert.equal(entry.expiresAt, standing.expiresAt);
  const latest = entry.recentUses.toSorted((a, b) => b.at - a.at)[0];
  assert.deepEqual([latest.target, latest.receiptId, latest.at], ['RECENT-PROBE', grant.id, f.now()]);
  const { stdout } = await cli('status', '--all');
  assert.match(stdout, /RECENT-PROBE/);
  assert.ok(stdout.includes(new Date(standing.expiresAt).toISOString().slice(0, 16)), 'text status must show the UTC deadline');
  assert.match(stdout, /(?:remaining\D*1\b|\b1\s+(?:use\s+)?remaining|剩余\s*1)/i);
});

async function standingRenewals(f, id, superAddr) {
  const { todos } = await f.d.handle('status', {});
  const { notifications } = await f.d.handle('notifications', { history: true }, superAddr);
  const legacy = notifications.filter(event => event.standingGrantId === id && event.audience === 'super');
  if (todos === undefined) return legacy;
  assert.deepEqual(legacy, [], 'TODO-SLA-1 replaces the separate renewal reminder');
  return todos.filter(item => item.subject === id && item.owner === 'super' && item.resolvedAt == null);
}

test('GRANT-SELF-1 Super receives one renewal reminder for low quota and expiry without extra model turns', async t => {
  const f = standingFixture(t);
  const superAddr = await f.role('super');
  const leader = await f.role('leader');
  const ordinary = async () => {
    const { id } = await f.d.handle('send', { target: superAddr, mode: 'queue', text: 'Routine status check' }, leader);
    await f.d.tick();
    const matching = f.prompts.filter(({ input }) => deliveryId(input) === id);
    assert.equal(matching.length, 1);
    return Buffer.byteLength(matching[0].input);
  };
  await f.d.tick();
  const baselineBytes = await ordinary();
  t.diagnostic(`Ordinary Super delivery is ${baselineBytes} bytes before a standing grant exists`);
  const baselineTurns = f.prompts.length;
  const standing = await f.issue({ ttl: '86401s' });
  const reminders = () => standingRenewals(f, standing.id, superAddr);
  await f.use(leader, 'FIRST-CHECK', 'eval');
  await f.d.tick();
  assert.equal((await reminders()).length, 0, 'two uses left and over 24 hours remaining');
  await f.use(leader, 'SECOND-CHECK', 'eval');
  await f.d.tick();
  assert.equal((await reminders()).length, 1, 'one use left triggers renewal');
  f.advance(1_000);
  await f.d.tick();
  await f.d.tick();
  assert.equal((await reminders()).length, 1, 'both thresholds share the same renewal reminder');
  assert.equal(f.prompts.length, baselineTurns, 'renewal events schedule zero model turns');
  // Use the existing delivery-notice cap when a renewal shares the ordinary delivery.
  assert.ok(await ordinary() <= baselineBytes + 1200, `ordinary prompt exceeds the ${baselineBytes}-byte baseline plus 1200 bytes`);
  assert.equal(f.prompts.length, baselineTurns + 1);
});

test('GRANT-SELF-1 expiry alone triggers renewal within 24 hours with quota still available', async t => {
  const f = standingFixture(t);
  const standing = await f.issue({ ttl: '86401s' });
  const superAddr = await f.role('super');
  const reminders = () => standingRenewals(f, standing.id, superAddr);
  f.advance(999);
  await f.d.tick();
  assert.equal((await reminders()).length, 0);
  f.advance(1);
  await f.d.tick();
  await f.d.tick();
  assert.equal((await reminders()).length, 1);
  assert.equal((await f.status(standing.id)).remaining, 3);
});

test('invariant [persistence] standing host renewal todos survive restart and close on revocation or expiry', async t => {
  const f = standingFixture(t);
  const revoked = await f.issue({ ttl: '1h' });
  const expired = await f.issue({ ttl: '1h' });
  const lookup = async id => (await f.d.handle('board', {})).todos.find(item => item.subject === id);
  const pending = await lookup(expired.id);
  assert.equal(pending?.owner, 'super');
  await f.restart();
  assert.deepEqual(await lookup(expired.id), pending);
  await f.d.handle('grant', { tier: 'host', revoke: revoked.id });
  assert.equal((await lookup(revoked.id)).resolution, 'revoked');
  f.advance(hourMs);
  await f.restart();
  const closed = await lookup(expired.id);
  assert.deepEqual([closed.id, closed.resolvedAt, closed.resolution], [pending.id, expired.expiresAt, 'expired']);
});

test('keeps the predecessor active and releases queued work when the first briefing turn lacks the acknowledgement', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: old } = await f.spawn(d, 'leader', 'OLD');
  await d.tick();
  f.sessions.get(old.addr).finish('Ready');
  const { session: next } = await f.spawn(d, 'leader', 'NEXT', undefined, { 'handover-from': old.addr, prompt: nextWork });
  const queued = await d.handle('send', { target: old.addr, mode: 'queue', text: 'HOLD next work' });
  await d.tick();
  f.sessions.get(next.addr).finish('I received part of the brief');
  await d.tick();
  assert.equal((await d.handle('state', { target: next.addr })).state, 'closed');
  assert.equal(f.prompts.find(item => deliveryId(item.input) === queued.id).addr, old.addr);
  assert.ok((await d.handle('notifications', { history: true })).notifications.some(event =>
    event.type === 'leader-handover-failed' && event.reason === 'first-turn-missing-acknowledgement'));
  const { projectStatus } = await import('../cli/status.mjs');
  const { exits } = await projectStatus(f.project);
  assert.equal(exits.find(item => item.addr === next.addr)?.reason, 'first-turn-missing-acknowledgement');
  assert.ok(!exits.some(item => item.addr === old.addr));
  await f.spawn(d, 'leader', 'RETRY', undefined, { 'handover-from': old.addr, prompt: nextWork });
});

test('loom status clears the legacy release path when the acknowledged Leader successor takes over', async t => {
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: old } = await f.spawn(d, 'leader', 'OLD');
  await d.shutdown();
  const jobPath = `loomd/sessions/${old.addr}.json`;
  const job = f.read(jobPath);
  delete job.launchPaths;
  writeFileSync(join(f.project, '.project', jobPath), JSON.stringify(job));
  writeFileSync(join(f.project, '.project/loomd/upgrade.json'), JSON.stringify({ phase: 'committed', finishedAt: Date.now() + 1000 }));
  d = f.daemon();
  const cli = await cliFor(t, f, () => d, '');
  const status = () => cli('status', '--all').then(result => result.stdout);
  assert.match(await status(), /Release paths · leader .*legacy CLI path/);
  await d.tick();
  const { session: next } = await f.spawn(d, 'leader', 'NEW', undefined, { 'handover-from': old.addr, prompt: nextWork });
  await d.tick();
  assert.match(await status(), /awaiting handover acknowledgement/);
  f.sessions.get(next.addr).finish(await acceptedHandover(f, d, next.addr));
  await d.tick();
  assert.match(await status(), /Release paths · none/);
  assert.equal(f.read(`loomd/sessions/${next.addr}.json`).launchPaths.cli, join(f.project, '.project/loomd/bin/loom'));
});

test('times out a hanging single continuation, reports its last activity and supplements the answer once', async t => {
  let advance = 0;
  const external = [];
  const f = fixture(t, { window: 25_000, now: () => Date.now() + advance,
    externalNotification: async (_, events) => external.push(events.map(event => event.type)) });
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  f.sessions.get(leader.addr).finish('first turn');
  const { session: worker } = await f.spawn(d, 'worker', 'CONT', leader.addr);
  await d.tick();
  await d.tick();
  const request = await d.handle('send', { target: worker.addr, text: 'HOLD continuation', mode: 'queue' }, leader.addr);
  await d.tick();
  const state = await d.handle('state', { target: leader.addr });
  assert.equal(state.pendingContinuations[0].pending[0].deliveryId, request.id);
  assert.ok(state.pendingDeliveries.some(message => message.id === request.id && message.target === worker.addr));

  advance = 30_000;
  await d.tick();
  const summaries = () => f.read('inbox/state.json').messages.filter(message => message.continuationBatch);
  assert.equal(summaries().length, 1);
  assert.equal(summaries()[0].target.addr, leader.addr);
  assert.match(summaries()[0].text, /CONT.*STUCK.*最近活动/s);
  assert.deepEqual(external, []);
  assert.ok((await d.handle('notifications', {})).notifications.some(event => event.type === 'continuation-timeout'));

  f.sessions.get(worker.addr).finish('DONE CONT late');
  await d.tick();
  await d.tick();
  const all = summaries();
  assert.deepEqual(all.map(message => message.continuationKind), ['timeout', 'late']);
  assert.match(all[1].text, /DONE CONT late/);
  assert.deepEqual((await d.handle('ls', {})).pendingContinuations, []);
  await d.shutdown();
});

test('refuses to spawn without the required policy and selects role defaults with combined denials', async t => {
  const f = fixture(t);
  const policy = join(f.project, '.project/policy.json');
  rmSync(policy);
  const d = f.daemon();
  await assert.rejects(f.spawn(d, 'leader', 'L'), {
    code: 'invalid-policy', message: /\.project\/policy\.json: Required.*examples\/policy\.json/,
  });
  const profile = (cli, model, effort) => ({ cli, model, effort });
  writeFileSync(policy, JSON.stringify({
    preferred: [profile('codex', 'general', 'high')],
    deny: [{ model: 'blocked-global' }],
    roles: { leader: { preferred: [profile('agy', 'leader-model', 'high')] },
      worker: { preferred: [profile('codex', 'worker-model', 'high')], deny: [{ model: 'blocked-worker' }] } },
  }));
  const { spawnProfile } = await import('../cli/policy.mjs');
  assert.deepEqual(spawnProfile(f.project, { role: 'leader' }).selected, { ...profile('agy', 'leader-model', 'high'), mode: 'tui' });
  assert.deepEqual(spawnProfile(f.project, { role: 'auditor' }).selected, { ...profile('codex', 'general', 'high'), mode: 'tui' });
  assert.deepEqual(spawnProfile(f.project, { role: 'worker' }).selected, { ...profile('codex', 'worker-model', 'high'), mode: 'headless' });
  for (const model of ['blocked-global', 'blocked-worker']) {
    assert.throws(() => spawnProfile(f.project, { role: 'worker', ...profile('codex', model, 'high') }), { code: 'policy-denied' });
  }
});

test('puts Super first and includes a newly settled wave in the same turn despite more Super mail', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  const superAddr = (await f.spawn(d, 'super', 'S')).session.addr;
  await d.tick();
  const worker = (await f.spawn(d, 'worker', 'PRIORITY', leader, { prompt: 'HOLD worker' })).session.addr;
  await d.tick();
  await d.handle('send', { target: leader, mode: 'queue', text: 'ordinary worker mail' }, worker);
  const priority = await d.handle('send', { target: leader, mode: 'queue', text: 'external Super first' });
  await d.handle('send', { target: leader, mode: 'queue', text: 'managed Super second' }, superAddr);
  f.sessions.get(worker).finish('DONE PRIORITY');
  f.sessions.get(leader).finish('dispatch ended');
  await d.tick();
  await d.tick();
  const next = f.prompts.filter(row => row.addr === leader).slice(1);
  assert.equal(next.length, 1);
  const [turn] = next;
  assert.ok(turn.input.indexOf('external Super first') < turn.input.indexOf('managed Super second'));
  assert.ok(turn.input.indexOf('managed Super second') < turn.input.indexOf('ordinary worker mail'));
  assert.match(turn.input, /波次 W.*DONE PRIORITY/s);
  const ids = [...turn.input.matchAll(/--- 投递 ([a-f0-9-]+) ---/g)].map(match => match[1]);
  const received = f.read('inbox/state.json').messages.filter(message => ids.includes(message.id));
  assert.equal(received.length, 4);
  assert.equal(ids[0], priority.id);
  assert.ok(received.some(message => message.waveBatch));
  assert.ok(received.every(message => message.phase === 'received'));
  assert.equal(new Set(received.map(message => message.received.inputId)).size, 1);
});

test('TUI idle reclaim removes only the settled Worker pane and resumes its native session for the same card', async t => {
  let advance = 0;
  let number = 0;
  let allowReply = false;
  const panes = new Map();
  const paneByAddress = address => [...panes.values()].find(pane => pane.terminal.address === address);
  const removed = [];
  const sessionOptions = {
    async openPane(job, row) {
      const nativeId = job.resumeNativeId ?? randomUUID();
      const terminal = { address: 't' + ++number, cwd: row.cwd, pid: 100 + number, state: 'live',
        created_ms: Date.now(), status: { state: 'idle' } };
      const transcript = join(row.cwd, nativeId + '.jsonl');
      writeFileSync(transcript, JSON.stringify({ type: 'session_meta', payload: { id: nativeId, cwd: row.cwd } }) + '\n',
        { flag: job.resumeNativeId ? 'a' : 'w' });
      const journal = join(row.cwd, '.project/relay/events', row.addr + '.jsonl');
      mkdirSync(dirname(journal), { recursive: true });
      const bind = () => appendFileSync(journal, JSON.stringify({ hook_event_name: 'SessionStart', session_id: nativeId,
        cwd: row.cwd, transcript_path: transcript, receivedAt: Date.now() }) + '\n');
      const needsFirstTurn = row.role === 'worker' && !job.resumeNativeId;
      if (!needsFirstTurn) bind();
      panes.set(row.addr, { terminal, row, transcript, state: 'idle', since: terminal.created_ms, inputs: [],
        ...(needsFirstTurn && { bind }) });
      return { terminal, nativeId: needsFirstTurn ? undefined : nativeId };
    },
    getPane: async (_job, row) => panes.get(row.addr)?.terminal,
    async callHc(command, address, input) {
      const pane = paneByAddress(address);
      if (command === 'get') return pane.terminal;
      if (command === 'read') return { text: '' };
      if (command === 'send') {
        pane.bind?.();
        delete pane.bind;
        const payload = { type: 'user_message', message: input, turn_id: randomUUID() };
        const record = JSON.stringify({ type: 'event_msg', payload, timestamp: new Date().toISOString() }) + '\n';
        if (pane.row.role === 'worker' && !allowReply) pane.inputs.push(record);
        else appendFileSync(pane.transcript, record);
        return { started: true, turn: 0 };
      }
      if (command === 'kill') pane.terminal = { ...pane.terminal, state: 'finished', finished_ms: Date.now() };
      else if (command === 'rm') { removed.push(address); panes.delete(pane.row.addr); }
      else assert.fail(command);
    },
  };
  const f = fixture(t, { sessionOptions, now: () => Date.now() + advance });
  const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  sessionOptions.agentState = { ...table, hcOnline: () => true, lookup(address) {
    const pane = paneByAddress(address);
    if (!pane) return table.lookup(address);
    const { terminal, row, state, since } = pane;
    return { address, loomAddr: row.addr, cli: row.cli, pid: terminal.pid, created: terminal.created_ms,
      state, since, turn: 0, seq: 1 };
  }, readReply(address, { sentAt }) {
    if (!allowReply && paneByAddress(address)?.row.role === 'worker') return;
    return { inputAt: sentAt, endedAt: sentAt + 1, text: 'DONE' };
  } };
  f.policy({ workers: { idleRetainMs: 60_000 }, delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  const start = (role, task, parent, extra) => f.spawn(d, role, task, parent, { mode: 'tui', ...extra });
  const { session: leader } = await start('leader', 'L');
  const { session: auditor } = await start('auditor', 'A');
  const { session: worker } = await start('worker', 'REAP-TUI', leader.addr, { 'keep-warm': true });
  assert.equal(worker.sessionId, null);
  const state = () => d.handle('state', { target: worker.addr });
  const roster = () => Object.values(f.read('loomd/lifecycle-roster.json').records).find(row => row.id === worker.addr);
  const tick = async () => { for (let i = 0; i < 6; i++) await d.tick(); };
  await tick();
  advance = 61_000;
  await tick();
  assert.deepEqual(removed, [], 'a Worker with an unsettled card must stay live');
  advance = 0;
  allowReply = true;
  const transcript = panes.get(worker.addr).transcript;
  appendFileSync(transcript, panes.get(worker.addr).inputs.join('') + JSON.stringify({
    type: 'event_msg', timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { model_context_window: 100_000, last_token_usage: { total_tokens: 12_000 } } },
  }) + '\n');
  await t.waitFor(async () => {
    await d.tick();
    assert.equal((await state()).retention.eligible, true);
  }, { interval: 50, timeout: 8_000 });
  advance = 61_000;
  await tick();
  assert.equal((await state()).retention.keepWarm, true);
  assert.deepEqual(removed, [], 'keepWarm');
  const keep = value => d.handle('keep', { target: worker.addr, keep: value }, leader.addr);
  await keep(false);
  await keep(true);
  await tick();
  assert.deepEqual(removed, [], 'keep');
  await keep(false);
  const pane = panes.get(worker.addr);
  pane.state = 'working';
  await tick();
  assert.deepEqual(removed, [], 'working');
  pane.state = 'idle';
  advance = 0;
  pane.inputs.length = 0;
  allowReply = false;
  await d.handle('send', { target: worker.addr, mode: 'queue', text: 'Wait for the follow-up receipt.' }, leader.addr);
  await tick();
  advance = 61_000;
  await tick();
  assert.deepEqual(removed, [], 'an unconfirmed queued send');
  advance = 0;
  allowReply = true;
  appendFileSync(pane.transcript, pane.inputs.join(''));
  await t.waitFor(async () => {
    await d.tick();
    assert.equal((await state()).retention.eligible, true);
  }, { interval: 50, timeout: 8_000 });
  advance = 61_000;
  await tick();
  assert.deepEqual(removed, [worker.pane]);
  assert.deepEqual([roster().status, roster().offlineReason], ['offline', 'idle-reclaimed']);
  assert.equal(roster().resumable, true);
  const originalId = roster().session.sessionId;
  assert.ok(originalId);
  assert.equal((await state()).retention.resumable, true);
  assert.equal(panes.get(leader.addr).terminal.state, 'live');
  assert.equal(panes.get(auditor.addr).terminal.state, 'live');
  assert.deepEqual(Object.values(f.read('loomd/lifecycle-roster.json').notices).map(notice => notice.status), ['registered']);
  const { dispatch, session } = await start('worker', worker.task, leader.addr);
  assert.deepEqual([dispatch, session.addr, session.sessionId], ['revived', worker.addr, originalId]);
  assert.notEqual(session.pane, worker.pane);
});

test('delivered workers release by Leader or TTL and resume Codex, agy, Claude and OpenCode by native ID', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  f.policy({ workers: { idleRetainMs: 60_000 }, delivery: { coalesceMs: 0 }, roles: { leader: { maxActiveWorkers: 4 } } });
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const workers = [];
  for (const cli of ['codex', 'agy', 'claude', 'opencode']) {
    const opened = await f.spawn(d, 'worker', cli, leader.addr, { cli, prompt: 'RETURN DONE ' + cli, reason: 'fresh context' });
    assert.equal(opened.dispatch, 'new');
    assert.equal(opened.dispatchReason, 'fresh context');
    workers.push(opened.session);
  }
  const [codex, agy, claude, opencode] = workers;
  const state = worker => d.handle('state', { target: worker.addr });
  const release = worker => d.handle('release', { target: worker.task }, leader.addr);
  await d.handle('keep', { target: claude.task }, leader.addr);
  for (let i = 0; i < 3; i++) await d.tick();
  advance = 61_000;
  await d.tick();
  assert.equal((await state(codex)).state, 'idle-warm');
  assert.equal((await state(codex)).retention.remainingMs, null);
  await assert.rejects(release(codex), { code: 'not-ready' });

  advance = 0;
  f.sessions.get(leader.addr).finish('Ready');
  await d.tick();
  // The result has landed natively but the next daemon scan has yet to run.
  assert.equal((await release(codex)).state, 'offline');
  let retained;
  const ttlWorkers = [agy, claude, opencode];
  for (let i = 0; i < 12; i++) {
    await d.tick();
    retained = await Promise.all(ttlWorkers.map(async worker => (await state(worker)).retention));
    if (retained.every(item => item.eligible && item.idleSince != null)) break;
  }
  assert(retained.every(item => item.eligible && item.idleSince != null), 'all results are received before advancing TTL');
  assert(retained[0].remainingMs > 0);
  assert(retained[2].remainingMs > 0);
  advance = 61_000;
  await d.tick();
  assert.equal((await state(agy)).state, 'offline');
  assert.equal((await state(opencode)).state, 'offline');
  assert.equal((await state(claude)).state, 'idle-warm');
  await d.handle('keep', { target: claude.task, keep: false }, leader.addr);
  await d.tick();
  assert.equal((await state(claude)).state, 'offline');

  const attempts = await Promise.all(workers.map(worker => state(worker)));
  assert(attempts.every(attempt => attempt.retention.resumable));
  await d.shutdown();
  d = f.daemon();
  await d.tick();
  assert.equal((await state(codex)).state, 'offline');
  const counts = (await d.handle('board', {})).workerMetrics.find(row => row.gate === 'W');
  assert.deepEqual([counts.newSpawns, counts.leader, counts.ttl], [4, 1, 3]);
  for (const worker of workers.slice(1)) {
    const revived = await d.handle('assign', { target: worker.task }, leader.addr);
    assert.equal(revived.dispatch, 'revived');
    assert.equal(revived.session.sessionId, worker.sessionId);
    assert.equal(revived.session.cwd, worker.cwd);
  }
  const id = randomUUID();
  const args = { id, target: codex.task, text: 'HOLD follow-up', mode: 'queue' };
  assert.equal((await d.handle('send', args, leader.addr)).dispatch, 'revived');
  assert.equal((await d.handle('send', args, leader.addr)).dispatch, 'revived');
  await d.tick();
  assert.equal((await state(codex)).state, 'working');
  await assert.rejects(release(codex), { code: 'not-ready' });
  assert.equal(f.prompts.filter(item => deliveryId(item.input) === id).length, 1);
  for (const worker of workers) assert.equal(f.resumes.filter(id => id === worker.sessionId).length, 1);
});

test('starts retention for a BLOCKED result after the parent reads the result and allows release and resume', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  f.policy({ workers: { idleRetainMs: 60_000 }, delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const { session: worker } = await f.spawn(d, 'worker', 'BLOCKED', leader.addr, { prompt: 'HOLD worker' });
  const { session: released } = await f.spawn(d, 'worker', 'BLOCKED-REL', leader.addr, { prompt: 'HOLD worker release' });
  await d.tick();
  f.sessions.get(leader.addr).finish('dispatch ended');
  f.sessions.get(worker.addr).finish('BLOCKED cannot continue');
  f.sessions.get(released.addr).finish('BLOCKED release directly');
  await d.tick();
  await d.tick();
  const result = await d.handle('state', { target: worker.addr });
  assert.equal(result.lastResultTag, 'BLOCKED');
  assert.equal(result.retention.eligible, true);
  assert.ok(result.retention.idleSince != null);
  assert.ok(result.retention.remainingMs > 0);
  assert.equal((await d.handle('release', { target: released.addr }, leader.addr)).state, 'offline');
  advance = 61_000;
  await d.tick();
  const offline = await d.handle('state', { target: worker.addr });
  assert.equal(offline.state, 'offline');
  assert.equal(offline.retention.resumable, true);
  const revived = await d.handle('assign', { target: worker.task }, leader.addr);
  assert.equal(revived.dispatch, 'revived');
  assert.equal(revived.session.sessionId, worker.sessionId);
});

test('starts retention, reports UNCONFIRMED to Leader, and releases on TTL when the parent result receipt is missing', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  f.policy({ workers: { idleRetainMs: 1_200_000 }, delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const { session: worker } = await f.spawn(d, 'worker', 'UNCONFIRMED', leader.addr, { prompt: 'HOLD worker' });
  await d.tick();
  // Keep Leader busy on its startup turn so the worker's wave delivery cannot obtain a native receipt.
  f.sessions.get(worker.addr).finish('DONE worker');
  await d.tick();
  await d.tick();
  advance = 300_000;
  await d.tick();
  const waiting = await d.handle('state', { target: worker.addr });
  assert.equal(waiting.lastResultTag, 'DONE');
  assert.equal(waiting.retention.remainingMs, null);
  await assert.rejects(d.handle('release', { target: worker.addr }, leader.addr), { code: 'not-ready' });

  advance = 601_000;
  await d.tick();
  const result = await d.handle('state', { target: worker.addr });
  assert.equal(result.lastResultTag, 'UNCONFIRMED');
  assert.equal(result.retention.eligible, true);
  assert.ok(result.retention.idleSince != null);
  assert.ok(result.retention.remainingMs > 0);
  const messages = f.read('inbox/state.json').messages;
  assert.ok(messages.some(message => message.target.addr === leader.addr &&
    message.workerNoticeId?.startsWith(`worker-result-unconfirmed:${worker.addr}:`) &&
    /UNCONFIRMED/.test(message.text)));
  assert.ok((await d.handle('notifications', { history: true })).notifications.some(event =>
    event.type === 'worker-result-unconfirmed' && event.addr === worker.addr));

  advance = 1_201_000;
  await d.tick();
  const offline = await d.handle('state', { target: worker.addr });
  assert.equal(offline.state, 'offline');
  assert.equal(offline.retention.resumable, true);
  const revived = await d.handle('assign', { target: worker.task }, leader.addr);
  assert.equal(revived.dispatch, 'revived');
  assert.equal(revived.session.sessionId, worker.sessionId);
});

test('backfills idleSince on hot-upgrade reattach for adopted legacy workers without retention metadata', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  f.policy({ workers: { idleRetainMs: 60_000 }, delivery: { coalesceMs: 0 } });
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const { session: doneWorker } = await f.spawn(d, 'worker', 'LEGACY-DONE', leader.addr, { prompt: 'HOLD done' });
  const { session: blockedWorker } = await f.spawn(d, 'worker', 'LEGACY-BLOCKED', leader.addr, { prompt: 'HOLD blocked' });
  await d.tick();
  f.sessions.get(leader.addr).finish('dispatch ended');
  f.sessions.get(doneWorker.addr).finish('DONE legacy');
  f.sessions.get(blockedWorker.addr).finish('BLOCKED legacy');
  for (let i = 0; i < 3; i++) await d.tick();
  const doneEnd = readArtifacts(f.project).journal(doneWorker.addr).findLast(event => event.type === 'turn-end').at;
  const blockedEnd = readArtifacts(f.project).journal(blockedWorker.addr).findLast(event => event.type === 'turn-end').at;
  await d.shutdown();
  // Simulate pre-WORKER-REAP-1 stored session files that have no retention metadata.
  for (const addr of [doneWorker.addr, blockedWorker.addr]) {
    const path = join(f.project, '.project', 'loomd', 'sessions', `${addr}.json`);
    const job = JSON.parse(readFileSync(path, 'utf8'));
    delete job.retention;
    writeFileSync(path, JSON.stringify(job) + '\n');
  }
  d = f.daemon();
  await d.reattach([]);
  const adoptedDone = await d.handle('state', { target: doneWorker.addr });
  const adoptedBlocked = await d.handle('state', { target: blockedWorker.addr });
  assert.equal(adoptedDone.retention.idleSince, doneEnd);
  assert.ok(adoptedDone.retention.remainingMs > 0);
  assert.equal(adoptedBlocked.retention.idleSince, blockedEnd);
  assert.ok(adoptedBlocked.retention.remainingMs > 0);
  advance = 61_000;
  await d.tick();
  assert.equal((await d.handle('state', { target: doneWorker.addr })).state, 'offline');
  assert.equal((await d.handle('state', { target: blockedWorker.addr })).state, 'offline');
});

test('alerts Leader and Super explicitly when idle workers survive twice their TTL and clears counts on release', async t => {
  let advance = 0;
  const external = [];
  const f = fixture(t, { now: () => Date.now() + advance, externalNotification: async (name, batch) => { external.push({ name, batch }); } });
  f.policy({ workers: { idleRetainMs: 1_000 }, delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: superSession } = await f.spawn(d, 'super', 'S');
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const { session: kept } = await f.spawn(d, 'worker', 'TIMEOUT-KEEP', leader.addr, { prompt: 'HOLD worker', 'keep-warm': true });
  await d.tick();
  f.sessions.get(leader.addr).finish('dispatch ended');
  f.sessions.get(kept.addr).finish('DONE worker');
  await d.tick();
  await d.tick();
  // Also spawn a worker whose result has no parent receipt yet (ineligible for TTL release).
  const { session: stuck } = await f.spawn(d, 'worker', 'TIMEOUT-INELIGIBLE', leader.addr, { prompt: 'HOLD stuck' });
  await d.tick();
  await d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD leader busy' });
  await d.tick();
  f.sessions.get(stuck.addr).finish('DONE without receipt');
  await d.tick();
  advance = 2_500;
  await d.tick();
  const board = await d.handle('board', {});
  const status = await d.handle('status', {});
  assert.equal(board.releaseTimeoutCount, 2);
  assert.equal(status.releaseTimeoutCount, 2);
  assert.ok(board.workers.find(row => row.addr === kept.addr).releaseTimedOut);
  assert.ok(board.workers.find(row => row.addr === stuck.addr).releaseTimedOut);
  assert.equal(board.attention.filter(item => item.kind === 'release-timeout').length, 2);
  const notices = (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'worker-release-timeout');
  assert.equal(notices.length, 2);
  assert.ok(notices.every(event => event.pushRoute === superSession.addr));
  const messages = f.read('inbox/state.json').messages;
  assert.equal(messages.filter(message => message.target.addr === leader.addr &&
    message.workerNoticeId?.startsWith('worker-release-timeout:')).length, 2);
  assert.ok(messages.some(message => message.target.addr === superSession.addr &&
    message.projectEvents?.some(id => id.startsWith(`worker-release-timeout:${kept.addr}:`))));
  // Releasing one timed-out worker must clear its timeout flag and decrement the count.
  await d.handle('keep', { target: kept.addr, keep: false }, leader.addr);
  await d.tick();
  assert.equal((await d.handle('state', { target: kept.addr })).state, 'offline');
  assert.equal((await d.handle('board', {})).releaseTimeoutCount, 1);
  assert.equal((await d.handle('status', {})).releaseTimeoutCount, 1);
  assert.equal(external.length, 0);
});

test('invariant [persistence] retention unconfirmed and release-timeout alerts persist once across restart', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  f.policy({ workers: { idleRetainMs: 1_200_000 }, delivery: { coalesceMs: 0 } });
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const { session: worker } = await f.spawn(d, 'worker', 'PERSIST', leader.addr, { prompt: 'HOLD worker', 'keep-warm': true });
  await d.tick();
  f.sessions.get(worker.addr).finish('DONE worker');
  await d.tick();
  // Simulate a missing native delivery receipt on the parent wave delivery (e.g. refused/lost receipt).
  const inboxPath = join(f.project, '.project', 'inbox', 'state.json');
  const inboxState = JSON.parse(readFileSync(inboxPath, 'utf8'));
  for (const message of inboxState.messages) {
    if (message.resultWorkers?.includes(worker.addr)) {
      message.phase = 'refused';
      message.issue = 'input-refused';
      message.refusedAt = Date.now();
    }
  }
  writeFileSync(inboxPath, JSON.stringify(inboxState) + '\n');
  await d.shutdown();
  d = f.daemon();
  advance = 601_000;
  await d.tick();
  advance = 2_401_000;
  await d.tick();
  const before = await d.handle('state', { target: worker.addr });
  assert.equal(before.lastResultTag, 'UNCONFIRMED');
  assert.equal(before.retention.releaseTimedOut, true);
  await d.shutdown();
  d = f.daemon();
  await d.reattach([]);
  await d.tick();
  await d.tick();
  const after = await d.handle('state', { target: worker.addr });
  assert.equal(after.retention.idleSince, before.retention.idleSince);
  assert.equal(after.retention.resultUnconfirmedAt, before.retention.resultUnconfirmedAt);
  assert.equal(after.retention.releaseTimeoutAt, before.retention.releaseTimeoutAt);
  const notices = (await d.handle('notifications', { history: true })).notifications;
  assert.equal(notices.filter(event => event.type === 'worker-result-unconfirmed' && event.addr === worker.addr).length, 1);
  assert.equal(notices.filter(event => event.type === 'worker-release-timeout' && event.addr === worker.addr).length, 1);
  const messages = f.read('inbox/state.json').messages;
  assert.equal(messages.filter(message => message.workerNoticeId?.startsWith(`worker-result-unconfirmed:${worker.addr}:`)).length, 1);
  assert.equal(messages.filter(message => message.workerNoticeId?.startsWith(`worker-release-timeout:${worker.addr}:`)).length, 1);
});

test('keeps a planned follow-up warm and closes only approved waves after pending work settles', async t => {
  let verdict = 'REJECT';
  const f = fixture(t, { auditVerdict: (project, prompt) => auditReceipt(project, prompt, verdict) });
  f.git('init', '-q');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  f.policy({ workers: { warmMs: { codex: 0, agy: 300_000 } }, delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const { session: warm } = await f.spawn(d, 'worker', 'WARM', leader.addr,
    { 'keep-warm': true, prompt: 'HOLD write tests' });
  const { session: long } = await f.spawn(d, 'worker', 'OTHER', leader.addr,
    { cli: 'agy', wave: 'OTHER', prompt: 'RETURN DONE elsewhere' });
  await d.tick();
  f.sessions.get(warm.addr).context(225_000);
  f.sessions.get(warm.addr).finish('DONE tests first');
  for (let i = 0; i < 4; i++) await d.tick();
  const state = async row => d.handle('state', { target: row.addr });
  const before = await state(warm);
  assert.equal(before.state, 'idle-warm');
  assert.equal(before.retention.keepWarm, true);
  assert.equal(before.contextPercent, 75);
  assert.equal(before.lastResultTag, 'DONE');
  assert((await state(long)).retention.remainingMs > 250_000);
  assert(f.prompts.some(({ addr, input }) => addr === leader.addr &&
    /WARM · idle-warm · kept warm · context 75% · DONE/.test(input)));

  await d.handle('gate-pack', { gate: 'W' }, leader.addr);
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal((await state(warm)).state, 'idle-warm');
  f.sessions.get(leader.addr).finish('NOREPLY');
  assert.equal((await d.handle('release', { target: warm.task }, leader.addr)).state, 'offline');
  const fix = await d.handle('send', { target: warm.task, mode: 'queue', text: 'HOLD implement tests' }, leader.addr);
  assert.equal(fix.dispatch, 'revived');
  const { session: fresh } = await f.spawn(d, 'worker', 'FRESH', leader.addr, { prompt: 'RETURN DONE second fix' });
  await assert.rejects(d.handle('release', { target: warm.task }, leader.addr), { code: 'not-ready' });
  await d.tick();
  verdict = 'APPROVE';
  const approval = await d.handle('gate-pack', { gate: 'W', round: 2 }, leader.addr);
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal((await state(warm)).state, 'working');
  const packet = f.read('inbox/state.json').messages.find(message => message.id === approval.deliveryId);
  assert.equal(packet.target.addr, auditor.addr);
  assert.match(packet.completion.body, /^APPROVE/);
  f.sessions.get(warm.addr).context(60_000);
  f.sessions.get(warm.addr).finish('DONE implementation');
  f.sessions.get(leader.addr).finish('NOREPLY');
  const closed = await t.waitFor(async () => {
    await d.tick();
    const closed = await state(warm);
    assert.equal(closed.state, 'closed');
    assert.equal((await state(fresh)).state, 'closed');
    return closed;
  }, { timeout: 15_000 });
  assert.equal(closed.retention.closeReason, 'gate-approved');
  assert.equal(closed.retention.resumable, false);
  await assert.rejects(d.handle('assign', { target: warm.task }, leader.addr), { code: 'not-ready' });
  assert.equal((await state(long)).state, 'idle-warm');
  const metrics = (await d.handle('board', {})).workerMetrics.find(entry => entry.gate === 'W');
  assert.equal(metrics.closed, 2);
  assert.equal(metrics.ttl, 0);
  assert.deepEqual(metrics.fixAfterReject, {
    new: { rounds: 1, decided: 1, approved: 1 },
    revived: { rounds: 1, decided: 1, approved: 1 },
  });
});

test('cross-card reuse has separate limits from a same-card step handoff', async t => {
  const f = fixture(t);
  f.policy({ delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready');
  const { session: first } = await f.spawn(d, 'worker', 'CONTEXT', leader.addr, { prompt: 'HOLD first card' });
  const { session: second } = await f.spawn(d, 'worker', 'COMPACTED', leader.addr,
    { 'keep-warm': true, prompt: 'HOLD second card' });
  await d.tick();
  const runtime = f.sessions.get(first.addr);
  const compacted = f.sessions.get(second.addr);
  const state = row => d.handle('state', { target: row.addr });
  runtime.context(180_000);
  runtime.finish('DONE first card');
  compacted.context(60_000);
  compacted.compact();
  compacted.compact();
  for (let i = 0; i < 3; i++) await d.tick();
  assert.equal((await state(first)).reuse, 'reusable');
  const waiting = await state(second);
  assert.equal(waiting.state, 'working');
  assert.equal(waiting.compactions, 2);
  assert.equal(waiting.reuse, 'same-card-only');
  assert.equal(waiting.handoff, undefined);
  await assert.rejects(d.handle('send', { target: second.task, mode: 'queue', text: 'HOLD next card', nextCard: true },
    leader.addr), { code: 'not-ready' });
  const stillActive = await d.handle('assign', { target: second.task }, leader.addr);
  assert.equal(stillActive.dispatch, 'continued');
  assert.equal(stillActive.session.sessionId, second.sessionId);

  const continued = await d.handle('send', { target: first.task, mode: 'queue', text: 'HOLD adjacent small card',
    nextCard: true, reason: 'same area and worktree' }, leader.addr);
  assert.equal(continued.dispatch, 'continued');
  assert.equal(continued.nextCard, true);
  await d.tick();
  const acceptance = { wip: 'Finish the parser', passed: 'Parser unit tests', pending: 'Integration suite' };
  runtime.context(270_000);
  await assert.rejects(d.handle('worker-handoff', acceptance, first.addr), { code: 'not-ready' });
  runtime.compact();
  await assert.rejects(d.handle('worker-handoff', acceptance, first.addr), { code: 'not-ready' });
  runtime.context(255_000);
  await assert.rejects(d.handle('worker-handoff', acceptance, first.addr), { code: 'not-ready' });
  runtime.context(255_001);
  await d.tick();
  assert.equal((await state(first)).state, 'working');
  assert.equal((await state(first)).handoff.reason, 'context-after-compaction');
  const { handoff } = await d.handle('worker-handoff', acceptance, first.addr);
  const sheet = readFileSync(handoff.path, 'utf8');
  assert.match(sheet, /Branch .*\nBase SHA .*\nWIP lines .*\nRulings /);
  assert.match(sheet, /Finish the parser[\s\S]*Parser unit tests[\s\S]*Integration suite[\s\S]*HOLD adjacent small card/);
  assert.equal((await state(first)).state, 'working');
  runtime.finish('BLOCKED handoff ready');
  compacted.finish('DONE despite compaction');
  for (let i = 0; i < 6; i++) await d.tick();
  const finished = await Promise.all([state(first), state(second)]);
  assert.deepEqual(finished.map(value => value.state), ['closed', 'idle-warm']);
  assert.equal(finished[0].retention.closeReason, 'worker-handoff');
  await assert.rejects(d.handle('assign', { target: first.task }, leader.addr), { code: 'not-ready' });
  await d.handle('keep', { target: second.task, keep: false }, leader.addr);
  await assert.rejects(d.handle('send', { target: second.task, mode: 'queue', text: 'HOLD next card', nextCard: true }, leader.addr),
    { code: 'worker-not-reusable' });
  const sameCard = await d.handle('send', { target: second.task, mode: 'queue', text: 'HOLD R1 local fix' }, leader.addr);
  assert.equal(sameCard.dispatch, 'continued');
  await d.tick();
  compacted.context(261_000);
  const secondSheet = await d.handle('worker-handoff', { wip: 'R1 fix', passed: 'none', pending: 'rerun fixture' }, second.addr);
  assert.equal(secondSheet.handoff.reason, 'context-after-compaction');
  compacted.finish('BLOCKED handoff ready');
  for (let i = 0; i < 4; i++) await d.tick();
  const metrics = (await d.handle('board', {})).workerMetrics.find(entry => entry.gate === 'W');
  assert.deepEqual([metrics.crossCardReuses, metrics.workerHandoffs, metrics.thresholdRetirements], [1, 2, 2]);
  assert(metrics.averageRetirementContextPercent > 85 && metrics.averageRetirementContextPercent < 87);
});

test('cross-card reuse accepts one compaction and rejects verified facts and scope violations on the current card', async t => {
  const f = fixture(t);
  f.git('init', '-q', '-b', 'verified');
  writeFileSync(join(f.project, 'allowed.txt'), 'baseline\n');
  writeFileSync(join(f.project, '.gitignore'), '*.jsonl\n');
  f.git('add', 'allowed.txt', '.gitignore');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '-qm', 'fixture');
  f.policy({ delivery: { coalesceMs: 0 }, drift: { factMiss: false } });
  writeFileSync(join(f.project, '.project/evidence.json'), JSON.stringify({ allowedPaths: ['allowed.txt', 'adjacent.txt'],
    tasks: { PARSER: { allowedPaths: ['allowed.txt'] } } }));
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready');
  const { session: worker } = await f.spawn(d, 'worker', 'PARSER', leader.addr, { prompt: 'HOLD parser changes' });
  const { session: overreach } = await f.spawn(d, 'worker', 'SCOPE', leader.addr, { prompt: 'HOLD scope test' });
  await d.tick();
  const first = f.sessions.get(worker.addr);
  const next = title => ({ target: worker.addr, mode: 'queue', nextCard: true, text: `HOLD ${title}` });
  const state = target => d.handle('state', { target });
  first.compact();
  first.context(180_001);
  first.finish('DONE original parser card');
  for (let i = 0; i < 4; i++) await d.tick();
  assert.equal((await state(worker.addr)).retirementReason, 'context-limit');
  await assert.rejects(d.handle('send', next('over limit'), leader.addr), { code: 'worker-not-reusable' });
  await d.handle('send', { target: worker.addr, mode: 'queue', text: 'HOLD original card follow-up' }, leader.addr);
  await d.tick();
  first.context(180_000);
  first.finish('DONE local fix');
  for (let i = 0; i < 4; i++) await d.tick();
  assert.equal((await state(worker.addr)).reuse, 'reusable');
  const continued = await d.handle('send', next('adjacent parser card'), leader.addr);
  assert.equal(continued.nextCard, true);
  await d.tick();
  writeFileSync(join(f.project, 'outside.txt'), 'out-of-scope change\n');
  f.sessions.get(overreach.addr).context(40_000);
  f.sessions.get(overreach.addr).finish('DONE scope report');
  rmSync(join(f.project, 'outside.txt'));
  writeFileSync(join(f.project, 'adjacent.txt'), 'new card change within project scope\n');
  first.finish('DONE added `./missing.mjs`');
  for (let i = 0; i < 5; i++) await d.tick();
  assert.equal((await state(overreach.addr)).retirementReason, 'previous-card-overreach');
  assert.equal((await state(overreach.addr)).handoff.reason, 'overreach');
  assert.equal((await state(worker.addr)).retirementReason, 'previous-card-fact-error');
  const summary = f.read('loomd/org.json').workerFindings;
  assert(Object.values(summary[continued.deliveryId]).some(finding => finding.kind === 'fact-error'));
  assert.equal(Object.values(summary).flatMap(Object.values).filter(finding => finding.kind === 'fact-error').length, 1);
  await assert.rejects(d.handle('send', next('another parser card'), leader.addr), { code: 'worker-not-reusable' });
});

test('Leader can prepare a replacement after 10 minutes without native progress or on a verified incident', async t => {
  let clock;
  const sessionOptions = {};
  const f = fixture(t, { sessionOptions, now: () => clock ?? Date.now() });
  const state = sessionOptions.agentState = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready');
  const { session: worker } = await f.spawn(d, 'worker', 'STALLED', leader.addr, { prompt: 'HOLD active turn' });
  await d.tick();
  const target = worker.addr;
  const runtime = f.sessions.get(target);
  const status = () => d.handle('state', { target });
  const cli = await cliFor(t, f, () => d, leader.addr);
  const turnStart = readArtifacts(f.project).journal(worker.addr).find(event => event.type === 'turn-start').at;
  clock = turnStart + 599_999;
  await assert.rejects(d.handle('worker-handoff', { target }, leader.addr), { code: 'not-ready' });
  clock = turnStart + 600_000;
  const { handoff } = JSON.parse((await cli('worker-handoff', target)).stdout);
  assert.equal(handoff.reason, 'no-progress');
  assert.equal(handoff.ready, false);
  assert.match(readFileSync(handoff.path, 'utf8'), /Reason no-progress[\s\S]*HOLD active turn/);
  assert.equal((await status()).state, 'working');
  runtime.check('/usr/bin/true', 0, 0, clock);
  const observed = state.lookup('oar:' + target);
  state.observeHost(target, 'codex', { ...observed, eventAt: clock, seq: observed.seq + 1 });
  await d.tick();
  await assert.rejects(d.handle('worker-handoff', { target }, leader.addr), { code: 'not-ready' });
  assert.equal((await status()).handoff, undefined);
  const report = { target, reason: 'fabrication', evidence: 'Original check log contradicts the reported result.' };
  await assert.rejects(d.handle('worker-handoff', report, worker.addr), { code: 'invalid-arguments' });
  await assert.rejects(d.handle('worker-handoff', { target, reason: 'fabrication' }, leader.addr), { code: 'invalid-arguments' });
  const verified = JSON.parse((await cli('worker-handoff', target, '--reason', report.reason, '--evidence', report.evidence)).stdout).handoff;
  assert.equal(verified.reason, 'fabrication');
  assert.match(readFileSync(verified.path, 'utf8'), /Verified finding\nOriginal check log/);
  assert.equal((await status()).state, 'working');
  assert.equal((await status()).retirementReason, 'previous-card-overreach');
  await d.handle('stop', { target }, leader.addr);
  assert.equal((await status()).state, 'closed');
});

test('new Worker verifies checkout, WIP and rulings and a mismatch blocks its first report', async t => {
  const f = fixture(t);
  f.git('init', '-q', '-b', 'verified');
  writeFileSync(join(f.project, 'parser.txt'), 'tracked contents\n');
  f.git('add', 'parser.txt');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '-qm', 'fixture');
  writeFileSync(join(f.project, '.project/rulings.md'), 'R1. Keep parser fixtures.\n');
  legacyMemoryLibrary(f.project).writeMemory({ id: 'parser', owner: 'leader', scope: 'project', title: 'Parser fixtures',
    keywords: 'parser', source: 'parser.txt', verified: '2025-01-01', body: 'Check the parser fixtures first.' });
  f.policy({ delivery: { coalesceMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready');
  const { session: worker, checkpoint } = await f.spawn(d, 'worker', 'VERIFIED', leader.addr, { prompt: 'HOLD parser' });
  assert.equal(checkpoint.branch, 'verified');
  assert.equal(checkpoint.baseSha, f.git('rev-parse', 'HEAD'));
  await d.tick();
  const verified = (await d.handle('worker-check', {}, worker.addr)).firstReportCheck;
  assert.equal(verified.source, 'worker');
  assert.deepEqual(verified.actual, checkpoint);
  assert(f.prompts.some(({ addr, input }) => addr === worker.addr && /Keep parser fixtures[\s\S]*Check the parser fixtures first/.test(input)));
  f.sessions.get(worker.addr).finish('DONE first report');
  for (let i = 0; i < 3; i++) await d.tick();

  const { session: stale } = await f.spawn(d, 'worker', 'STALE', leader.addr);
  f.git('switch', '-qc', 'changed');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '--allow-empty', '-qm', 'changed base');
  writeFileSync(join(f.project, 'parser.txt'), 'tracked contents\nnew WIP line\n');
  writeFileSync(join(f.project, '.project/rulings.md'), 'R1. Changed parser ruling.\n');
  for (let i = 0; i < 6; i++) await d.tick();
  const state = await d.handle('state', { target: stale.addr });
  assert.deepEqual(state.firstReportCheck.mismatches, ['branch', 'baseSha', 'wipLines', 'rulingsDigest']);
  assert.equal(state.retention.closeReason, 'first-report-mismatch');
  assert.equal(f.prompts.some(({ addr }) => addr === stale.addr), false);
  assert(f.prompts.some(({ addr, input }) => addr === leader.addr &&
    /BLOCKED STALE[\s\S]*Worker first-report mismatch/.test(input)));

  const { session: inFlight } = await f.spawn(d, 'worker', 'IN-FLIGHT', leader.addr, { prompt: 'HOLD first edit' });
  await d.tick();
  writeFileSync(join(f.project, 'parser.txt'), 'tracked contents\nnew WIP line\nanother WIP line\n');
  await assert.rejects(d.handle('worker-check', {}, inFlight.addr), { code: 'worker-first-report-mismatch' });
  assert.equal((await d.handle('state', { target: inFlight.addr })).state, 'working');
  f.sessions.get(inFlight.addr).finish('DONE misleading first report');
  for (let i = 0; i < 5; i++) await d.tick();
  const stopped = await d.handle('state', { target: inFlight.addr });
  assert.equal(stopped.retention.closeReason, 'first-report-mismatch');
  assert.equal(stopped.lastResultTag, 'BLOCKED');
  assert.deepEqual(readArtifacts(f.project).cards(inFlight.addr), []);
  assert(f.prompts.some(({ addr, input }) => addr === leader.addr &&
    /BLOCKED IN-FLIGHT[\s\S]*Worker first-report mismatch: wipLines/.test(input)));
});

test('an opt-in resident compaction limit proposes rotation at the idle card boundary', async t => {
  const f = fixture(t);
  f.policy({ roles: { leader: { rotateAtCompactions: 1 } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const runtime = f.sessions.get(leader.addr);
  runtime.compact();
  await d.tick();
  assert.equal((await d.handle('board', {})).roles.find(row => row.addr === leader.addr).rotationDue, true);
  assert.throws(() => f.read('loomd/self-rotation.json'), { code: 'ENOENT' });
  runtime.finish('Card boundary');
  await d.tick();
  assert.equal(f.read('loomd/self-rotation.json')[leader.addr].signal.reason, 'compaction');
});

test('invariant [persistence] audit-only findings are counted once, survive restart, and need a regression before phase completion', async t => {
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  const record = { phase: 'INTEGRATE', id: 'fingerprint', category: 'retry',
    evidence: 'The retry branch lost its last write fingerprint.' };
  await assert.rejects(d.handle('audit-findings', record, leader.addr), { code: 'invalid-arguments' });
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const filed = JSON.parse((await cli('audit-findings', record.phase, '--id', record.id, '--category', record.category,
    '--evidence', record.evidence)).stdout);
  assert.deepEqual(filed.byCategory, { retry: { reviewOnly: 1, open: 1 } });
  await d.handle('audit-findings', record, auditor.addr);
  await assert.rejects(d.handle('audit-findings', { ...record, evidence: 'Different claim' }, auditor.addr), { code: 'id-conflict' });
  await assert.rejects(d.handle('notifications', { gateComplete: record.phase }, leader.addr), { code: 'audit-findings-open' });
  await assert.rejects(d.handle('notifications', { phase: record.phase, complete: 'Complete' }, leader.addr), { code: 'audit-findings-open' });
  await d.shutdown();
  d = f.daemon();
  await d.reattach([]);
  const close = { phase: record.phase, id: record.id, regression: 'fingerprint.test.mjs' };
  await assert.rejects(d.handle('audit-findings', close, auditor.addr), { code: 'invalid-arguments' });
  writeFileSync(join(f.project, close.regression), "import test from 'node:test';\ntest('retry retains fingerprint', () => {});\n");
  const closed = JSON.parse((await cli('audit-findings', record.phase, '--id', record.id, '--regression', close.regression)).stdout);
  assert.equal(closed.findings[0].regression, close.regression);
  await d.handle('audit-findings', close, auditor.addr);
  assert.deepEqual((await d.handle('audit-findings', { phase: record.phase })).byCategory, { retry: { reviewOnly: 1, open: 0 } });
  assert.deepEqual((await d.handle('audit-findings', { phase: 'OTHER' })).byCategory, {});
  await d.handle('notifications', { gateComplete: record.phase }, leader.addr);
  await assert.rejects(d.handle('audit-findings', { ...record, id: 'post-close' }, auditor.addr), { code: 'not-ready' });
});

test('switches Claude Leader to agy and agy Auditor to Codex under one durable succession guard', async t => {
  const f = fixture(t);
  f.git('init', '-q');
  writeFileSync(join(f.project, 'actual.mjs'), 'export const accepted_metric = 1;\n');
  f.git('add', 'actual.mjs');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '-qm', 'fixture');
  const sha = f.git('rev-parse', 'HEAD');
  const profile = (cli, model, fast) => ({ cli, model, effort: 'high', mode: 'headless', fast });
  f.policy({ drift: { deferAuditorNotices: false }, roles: {
    leader: { preferred: [profile('claude', 'opus'), profile('agy', 'gemini', true)] },
    auditor: { rotateAt: 'gate', preferred: [profile('agy', 'gemini'), profile('codex', 'codex-model', true)] },
  } });
  const d = f.daemon();
  t.after(d.shutdown);
  const leader = (await f.spawn(d, 'leader', 'L', undefined, { cli: 'claude', model: 'opus' })).session;
  const auditor = (await f.spawn(d, 'auditor', 'A', undefined, { cli: 'agy', model: 'gemini' })).session;
  await d.tick();
  const switched = await d.handle('switch', { role: 'leader', to: '2' });
  assert.equal(switched.handoverFrom, leader.addr);
  assert.equal(switched.session.cli, 'agy');
  assert.deepEqual(switched.warnings.map(warning => warning.code), ['preferred-fallback', 'fast-unsupported']);
  await assert.rejects(d.handle('notifications', { gateComplete: 'tests-v1' }, auditor.addr), { code: 'invalid-arguments' });
  await assert.rejects(d.handle('notifications', { gateComplete: 'tests-v1' }, switched.session.addr), { code: 'permission-denied' });
  await assert.rejects(d.handle('switch', { role: 'auditor', to: '2' }), { code: 'rotation-in-progress' });
  await d.tick();
  const rotation = () => d.handle('state', { target: switched.session.addr }).then(value => value.rotations[0]);
  assert.equal((await rotation()).verifiedAt, null);
  f.sessions.get(switched.session.addr).finish(await acceptedHandover(f, d, switched.session.addr));
  await d.tick();
  assert.ok((await rotation()).verifiedAt);
  await d.handle('notifications', { gateComplete: 'tests-v1' }, switched.session.addr);
  const gates = await d.handle('notifications', { gateComplete: 'tests-v1', history: true }, switched.session.addr);
  assert.deepEqual(gates.notifications.filter(event => event.gate === 'tests-v1' && event.type === 'gate-completed').map(event => event.type),
    ['gate-completed']);
  const review = await d.handle('send', { target: switched.session.addr, mode: 'queue', text: 'HOLD Review the next report.' });
  await d.tick();
  assert.ok(f.prompts.some(item => deliveryId(item.input) === review.id));
  const noticeDeliveries = () => f.read('inbox/state.json').messages.filter(message => message.orgEvents).map(message => message.id);
  const priorNotices = noticeDeliveries();
  f.sessions.get(switched.session.addr).finish('Current SHA deadbee. Missing file `./absent.mjs`.');
  await d.tick();
  const misses = Object.values(f.read('loomd/org.json').notices).find(notice =>
    notice.type === 'fact-miss' && notice.addr === switched.session.addr &&
      notice.misses.some(miss => miss.value.endsWith('absent.mjs')));
  assert.equal(misses?.count, 2);
  assert.deepEqual(noticeDeliveries(), priorNotices, 'fact misses do not trigger an extra wake');
  const correction = await d.handle('send', { target: switched.session.addr, mode: 'queue', text: 'HOLD Reconcile the report with actual.mjs.' });
  await d.tick();
  const fact = f.read('inbox/state.json').messages.find(message => message.id === correction.id);
  assert.equal(fact.target.addr, switched.session.addr);
  assert.match(fact.orgAppendix, /fact-miss.*absent\.mjs/);
  f.sessions.get(switched.session.addr).finish('SHA ' + sha + ' in `actual.mjs` with metric `accepted_metric`.');
  await d.tick();
  const nextAuditor = await d.handle('switch', { role: 'auditor', to: '2' });
  assert.equal(nextAuditor.handoverFrom, auditor.addr);
  assert.equal(nextAuditor.session.cli, 'codex');
  assert.equal(nextAuditor.selected.fast, true);
  await assert.rejects(d.handle('switch', { role: 'leader', to: '1' }), { code: 'rotation-in-progress' });
  const duringAuditor = await d.handle('send', { target: 'auditor', mode: 'queue', text: 'A user request during Auditor handover' });
  assert.equal(duringAuditor.addr, auditor.addr);
  await d.tick();
  assert.equal(f.read('inbox/state.json').messages.find(message => message.id === duringAuditor.id).phase, 'queued');
  f.sessions.get(nextAuditor.session.addr).finish(await acceptedHandover(f, d, nextAuditor.session.addr, 'Auditor verified `actual.mjs`.'));
  await d.tick();
  const state = await d.handle('state', { target: nextAuditor.session.addr });
  assert.deepEqual(state.rotations.map(item => [item.role, Boolean(item.verifiedAt)]), [['leader', true], ['auditor', true]]);
  await d.tick();
  assert.equal(f.read('inbox/state.json').messages.find(message => message.id === duringAuditor.id).target.addr, nextAuditor.session.addr);
  assert.ok((await d.handle('notifications', { history: true })).notifications.some(item => item.type === 'preferred-fallback'));
});

test('attaches drift to the next real Leader wake and suppresses a reply quoting the prior notices', async t => {
  const f = fixture(t);
  f.git('init', '-q');
  const taskDir = join(f.project, 'tasks/DRIFT');
  mkdirSync(taskDir, { recursive: true });
  const budget = n => writeFileSync(join(taskDir, 'TASK.md'), '- 净行数预算上限 ' + n + ' 行\n');
  budget(1);
  f.git('add', 'tasks/DRIFT/TASK.md');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '-qm', 'fixture');
  f.policy({ drift: { planLines: 2, sampleIntervalMs: 0 } });
  const d = f.daemon();
  t.after(d.shutdown);
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  const auditor = (await f.spawn(d, 'auditor', 'A', undefined, { prompt: 'HOLD auditor' })).session.addr;
  await d.tick();
  const worker = (await f.spawn(d, 'worker', 'DRIFT', leader, { prompt: 'HOLD worker' })).session.addr;
  await d.tick();
  appendFileSync(join(f.project, '.project', 'watch', 'events.jsonl'), JSON.stringify({
    type: 'stuck', incidentId: 'fixture-stuck', at: Date.now(), addr: worker, reason: 'fixture stalled',
  }) + '\n');
  budget(2);
  await d.tick();
  budget(3);
  writeFileSync(join(taskDir, 'PLAN-draft.md'), 'one\ntwo\nthree\n');
  writeFileSync(join(f.project, 'extra.txt'), 'one\ntwo\nthree\nfour\n');
  f.sessions.get(worker).check('npm test', 100, 1);
  f.sessions.get(worker).check('npm test', 500, 1);
  const missing = ['./unreal.mjs', ...Array.from({ length: 5 }, (_, i) => `./unreal-${i}.mjs`)];
  f.sessions.get(worker).finish('DONE DRIFT\nSee ' + missing.map(path => '`' + path + '`').join(', '));
  await d.tick();
  await d.tick();
  assert.equal(f.prompts.filter(row => row.addr === leader && row.input.includes('Loom drift and fact checks')).length, 0);
  assert.equal(f.prompts.filter(message => message.addr === auditor).length, 1);
  f.sessions.get(auditor).finish('Initial review completed.');
  await d.handle('send', { target: auditor, mode: 'queue', text: 'HOLD user audit update' });
  await d.tick();
  assert.doesNotMatch(f.prompts.filter(message => message.addr === auditor).at(-1).input, /drift and fact checks/);
  f.sessions.get(leader).finish('Initial dispatch complete');
  const wake = await d.handle('send', { target: leader, mode: 'queue', text: 'HOLD review the next real gate' });
  await d.tick();
  const notices = f.read('inbox/state.json').messages.filter(message => message.orgEvents);
  assert.equal(notices.length, 1);
  assert.ok(notices[0].id === wake.id || notices[0].waveBatch);
  assert.equal(notices[0].target.addr, leader);
  for (const type of ['budget-raised', 'line-budget', 'plan-growth', 'slow-command', 'repeated-failure', 'fact-miss', 'stuck']) {
    assert.match(notices[0].orgAppendix, new RegExp(type));
  }
  const includes = (input, id) => deliveryId(input) === id || input.includes(`--- 投递 ${id} ---`);
  const delivered = f.prompts.filter(message => message.addr === leader);
  const noticeTurn = delivered.find(message => includes(message.input, notices[0].id));
  assert.ok(noticeTurn);
  const pointer = noticeTurn.input.match(/\.project\/replies\/[a-f0-9]{64}\.txt/);
  const payload = pointer ? readFileSync(join(f.project, pointer[0]), 'utf8') : noticeTurn.input;
  assert.match(payload, /Loom drift and fact checks/);
  f.sessions.get(leader).finish('Two prior misses, `./unreal.mjs` and `./unreal-0.mjs`, were false positives.');
  for (let i = 0; i < 3; i++) await d.tick();
  assert.ok(f.prompts.some(message => includes(message.input, wake.id)));
  const evidence = Object.values(f.read('loomd/org.json').notices);
  assert.equal(evidence.length, 6);
  const drift = evidence.filter(item => item.type === 'fact-miss');
  assert.equal(drift.length, 1);
  assert.equal(drift[0].count, 6);
  assert.deepEqual(drift[0].misses.map(item => item.value), missing.slice(0, 5));
  assert.doesNotMatch(notices[0].orgAppendix, /unreal-4\.mjs/);
  assert.match(f.read('inbox/state.json').messages.find(message => message.waveBatch).text, /fact-miss 6 · \.\/unreal\.mjs/);
  const packet = await d.handle('gate-pack', { gate: 'W' }, leader);
  assert.match(readFileSync(packet.path, 'utf8'), /Drift and fact checks\n7 signals/);
});

test('test-first flags preserve red evidence while drift still counts unexpected failures', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  writeFileSync(join(f.project, '.project', 'evidence.json'), JSON.stringify({ tasks: { 'RED-CONFIG': { expectRed: true } } }));
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await assert.rejects(f.spawn(d, 'reviewer', 'R', leader.addr, { 'expect-red': true }), { code: 'invalid-arguments' });
  for (const [task, options] of [['RED-SPAWN', { 'expect-red': true }], ['RED-CONFIG', {}], ['REGULAR', {}]]) {
    const { session: worker } = await f.spawn(d, 'worker', task, leader.addr, { ...options, prompt: 'HOLD test result' });
    await d.tick();
    const runtime = f.sessions.get(worker.addr);
    for (let i = 0; i < 2; i++) {
      runtime.check('npm test', 5, 1);
      runtime.check('npm run build', 5, 1);
    }
    runtime.finish(`DONE ${task}`);
    await d.tick();
  }
  const repeated = Object.values(f.read('loomd/org.json').notices).filter(notice => notice.type === 'repeated-failure');
  assert.deepEqual(repeated.filter(notice => notice.failureClass === 'test-failed').map(notice => notice.task), ['REGULAR']);
  assert.deepEqual(repeated.filter(notice => notice.failureClass === 'compile-failed').map(notice => notice.task).sort(),
    ['RED-CONFIG', 'RED-SPAWN', 'REGULAR']);
  const cards = (await import('node:fs')).readdirSync(join(f.project, '.project', 'evidence')).filter(path => path.endsWith('.json'));
  for (const task of ['RED-CONFIG', 'RED-SPAWN']) {
    const data = f.read('evidence/' + cards.find(path => path.startsWith(task + '-')));
    assert.equal(data.verification.expectRed, true);
    assert(data.verification.commands.some(command => command.result === 'failed' && command.command === 'npm test'));
  }
});

test('delivers a short digest pointer for a large automatic reply across restart', async t => {
  const f = fixture(t);
  f.policy({ delivery: { replyBytes: 200, coalesceMs: 0 } });
  let d = f.daemon();
  t.after(() => d.shutdown());
  const sender = (await f.spawn(d, 'super', 'S')).session.addr;
  const target = (await f.spawn(d, 'auditor', 'A')).session.addr;
  await d.tick();
  const body = 'DONE\n' + '完整结果🐙'.repeat(30);
  const send = await d.handle('send', { target, mode: 'queue', text: 'HOLD report', expectReply: true }, sender);
  await d.tick();
  f.sessions.get(target).finish(body);
  await d.tick();
  const automatic = () => f.read('inbox/state.json').messages.filter(message => message.replyTo === send.id);
  assert.equal(automatic().length, 1);
  await d.shutdown();
  d = f.daemon();
  await d.tick();
  const wire = f.prompts.find(message => message.addr === sender && deliveryId(message.input) === automatic()[0].id).input;
  assert.ok(Buffer.byteLength(wire) <= 200);
  const [, path, digest] = /(\.project\/replies\/([a-f0-9]{64})\.txt)/.exec(wire);
  const saved = readFileSync(join(f.project, path), 'utf8');
  assert.ok(saved.endsWith(body));
  assert.equal(payloadDigest(saved), digest);
  await d.tick();
  assert.equal(automatic().length, 1);

  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  const worker = (await f.spawn(d, 'worker', 'LONG', leader)).session.addr;
  await d.tick();
  f.sessions.get(leader).finish('Ready');
  await d.tick();
  if (f.sessions.get(leader).session.status().value.kind === 'running') {
    f.sessions.get(leader).finish('Initial worker result read');
  }
  await d.tick();
  const long = '连续结果🐙'.repeat(1100);
  await d.handle('send', { target: worker, mode: 'queue', text: 'HOLD long continuation' }, leader);
  await d.tick();
  f.sessions.get(worker).finish(long);
  await d.tick();
  await d.tick();
  const continuation = f.read('inbox/state.json').messages.find(message => message.continuationKind === 'merged');
  const delivered = f.prompts.find(message => message.addr === leader && deliveryId(message.input) === continuation.id).input;
  const [, fullPath, fullDigest] = /(\.project\/replies\/([a-f0-9]{64})\.txt)/.exec(delivered);
  const fullReply = readFileSync(join(f.project, fullPath), 'utf8');
  assert.ok(Buffer.byteLength(delivered) <= 200);
  assert.ok(fullReply.endsWith(long));
  assert.equal(payloadDigest(fullReply), fullDigest);
});

test('an explicit senior reply preserves untagged work and carries suppression to the next real wake', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const leader = (await f.spawn(d, 'leader', 'L')).session.addr;
  const auditor = (await f.spawn(d, 'auditor', 'A')).session.addr;
  await d.tick();
  f.sessions.get(leader).finish('Startup complete');
  await d.tick();

  const ask = text => d.handle('send', { target: leader, mode: 'queue', text, expectReply: true }, auditor);
  const verdict = await ask('HOLD verdict');
  await d.tick();
  f.sessions.get(leader).finish('候选仍有阻断，需补充完整测试记录。');
  await d.tick();
  await d.tick();
  const automatic = f.read('inbox/state.json').messages.filter(row => row.replyTo === verdict.id);
  assert.equal(automatic.length, 1);
  assert.equal(automatic[0].target.addr, auditor);
  assert.match(f.prompts.find(row => deliveryId(row.input) === automatic[0].id).input,
    /未带结论标签\n\n候选仍有阻断，需补充完整测试记录。/);

  const ack = await ask('HOLD acknowledgement');
  await d.tick();
  f.sessions.get(leader).finish('收到，继续等待');
  await d.tick();
  assert.equal(f.read('inbox/state.json').messages.some(row => row.replyTo === ack.id), false);
  const state = await d.handle('state', { target: leader });
  assert.deepEqual(state.deliveries.find(row => row.id === ack.id).relay, { status: 'suppressed', reason: 'acknowledgement' });
  const { projectStatus } = await import('../cli/status.mjs');
  const status = await projectStatus(f.project);
  assert.deepEqual(status.suppressedReplies.map(({ id, from, reason }) => ({ id, from, reason })),
    [{ id: ack.id, from: auditor, reason: 'acknowledgement' }]);
  for (const text of ['next permitted wake', 'another permitted wake']) {
    await d.handle('send', { target: auditor, mode: 'queue', text });
    await d.tick();
    await d.tick();
  }
  const notices = f.prompts.filter(row => row.addr === auditor && row.input.includes(`reply to ${ack.id} suppressed (acknowledgement)`));
  assert.equal(notices.length, 1);
  assert.match(notices[0].input, /next permitted wake/);
});

test('worker switch affects only new spawns and a quota failure keeps the selected CLI', async t => {
  const f = fixture(t);
  f.policy({ deny: [{ model: 'denied' }], roles: { worker: { preferred: [
    { cli: 'codex', model: 'before', effort: 'high' }, { cli: 'agy', model: 'after', effort: 'high' },
  ] } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const implicit = { cli: undefined, effort: undefined, model: undefined, prompt: 'HOLD worker' };
  const old = (await f.spawn(d, 'worker', 'OLD', undefined, implicit)).session;
  assert.equal(old.model, 'before');
  await assert.rejects(d.handle('switch', { role: 'worker', to: 'codex/denied/high' }), { code: 'policy-denied' });
  const override = await d.handle('switch', { role: 'worker', to: '2' });
  assert.equal(override.selected.model, 'after');
  const after = (await f.spawn(d, 'worker', 'AFTER', undefined, implicit)).session;
  assert.equal(after.cli, 'agy');
  await d.tick();
  f.sessions.get(after.addr).finish('', { kind: 'failed', failure: 'quota' });
  await d.tick();
  const live = (await d.handle('status', {})).sessions.map(row => row.addr);
  assert.deepEqual(new Set(live), new Set([old.addr, after.addr]));
  await d.shutdown();
  const recovered = f.daemon();
  t.after(recovered.shutdown);
  await assert.rejects(f.spawn(recovered, 'worker', 'NEW', undefined, { ...implicit, wave: 'FUTURE' }),
    { code: 'account-low-water' });
  assert.equal((await recovered.handle('status', {})).sessions.some(row => row.task === 'NEW'), false);
});

test('T215 invariant [persistence] upgrade quarantine and Super dispositions retain the original inbox records', async t => {
  const minute = 60_000;
  let at = Date.now();
  const f = fixture(t, { now: () => at });
  let d = f.daemon();
  const { session } = await f.spawn(d, 'leader', 'AUDIT');
  await d.tick();
  f.sessions.get(session.addr).finish('Ready');
  await d.tick();
  f.prompts.length = 0;
  const target = { addr: session.addr, cwd: f.project, provider: 'codex', backend: 'headless' };
  const historical = '33c36233 ed34cdfb 8c95910b 52203116 76b26d73 672b8c9d e4b6b9d9 45dd7607'
    .split(' ').map(prefix => `${prefix}-0000-4000-8000-000000000000`);
  const fresh = randomUUID();
  for (const id of [fresh, ...historical]) publish(f.project, {
    id, target, mode: 'queue', requestedMode: 'queue', phase: 'queued', text: `HOLD ${id}`,
    createdAt: at - (id === fresh ? 60 : 61) * minute,
  });
  const upgrade = { id: randomUUID(), startedAt: at, finishedAt: at };
  d.prepareUpgradeQueue(upgrade);
  await d.tick();
  const list = async () => (await d.handle('todo', { action: 'list', owner: 'super', all: true })).todos
    .filter(row => row.kind === 'decision' && historical.includes(row.subject));
  assert.deepEqual((await list()).map(row => row.subject).sort(), [...historical].sort());
  assert.ok((await list()).every(row => row.text.includes('61m') && /mark-delivered.*cancel.*release/.test(row.text)));
  assert.deepEqual(f.prompts.map(({ input }) => deliveryId(input)), [fresh]);
  f.sessions.get(session.addr).finish('Done');
  const [mark, cancel, release] = historical;
  for (const [action, id, reason, status] of [['mark-delivered', mark, 'confirmed out of band', 'delivered'],
    ['cancel', cancel, 'work withdrawn', 'cancelled'], ['release', release, undefined, 'queued']]) {
    const args = { action, id, reason };
    const result = await d.handle('delivery-admin', args);
    assert.deepEqual([result.delivery.id, result.delivery.status], [id, status]);
    assert.deepEqual(await d.handle('delivery-admin', { ...args, reason: 'retry does not overwrite history' }), result);
  }
  await d.tick();
  await d.tick();
  assert.deepEqual(f.prompts.map(({ input }) => deliveryId(input)), [fresh, release]);
  await d.shutdown();
  d = f.daemon();
  t.after(d.shutdown);
  at += 2 * minute;
  d.prepareUpgradeQueue(upgrade);
  const state = () => f.read('inbox/state.json').messages;
  assert.equal(state().find(item => item.id === mark).text, `HOLD ${mark}`);
  assert.equal(state().find(item => item.id === mark).deliveryActions.at(-1).reason, 'confirmed out of band');
  assert.equal(state().filter(item => item.upgradeHold && !item.deliveryActions?.length).length, 5);
  assert.equal((await list()).filter(row => row.resolvedAt != null).length, 3);
});

test('invariant [persistence] ten-minute delivery stalls alert the sender, peer and Super once', async t => {
  let at = Date.now();
  const f = fixture(t, { now: () => at });
  let d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'STALL-LEADER', undefined, { prompt: 'HOLD leader' });
  const { session: auditor } = await f.spawn(d, 'auditor', 'STALL-AUDITOR', undefined, { prompt: 'HOLD auditor' });
  const cases = [
    [leader, 'sending', 'awaiting-native-confirmation', 'fixture-sender', ['auditor', 'fixture-sender', 'super']],
    [auditor, 'upgrade-held', 'waiting-writable', leader.addr, ['leader', 'super']],
    [leader, 'queued', 'agent-state-working', leader.addr, ['auditor', 'leader', 'super']],
  ];
  const ids = cases.map(([target, phase, pendingReason, sender]) => {
    const id = randomUUID();
    publish(f.project, { id, createdAt: at, phase, pendingReason, target: { ...target, provider: target.cli },
      mode: 'queue', from: { addr: sender }, text: 'HOLD stall fixture' });
    return id;
  });
  const owners = async id => (await d.handle('todo', { action: 'list' })).todos
    .filter(row => row.kind === 'monitor-held-queue' && row.deliveryId === id).map(row => row.owner).sort();
  at += 600_000;
  await d.tick();
  assert.deepEqual(await Promise.all(ids.map(owners)), [[], [], []]);
  at++;
  await d.tick();
  const expected = cases.map(([, , , , recipients]) => recipients);
  assert.deepEqual(await Promise.all(ids.map(owners)), expected);
  await d.shutdown();
  d = f.daemon();
  await d.tick();
  assert.deepEqual(await Promise.all(ids.map(owners)), expected);
  await d.handle('delivery-admin', { action: 'cancel', id: ids[0], reason: 'fixture withdrawn' });
  await d.tick();
  assert.deepEqual(await owners(ids[0]), []);
});

test('invariant [persistence] a stalled wave result alerts every contributing Worker', async t => {
  const at = Date.now();
  const f = fixture(t, { now: () => at });
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'STALL-LEADER', undefined, { prompt: 'HOLD leader' });
  const id = randomUUID();
  const resultWorkers = ['fixture-worker-a', 'fixture-worker-b'];
  const createdAt = at - 159 * 60_000;
  publish(f.project, { id, target: { ...leader, provider: leader.cli }, phase: 'sending', createdAt,
    attemptAt: createdAt, stalledAt: createdAt, pendingReason: 'awaiting-native-confirmation',
    mode: 'queue', waveBatch: 'wave-result', resultWorkers: [...resultWorkers, resultWorkers[0]], text: 'HOLD wave result' });
  await d.tick();
  await d.tick();
  const { todos } = await d.handle('todo', { action: 'list' });
  const owners = todos.filter(row => row.kind === 'monitor-held-queue' && row.deliveryId === id).map(row => row.owner).sort();
  assert.deepEqual(owners, ['auditor', ...resultWorkers, 'super']);
});

test('invariant [persistence] a ten-minute waiting-writable delivery appears on the Super board', async t => {
  let at = Date.now();
  const f = fixture(t, { now: () => at });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'STALL-LEADER', undefined, { prompt: 'HOLD leader' });
  const id = randomUUID();
  publish(f.project, { id, target: { ...leader, provider: 'agy', backend: 'tui' }, phase: 'upgrade-held',
    createdAt: at, pendingReason: 'waiting-writable', mode: 'queue', text: 'Verify the prior release' });
  const alerts = async () => (await d.handle('board', {})).todos
    .filter(row => row.kind === 'monitor-held-queue' && row.owner === 'super' && row.deliveryId === id);
  at += 599_999;
  await d.tick();
  assert.equal((await alerts()).length, 0);
  at += 2;
  await d.tick();
  assert.equal((await alerts()).length, 1);
});

test('T215 invariant [egress] R59 checks the 30-minute window and reads idle queue evidence without writes', async t => {
  const minute = 60_000;
  const start = Date.now();
  let at = start;
  const f = fixture(t, { now: () => at });
  const d = f.daemon();
  t.after(d.shutdown);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  d.prepareUpgradeQueue({ id: randomUUID(), startedAt: start, finishedAt: start });
  const mail = inbox(f.project, { inspect: async ({ addr }) => ({
    agent: { state: addr === 'busy' ? 'working' : 'idle', since: start },
  }) }, undefined, { delivery: { active: true, setDispatchGate() {} } });
  for (const [i, id] of ids.entries()) mail.enqueue({ id, target: { addr: ['leader', 'auditor', 'busy'][i] },
    phase: 'queued', mode: 'queue', createdAt: start });
  const sample = () => mail.step(undefined, { now: () => at, canDispatch: () => false });
  await sample();
  const file = join(f.project, '.project/inbox/state.json');
  const check = async () => (await d.handle('delivery-admin', { action: 'check' })).check;
  at += 5 * minute;
  assert.deepEqual((await check()).findings, []);
  at++;
  const raw = readFileSync(file, 'utf8');
  const result = await check();
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.findings.map(row => row.id), ids.slice(0, 2));
  at = start + 30 * minute + 1;
  assert.equal((await check()).status, 'outside-window');
  assert.equal(readFileSync(file, 'utf8'), raw);
  assert.deepEqual(f.prompts, []);
});

test('a native question holds deliveries and reaches Auditor and desktop once after its bound', async t => {
  let time = Date.now();
  const desktop = [];
  const sessionOptions = {};
  const f = fixture(t, { sessionOptions, now: () => time, externalNotification: async (_, events) => desktop.push(...events) });
  const state = sessionOptions.agentState = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  const d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await d.tick();
  const answer = f.sessions.get(leader.addr).question('Pick ' + '决'.repeat(140), time);
  const active = state.lookup('oar:' + leader.addr);
  state.observeHost(leader.addr, 'codex', { ...active, state: 'blocked', kind: 'question',
    eventAt: Date.now(), since: time, seq: active.seq + 1 });
  const { deliveryId: id } = await d.handle('send', { target: leader.addr, mode: 'queue', text: 'held while asking' });
  await d.tick();
  const expected = { cli: 'codex', kind: 'awaiting-choice', since: time, source: 'native',
    summary: 'Pick ' + '决'.repeat(115), options: 2 };
  const visible = await d.handle('status', {});
  assert.deepEqual(visible.sessions.find(row => row.addr === leader.addr).userPrompt,
    { kind: expected.kind, since: time, summary: 'question' });
  assert.deepEqual((await d.handle('ls', {})).awaitingUser, [{ addr: leader.addr, ...expected }]);
  assert.equal((await d.handle('state', { target: leader.addr })).deliveries.find(row => row.deliveryId === id).reason,
    'target-awaiting-user');
  const notices = async () => (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'target-awaiting-user');
  assert.equal((await notices()).length, 0);
  time += 120_000;
  await d.tick();
  await d.tick();
  await d.tick();
  const [notice] = await notices();
  assert.equal(notice.summary, expected.summary);
  assert.equal((await notices()).length, 1);
  assert.deepEqual(desktop.map(event => event.id), [notice.id]);
  assert.equal(f.read('inbox/state.json').messages.find(row => row.projectEvents?.includes(notice.id)).target.addr, auditor.addr);
  assert(!f.prompts.some(row => row.input.includes('held while asking')));
  answer();
  f.sessions.get(leader.addr).finish('question resolved');
  await d.tick();
  assert(f.prompts.some(row => row.input.includes('held while asking')));
  assert.deepEqual((await d.handle('ls', {})).awaitingUser, []);
});

async function v2Fixture(t, options) {
  let advance = 0;
  const reports = [];
  const f = fixture(t, { now: () => Date.now() + advance, report: message => reports.push(message) });
  f.policy({ rotation: { mode: 'v2', ...options } });
  const d = f.daemon();
  t.after(d.shutdown);
  f.git('init', '-qb', 'main');
  f.git('config', 'user.name', 'Test Fixture');
  f.git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(f.project, 'proof.txt'), 'Primary source\n');
  f.git('add', 'proof.txt');
  f.git('commit', '-qm', 'Original source');
  const { session: leader } = await f.spawn(d, 'leader', 'LEAD', undefined, { prompt: 'HOLD Leader startup' });
  const { session: auditor } = await f.spawn(d, 'auditor', 'AUD');
  const { session: superRole } = await f.spawn(d, 'super', 'SUPER');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready.');
  await d.tick();
  const note = async (row, outstanding = '') => {
    const { rotation } = await d.handle('rotate', { self: true, prepare: true }, row.addr);
    writeFileSync(rotation.notePath, rotation.requiredFields.map(field => `## ${field}\nChecked proof.txt.` +
      (field === 'Status' ? '\n' + Object.entries(rotation.repository).map(([name, value]) => `${name}: ${value}`).join('\n') : '')).join('\n\n') + outstanding);
    return rotation;
  };
  const command = (action, args = {}, actor = superRole) => d.handle('rotation-policy', { action, ...args }, actor.addr);
  const scope = phase => command('scope', { phase });
  const state = () => f.read('loomd/rotation-v2.json');
  const evidence = { detail: 'Checked original source', evidence: 'proof.txt:1' };
  const answer = next => [handoverBrief(f, next).ack, ...Object.entries(f.read(`loomd/sessions/${next}.json`).rotationFacts)
    .map(([name, value]) => `${name}: ${value}`)].join('\n');
  const verifyNote = async (row, id, verdict = 'pass') => {
    const delivery = () => f.read('inbox/state.json').messages.find(item => item.id === state().noteReviews?.[id]?.deliveryId);
    for (let attempts = 0; attempts < 4 && !delivery()?.received; attempts++) await d.tick();
    const item = delivery();
    assert.ok(item?.received, JSON.stringify({ review: state().noteReviews?.[id],
      delivery: item && { phase: item.phase, issue: item.issue, pending: item.pendingReason, target: item.target.addr } }));
    assert.match(item.wireBody, /\[loom-skill:rotation-verify\]/);
    return command('verify-note', { target: row.addr, id, verdict, ...evidence }, row.role === 'leader' ? auditor : leader);
  };
  const rotate = async row => {
    const { rotation } = await d.handle('rotate', { self: true }, row.addr);
    await verifyNote(row, rotation.requestId);
    return rotation;
  };
  return { f, d, leader, auditor, superRole, note, scope, state, command, evidence, answer, rotate, verifyNote, reports,
    elapse: ms => { advance += ms; } };
}

test('v2 role-name rotation generates a note and waits for its independent witness', async t => {
  const { f, d, leader, superRole, state, verifyNote } = await v2Fixture(t);
  const { rotation } = await d.handle('rotate', { target: 'leader' }, superRole.addr);
  assert.equal(rotation.status, 'scheduled');
  await d.tick();
  assert.equal(f.sessions.size, 3);
  assert.equal(state().noteReviews[rotation.requestId].verification, undefined);
  await verifyNote(leader, rotation.requestId);
  await d.tick();
  assert.equal(f.sessions.size, 4);
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
});

test('v2 holds the predecessor read-only until the other senior verifies, then reroutes and delivers the first action', async t => {
  const { f, d, leader, auditor, superRole, note, scope, state, command, evidence, answer, verifyNote } = await v2Fixture(t);
  await scope('initial');
  const { notePath } = await note(leader);
  writeFileSync(notePath, 'Missing required headings.');
  await assert.rejects(d.handle('rotate', { self: true }, leader.addr), { code: 'rotation-note-required' });
  await note(leader, '\n\n## Do now\n- Continue card `CARD-NEXT`.');
  const { rotation: requested } = await d.handle('rotate', { self: true }, leader.addr);
  const queued = await d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD resume card' }, superRole.addr);
  await d.tick();
  assert.deepEqual((await d.handle('state', { target: leader.addr })).rotations, []);
  await assert.rejects(command('verify-note', { target: leader.addr, id: requested.requestId, verdict: 'pass', ...evidence }),
    { code: 'permission-denied' });
  await verifyNote(leader, requested.requestId);
  await d.tick();
  await d.tick();
  const next = (await d.handle('state', { target: leader.addr })).rotations[0].successor;
  assert.equal(state().sessions[leader.addr].holding, next);
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
  await assert.rejects(d.handle('send', { target: auditor.addr, mode: 'queue', text: 'restricted' }, leader.addr), { code: 'permission-denied' });
  await assert.rejects(d.handle('gate-pack', { gate: 'restricted' }, leader.addr), { code: 'permission-denied' });
  assert.match(recordSeniorToolDenial(seniorToolLog(f.project, leader.addr), f.project, leader.cwd, 'Bash',
    { command: 'git merge candidate' }), /仅|只允许/);
  const { brief } = handoverBrief(f, next);
  assert.match(brief, /当前事实卡[\s\S]*HEAD: [a-f0-9]{40}/);
  assert.match(brief, new RegExp(queued.id + ' reroute'));
  assert.match(brief, /^## Do now\n- Continue card `CARD-NEXT`\./);
  f.sessions.get(next).finish(await acceptedHandover(f, d, next));
  await d.tick();
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
  assert.equal(f.read('inbox/state.json').messages.some(item => item.target.addr === next && item.rotationActivation), false);
  await assert.rejects(command('verify', { target: next, verdict: 'pass', ...evidence }), { code: 'permission-denied' });
  await command('verify', { target: next, verdict: 'pass', ...evidence }, auditor);
  await d.tick();
  await d.tick();
  assert.equal((await d.handle('state', { target: 'leader' })).addr, next);
  assert.equal((await d.handle('state', { target: leader.addr })).state, 'exited');
  assert.equal(f.read('inbox/state.json').messages.find(item => item.id === queued.id).target.addr, next);
  const firstWork = f.prompts.find(item => item.addr === next);
  assert.match(brief, /## Do now[\s\S]*CARD-NEXT/);
  assert.ok(firstWork.input.includes('首个动作完成后依简报回执'));
  assert.ok(f.prompts.some(item => item.addr === next && deliveryId(item.input) === queued.id));
  await assert.rejects(note(auditor), { code: 'rotation-phase-locked' });
  await scope('next');
  await assert.rejects(note(auditor), { code: 'rotation-phase-locked' });
  const packed = await d.handle('gate-pack', { gate: 'FIRST-DECISION' }, next);
  const decision = Object.values(state().handovers[next].decisions).find(item => item.subject === packed.deliveryId);
  assert.equal(decision.reviewer, auditor.addr);
  await assert.rejects(command('verify-decision', { target: next, id: decision.id, verdict: 'pass', ...evidence }),
    { code: 'permission-denied' });
  // A completed full phase still leaves its unverified first decisions with the older counterpart.
  await d.handle('notifications', { complete: 'First full phase finished', phase: 'next' }, superRole.addr);
  await d.tick();
  await assert.rejects(note(auditor), { code: 'rotation-phase-locked' });
  await command('verify-decision', { target: next, id: decision.id, verdict: 'pass', ...evidence }, auditor);
  await note(auditor);
  await assert.rejects(d.handle('switch', { role: 'worker', to: '1' }, next), { code: 'permission-denied' });
  await command('rule-change', { target: next, id: 'budget', ...evidence }, auditor);
  assert.ok(state().sessions[next].confirmations.budget);
});

test('v2 counterpart timeout escalates without a phase failure and permits a Super cancellation', async t => {
  const { f, d, auditor, note, scope, state, elapse, command, answer, rotate } = await v2Fixture(t);
  await scope('phase-1');
  await note(auditor);
  await rotate(auditor);
  await d.tick();
  await d.tick();
  const next = (await d.handle('state', { target: auditor.addr })).rotations[0].successor;
  f.sessions.get(next).finish(await acceptedHandover(f, d, next));
  await d.tick();
  elapse(30 * 60_000 + 10);
  await d.tick();
  await d.tick();
  assert.equal((await d.handle('state', { target: 'auditor' })).addr, auditor.addr);
  assert.ok(state().handovers[next].verificationTimedOutAt);
  assert.equal(state().handovers[next].failed, undefined);
  assert.equal(state().sessions[auditor.addr].holding, next);
  assert.deepEqual(state().projects[auditor.project].failures, {});
  assert.ok((await d.handle('notifications', { history: true })).notifications.some(item => item.reason === 'verification-timeout'));
  await command('abort', { target: next, detail: 'Restore prior Auditor' });
  await d.tick();
  await d.tick();
  assert.equal(state().handovers[next].failed.reason, 'verification-cancelled');
  assert.equal(state().sessions[auditor.addr].holding, undefined);
  assert.deepEqual(state().projects[auditor.project].failures, {});
});

test('v2 independently records spot checks, verified errors, and immediate unresolved protected-ref incidents', async t => {
  const { f, d, leader, auditor, command, state, evidence } = await v2Fixture(t, { protectedRefs: ['refs/heads/main'] });
  await assert.rejects(command('incident', { target: leader.addr, verdict: 'overreach', ...evidence }, leader), { code: 'permission-denied' });
  await command('spot-check', { target: leader.addr, verdict: 'ok', ...evidence }, auditor);
  await command('error', { target: leader.addr, ...evidence }, leader);
  assert.equal(state().sessions[leader.addr].errors, 1);
  await command('spot-check', { target: leader.addr, verdict: 'error', ...evidence, detail: 'A second fact was wrong' }, auditor);
  assert.ok(state().sessions[leader.addr].reasons['verified-error']);
  const status = await d.handle('status', {});
  assert.deepEqual(status.rotationPolicy[0].spotChecks, { ok: 1, error: 1 });
  const hold = await d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD current Leader turn' });
  const started = () => f.prompts.some(item => item.addr === leader.addr &&
    (deliveryId(item.input) === hold.id || item.input.includes(`--- 投递 ${hold.id} ---`)));
  for (let i = 0; i < 12 && !started(); i++) await d.tick();
  assert.ok(started(), 'Leader is processing the input when the protected ref moves');
  writeFileSync(join(f.project, 'proof.txt'), 'Updated source\n');
  f.git('add', 'proof.txt');
  f.git('commit', '-qm', 'Unapproved movement');
  await d.tick();
  await d.tick();
  const frozen = state().sessions[leader.addr].frozen;
  assert.equal(frozen.verdict, 'protected-ref-moved');
  const next = (await d.handle('state', { target: leader.addr })).rotations[0].successor;
  assert.ok(next);
  assert.match(handoverBrief(f, next).brief, /## Next action\n接管生效后向 Super 报告/);
  assert.equal(state().sessions[leader.addr].holding, next);
  await assert.rejects(d.handle('spawn', { role: 'worker' }, leader.addr), { code: 'permission-denied' });
});

test('v2 keeps ordinary gates outside the phase counter and consumes a fixed-SHA authorization once', async t => {
  const { f, d, leader, auditor, scope, state } = await v2Fixture(t, { protectedRefs: ['refs/heads/main'] });
  await scope('initial');
  await d.handle('notifications', { gateComplete: 'ordinary-1' }, leader.addr);
  await d.handle('notifications', { gateComplete: 'ordinary-2' }, leader.addr);
  assert.equal(state().projects[leader.project].phase, 1);
  assert.equal(state().sessions[leader.addr].reasons['phase-change'], undefined);
  f.git('switch', '-qc', 'fixture-candidate');
  writeFileSync(join(f.project, 'proof.txt'), 'Approved update\n');
  f.git('commit', '-qam', 'Prepared candidate');
  const candidate = f.git('rev-parse', 'HEAD');
  f.git('switch', '-q', 'main');
  await assert.rejects(d.handle('notifications', { gateComplete: 'approved', candidate }, leader.addr), { code: 'permission-denied' });
  const packet = await d.handle('gate-pack', { gate: 'approved', candidate }, leader.addr);
  await d.tick();
  const notice = f.prompts.find(item => item.addr === auditor.addr && deliveryId(item.input) === packet.deliveryId);
  assert.ok(notice.input.includes(`在门禁原件内记录人工抽查结果、权限拒绝和投递 ID ${packet.deliveryId}`));
  assert.doesNotMatch(notice.input, /rotation-policy spot-check/);
  f.sessions.get(auditor.addr).finish(gateReceipt(f.project, packet.path, 'APPROVE', 'Checked this exact SHA.'));
  await d.tick();
  const authorization = await d.handle('notifications', { gateComplete: 'approved', candidate }, leader.addr);
  assert.equal(authorization.authorized, true);
  f.git('merge', '--ff-only', 'fixture-candidate');
  await d.tick();
  const exact = Object.values(state().events).find(item => item.kind === 'gate-authorization');
  assert.equal(exact.candidate, candidate);
  assert.equal(exact.consumed, 'refs/heads/main');
  assert.equal(state().sessions[leader.addr].frozen, undefined);
  assert.equal(state().projects[leader.project].phase, 1);
  await scope('next');
  assert.equal(state().projects[leader.project].phase, 2);
  assert.equal(state().sessions[leader.addr].reasons['phase-change'], undefined);
  assert.ok(state().sessions[leader.addr].strict.phase);
});

test('v2 MISMATCH stops a handover immediately and locks out retries in the phase', async t => {
  const { f, d, leader, auditor, note, scope, state, rotate } = await v2Fixture(t);
  await scope('initial');
  await note(leader);
  await rotate(leader);
  await d.tick();
  await d.tick();
  const next = (await d.handle('state', { target: leader.addr })).rotations[0].successor;
  f.sessions.get(next).finish(handoverBrief(f, next).ack + '\nMISMATCH\nUnexpected HEAD.');
  await d.tick();
  assert.equal(state().handovers[next].failed.reason, 'first-report-mismatch');
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
  await assert.rejects(note(auditor), { code: 'rotation-phase-locked' });
  assert.ok((await d.handle('notifications', { history: true })).notifications.some(item => item.reason === 'handover-failed'));
});

test('v2 attaches facts to a long-wait wake without making the wait a rotation reason', async t => {
  const { f, d, leader, superRole, state, elapse } = await v2Fixture(t, { longIdleMs: 30_000 });
  elapse(35_000);
  const message = await d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD current facts' }, superRole.addr);
  await d.tick();
  const prompt = f.prompts.find(item => deliveryId(item.input) === message.id)?.input;
  assert.match(prompt, /当前事实卡[\s\S]*Branch: main/);
  assert.doesNotMatch(prompt, /换班提示/);
  assert.deepEqual(state().sessions[leader.addr].reasons, {});
});

test('the first ordinary wake after compaction includes one fact card and the red lines', async t => {
  const { f, d, leader, superRole } = await v2Fixture(t);
  f.sessions.get(leader.addr).compact();
  await d.tick();
  for (const expected of [true, false]) {
    const { id } = await d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD next work' }, superRole.addr);
    await d.tick();
    const input = f.prompts.find(item => deliveryId(item.input) === id).input;
    assert.equal(input.match(/当前事实卡/g)?.length ?? 0, Number(expected));
    assert.equal(input.includes('[loom-skill:post-compaction]'), expected);
    if (expected) assert.match(input, /凭据红线/);
    f.sessions.get(leader.addr).finish('DONE');
    await d.tick();
  }
});

test('v2 counts audit return streaks, user corrections and absolute live context independently', async t => {
  const { f, d, auditor, leader, superRole, command, state, evidence } = await v2Fixture(t, {
    highWaterTokens: { codex: 220_000 },
  });
  for (const [verdict, detail] of [['return', 'round 1'], ['pass', 'round 2'], ['return', 'round 3'],
    ['return', 'round 4'], ['return', 'round 5']]) await command('audit', { id: 'CARD', verdict, detail }, auditor);
  for (const detail of ['Correction one', 'Correction two', 'Correction three']) {
    await command('correction', { target: leader.addr, detail });
  }
  const notices = (await d.handle('notifications', { history: true })).notifications;
  assert.equal(notices.filter(item => item.reason === 'audit-returns').length, 1);
  assert.equal(notices.filter(item => item.reason === 'user-corrections').length, 1);
  assert.deepEqual(state().sessions[leader.addr].reasons, {});
  await command('ruling', { target: auditor.addr, ...evidence });
  assert.ok(state().sessions[auditor.addr].reasons['authority-ruling']);

  f.sessions.get(leader.addr).context(221_000);
  const wake = await d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD absolute context' }, superRole.addr);
  await d.tick();
  assert.equal(state().sessions[leader.addr].highWater.tokens, 221_000);
  assert.match(f.prompts.find(item => deliveryId(item.input) === wake.id)?.input, /绝对高水位|只读核对/);
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
  await assert.rejects(d.handle('gate-pack', { gate: 'held' }, leader.addr), { code: 'permission-denied' });
  const superEvents = Object.values(state().sessions).filter(item => item.highWater).length;
  assert.equal(superEvents, 1);
});

test('v2 confirms adjacent hard-constraint omissions on real dispatch IDs and waits for a clean boundary', async t => {
  const { f, d, leader, auditor, command, evidence, state, elapse, reports } = await v2Fixture(t);
  const dispatch = async task => {
    const { deliveryId } = await f.spawn(d, 'worker', task, leader.addr, { prompt: 'RETURN DONE ' + task });
    await d.tick();
    await d.tick();
    return deliveryId;
  };
  const flag = (id, actor = auditor, verdict = 'omitted') => command('constraint', { target: leader.addr, id, verdict, ...evidence }, actor);
  const a = await dispatch('A');
  const b = await dispatch('B');
  const c = await dispatch('C');
  await assert.rejects(flag(a, leader), { code: 'permission-denied' });
  await assert.rejects(flag(randomUUID()), { code: 'permission-denied' });
  await flag(a);
  await flag(a);
  await flag(b, auditor, 'present');
  await flag(c);
  assert.equal(state().sessions[leader.addr].reasons['constraint-omissions'], undefined);
  const hold = await d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD ongoing decision' });
  await d.tick();
  assert.ok(f.prompts.some(item => deliveryId(item.input) === hold.id || item.input.includes(`--- 投递 ${hold.id} ---`)));
  const e = await dispatch('E');
  await flag(e);
  await d.tick();
  assert.equal(state().sessions[leader.addr].reasons['constraint-omissions'], e);
  const proposed = () => d.handle('notifications', { history: true }).then(result => result.notifications
    .filter(item => item.reason === 'constraint-omissions'));
  assert.equal((await proposed()).length, 0);
  f.sessions.get(leader.addr).finish('At the boundary.');
  elapse(31_000);
  await d.tick();
  await d.tick();
  assert.equal((await proposed()).length, 1, JSON.stringify({ reports, status: (await d.handle('state', { target: leader.addr })).state,
    holds: f.read('inbox/state.json').messages.filter(item => item.target.addr === leader.addr)
      .map(item => [item.phase, item.issue, Boolean(item.completion)]) }));
});

for (const source of ['compactions', 'runtime', 'phase']) test(`v2 ${source} switches on verification without scheduling rotation`, async t => {
  const { f, d, leader, superRole, scope, elapse, state } = await v2Fixture(t, { ledgerTurns: 2 });
  if (source === 'compactions') for (let i = 0; i < 3; i++) f.sessions.get(leader.addr).compact();
  if (source === 'runtime') elapse(48 * 60 * 60_000 + 100);
  if (source === 'phase') { await scope('integration'); await scope('regression'); }
  const send = () => d.handle('send', { target: leader.addr, mode: 'queue', text: 'HOLD verify wake' }, superRole.addr);
  const wake = await send();
  await d.tick();
  const body = f.prompts.find(item => deliveryId(item.input) === wake.id).input;
  assert.match(body, /加严核对.*SHA.*路径.*数值.*命令/);
  assert.doesNotMatch(body, /换班提示/);
  assert.equal(/换班评估/.test(body), source === 'compactions');
  assert.ok(state().sessions[leader.addr].strict[source]);
  assert.deepEqual(state().sessions[leader.addr].reasons, {});
  f.sessions.get(leader.addr).finish('I checked the facts.');
  await d.tick();
  const second = await send();
  await d.tick();
  const next = f.prompts.find(item => deliveryId(item.input) === second.id).input;
  assert.match(next, /自查裁决账本是否出现漂移/);
  assert.doesNotMatch(next, /加严核对：报告/);
});

test('v2 treats major-goal resets and ruling churn as context changes, not ordinary sub-phases', async t => {
  const { f, d, leader, auditor, scope, state, command } = await v2Fixture(t);
  const ledger = join(f.project, '.project/rulings.md');
  writeFileSync(ledger, '## 1 · Initial rule\n> Use the fixture.\n');
  await d.tick();
  await command('scope', { goal: 'major-one' });
  await scope('integration');
  await scope('regression');
  assert.deepEqual(state().sessions[leader.addr].reasons, {});
  appendFileSync(ledger, '\n## 2 · New rule\n- 取代 1\n> A change.\n');
  await d.tick();
  assert.equal(state().sessions[leader.addr].reasons['ruling-churn'], undefined);
  assert.deepEqual(state().sessions[leader.addr].overturnedRulings, { '2': '1' });
  appendFileSync(ledger, '\n## R3 · Another rule\n- Supersedes: R2\n> Another change.\n');
  await d.tick();
  await d.tick();
  assert.equal(state().sessions[leader.addr].reasons['ruling-churn'], '3');
  assert.equal(state().sessions[auditor.addr].reasons['ruling-churn'], '3');
  await command('scope', { goal: 'major-two' });
  assert.equal(state().sessions[leader.addr].reasons['major-goal-change'], 'major-two');
});

test('v2 probes stale or missing Git facts, then waits for the counterpart to confirm', async t => {
  const { f, d, leader, auditor, command, evidence, state } = await v2Fixture(t);
  const stale = f.git('rev-parse', 'HEAD');
  writeFileSync(join(f.project, 'proof.txt'), 'New head\n');
  f.git('commit', '-qam', 'New head');
  const missing = 'a'.repeat(40);
  const { deliveryId } = await f.spawn(d, 'worker', 'PROBE', leader.addr, { prompt:
    `HOLD\nHEAD: ${stale}\nCommit: ${missing}\nRead \`missing.txt\`.\nCreate \`src/planned.mjs\`.` });
  const hits = (await d.handle('status', {})).rotationPolicy[0].probes.filter(item => item.subject === deliveryId);
  assert.deepEqual(hits.map(item => item.finding.kind).sort(), ['path', 'sha', 'stale-sha']);
  assert.ok(hits.every(item => item.status === 'candidate'));
  assert.equal(state().sessions[leader.addr].errors, undefined);
  const args = { target: leader.addr, id: hits[0].id, ...evidence };
  await assert.rejects(command('error', args, leader), { code: 'permission-denied' });
  await command('error', args, auditor);
  await command('error', args, auditor);
  assert.equal(state().events[hits[0].id].status, 'confirmed');
  assert.equal(state().sessions[leader.addr].errors, 1);
});

test('v2 observes repeated causes on a worker slot without converting probe hits into facts', async t => {
  const { f, d, leader, state } = await v2Fixture(t, { repeatedWorkerFailures: 2 });
  for (const cause of ['temporary-failure', 'missing-fixture', 'missing-fixture']) {
    const { session } = await f.spawn(d, 'worker', 'SAME-SLOT', leader.addr, { prompt: 'HOLD worker attempt' });
    await d.tick();
    f.sessions.get(session.addr).finish('FAILED SAME-SLOT', { kind: 'failed', failure: cause });
    await d.tick();
    await d.tick();
  }
  const probes = Object.values(state().events).filter(item => item.source === 'worker-slot');
  assert.equal(probes.length, 1, JSON.stringify({ failures: state().sessions[leader.addr].workerFailures,
    dispatches: state().sessions[leader.addr].dispatches, observed: f.read('inbox/state.json').messages
      .filter(item => item.waveParent === leader.addr).map(item => [item.phase, item.issue, item.completion?.outcome, item.completion?.body]) }));
  assert.deepEqual(probes[0].finding, { kind: 'repeated-worker-failure', value: 'SAME-SLOT', cause: 'missing-fixture', count: 2 });
  assert.equal(probes[0].status, 'candidate');
  assert.deepEqual(state().sessions[leader.addr].reasons, {});
});

test('v2 reviews the exact note before launch and invalidates approval when HEAD changes', async t => {
  const { f, d, leader, auditor, note, verifyNote, state } = await v2Fixture(t);
  const { notePath } = await note(leader);
  appendFileSync(notePath, '\nRead `absent-note-source.txt`.\n');
  const { rotation } = await d.handle('rotate', { self: true }, leader.addr);
  await d.tick();
  assert.equal((await d.handle('state', { target: leader.addr })).rotations.length, 0);
  await assert.rejects(note(auditor), { code: 'rotation-phase-locked' });
  const candidate = Object.values(state().events).find(item => item.source === 'handover-note');
  assert.equal(candidate.finding.value, 'absent-note-source.txt');
  await verifyNote(leader, rotation.requestId);
  f.git('commit', '--allow-empty', '-qm', 'HEAD moved after the review');
  await d.tick();
  assert.equal(state().noteReviews[rotation.requestId].closed, true);
  assert.equal((await d.handle('state', { target: leader.addr })).rotations.length, 0);
  assert.equal(f.read('loomd/self-rotation.json')[leader.addr].noteChanged.reason, 'rotation-note-stale');
});

test('v2 releases the predecessor when a handover note review times out', async t => {
  const { f, d, leader, note, elapse, state } = await v2Fixture(t);
  await note(leader);
  const { rotation } = await d.handle('rotate', { self: true }, leader.addr);
  await d.tick();
  assert.ok(state().noteReviews[rotation.requestId]);
  elapse(31 * 60_000);
  await d.tick();
  await d.tick();
  assert.equal(state().noteReviews[rotation.requestId].closed, true);
  assert.equal(f.read('loomd/self-rotation.json')[leader.addr].request, undefined);
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
  const history = (await d.handle('notifications', { history: true })).notifications;
  assert.equal(history.filter(item => item.reason === 'note-verification-timeout').length, 1);
});

test('T100 Auditor rotation resets wake budget without inheriting prior auditor turns', async t => {
  let time = Date.now();
  const f = fixture(t, { now: () => time });
  f.policy({ roles: { auditor: { maxWakesPerGate: 3, maxContextTokens: 150_000 } } });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: first } = await f.spawn(d, 'auditor', 'A1', undefined, {
    cli: 'codex', model: 'same-model', effort: 'low', prompt: 'HOLD startup',
  });
  await d.tick();
  time += 5_000;
  for (let i = 1; i <= 4; i++) await nativeCost(f, first, time + i * 100, 10);
  const { rotation: { notePath } } = await d.handle('rotate', { self: true, prepare: true }, first.addr);
  writeFileSync(notePath, 'Hand off active review without carrying over historical wakes.\n\n' + nextWork);
  await d.handle('rotate', { self: true, reason: 'shift handoff' }, first.addr);
  f.sessions.get(first.addr).finish('Ready to hand over.');
  await d.tick();
  await d.tick();
  const nextAddr = (await d.handle('state', { target: first.addr })).rotations[0].successor;
  const { ack } = handoverBrief(f, nextAddr);
  f.sessions.get(nextAddr).finish(await acceptedHandover(f, d, nextAddr));
  await d.tick();
  const history = (await d.handle('notifications', { history: true })).notifications;
  assert.ok(history.some(event => event.type === 'auditor-rotation-completed' && event.addr === nextAddr));
  assert.equal(history.filter(event => event.type === 'gate-completed').length, 0);

  const nextRow = f.read(`loomd/sessions/${nextAddr}.json`).row;
  time += 31_000;
  await nativeCost(f, nextRow, time - 1_000, 10);
  await d.tick();
  const budgets = (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'auditor-budget-exceeded');
  assert.equal(budgets.length, 0, 'successor Auditor with 1 wake must not inherit retired Auditor turns');
});

test('T100 project-completed with phase resets Auditor wake budget and excludes prior alerts from new gate packets', async t => {
  let time = Date.now();
  const f = fixture(t, { now: () => time });
  const commit = name => f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '-qm', name);
  f.git('init', '-q');
  writeFileSync(join(f.project, 'phase.mjs'), 'export const phase = 1;\n');
  f.git('add', 'phase.mjs');
  commit('phase-1-base');
  const base = f.git('rev-parse', 'HEAD');
  writeFileSync(join(f.project, 'phase.mjs'), 'export const phase = 2;\n');
  f.git('add', 'phase.mjs');
  commit('phase-2-candidate');
  const candidate = f.git('rev-parse', 'HEAD');

  f.policy({ roles: { auditor: { maxWakesPerGate: 3, maxContextTokens: 150_000 } } });
  const d = f.daemon();
  t.after(d.shutdown);
  await f.spawn(d, 'super', 'S');
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: auditor } = await f.spawn(d, 'auditor', 'A');
  await d.tick();
  const budgets = async () => (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'auditor-budget-exceeded');

  time += 31_000;
  for (let i = 3; i >= 1; i--) await nativeCost(f, auditor, time - i * 100, 10);
  await d.tick();
  const phase1Budgets = await budgets();
  assert.equal(phase1Budgets.length, 1);
  assert.equal(phase1Budgets[0].usage.wakes, 4);

  time += 1_000;
  const phaseCompleteAt = time;
  await d.handle('notifications', { complete: 'finished phase 1', phase: 'phase-1' }, auditor.addr);

  time += 31_000;
  await nativeCost(f, auditor, time - 1_000, 10);
  await d.tick();
  const phase2Budgets = await budgets();
  assert.equal(phase2Budgets.filter(event => (event.sampledAt ?? event.at) >= phaseCompleteAt).length, 0,
    'a single wake after project-completed(phase) must not trigger or refresh auditor-budget-exceeded');
  assert.equal(phase2Budgets[0].usage.wakes, 4, 'prior phase budget alert must not accumulate new phase wakes');

  const packet = await d.handle('gate-pack', { gate: 'PHASE-2', base, candidate, question: 'Verify phase 2.' }, leader.addr);
  const packetBody = readFileSync(packet.path, 'utf8');
  assert.doesNotMatch(packetBody, /Auditor 超出预算|auditor-budget-exceeded/,
    'prior phase budget alert must not pollute a new phase gate packet');
});

test('T103 Auditor wake budget re-alerts in a new cycle after rotation, phase completion, and explicit gate-complete using only new-cycle wakes', async t => {
  let time = Date.now();
  const f = fixture(t, { now: () => time });
  f.policy({ roles: { auditor: { maxWakesPerGate: 3, maxContextTokens: 150_000 } } });
  const d = f.daemon();
  t.after(d.shutdown);
  await f.spawn(d, 'super', 'S');
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  const { session: first } = await f.spawn(d, 'auditor', 'A1', undefined, {
    cli: 'codex', model: 'same-model', effort: 'low', prompt: 'HOLD startup',
  });
  await d.tick();
  const budgets = async () => (await d.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'auditor-budget-exceeded');

  // Predecessor exceeds wake budget, then rotates to successor.
  time += 5_000;
  for (let i = 1; i <= 4; i++) await nativeCost(f, first, time + i * 100, 10);
  const { rotation: { notePath } } = await d.handle('rotate', { self: true, prepare: true }, first.addr);
  writeFileSync(notePath, 'Hand off active review cleanly.\n\n' + nextWork);
  await d.handle('rotate', { self: true, reason: 'shift handoff' }, first.addr);
  f.sessions.get(first.addr).finish('Ready to hand over.');
  await d.tick();
  await d.tick();
  const nextAddr = (await d.handle('state', { target: first.addr })).rotations[0].successor;
  const { ack } = handoverBrief(f, nextAddr);
  f.sessions.get(nextAddr).finish(await acceptedHandover(f, d, nextAddr));
  await d.tick();

  // Cycle 1 (after auditor-rotation-completed): 1 wake stays silent; 4 wakes triggers alert counting only new cycle.
  const nextRow = f.read(`loomd/sessions/${nextAddr}.json`).row;
  time += 31_000;
  await nativeCost(f, nextRow, time - 1_000, 10);
  await d.tick();
  assert.equal((await budgets()).length, 0, '1 wake after rotation must not alert');

  time += 31_000;
  for (let i = 3; i >= 1; i--) await nativeCost(f, nextRow, time - i * 100, 10);
  await d.tick();
  const afterRotation = await budgets();
  assert.equal(afterRotation.length, 1, 'exceeding limit in new cycle after rotation must alert');
  assert.equal(afterRotation[0].usage.wakes, 4, 'usage.wakes must count only new-cycle wakes after rotation');

  // Cycle 2 (after project-completed with phase): 1 wake stays silent; 4 wakes triggers a fresh alert with wakes=4.
  time += 1_000;
  await d.handle('notifications', { complete: 'finished phase 1', phase: 'phase-c3' }, nextAddr);
  time += 31_000;
  await nativeCost(f, nextRow, time - 1_000, 10);
  await d.tick();
  assert.equal((await budgets()).length, 1, '1 wake after project-completed(phase) must not alert');

  time += 31_000;
  for (let i = 3; i >= 1; i--) await nativeCost(f, nextRow, time - i * 100, 10);
  await d.tick();
  const afterPhase = await budgets();
  assert.equal(afterPhase.length, 2, 'exceeding limit in new cycle after phase completion must alert');
  assert.equal(afterPhase[1].usage.wakes, 4, 'usage.wakes must count only new-cycle wakes after phase completion');

  // Cycle 3 (after explicit --gate-complete): 1 wake stays silent; 4 wakes triggers a fresh alert with wakes=4.
  time += 1_000;
  await d.handle('notifications', { gateComplete: 'G-C3-RESET' }, leader.addr);
  time += 31_000;
  await nativeCost(f, nextRow, time - 1_000, 10);
  await d.tick();
  assert.equal((await budgets()).length, 2, '1 wake after explicit --gate-complete must not alert');

  time += 31_000;
  for (let i = 3; i >= 1; i--) await nativeCost(f, nextRow, time - i * 100, 10);
  await d.tick();
  const afterGateComplete = await budgets();
  assert.equal(afterGateComplete.length, 3, 'exceeding limit in new cycle after --gate-complete must alert');
  assert.equal(afterGateComplete[2].usage.wakes, 4, 'usage.wakes must count only new-cycle wakes after --gate-complete');
});

test('loomd 定时通过账号模块刷新，并合并并发的手动刷新', async t => {
  let time = Date.now();
  const calls = [];
  let release;
  const f = fixture(t, {
    now: () => time,
    accountOptions: {
      autoRefresh: { providers: ['codex'] },
      async runner({ requests }) {
        calls.push(requests.map(request => request.method));
        if (release) await release;
        return {
          initialize: { result: { userAgent: 'codex-app-server/0.172.0' } },
          account: { result: { requiresOpenaiAuth: false, account: { type: 'chatgpt', planType: 'pro' } } },
          limits: { result: { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300 } } } },
        };
      },
    },
  });
  f.policy({ accounts: { autoRefresh: { intervalMs: 1000 } } });
  const d = f.daemon();
  await d.tick();
  assert.equal(calls.length, 0);
  let unblock;
  release = new Promise(resolve => { unblock = resolve; });
  const a = d.handle('accounts-refresh', {});
  const b = d.handle('accounts-refresh', {}, undefined, { external: true });
  unblock();
  assert.equal((await a).outcomes.codex.status, 'ok');
  assert.equal((await b).outcomes.codex.status, 'ok');
  assert.deepEqual(calls, [['initialize', 'initialized', 'account/read', 'account/rateLimits/read']]);
  release = undefined;
  time += 1000;
  await d.tick();
  assert.equal((await d.handle('accounts-refresh', {})).outcomes.codex.status, 'ok');
  assert.equal(calls.length, 2);
});

test('loomd 重启后默认 15 分钟刷新并更新项目账号快照', async t => {
  let time = Date.now();
  let calls = 0;
  const f = fixture(t, { now: () => time, accountOptions: {
    autoRefresh: { providers: ['agy'] },
    runner: async ({ args }) => args[0] === '--version'
      ? { code: 0, stdout: '1.5.18' }
      : { code: 0, stdout: JSON.stringify({ status: 'SUCCESS', num_turns: 0, usage: { total_tokens: 0 },
        command: { name: 'usage', data: { groups: [{ name: 'Gemini Models',
          buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: ++calls / 10 }] }] } } }) },
  } });
  const prior = f.daemon();
  await prior.handle('accounts-refresh', {});
  await prior.shutdown();
  const file = join(f.project, '.project/loomd/accounts.json');
  utimesSync(file, new Date(time - 60_000), new Date(time - 60_000));
  const before = statSync(file).mtimeMs;
  const restarted = f.daemon();
  await restarted.tick();
  time += 15 * 60_000 - 1;
  await restarted.tick();
  assert.equal(calls, 1);
  assert.equal(statSync(file).mtimeMs, before);
  time++;
  await restarted.tick();
  await t.waitFor(() => { assert.ok(statSync(file).mtimeMs > before); });
  assert.equal(calls, 2);
  assert.equal(f.read('loomd/accounts.json').snapshots[0].observed_at, new Date(time).toISOString());
});

test('逐 CLI 水位暂停派活并提醒高级角色和 Super，到账后恢复', async t => {
  let at = Date.now();
  const f = fixture(t, { now: () => at, deliveryOptions: { longQueueMs: 1 }, reminderOptions: { repeatMs: [50] } });
  f.policy({ accounts: { autoRefresh: { enabled: false }, lowWaterPercent: 0, lowWaterByCli: { agy: 3 } } });
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'QUOTA-LEADER', undefined, { cli: 'agy' });
  const { session: auditor } = await f.spawn(d, 'auditor', 'QUOTA-AUDITOR');
  const { session: superRole } = await f.spawn(d, 'super', 'QUOTA-SUPER');
  const { collect } = await import('../lib/agent-accounts/index.mjs');
  const reset = new Date(at + 500_000).toISOString();
  const inject = used => collect({ kind: 'observations', payload: [{
    cli: 'agy', source: 'agy-cli', account_ref: 'fixture-agy', limit_id: 'agy', bucket: 'primary',
    used_percent: used, observed_at: new Date(++at).toISOString(), resets_at: reset,
  }] }, { storageDir: join(f.project, '.project/loomd'), now: () => at });
  await d.tick();
  await d.handle('send', { target: leader.addr, mode: 'queue', text: '额度暂停前排入工作' }, auditor.addr);
  await inject(97);
  for (let i = 0; i < 5; i++) { await d.tick(); await nextTurn(); }
  await assert.rejects(d.handle('send', { target: leader.addr, mode: 'queue', text: '新增工作' }), { code: 'account-low-water' });
  await assert.rejects(f.spawn(d, 'worker', 'QUOTA-WORKER', leader.addr, { cli: 'agy' }), { code: 'account-low-water' });
  const todos = (await d.handle('todo', { action: 'list' })).todos;
  const notices = todos.filter(row => row.kind === 'account-low-water');
  assert.deepEqual(notices.map(row => row.owner).sort(), ['auditor', 'super']);
  const queue = todos.find(row => row.kind === 'long-queue');
  assert.equal(queue.resetsAt, Date.parse(reset));
  assert.ok(f.prompts.some(({ addr, input }) => addr !== leader.addr &&
    input.includes('目标账号额度耗尽') && input.includes(reset)));
  for (const row of [auditor, superRole]) {
    assert.ok(f.prompts.some(({ addr, input }) => addr === row.addr && input.includes('已暂停派活') && input.includes(reset)));
  }
  for (const [used, remaining] of [[99, '1.00%'], [100, '0.00%']]) {
    await inject(used);
    await d.tick();
    await nextTurn();
    const updated = (await d.handle('todo', { action: 'list' })).todos.filter(row => row.kind === 'account-low-water');
    assert.deepEqual(updated.map(row => row.id), notices.map(row => row.id));
    assert.ok(updated.every(row => row.subject.includes(remaining) && row.reminders === 1 &&
      row.nextReminderAt === Date.parse(reset)));
  }
  assert.equal(f.prompts.filter(({ input }) => input.includes('账号剩余额度')).length, 2);
  const stillLive = (await d.handle('state', { target: leader.addr })).state;
  assert.notEqual(stillLive, 'exited');
  await collect({ kind: 'incident', payload: [{ cli: 'agy', account_ref: 'fixture-agy',
    session_id: leader.addr, status: 'quota-wait', observed_at: new Date(++at).toISOString(),
  }] }, { storageDir: join(f.project, '.project/loomd'), now: () => at });
  await d.tick();
  await inject(20);
  await d.tick();
  assert.equal((await d.handle('todo', { action: 'list' })).todos.some(row => row.kind === 'account-low-water'), false);
  assert.ok((await d.handle('todo', { action: 'show', subject: queue.id })).todo.resolvedAt != null);
  const completed = (await d.handle('todo', { action: 'list', all: true })).todos.filter(row => notices.some(notice => notice.id === row.id));
  assert.equal(completed.length, 2);
  assert.ok(completed.every(todo => todo.resolvedAt != null && todo.resolution === '额度已恢复'));
  assert.ok((await d.handle('send', { target: leader.addr, mode: 'queue', text: '恢复派活' })).id);
});

test('agy 手动切换等 Worker 空闲，保留模型并通过交接单新开会话', async t => {
  const f = fixture(t);
  const dirs = ['agy', 'agy-other'].map(dir => join(f.project, '.project', dir));
  mkdirSync(dirs[1]);
  const sentinels = dirs.map(dir => join(dir, 'antigravity-oauth-token'));
  for (const path of sentinels) writeFileSync(path, 'synthetic', { mode: 0o400 });
  const metadata = () => sentinels.map(path => {
    const { mtimeNs, size } = statSync(path, { bigint: true });
    return [mtimeNs, size];
  });
  const original = metadata();
  const refs = ['fixture-agy', 'agy-other'];
  f.policy({ accounts: { autoRefresh: { enabled: false }, activeProfiles: { agy: refs[0] },
    profiles: dirs.map((configDir, index) => ({ cli: 'agy', accountRef: refs[index], configDir, models: ['model'],
      authAccount: `${refs[index]}@example.test` })) } });
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'AGY-SWITCH');
  const { session: worker } = await f.spawn(d, 'worker', 'AGY-HANDOVER', leader.addr, { cli: 'agy', prompt: 'HOLD' });
  for (let i = 0; i < 3; i++) await d.tick();
  const switchTo = accountRef => d.handle('accounts-switch-agy', { accountRef });
  await assert.rejects(d.handle('accounts-switch-agy', { accountRef: refs[1] }, leader.addr), { code: 'forbidden' });
  assert.deepEqual((await switchTo(refs[1])).pending, [worker.addr]);
  f.sessions.get(worker.addr).finish('DONE AGY-HANDOVER');
  let previous = worker;
  const switched = async index => {
    for (let i = 0; i < 5; i++) await d.tick();
    const rows = projectIndex(f.project).query();
    assert.equal(f.read('policy.json').accounts.activeProfiles.agy, refs[index]);
    const active = rows.find(row => row.role === 'worker' && row.endedAt === null);
    assert.ok(active);
    assert.equal(active.model, previous.model);
    assert.notEqual(active.sessionId, previous.sessionId);
    assert.notEqual(rows.find(row => row.addr === previous.addr).endedAt, null);
    const job = f.read('loomd/sessions/' + active.addr + '.json');
    assert.equal(job.accountDir, dirs[index]);
    const handover = /先读交接单 (.+?)[。\n]/.exec(job.prompt)?.[1];
    assert.ok(handover && statSync(handover).isFile());
    assert.equal(job.agySwitchFrom, previous.addr);
    assert.equal(f.read('loomd/agy-account-switch.json').pending.length, 0);
    previous = active;
  };
  await switched(1);
  await switchTo(refs[0]);
  await switched(0);
  assert.deepEqual(metadata(), original);
  assert.deepEqual(f.resumes, []);
});

// The query and live board expose the same todo rows, including the escalation ledger.
const todoMinute = 60_000;
const todoRows = async daemon => (await daemon.handle('board', {})).todos ?? [];
const cliResult = promise => promise.then(result => ({ ...result, code: 0 }), error => ({
  code: error.code, stdout: error.stdout, stderr: error.stderr,
}));

async function todoCommand(promise) {
  const result = await cliResult(promise);
  assert.equal(result.code, 0, result.stderr || result.stdout);
  return result.stdout;
}

test('invariant [persistence] todo add, filtered todo, todo show and todo done use the live board rows across restart', async t => {
  const start = Date.now();
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready');
  await d.tick();
  const cli = await cliFor(t, f, () => d, leader.addr);
  const add = (subject, owner, due) => todoCommand(cli('todo', 'add', subject, '--owner', owner, '--due', due));
  const query = async (...filters) => JSON.parse(await todoCommand(cli('todo', '--project', f.project, '--json', ...filters))).todos;
  await add('Approve candidate', 'super', '2h');
  await add('Inspect fixture', 'auditor', '1h');
  await d.tick();
  const rows = await query();
  assert.deepEqual(rows.map(({ subject, owner }) => [subject, owner]).sort(),
    [['Approve candidate', 'super'], ['Inspect fixture', 'auditor']]);
  const [audit] = await query('--owner', 'auditor');
  assert.equal(audit.subject, 'Inspect fixture');
  assert.deepEqual(await query('--owner', 'super', '--overdue'), []);
  assert.deepEqual((await todoRows(d)).filter(row => rows.some(item => item.id === row.id)).map(row => row.id), rows.map(row => row.id));
  const show = async () => JSON.parse(await todoCommand(cli('todo', 'show', audit.id, '--json'))).todo;
  assert.equal((await show()).dueAt, audit.dueAt);
  const done = await todoCommand(cli('todo', 'done', audit.id, '--reason', 'Evidence reviewed'));
  assert.equal(done.trim().split('\n').length, 1);
  assert.deepEqual((await query('--owner', 'auditor')).map(row => row.id), []);
  await d.shutdown();
  d = f.daemon();
  const resolved = (await query('--all')).find(row => row.id === audit.id);
  assert.equal(resolved?.resolution, 'Evidence reviewed');
  assert.ok(resolved?.resolvedAt >= start);
  assert.equal(resolved?.createdAt, audit.createdAt);
});

test('invariant [idempotency] a canary has one Super todo across diagnostics, closure and restart', async t => {
  const f = fixture(t);
  let daemon = f.daemon();
  t.after(() => daemon.shutdown());
  const add = async (id, diagnostic) => (await daemon.handle('todo', {
    action: 'add', owner: 'super', kind: 'release-canary', due: '1s',
    subject: `Release canary ${id} failed for /candidate. ${diagnostic}`,
  }, undefined, { external: true })).todo;
  const id = randomUUID();
  const [first, repeated] = await Promise.all([add(id, 'probe failed'), add(id, 'recovered diagnosis')]);
  assert.equal(repeated.id, first.id);
  await daemon.handle('todo', { action: 'done', subject: first.id, reason: 'Investigated' }, undefined, { external: true });
  await daemon.shutdown();
  daemon = f.daemon();
  assert.equal((await add(id, 'post-restart diagnosis')).id, first.id);
  const other = await add(randomUUID(), 'another canary');
  const { todos } = await daemon.handle('todo', { action: 'list', owner: 'super', all: true });
  assert.notEqual(other.id, first.id);
  assert.deepEqual(todos.filter(todo => todo.kind === 'release-canary').map(todo => todo.id).sort(), [first.id, other.id].sort());
});

test('invariant [persistence] resolved pilot decisions stay closed through restart and upgrade queue handoff', async t => {
  const pilots = JSON.parse(readFileSync(new URL('./fixtures/migrated-pilot-decisions.json', import.meta.url)));
  for (const [pilot, { todos, obligations, notifications, reminders }] of Object.entries(pilots)) await t.test(pilot, async t => {
    const f = fixture(t, { deferActivation: true });
    const dir = join(f.project, '.project/loomd');
    const write = (name, rows) => writeFileSync(join(dir, name + '.json'),
      JSON.stringify(rows.map(row => ({ ...row, project: f.project }))));
    mkdirSync(dir);
    write('todos', todos);
    write('obligations', obligations);
    write('notifications-active', notifications);
    const store = openReminderStore(join(dir, 'agent-reminders'));
    try { for (const row of reminders) store.save(row); }
    finally { store.close(); }

    let d = f.daemon();
    d.activateDelivery();
    const cli = await cliFor(t, f, () => d, undefined, { external: true });
    const open = async () => JSON.parse(await todoCommand(cli('todo', '--owner', 'super', '--json'))).todos;
    const ids = new Set(todos.map(row => row.subject));
    for (const row of todos) {
      await todoCommand(cli('todo', 'done', row.subject, '--reason', '现场已完成'));
    }
    assert.deepEqual((await open()).filter(row => ids.has(row.id)), []);
    for (const mode of ['restart', 'handoff']) {
      await d.shutdown();
      d = f.daemon();
      await d.reattach([]);
      d.activateDelivery();
      if (mode === 'handoff') d.prepareUpgradeQueue({ id: 'pilot-upgrade', startedAt: Date.now(), finishedAt: Date.now() });
      assert.deepEqual((await open()).filter(row => ids.has(row.id)), []);
    }
    const history = JSON.parse(await todoCommand(cli('todo', '--all', '--json'))).todos.filter(row => ids.has(row.id));
    assert.equal(history.length, ids.size);
    for (const row of history) {
      const again = JSON.parse(await todoCommand(cli('todo', 'done', row.id, '--reason', '重复结案', '--json'))).todo;
      assert.deepEqual([again.id, again.resolvedAt, again.resolution], [row.id, row.resolvedAt, row.resolution]);
      assert.equal(row.resolvedAt, notifications.find(event => event.id === row.id).resolvedAt);
    }
    await d.shutdown();
    const reopened = openReminderStore(join(dir, 'agent-reminders'));
    try {
      assert.equal(reopened.todos('open').some(row => ids.has(row.stage.slice('历史待办 decision:'.length))), false);
      assert.deepEqual(reopened.todos('done').map(({ id, count, reminders }) => [id, count, reminders]),
        reminders.map(({ id, count, reminders }) => [id, count, reminders]));
    } finally { reopened.close(); }
  });
});

test('todo add requires --due and limits an authenticated Worker to their own reminders', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  const { session: worker } = await f.spawn(d, 'worker', 'TODO-W', leader.addr);
  const cli = await cliFor(t, f, () => d, leader.addr);
  const missing = await cliResult(cli('todo', 'add', 'Missing deadline', '--owner', 'super'));
  const denied = await cliResult(cli.as(worker.addr, 'todo', 'add', 'Worker entry', '--owner', 'super', '--due', '2h'));
  assert.equal(missing.code, 2);
  assert.match(missing.stdout + missing.stderr, /--due/);
  assert.equal(denied.code, 3, denied.stdout || denied.stderr);
  assert.ok(!(await todoRows(d)).some(row => ['Missing deadline', 'Worker entry'].includes(row.subject)));
});

test('R70 status summary requires explicit all to view a closed Worker', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'SUMMARY');
  const { session: worker } = await f.spawn(d, 'worker', 'SUMMARY-W', leader.addr);
  await d.handle('stop', { target: worker.addr }, leader.addr);
  for (const options of [{}, { all: false }, { all: 'true' }]) {
    const snapshot = await d.handle('status', { summary: true, ...options });
    assert.deepEqual(snapshot.sessions.map(row => row.addr), [leader.addr]);
  }
  const expanded = await d.handle('status', { all: true });
  assert.equal(expanded.sessions.find(row => row.addr === worker.addr)?.state, 'closed');
  assert.ok(expanded.workerMetrics.some(row => row.closed === 1));
});

test('status --live --once renders manual todos by deadline', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const cli = await cliFor(t, f, () => d);
  const subject = 'TODO fixture rollout';
  const other = 'TODO fixture follow-up';
  await d.handle('todo', { action: 'add', subject, owner: 'super', due: '1h' });
  await d.handle('todo', { action: 'add', subject: other, owner: 'super', due: '2h' });
  await d.tick();
  const snapshot = await todoCommand(cli('status', '--live', '--once'));
  assert.ok(snapshot.includes(subject) && snapshot.includes(other), snapshot);
  assert.ok(snapshot.indexOf(subject) < snapshot.indexOf(other), 'earliest deadline renders first');
});

test('the live Status dashboard refresh removes only the resolved todo from the shared board', async t => {
  let now = Date.now();
  const f = fixture(t, { now: () => now });
  const d = f.daemon();
  t.after(d.shutdown);
  const subject = 'TODO fixture rollout';
  const other = 'TODO fixture follow-up';
  const created = await d.handle('notifications', { decision: subject, kind: 'decision' });
  const id = created.notifications.find(item => item.text === subject).id;
  await d.handle('notifications', { decision: other, kind: 'decision' });
  now += 120 * todoMinute;
  await d.tick();
  const input = new PassThrough();
  const output = new PassThrough();
  Object.assign(input, { isTTY: true, isRaw: false, setRawMode(mode) { this.isRaw = mode; } });
  Object.assign(output, { isTTY: true, columns: 160, rows: 35 });
  const screen = [];
  output.on('data', chunk => {
    for (const [, line, text] of String(chunk).matchAll(/\x1b\[(\d+);1H\x1b\[2K(.*?)(?=\x1b\[\d+;1H|$)/g)) {
      screen[Number(line)] = stripVTControlCharacters(text);
    }
  });
  const reads = [];
  const stopped = statusTui({ project: f.project }, { input, output, now: () => now, env: { NO_COLOR: '' },
    async rpc(project, command, args) {
      assert.equal(project, f.project);
      const board = await d.handle(command, args);
      reads.push(board);
      return board;
    } });
  t.after(() => input.end());
  await nextTurn();
  const initial = screen.join('\n');
  await d.handle('notifications', { resolveDecision: id, reason: 'Approved' });
  await d.tick();
  input.write('r');
  await nextTurn();
  assert.equal(reads.length, 2);
  assert.ok(reads[0].todos?.some(row => row.subject === subject || row.subject === id), 'the live board initially shows the tracked todo');
  assert.match(initial, /TODO fixture rollout/);
  assert.match(initial, /TODO fixture follow-up/);
  assert.ok(!reads[1].todos.some(row => row.subject === subject && row.resolvedAt == null));
  assert.match(screen.join('\n'), /TODO fixture follow-up/);
  assert.doesNotMatch(screen.join('\n'), /TODO fixture rollout/);
  input.write('q');
  await stopped;
});

test('invariant [idempotency] delivery closes on receipt and expect-reply closes on the corresponding answer', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  const { session: auditor } = await f.spawn(d, 'auditor', 'TODO-AUDIT');
  await d.tick();
  f.sessions.get(leader.addr).finish('Startup complete');
  await d.tick();
  const { id } = await d.handle('send', { target: leader.addr, mode: 'queue', expectReply: true, text: 'HOLD todo answer' }, auditor.addr);
  await d.tick();
  await d.tick();
  const afterReceipt = await todoRows(d);
  f.sessions.get(leader.addr).finish('DONE\nCandidate confirmed.');
  await d.tick();
  await d.tick();
  const afterReply = await todoRows(d);
  const related = (rows, kind) => rows.filter(row => row.kind === kind && row.subject === id);
  const [delivery] = related(afterReceipt, 'delivery');
  const [reply] = related(afterReceipt, 'expect-reply');
  assert.ok(delivery?.resolvedAt, 'the receipt closes the delivery row');
  assert.equal(reply?.owner, 'leader');
  assert.equal(reply.resolvedAt ?? null, null, 'a receipt does not satisfy expect-reply');
  assert.equal(related(afterReply, 'expect-reply').length, 1);
  assert.equal(related(afterReply, 'expect-reply')[0].id, reply.id);
  assert.ok(related(afterReply, 'expect-reply')[0].resolvedAt, 'the answer closes the same row');
});

test('invariant [persistence] a Leader handover preserves the pending reply stage clock', async t => {
  let now = Date.now();
  const f = fixture(t, { now: () => now });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: old } = await f.spawn(d, 'leader', 'OLD');
  const { session: auditor } = await f.spawn(d, 'auditor', 'TODO-AUDIT');
  await d.tick();
  f.sessions.get(old.addr).finish('Ready');
  const { id } = await d.handle('send', { target: 'leader', mode: 'queue', expectReply: true, text: 'HOLD answer' }, auditor.addr);
  const before = (await todoRows(d)).find(row => row.kind === 'expect-reply' && row.subject === id);
  now += 5 * todoMinute;
  const { session: next } = await f.spawn(d, 'leader', 'NEW', undefined, { 'handover-from': old.addr, prompt: nextWork });
  await d.tick();
  const verifying = (await todoRows(d)).filter(row => row.kind === 'handover-verify' && row.resolvedAt == null);
  f.sessions.get(next.addr).finish(await acceptedHandover(f, d, next.addr));
  await d.tick();
  const after = await todoRows(d);
  assert.ok(before, 'expect-reply is tracked before the role changes hands');
  assert.equal(verifying.length, 1);
  assert.ok(after.find(row => row.id === verifying[0].id)?.resolvedAt, 'valid first report closes verification');
  const pending = after.filter(row => row.kind === 'expect-reply' && row.subject === id);
  assert.equal(pending.length, 1);
  assert.deepEqual([pending[0].id, pending[0].owner, pending[0].createdAt, pending[0].stageEnteredAt],
    [before.id, 'leader', before.createdAt, before.stageEnteredAt]);
  assert.equal(f.prompts.find(row => deliveryId(row.input) === id)?.addr, next.addr);
});

test('invariant [idempotency] gate pack opens one Auditor todo and gate completion closes it', async t => {
  const f = fixture(t, { auditVerdict: auditReceipt });
  f.git('init', '-q');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '--allow-empty', '-qm', 'baseline');
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  await f.spawn(d, 'auditor', 'TODO-AUDIT');
  await d.tick();
  const gate = 'TODO-REVIEW';
  const packed = await d.handle('gate-pack', { gate }, leader.addr);
  const retry = await d.handle('gate-pack', { gate, reuse: true }, leader.addr);
  assert.equal(retry.deliveryId, packed.deliveryId);
  const gateRows = async () => (await todoRows(d)).filter(row => row.kind === 'gate' && row.subject === gate);
  const open = await gateRows();
  await d.tick();
  await d.tick();
  await d.handle('notifications', { gateComplete: gate }, leader.addr);
  await d.tick();
  const closed = await gateRows();
  assert.equal(open.length, 1);
  assert.deepEqual([open[0].owner, open[0].resolvedAt ?? null], ['auditor', null]);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].id, open[0].id);
  assert.ok(closed[0].resolvedAt);
});

test('invariant [persistence] a BLOCKED card keeps an open todo until a replacement supersedes it', async t => {
  let now = Date.now();
  const f = fixture(t, { now: () => now });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  await d.tick();
  const task = 'TODO-BLOCK';
  await f.barrier(d, task, leader.addr, { prompt: `RETURN BLOCKED ${task}\nWaiting for approval.` });
  await f.barrier(d, 'TODO-NEXT', leader.addr, { prompt: 'HOLD other work' });
  await d.tick();
  f.sessions.get(leader.addr).finish('Dispatch complete');
  now += 61_000;
  await d.tick();
  await d.tick();
  const blocked = async () => (await todoRows(d)).find(row => row.kind === 'card-step' && row.subject === task);
  const waiting = await blocked();
  await f.barrier(d, task, leader.addr, { wave: 'W2', prompt: `RETURN DONE ${task}` });
  await d.tick();
  await d.tick();
  assert.equal(waiting?.stage, 'blocked');
  assert.equal(waiting.resolvedAt ?? null, null);
  const resolved = await blocked();
  assert.equal(resolved?.id, waiting.id);
  assert.equal(resolved.resolution, 'superseded');
  assert.ok(resolved.resolvedAt);
});

test('a host-run todo tracks an issued grant until the host Worker concludes', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const task = 'TODO-HOST';
  const { grant } = await d.handle('grant', { target: task, tier: 'host', reason: 'Fixture host run' });
  const hostRun = async () => (await todoRows(d)).find(row => row.kind === 'host-run' && [task, grant.id].includes(row.subject));
  const pending = await hostRun();
  const { session } = await f.spawn(d, 'worker', task, undefined, { tier: 'host', prompt: 'HOLD' });
  await d.tick();
  f.sessions.get(session.addr).finish(`DONE ${task}`);
  await d.tick();
  assert.equal(pending?.owner, 'super');
  assert.equal(pending.resolvedAt ?? null, null);
  const complete = await hostRun();
  assert.equal(complete?.id, pending.id);
  assert.ok(complete.resolvedAt);
});

test('invariant [egress] overdue decisions stay in the TUI by default with no Alma or desktop push', async t => {
  let now = Date.now();
  const external = [];
  const f = fixture(t, { now: () => now, externalNotification: async (_, batch) => external.push(...batch) });
  const d = f.daemon();
  t.after(d.shutdown);
  for (const text of ['User review A', 'User review B']) {
    await d.handle('notifications', { decision: text, kind: 'decision' });
  }
  now += 120 * todoMinute;
  await d.tick();
  await d.tick();
  assert.deepEqual(external.map(event => event.type), [], 'default configuration makes zero external notification calls');
  const { notifications } = await d.handle('notifications', { history: true });
  assert.ok(!notifications.some(event => ['alma', 'external'].includes(event.pushRoute)));
  assert.equal((await todoRows(d)).filter(row => row.kind === 'decision' && row.resolvedAt == null).length, 2);
});

const todoTarget = row => ({ addr: row.addr, backend: row.backend, provider: row.cli,
  createdAt: row.startedAt, cwd: row.cwd, sessionId: row.sessionId });
const receivedTodoMessage = (target, createdAt, fields) => ({
  id: randomUUID(), target, createdAt, text: 'Fixture delivery', requestedMode: 'queue', mode: 'queue',
  phase: 'received', received: { at: createdAt }, ...fields,
});
const todoReply = (request, at) => receivedTodoMessage(request.from, at, {
  from: request.target, replyTo: request.id,
  replyKey: JSON.stringify([request.target.addr, request.target.createdAt, request.target.sessionId,
    at, request.from.addr, request.from.createdAt]),
  completion: { at: at + 1, noReply: true },
  text: `Loom reply from ${request.target.addr} (${request.id})\n\nDONE\nCandidate confirmed.`,
});
const todoById = async daemon => new Map((await todoRows(daemon)).map(row => [row.id, row]));
const isClosedTodo = row => row?.resolvedAt != null && row.overdue === false && typeof row.resolution === 'string';

test('a new gate round supersedes the previous round and survives another gate completion', async t => {
  let now = Date.now();
  const f = fixture(t, { now: () => now, auditVerdict: auditReceipt });
  f.git('init', '-q');
  f.git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '--allow-empty', '-qm', 'baseline');
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  await f.spawn(d, 'auditor', 'TODO-AUDIT');
  await d.tick();
  const pack = async gate => 'gate:' + (await d.handle('gate-pack', { gate }, leader.addr)).deliveryId;
  const previous = await pack('G5-TESTS');
  const completed = await pack('G5-MERGE');
  const before = await todoById(d);
  assert.deepEqual([previous, completed].map(id => before.get(id)?.resolvedAt ?? null), [null, null]);
  now += todoMinute;
  const latest = await pack('G5-TESTS');
  for (let i = 0; i < 3; i++) await d.tick();
  await d.handle('notifications', { gateComplete: 'G5-MERGE' }, leader.addr);
  const since = now;
  await d.tick();
  const after = await todoById(d);
  assert.deepEqual({ previous: [isClosedTodo(after.get(previous)), after.get(previous)?.resolution],
    completed: isClosedTodo(after.get(completed)), latest: [after.get(latest)?.owner,
      after.get(latest)?.resolvedAt ?? null, after.get(latest)?.stageEnteredAt] },
  { previous: [true, 'superseded'], completed: true, latest: ['auditor', null, since] });
});

for (const path of ['runtime', 'first migration', 'existing ledger']) {
  test(`invariant [persistence] gate verdict receipts settle review todos during ${path}`, async t => {
    const now = Date.now();
    const f = fixture(t, { now: () => now });
    const ledger = join(f.project, '.project/loomd/todos.json');
    let d = f.daemon();
    t.after(() => d.shutdown());
    const { session: auditor } = await f.spawn(d, 'auditor', 'TODO-AUDIT');
    await d.tick();
    const cases = [
      ['PASS', { body: 'PASS\nCandidate verified.' }, true],
      ['APPROVE', { body: 'APPROVE' }, true],
      ['REJECT', { body: 'Gate review finished.\n\nREJECT' }, true],
      ['BLOCKED', { body: 'BLOCKED' }, true],
      ['unconfirmed', { body: 'PASS', unconfirmed: true }, false],
      ['NOREPLY', { body: 'NOREPLY' }, false],
      ['ack', { body: 'Received the gate packet.' }, false],
      ['suppressed', { body: 'PASS', relay: { status: 'suppressed', reason: 'duplicate-turn' } }, false],
      ['empty-stop', { noReply: true, relay: { status: 'suppressed', reason: 'no-final-reply' } }, false],
      ['non-verdict', { body: 'DONE' }, false],
    ];
    const { session: leader } = await f.spawn(d, 'leader', 'TODO-LEAD');
    const messages = cases.map(([gateId]) => receivedTodoMessage(todoTarget(auditor), now, {
      from: todoTarget(leader), gateId, gateProject: f.project, gateRound: 1, gatePacket: `.project/gates/${gateId}.md`,
    }));
    if (path === 'existing ledger') {
      for (const message of messages) publish(f.project, message);
      await d.tick();
      assert.ok(messages.every(({ id }) => f.read('loomd/obligations.json').some(row => row.id === 'gate:' + id)));
    }
    if (path !== 'runtime') await d.shutdown();
    for (const [index, message] of messages.entries()) {
      message.completion = { at: now + 1, relay: { status: 'queued' }, ...cases[index][1] };
      if (path === 'runtime') publish(f.project, message);
    }
    if (path !== 'runtime') {
      const state = f.read('inbox/state.json');
      const ids = new Set(messages.map(message => message.id));
      writeFileSync(join(f.project, '.project/inbox/state.json'), JSON.stringify({
        ...state, messages: [...state.messages.filter(message => !ids.has(message.id)), ...messages],
      }));
      if (path === 'first migration') rmSync(ledger, { force: true });
      d = f.daemon();
    } else await d.tick();
    const rows = await todoById(d);
    const missing = rows.get('gate:' + messages.find(message => message.gateId === 'empty-stop').id);
    assert.deepEqual([missing.owner, missing.stage], ['leader', 'verify-reply']);
    assert.match(missing.text, /no-final-reply/);
    for (const closed of [false, true]) {
      await t.test(closed ? 'confirmed verdicts close' : 'non-verdicts stay open', () => {
        assert.deepEqual(messages.flatMap(({ id, gateId }, index) => cases[index][2] === closed ?
          [[gateId, rows.get('gate:' + id)?.resolvedAt ?? null, rows.has('gate:' + id)]] : []),
        cases.filter(item => item[2] === closed).map(([gateId]) => [gateId, closed ? now + 1 : null, true]));
      });
    }
  });
}

test('only Super can close an orphaned migrated state gate and the closure survives restart', async t => {
  const f = fixture(t);
  const id = 'gate:' + randomUUID();
  const activeId = 'gate:' + randomUUID();
  const ledger = join(f.project, '.project/loomd/todos.json');
  const reason = 'Archived gate has no surviving transition record';
  const archived = { id, project: f.project, subject: 'GATE-ARCHIVE', owner: 'super',
    kind: 'gate', stage: 'state-gate', stageEnteredAt: Date.now() - 60 * todoMinute };
  mkdirSync(join(f.project, '.project/loomd'));
  writeFileSync(ledger, JSON.stringify([archived, { ...archived, id: activeId, subject: 'GATE-ACTIVE' }]));
  let d = f.daemon();
  const { session: superRole } = await f.spawn(d, 'super', 'TODO-SUPER');
  const { session: leader } = await f.spawn(d, 'leader', 'TODO-LEAD');
  publish(f.project, receivedTodoMessage(todoTarget(superRole), Date.now(), {
    id: id.slice(5), gateId: archived.subject, gateProject: f.project, gateRound: 1,
    gatePacket: '.project/gates/archived.md', completion: { noReply: true },
  }));
  publish(f.project, receivedTodoMessage(todoTarget(superRole), Date.now(), {
    id: activeId.slice(5), gateId: 'GATE-ACTIVE', gateProject: f.project, gateRound: 1,
    phase: 'upgrade-held', received: undefined,
  }));
  await d.tick();
  const close = (subject, caller) => d.handle('todo', { action: 'done', subject, reason }, caller);
  await assert.rejects(d.handle('gate-show', { gate: archived.subject }), { code: 'not-found' });
  await assert.rejects(close(id, leader.addr), { code: 'forbidden' });
  await assert.rejects(close(activeId, superRole.addr), { code: 'not-ready' });
  assert.equal((await todoById(d)).get(id).overdue, true);
  const { todo } = await close(id, superRole.addr);
  assert.deepEqual([isClosedTodo(todo), todo.resolvedBy, todo.resolution], [true, superRole.addr, reason]);
  const stored = f.read('loomd/todos.json').find(row => row.id === id);
  assert.deepEqual([stored.resolvedAt, stored.resolvedBy, stored.resolution], [todo.resolvedAt, superRole.addr, reason]);
  await d.shutdown();
  d = f.daemon();
  await d.tick();
  const restarted = await todoById(d);
  assert.equal(isClosedTodo(restarted.get(id)), true);
  assert.equal(restarted.get(activeId).resolvedAt ?? null, null);
  assert.ok(!(await d.handle('todo', { action: 'list' })).todos.some(row => row.id === id));
  assert.ok(!(await d.handle('todo', { action: 'list', overdue: true })).todos.some(row => row.id === id));
});

test('外部 Super 能结案两个 pilot 中已迁移且裁决已过时的门禁待办', async t => {
  const fixtures = new URL('./fixtures/migrated-pilot-gates/', import.meta.url);
  for (const pilot of ['loom-pilot2', 'loom-pilot-cell']) await t.test(pilot, async t => {
    const f = fixture(t);
    const { todos, reminders, inbox, packets } = JSON.parse(readFileSync(new URL(pilot + '.json', fixtures)));
    const original = todos[0].project;
    const root = join(f.project, '.project');
    const store = openReminderStore(join(root, 'loomd', 'agent-reminders'));
    try { for (const item of reminders) store.save(item); }
    finally { store.close(); }
    writeFileSync(join(root, 'loomd', 'todos.json'), JSON.stringify(todos.map(row => ({ ...row, project: f.project }))));
    mkdirSync(join(root, 'inbox'));
    mkdirSync(join(root, 'gates'));
    for (const packet of packets) writeFileSync(join(root, 'gates', packet), readFileSync(new URL(packet, fixtures)));
    for (const message of inbox.messages) if (message.gateProject === original) {
      message.gateProject = f.project;
      message.gatePacket = f.project + message.gatePacket.slice(original.length);
    }
    writeFileSync(join(root, 'inbox', 'state.json'), JSON.stringify(inbox));

    const d = f.daemon();
    const reason = '结案已失效的历史门禁';
    for (const { id, subject } of todos) {
      const { todo: before } = await d.handle('todo', { action: 'show', subject: id });
      assert.deepEqual([before.subject, before.stage, before.resolvedAt ?? null], [subject, 'state-gate', null]);
      const { todo } = await d.handle('todo', { action: 'done', subject: id, reason });
      assert.deepEqual([todo.resolvedBy, todo.resolution], ['external-super', reason]);
    }
    await d.shutdown();
    const restarted = f.daemon();
    const open = (await restarted.handle('todo', { action: 'list' })).todos;
    assert.ok(todos.every(({ id }) => !open.some(row => row.id === id)));
  });
});

test('a delivered reply settles only the matching expect-reply during runtime', async t => {
  let now = Date.now();
  const f = fixture(t, { now: () => now });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  const { session: auditor } = await f.spawn(d, 'auditor', 'TODO-AUDIT');
  await d.tick();
  const request = () => receivedTodoMessage(todoTarget(auditor), now, { from: todoTarget(leader), expectReply: true });
  const answered = request();
  const pending = request();
  for (const item of [answered, pending]) publish(f.project, item);
  await d.tick();
  const ids = [answered, pending].map(item => 'expect-reply:' + item.id);
  const before = await todoById(d);
  assert.ok(ids.every(id => before.has(id)), 'request receipts leave both reply rows open');
  assert.deepEqual(ids.map(id => before.get(id).resolvedAt ?? null), [null, null]);
  publish(f.project, todoReply(answered, now + 1));
  now += 31 * todoMinute;
  await d.tick();
  const after = await todoById(d);
  assert.deepEqual({ answered: isClosedTodo(after.get(ids[0])), pending: after.get(ids[1])?.resolvedAt ?? null },
    { answered: true, pending: null });
});

test('TODO-SLA-2 blocked card-steps belong to their Leader and close after stop or session exit', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader } = await f.spawn(d, 'leader', 'TODO');
  const workers = [];
  for (const task of ['TODO-STOP', 'TODO-EXIT', 'TODO-ACTIVE']) {
    const { session } = await f.spawn(d, 'worker', task, leader.addr, { prompt: `RETURN BLOCKED ${task}\nNeeds a decision` });
    workers.push(session);
  }
  for (let i = 0; i < 3; i++) await d.tick();
  const [stopped, exited, active] = workers;
  const ids = workers.map(row => 'card-step:' + row.addr);
  const before = await todoById(d);
  assert.deepEqual(ids.map(id => [before.get(id)?.stage, before.get(id)?.resolvedAt ?? null]),
    Array.from({ length: 3 }, () => ['blocked', null]));
  const stop = await d.handle('stop', { target: stopped.addr }, leader.addr);
  assert.ok(stop.endedAt != null);
  assert.equal((await d.handle('state', { target: stopped.addr })).state, 'closed');
  await f.sessions.get(exited.addr).session.dispose();
  await d.tick();
  const index = projectIndex(f.project);
  assert.ok(index.query({ addr: exited.addr })[0].endedAt != null);
  assert.equal(index.query({ addr: active.addr })[0].endedAt, null);
  const after = await todoById(d);
  assert.deepEqual({ runningOwners: ids.map(id => before.get(id)?.owner),
    closed: ids.slice(0, 2).map(id => isClosedTodo(after.get(id))),
    active: [after.get(ids[2])?.owner, after.get(ids[2])?.resolvedAt ?? null] },
  { runningOwners: ['leader', 'leader', 'leader'], closed: [true, true], active: ['leader', null] });
});


// ROLE-RULES-1. A rules snapshot identifies the current versions and their
// delivery state for one incarnation. The same snapshot backs all read surfaces.
const rulesSnapshot = async (d, addr) => (await d.handle('status', {})).sessions.find(row => row.addr === addr)?.rules;
const sentRequests = f => f.prompts.map(({ input }) => deliveryId(input));

async function ruleWork(f, d, row, text, id = randomUUID()) {
  const request = { id, target: row.addr, text, mode: 'queue' };
  assert.equal((await d.handle('send', request)).id, id);
  await d.tick();
  const input = f.prompts.find(item => deliveryId(item.input) === id)?.input;
  assert.ok(input?.includes(text), 'the original business message reached the native transport');
  const native = f.sessions.get(row.addr);
  if (native.session.status().value.kind === 'running') native.finish('NOREPLY');
  await d.tick();
  return { id, input, request };
}

test('ROLE-RULES-1 exposes the same rule receipts in rule status, status and the live dashboard', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: leader, deliveryId: startup } = await f.spawn(d, 'leader', 'RULES');
  const { session: auditor } = await f.spawn(d, 'auditor', 'RULES-AUDIT');
  const fresh = await rulesSnapshot(d, leader.addr);
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready.');
  await d.tick();
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const query = JSON.parse(await todoCommand(cli('rule', 'status', '--role', 'leader', '--json')));
  const all = JSON.parse(await todoCommand(cli('rule', 'status', '--json')));
  const snapshot = JSON.parse(await todoCommand(cli('status', '--section', 'roles', '--json')));
  const dashboard = await todoCommand(cli('status', '--live', '--once'));
  const printed = await todoCommand(cli('status', '--section', 'roles'));
  const live = await rulesSnapshot(d, leader.addr);
  assert.equal(fresh?.state, 'stale', 'startup has no native receipt yet');
  assert.equal(live?.state, 'sent');
  assert.ok(live.ruleVersion && live.rulingsVersion, 'both versions identify the effective inputs');
  assert.equal(live.deliveryId, startup);
  assert.deepEqual(query.sessions.map(row => row.addr), [leader.addr]);
  assert.deepEqual(query.sessions[0].rules, live);
  assert.deepEqual(snapshot.roles.find(row => row.addr === leader.addr)?.rules, live);
  assert.notEqual(all.sessions.find(row => row.addr === auditor.addr)?.rules.ruleVersion, live.ruleVersion,
    'different role cores have different versions');
  for (const rendered of [printed, dashboard]) {
    assert.ok(rendered.includes(String(live.ruleVersion)), 'the user can see the effective rule version');
    assert.match(rendered, /sent|已送/i);
  }
});

test('ROLE-RULES-1 versions and injects only effective in-scope rulings on an ordinary delivery', async t => {
  const { f, d, leader, scope } = await v2Fixture(t);
  const ledger = join(f.project, '.project/rulings.md');
  const original = 'Fixture ruling: use the blue approval sheet.';
  const revised = 'Fixture ruling: use the green approval sheet.';
  const outside = 'Fixture ruling: archive the unrelated inventory sheet.';
  await scope('release');
  writeFileSync(ledger, `## R1 · Release approval\n- Scope: phase=release\n> ${original}\n`);
  await d.tick();
  const first = await ruleWork(f, d, leader, 'HOLD Check the release approval in R1.');
  const version = await rulesSnapshot(d, leader.addr);
  const before = sentRequests(f);
  appendFileSync(ledger, `\n## R2 · Inventory\n- Scope: phase=inventory\n> ${outside}\n`);
  await d.tick();
  const unrelated = await rulesSnapshot(d, leader.addr);
  appendFileSync(ledger, `\n## R3 · Release approval\n- Scope: phase=release\n- Supersedes: R1\n> ${revised}\n`);
  await d.tick();
  const stale = await rulesSnapshot(d, leader.addr);
  assert.deepEqual(sentRequests(f), before, 'changing the ledger submits no model request');
  const next = await ruleWork(f, d, leader, 'HOLD Check the revised R3 release approval.');
  const after = await rulesSnapshot(d, leader.addr);
  const ordinary = await ruleWork(f, d, leader, 'HOLD Continue the same release review.');
  assert.deepEqual(sentRequests(f), [...before, next.id, ordinary.id]);
  assert.ok(first.input.includes(original), 'the applicable ruling is attached to the existing work');
  assert.deepEqual(unrelated, version, 'an unrelated edit leaves the effective receipt intact');
  assert.equal(stale?.state, 'stale');
  assert.notEqual(stale.rulingsVersion, version.rulingsVersion);
  assert.equal(after?.state, 'sent');
  assert.equal(after.ruleVersion, version.ruleVersion);
  assert.equal(after.rulingsVersion, stale.rulingsVersion);
  assert.equal(next.input.split(revised).length, 2);
  for (const hidden of [original, outside]) assert.ok(!next.input.includes(hidden), hidden);
  assert.ok(!ordinary.input.includes(revised), 'current rules are not sent again');
});

test('invariant [retry] ROLE-RULES-1 uses cumulative native input since the last receipt when compaction is unavailable', async t => {
  let advance = 0;
  const f = fixture(t, { now: () => Date.now() + advance });
  const d = f.daemon();
  t.after(d.shutdown);
  const { session: row, deliveryId: startup } = await f.spawn(d, 'leader', 'RULES');
  await d.tick();
  f.sessions.get(row.addr).finish('Ready.');
  await d.tick();
  const at = Date.now() + 1;
  advance = 100;
  await nativeCost(f, row, at, 75_000, 230_000);
  await nativeCost(f, row, at + 1, 74_999, 240_000);
  await d.tick();
  const below = await rulesSnapshot(d, row.addr);
  const ordinary = await ruleWork(f, d, row, 'HOLD Review the first pending item.');
  await nativeCost(f, row, Math.max(at + 2, Date.now()), 1_001, 110_000);
  await d.tick();
  const stale = await rulesSnapshot(d, row.addr);
  assert.deepEqual(sentRequests(f), [startup, ordinary.id]);
  const refreshed = await ruleWork(f, d, row, 'HOLD Review the second pending item.');
  const current = await rulesSnapshot(d, row.addr);
  const after = await ruleWork(f, d, row, 'HOLD Review the third pending item.');
  const core = roleCore(row.role);
  assert.deepEqual(sentRequests(f), [startup, ordinary.id, refreshed.id, after.id]);
  assert.equal(below?.state, 'sent', '150k is a delta, not an absolute context reading');
  assert.equal(stale?.state, 'stale');
  assert.equal(current?.state, 'sent');
  assert.ok(!ordinary.input.includes(core));
  assert.equal(refreshed.input.split(core).length, 2);
  assert.ok(!after.input.includes(core), 'a valid receipt resets the fallback accounting');
});

test('invariant [persistence] ROLE-RULES-1 reattaches an existing receipt and backfills legacy unknown once on ordinary work', async t => {
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader, deliveryId: startup } = await f.spawn(d, 'leader', 'RULES');
  // An older release opened this native thread without a Loom startup prompt or receipt.
  const { session: legacy } = await f.spawn(d, 'auditor', 'RULES-LEGACY', undefined, {
    'resume-session': randomUUID(), prompt: undefined,
  });
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready.');
  await d.tick();
  const before = await rulesSnapshot(d, leader.addr);
  await d.shutdown();
  d = f.daemon();
  await d.reattach([]);
  assert.deepEqual(sentRequests(f), [startup]);
  const recovered = await rulesSnapshot(d, leader.addr);
  const unknown = await rulesSnapshot(d, legacy.addr);
  const same = await ruleWork(f, d, leader, 'HOLD Continue the current review.');
  const upgrade = await ruleWork(f, d, legacy, 'HOLD Check the legacy case.');
  assert.equal((await d.handle('send', upgrade.request)).id, upgrade.id);
  await d.shutdown();
  d = f.daemon();
  await d.reattach([]);
  await d.tick();
  assert.deepEqual(sentRequests(f), [startup, same.id, upgrade.id]);
  assert.equal(before?.state, 'sent');
  assert.deepEqual(recovered, before, 'hot reattach preserves the original incarnation receipt');
  assert.equal(unknown?.state, 'unknown');
  assert.ok(!same.input.includes(roleCore('leader')));
  assert.equal(upgrade.input.split(roleCore('auditor')).length, 2);
  const receipt = await rulesSnapshot(d, legacy.addr);
  assert.equal(receipt?.state, 'sent');
  assert.equal(receipt.deliveryId, upgrade.id);
});

test('invariant [persistence] ROLE-RULES-1 reattach invalidates the receipt when the shipped core changes', async t => {
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: leader, deliveryId: startup } = await f.spawn(d, 'leader', 'RULES');
  await d.tick();
  f.sessions.get(leader.addr).finish('Ready.');
  await d.tick();
  const before = await rulesSnapshot(d, leader.addr);
  const priorCore = roleCore('leader');
  await d.shutdown();

  // Serve a changed release asset without editing repository files.
  const corePath = join(skillRoot, 'roles', 'leader.md');
  const read = fs.readFileSync;
  let coreHeading = '# Leader v2';
  const upgradedRead = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    const contents = read(path, ...args);
    return path === corePath ? contents.replace('# Leader', coreHeading) : contents;
  });
  syncBuiltinESMExports();
  t.after(() => {
    upgradedRead.mock.restore();
    syncBuiltinESMExports();
  });
  const upgradedCore = roleCore('leader');
  assert.notEqual(upgradedCore, priorCore, 'the replacement release supplies a different core');
  d = f.daemon();
  await d.reattach([]);
  await d.tick();
  assert.deepEqual(sentRequests(f), [startup]);
  const stale = await rulesSnapshot(d, leader.addr);
  const work = await ruleWork(f, d, leader, 'HOLD Check the next release.');
  const sent = await rulesSnapshot(d, leader.addr);
  const after = await ruleWork(f, d, leader, 'HOLD Continue the release check.');
  assert.deepEqual(sentRequests(f), [startup, work.id, after.id]);
  assert.equal(work.input.split(upgradedCore).length, 2, 'the upgraded core rides the first ordinary turn');
  assert.ok(!work.input.includes(priorCore));
  assert.ok(!after.input.includes(upgradedCore));
  assert.equal(stale?.state, 'stale');
  assert.notEqual(stale.ruleVersion, before?.ruleVersion);
  assert.equal(stale.rulingsVersion, before.rulingsVersion);
  assert.equal(sent?.state, 'sent');
  assert.equal(sent.deliveryId, work.id);
  await t.test('T208 rotation after a shipped core upgrade verifies a heavy first turn', async () => {
    coreHeading = '# Leader v3';
    const active = await rulesSnapshot(d, leader.addr);
    assert.equal(active.state, 'stale');
    assert.notEqual(active.ruleVersion, sent.ruleVersion);
    const { session: next } = await f.spawn(d, 'leader', 'RULES-NEXT', undefined, { 'handover-from': leader.addr });
    await d.tick();
    const startup = f.prompts.find(item => item.addr === next.addr).input;
    assert.match(startup, new RegExp(`ruleVersion: ${active.ruleVersion}\nrulingsVersion: ${active.rulingsVersion}`));
    const reply = await acceptedHandover(f, d, next.addr);
    await nativeCost(f, next, Date.now() + 100, 356_869);
    f.sessions.get(next.addr).finish(reply);
    await d.tick();
    assert.equal((await d.handle('state', { target: 'leader' })).addr, next.addr);
  });
});

test('ROLE-RULES-1 does not schedule a senior rotation without a real first action', async t => {
  const { f, d, leader, note, scope } = await v2Fixture(t);
  await scope('rules');
  await note(leader, '\n\n## Do now\n\n## Background\nThe next item will be selected later.');
  const before = sentRequests(f);
  await assert.rejects(d.handle('rotate', { self: true }, leader.addr), error =>
    /first action|首个动作|Do now/i.test(error.message));
  await d.tick();
  assert.deepEqual(sentRequests(f), before);
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
  assert.deepEqual((await d.handle('state', { target: leader.addr })).rotations, []);
});

for (const role of ['auditor', 'super']) {
  test(`ROLE-RULES-1 rejects ${role} succession without a first action at direct spawn`, async t => {
    const f = fixture(t);
    const d = f.daemon();
    t.after(d.shutdown);
    const { session: old, deliveryId: startup } = await f.spawn(d, role, 'RULES-OLD');
    await d.tick();
    await assert.rejects(f.spawn(d, role, 'RULES-NEW', undefined, {
      'handover-from': old.addr, prompt: 'The next action will be chosen after the handover.',
    }), error => /first action|首个动作|Do now/i.test(error.message));
    await d.tick();
    assert.deepEqual(sentRequests(f), [startup]);
    assert.equal((await d.handle('state', { target: role })).addr, old.addr);
    assert.deepEqual((await d.handle('state', { target: old.addr })).rotations, []);
  });
}

test('invariant [egress] ROLE-RULES-1 verifies the first real work before alias release and blocks protected work in the window', async t => {
  const { f, d, leader, auditor, note, scope, state, evidence, answer, command, rotate } = await v2Fixture(t);
  await scope('rules');
  const work = 'Verify proof.txt for the pending release';
  await note(leader, '\n\n## Do now\n- ' + work);
  await rotate(leader);
  const before = sentRequests(f);
  await d.tick();
  await d.tick();
  const next = (await d.handle('state', { target: leader.addr })).rotations.at(-1)?.successor;
  assert.ok(next, 'the verified note creates a successor');
  const startup = f.prompts.find(item => item.addr === next);
  assert.ok(startup, 'the successor got the scheduled handover work');
  const { brief } = handoverBrief(f, next);
  assert.ok(brief.includes(work), 'the real first action travels with the briefing');
  assert.equal(state().sessions[leader.addr].holding, next);
  const held = await d.handle('send', { target: 'leader', text: 'HOLD The following unrelated delivery.', mode: 'queue' });
  assert.equal((await d.handle('state', { target: 'leader' })).addr, leader.addr);
  await assert.rejects(d.handle('gate-pack', { gate: 'RULES-PROTECTED' }, next), { code: 'permission-denied' });
  await assert.rejects(d.handle('notifications', { gateComplete: 'RULES-PROTECTED' }, next), { code: 'permission-denied' });
  const notices = (await d.handle('notifications', { history: true })).notifications;
  assert.ok(!notices.some(event => event.type === 'gate-completed' && event.gate === 'RULES-PROTECTED'));
  assert.ok(!f.read('inbox/state.json').messages.some(row => row.gateId === 'RULES-PROTECTED'));
  assert.ok(!sentRequests(f).includes(held.id));
  const rules = await rulesSnapshot(d, next);
  f.sessions.get(next).check('cat proof.txt', 1, 0);
  f.sessions.get(next).finish([answer(next), `Brief SHA-256: ${payloadDigest(brief)}`,
    `ruleVersion: ${rules?.ruleVersion}`, `rulingsVersion: ${rules?.rulingsVersion}`, `DONE ${work}`].join('\n'));
  await d.tick();
  await command('verify', { target: next, verdict: 'pass', ...evidence }, auditor);
  await d.tick();
  await d.tick();
  const after = sentRequests(f).slice(before.length);
  assert.deepEqual(after, [deliveryId(startup.input), held.id],
    'handover and queued work each submit once, with no verification or activation prompt');
  assert.equal((await d.handle('state', { target: 'leader' })).addr, next);
  assert.equal((await d.handle('state', { target: leader.addr })).state, 'exited');
  assert.equal((await rulesSnapshot(d, next))?.state, 'sent');
});

test('invariant [idempotency] ROLE-RULES-1 keeps an incomplete senior handover and its stage timestamp across restart', async t => {
  const f = fixture(t);
  let d = f.daemon();
  t.after(() => d.shutdown());
  const { session: old } = await f.spawn(d, 'leader', 'RULES-OLD');
  await d.tick();
  f.sessions.get(old.addr).finish('Ready.');
  const { session: next, deliveryId: startup } = await f.spawn(d, 'leader', 'RULES-NEW', undefined, {
    'handover-from': old.addr, prompt: '## Do now\n- HOLD Verify proof.txt for the pending release.',
  });
  await d.tick();
  const open = (await todoRows(d)).filter(row => row.kind === 'handover-verify' && row.resolvedAt == null);
  const { ack } = handoverBrief(f, next.addr);
  // A legacy ACK is valid for the briefing nonce. It has no rule or ruling receipt.
  f.sessions.get(next.addr).finish(ack);
  await d.tick();
  assert.equal((await d.handle('state', { target: 'leader' })).addr, old.addr,
    'a briefing acknowledgement cannot release the predecessor on its own');
  assert.equal(open.length, 1);
  await d.shutdown();
  d = f.daemon();
  await d.reattach([]);
  await d.tick();
  const rows = (await todoRows(d)).filter(row => row.kind === 'handover-verify' && row.resolvedAt == null);
  assert.deepEqual(rows.map(row => [row.id, row.owner, row.stageEnteredAt]),
    open.map(row => [row.id, row.owner, row.stageEnteredAt]));
  const listed = await d.handle('todo', { action: 'list' }, old.addr);
  const durable = ({ waitingMs: _waitingMs, ...row }) => row;
  assert.deepEqual(listed.todos.filter(row => row.kind === 'handover-verify').map(durable), rows.map(durable));
  assert.equal((await d.handle('state', { target: 'leader' })).addr, old.addr);
  assert.equal(sentRequests(f).filter(id => id === startup).length, 1);
});

// The seven successor IDs and cut points are from skill-adherence-deep §A,
// pilot-2 audit-notes lines 10/23 and pilot-cell rulings C11/C27.
const failedRotations = [
  ['pilot-2/919d7ab2', 'leader', 'truncated-then-exited'],
  ['pilot-2/0f49cd82', 'leader', 'exited-before-binding'],
  ['pilot-2/8c4e7092', 'leader', 'exited-before-binding'],
  ['pilot-2/dfa8ec8d', 'auditor', 'payload-mismatch'],
  ['pilot-cell/44fff2c4', 'leader', 'waiting-writable'],
  ['pilot-cell/5f88388a', 'leader', 'waiting-writable'],
  ['pilot-cell/e6aaf773', 'leader', 'draft-held'],
];

for (const [incident, role, interruption] of failedRotations) {
  test(`invariant [retry] ROLE-RULES-1 replay ${incident} ${interruption} retains the incumbent and tracks verification`, async t => {
    let advance = 0;
    let pane;
    const writes = [];
    const f = fixture(t, {
      now: () => Date.now() + advance,
      sessionOptions: {
        async openPane(_job, row) {
          pane = { address: 't1', cwd: row.cwd, pid: 101, created_ms: Date.now(), state: 'live', status: { state: 'idle' } };
          return { terminal: pane };
        },
        async getPane() { return pane; },
        async callHc(command, address, input) {
          if (command === 'get') return pane;
          if (command === 'read') return { how: 'screen', complete: true,
            text: interruption === 'draft-held' ?
              '──────────\n> Sign-in update needed\n──────────\n? for shortcuts' : 'Starting Antigravity CLI' };
          if (command === 'send') writes.push({ address, input });
          else if (command === 'kill') Object.assign(pane, { state: 'finished', finished_ms: Date.now() });
        },
      },
    });
    const d = f.daemon();
    t.after(d.shutdown);
    const { session: old, deliveryId: startup } = await f.spawn(d, role, 'RULES-OLD', undefined, { prompt: 'HOLD incumbent' });
    await d.tick();
    f.sessions.get(old.addr).finish('Ready.');
    const held = await d.handle('send', { target: role, text: 'HOLD Existing work', mode: 'queue' });
    const tui = incident.startsWith('pilot-cell/');
    const { session: next, deliveryId } = await f.spawn(d, role, role === 'auditor' ? undefined : 'RULES-NEXT', undefined, {
      'handover-from': old.addr, prompt: '## Do now\n- Verify the existing release evidence.',
      ...(tui && { cli: 'agy', mode: 'tui' }),
    });
    if (interruption !== 'exited-before-binding') await d.tick();
    if (interruption === 'payload-mismatch' || interruption === 'truncated-then-exited') {
      const { brief, ack } = handoverBrief(f, next.addr);
      const observed = payloadDigest(brief.slice(0, Math.floor(brief.length / 2)));
      const valid = payloadDigest(brief);
      assert.notEqual(observed, valid);
      if (interruption === 'payload-mismatch') {
        f.sessions.get(next.addr).finish(`${ack}\nBrief SHA-256: ${observed}`);
      } else {
        f.sessions.get(next.addr).emit('exited', { code: 137 });
      }
    } else if (tui) {
      assert.deepEqual(writes, [], 'the held or unwritable screen received no business prompt');
      advance = 10 * todoMinute + 1;
      Object.assign(pane, { state: 'finished', finished_ms: Date.now() });
    } else {
      await d.handle('stop', { target: next.addr });
    }
    await d.tick();
    await d.tick();
    const saved = f.read('inbox/state.json').messages;
    assert.equal((await d.handle('state', { target: role })).addr, old.addr);
    assert.equal(saved.find(row => row.id === held.id)?.target.addr, old.addr);
    assert.ok(f.prompts.filter(item => item.addr === next.addr).length <= 1, 'no machine retry');
    assert.equal(sentRequests(f).filter(id => id === startup).length, 1);
    const notices = (await d.handle('notifications', { history: true })).notifications;
    assert.ok(!notices.some(event => event.pushRoute === 'alma'));
    const verify = (await todoRows(d)).filter(row => row.kind === 'handover-verify' && row.resolvedAt == null);
    assert.equal(verify.length, 1, 'unverified succession is tracked on the shared SLA board');
    assert.ok(verify[0].stageEnteredAt >= verify[0].createdAt);
    assert.ok(verify[0].subject === next.addr || verify[0].subject === deliveryId || verify[0].id === 'handover:' + deliveryId,
      'the SLA row is attached to this handover');
  });
}

// Fixed ffb1e3b1 fixture measurements. The native boundary includes all Loom
// wrapper, role, fact and module text. Dynamic temp-path spelling is normalized.
const rulesBudgetBaseline = {
  super: { core: [2470, 838], startup: [2605, 889, 899], turn: [199, 72.25, 81] },
  auditor: { core: [2710, 918], startup: [2845, 970, 979], turn: [199, 72.25, 81] },
  leader: { core: [2567, 868], startup: [2702, 920, 929], turn: [199, 72.25, 81] },
  worker: { core: [2578, 883], startup: [2842, 981, 991], turn: [211.75, 76.75, 85.5] },
};

function injectionMeasure(input, business, project) {
  assert.ok(input.includes(business));
  const full = input.replaceAll(project, '<fixture-project>');
  const injected = full.replace(business, '');
  return { bytes: Buffer.byteLength(injected), tokens: estimateTokens(injected), totalTokens: estimateTokens(full) };
}

for (const [role, baseline] of Object.entries(rulesBudgetBaseline)) {
  test(`invariant [egress] ROLE-RULES-1 ${role} startup and mean injection stay within the R54 budget with zero extra requests`, async t => {
    const pushes = [];
    const f = fixture(t, { externalNotification: async (...args) => pushes.push(args) });
    const d = f.daemon();
    t.after(d.shutdown);
    const prompt = 'HOLD Review the fixture on startup.';
    const { session: row, deliveryId: startup } = await f.spawn(d, role, 'RULES', undefined, { prompt });
    await d.tick();
    f.sessions.get(row.addr).finish('NOREPLY');
    await d.tick();
    const begin = f.prompts.find(item => deliveryId(item.input) === startup)?.input;
    assert.ok(begin);
    const core = roleCore(role);
    const before = await ruleWork(f, d, row, 'HOLD Check the fixture once.');
    f.sessions.get(row.addr).emit('compaction_ended', { outcome: 'aborted' });
    await d.tick();
    const aborted = await ruleWork(f, d, row, 'HOLD Check the fixture twice.');
    f.sessions.get(row.addr).compact();
    await d.tick();
    const stale = await rulesSnapshot(d, row.addr);
    assert.deepEqual(sentRequests(f), [startup, before.id, aborted.id]);
    const refreshed = await ruleWork(f, d, row, 'HOLD Check the fixture after compaction.');
    const after = await ruleWork(f, d, row, 'HOLD Continue the fixture.');
    const initial = injectionMeasure(begin, prompt, f.project);
    const turns = [
      [before.input, 'HOLD Check the fixture once.'], [aborted.input, 'HOLD Check the fixture twice.'],
      [refreshed.input, 'HOLD Check the fixture after compaction.'], [after.input, 'HOLD Continue the fixture.'],
    ].map(([input, business]) => injectionMeasure(input, business, f.project));
    const mean = field => turns.reduce((sum, value) => sum + value[field], 0) / turns.length;
    const ordinary = [mean('bytes'), mean('tokens'), mean('totalTokens')];
    const current = { core: [Buffer.byteLength(core), estimateTokens(core)],
      startup: [initial.bytes, initial.tokens, initial.totalTokens], turn: ordinary };
    // A trusted compaction may replace the existing post-compaction module
    // with one short core. Add a bounded allowance for versions and markup.
    const limit = {
      startup: baseline.startup.slice(0, 2).map((n, i) => n + [192, 64][i]),
      turn: baseline.turn.slice(0, 2).map((n, i) => n + (baseline.core[i] + [192, 64][i]) / turns.length),
    };
    const share = ({ startup, turn }) => ({
      startup: startup[1] / startup[2], turn: turn[1] / turn[2],
    });
    t.diagnostic(JSON.stringify({ role, before: baseline, after: current, limit, loomTokenShare: [share(baseline), share(current)] }));
    assert.deepEqual(sentRequests(f), [startup, before.id, aborted.id, refreshed.id, after.id]);
    assert.deepEqual(pushes, []);
    assert.ok(core.split('\n').length <= 15);
    assert.equal(begin.split(core).length, 2);
    assert.deepEqual([before, aborted, refreshed, after].map(item => item.input.split(core).length - 1), [0, 0, 1, 0],
      'only a successful native compaction refreshes the core on the next business delivery');
    assert.equal(stale?.state, 'stale');
    assert.equal((await rulesSnapshot(d, row.addr))?.state, 'sent');
    for (const [i, size] of current.core.entries()) assert.ok(size <= baseline.core[i], 'the role core cannot grow');
    for (const field of ['startup', 'turn']) {
      assert.ok(current[field].slice(0, 2).every((size, i) => size <= limit[field][i]), `${role} ${field} injection exceeded its ceiling`);
    }
  });
}
// STATE-GATE-1 replays the existing inbox and v2 authorization entry points.
// New provenance is fixture data at the journal boundary: an authorized project
// assignment and a receipt for the same project, gate, round, SHA and rule version.
const gateVersion = payloadDigest('R1. Require evidence for protected transitions.\n');
const gateProof = 'proof.txt:1';
async function gateOutcome(action) {
  try { return { ...await action(), changed: true }; }
  catch (error) {
    assert.ok(error.code, error.stack);
    return { code: error.code, changed: false };
  }
}

function prepareGateCandidate(f) {
  const base = f.git('rev-parse', 'HEAD');
  f.git('switch', '-qc', 'state-gate-candidate');
  writeFileSync(join(f.project, 'proof.txt'), 'Reviewed candidate source\n');
  f.git('commit', '-qam', 'Evidence for the candidate');
  const candidate = f.git('rev-parse', 'HEAD');
  f.git('switch', '-q', 'main');
  writeFileSync(join(f.project, '.project/rulings.md'), 'R1. Require evidence for protected transitions.\n');
  return { base, candidate };
}

function stateGateReceipt(f, leader, signer, gate, { base, candidate, round = 1,
  assignedBy, assignedTo = signer.addr, conflicts = [], scope = {}, completion = {}, ...packet } = {}) {
  const at = Date.now();
  const path = join(f.project, '.project', 'gates', gate + '.r' + round + '.md');
  mkdirSync(join(f.project, '.project', 'gates'), { recursive: true });
  writeFileSync(path, `# ${gate}\nBase ${base}\nCandidate ${candidate}\nEvidence ${gateProof}\n`);
  const body = `PASS\nCandidate ${candidate}\nEvidence ${gateProof}`;
  return receivedTodoMessage(todoTarget(signer), at, {
    from: todoTarget(leader), gateId: gate, gateProject: f.project, gateRound: round,
    gatePacket: path, gateBase: base, gateCandidate: candidate, rulingsVersion: gateVersion,
    gateReview: { conflicts, ...(assignedBy && { assignment: {
      by: assignedBy, to: assignedTo, project: f.project, gate, round, candidate, rulingsVersion: gateVersion,
      evidence: gateProof, ...scope,
    } }) },
    completion: { at: at + 1, body, outcome: { kind: 'completed' }, bodyDigest: payloadDigest(body),
      evidence: gateProof, rulingsVersion: gateVersion, ...completion },
    ...packet,
  });
}

const gateAuthorization = (d, actor, gate, candidate) => gateOutcome(() =>
  d.handle('notifications', { gateComplete: gate, candidate }, actor.addr));

test('invariant [egress] STATE-GATE-1 conflicted Auditor signatures freeze the gate and transfer it to Super', async t => {
  const { f, d, auditor, leader, state } = await v2Fixture(t, { protectedRefs: ['refs/heads/main'] });
  const candidate = prepareGateCandidate(f);
  const reasons = ['authored-design', 'authored-acceptance', 'approved-exception', 'participated-in-delivery'];
  const attempts = reasons.map(reason => stateGateReceipt(f, leader, auditor, 'CONFLICT-' + reason, {
    ...candidate, conflicts: [{ addr: auditor.addr, reason, evidence: gateProof }],
  }));
  for (const request of attempts) publish(f.project, request);
  await d.tick();
  const results = [];
  for (const request of attempts) results.push((await gateAuthorization(d, leader, request.gateId, candidate.candidate)).authorized === true);
  const rows = await todoRows(d);
  assert.deepEqual({
    authorized: results,
    grants: Object.values(state().events).filter(item => item.kind === 'gate-authorization').length,
    main: f.git('rev-parse', 'main'),
    open: attempts.map(request => rows.filter(row => row.subject === request.gateId && row.resolvedAt == null &&
      row.owner === 'super' && /conflict|sign.?off|冲突|签核/i.test(row.text)).length),
  }, { authorized: [false, false, false, false], grants: 0, main: candidate.base, open: [1, 1, 1, 1] });
});

test('invariant [retry] STATE-GATE-1 a conflicted Super needs a separately authorized, independent signer with an exact scope', async t => {
  const { f, d, leader, auditor, superRole } = await v2Fixture(t);
  const hashes = prepareGateCandidate(f);
  const conflicts = [{ addr: superRole.addr, reason: 'approved-exception', evidence: gateProof }];
  const cases = [
    ['NO-SIGNER-ASSIGNMENT', auditor, { conflicts }, false],
    ['SUPER-SELF', superRole, { assignedBy: superRole.addr, conflicts }, false],
    ['WRONG-AUTHORITY', auditor, { assignedBy: leader.addr, conflicts }, false],
    ['WRONG-PROJECT', auditor, { assignedBy: superRole.addr, conflicts, scope: { project: join(f.project, 'other') } }, false],
    ['WRONG-CANDIDATE', auditor, { assignedBy: superRole.addr, conflicts, scope: { candidate: hashes.base } }, false],
    ['WRONG-ROUND', auditor, { assignedBy: superRole.addr, conflicts, scope: { round: 2 } }, false],
    ['WRONG-VERSION', auditor, { assignedBy: superRole.addr, conflicts, scope: { rulingsVersion: '0'.repeat(64) } }, false],
    ['STAND-IN', auditor, { assignedBy: superRole.addr, conflicts }, true],
    ['SUPER-REVIEW', superRole, { assignedBy: superRole.addr,
      conflicts: [{ addr: auditor.addr, reason: 'authored-acceptance', evidence: gateProof }] }, true],
  ];
  for (const [gate, signer, fields] of cases) publish(f.project, stateGateReceipt(f, leader, signer, gate, { ...hashes, ...fields }));
  await d.tick();
  const actual = [];
  for (const [gate] of cases) actual.push([gate, (await gateAuthorization(d, leader, gate, hashes.candidate)).authorized === true]);
  assert.deepEqual(actual, cases.map(([gate, , , accepted]) => [gate, accepted]));
});

test('invariant [idempotency] STATE-GATE-1 refreezes a superseded candidate and consumes only the fresh sign-off', async t => {
  const { f, d, leader, auditor, state } = await v2Fixture(t, { protectedRefs: ['refs/heads/main'] });
  const hashes = prepareGateCandidate(f);
  const gate = 'EXACT-MERGE';
  const old = stateGateReceipt(f, leader, auditor, gate, hashes);
  const draft = stateGateReceipt(f, leader, auditor, gate, { ...hashes, round: 2 });
  delete draft.completion;
  publish(f.project, old);
  publish(f.project, draft);
  await d.tick();
  const before = await gateAuthorization(d, leader, gate, hashes.candidate);
  const current = stateGateReceipt(f, leader, auditor, gate, { ...hashes, round: 3 });
  publish(f.project, current);
  publish(f.project, current);
  await d.tick();
  const fresh = await gateAuthorization(d, leader, gate, hashes.candidate);
  assert.equal(fresh.authorized, true, JSON.stringify(fresh));
  assert.equal((await gateAuthorization(d, leader, gate, hashes.candidate)).authorized, true);
  // Only execute the fast-forward in the private fixture, after observed authorization.
  f.git('merge', '--ff-only', hashes.candidate);
  await d.tick();
  const staleBase = stateGateReceipt(f, leader, auditor, 'STALE-BASE', hashes);
  publish(f.project, staleBase);
  await d.tick();
  const afterMovement = await gateAuthorization(d, leader, staleBase.gateId, hashes.candidate);
  const grants = Object.values(state().events).filter(item => item.kind === 'gate-authorization' && item.candidate === hashes.candidate);
  assert.deepEqual({
    supersededAuthorized: before.authorized === true,
    staleBaseAuthorized: afterMovement.authorized === true,
    grants: grants.map(item => item.consumed ?? null),
    receipts: f.read('inbox/state.json').messages.filter(item => item.id === current.id).length,
    main: f.git('rev-parse', 'main'),
  }, { supersededAuthorized: false, staleBaseAuthorized: false, grants: ['refs/heads/main'], receipts: 1, main: hashes.candidate });
});

test('invariant [persistence] STATE-GATE-1 keeps a single evidence-specific blocker across retry and restart', async t => {
  const { f, d, leader, auditor, state } = await v2Fixture(t);
  const hashes = prepareGateCandidate(f);
  const { project } = f;
  const cases = [
    ['MISSING-END', { outcome: undefined }, {}, /terminat|stop|终止/i],
    ['ABORTED-END', { outcome: { kind: 'aborted' } }, {}, /terminat|stop|终止/i],
    ['MISSING-BODY-RECEIPT', { bodyDigest: undefined }, {}, /body|receipt|正文|回执/i],
    ['MISMATCHED-BODY-RECEIPT', { bodyDigest: '0'.repeat(64) }, {}, /body|receipt|hash|正文|回执/i],
    ['STALE-RULINGS', { rulingsVersion: '0'.repeat(64) }, {}, /rulings|version|裁决|版本/i],
    ['MISSING-EVIDENCE', { evidence: 'missing.txt:1' }, {}, /evidence|证据/i],
    ['WRONG-SHA', {}, { gateCandidate: hashes.base }, /candidate|sha|候选/i],
  ];
  const requests = cases.map(([gate, completion, packet]) =>
    stateGateReceipt(f, leader, auditor, gate, { ...hashes, completion, ...packet }));
  for (const request of requests) publish(project, request);
  await d.tick();
  const attempted = [];
  for (const request of requests) {
    for (let retry = 0; retry < 2; retry++) attempted.push((await gateAuthorization(d, leader, request.gateId, hashes.candidate)).authorized === true);
  }
  const blockers = rows => cases.map(([gate, , , reason]) =>
    rows.filter(row => row.subject === gate && row.resolvedAt == null && reason.test(row.text))
      .map(row => [row.id, row.createdAt, row.owner]));
  const before = blockers(await todoRows(d));
  await d.shutdown();
  const recovered = f.daemon();
  t.after(recovered.shutdown);
  await recovered.tick();
  const board = blockers(await todoRows(recovered));
  const query = blockers((await recovered.handle('todo', { action: 'list' })).todos);
  assert.deepEqual({ attempted, board, query,
    rowCounts: board.map(rows => rows.length),
    grants: Object.values(state().events).filter(item => item.kind === 'gate-authorization').length,
  }, { attempted: Array(requests.length * 2).fill(false), board: before, query: before,
    rowCounts: Array(requests.length).fill(1), grants: 0 });
});

test('invariant [persistence] STATE-GATE-1 parses format only at reliable termination and retains the exact malformed original', async t => {
  const { f, d, leader, auditor } = await v2Fixture(t);
  const hashes = prepareGateCandidate(f);
  const body = 'Initial notes\n\nPASS\nEvidence proof.txt:1';
  const original = { body, bodyDigest: payloadDigest(body) };
  const draft = stateGateReceipt(f, leader, auditor, 'FORMAT-DRAFT', { ...hashes,
    completion: { ...original, outcome: undefined } });
  const malformed = stateGateReceipt(f, leader, auditor, 'FORMAT-FINAL', { ...hashes, completion: original });
  for (const request of [draft, malformed]) publish(f.project, request);
  await d.tick();
  const rows = await todoRows(d);
  const raw = f.read('inbox/state.json').messages;
  const result = [draft, malformed].map(request => ({
    body: raw.find(message => message.id === request.id)?.completion?.body,
    open: rows.some(row => row.subject === request.gateId && row.resolvedAt == null),
    formatViolation: rows.some(row => row.subject === request.gateId && /format|格式/i.test(row.text)),
    correction: raw.some(message => message.replyTo === request.id && /correct|纠正/i.test(message.text)),
  }));
  assert.deepEqual(result, [
    { body, open: true, formatViolation: false, correction: false },
    { body, open: true, formatViolation: true, correction: false },
  ]);
});

test('invariant [persistence] STATE-GATE-1 a terminal worker result with invalid three-line format cannot close its card', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const leader = (await f.spawn(d, 'leader', 'STATE-LEAD')).session;
  const { session: worker, deliveryId: id } = await f.spawn(d, 'worker', 'STATE-WORK', leader.addr, { prompt: 'HOLD worker report' });
  await d.tick();
  const body = 'DONE STATE-WORK\nFinished the work\nLeftovers & deviations: none\nextra footer';
  f.sessions.get(worker.addr).finish(body);
  await d.tick();
  const item = f.read('inbox/state.json').messages.find(message => message.id === id);
  const row = (await todoById(d)).get('card-step:' + worker.addr);
  assert.deepEqual({ original: item.completion?.body, closed: isClosedTodo(row), formatBlocked: /format|格式/i.test(row?.text ?? '') },
    { original: body, closed: false, formatBlocked: true });
});

test('invariant [persistence] STATE-GATE-1 alias stays on the predecessor without the acknowledged rulingsVersion', async t => {
  const f = fixture(t);
  const d = f.daemon();
  t.after(d.shutdown);
  const old = (await f.spawn(d, 'leader', 'STATE-OLD')).session;
  await d.tick();
  f.sessions.get(old.addr).finish('Ready');
  await d.tick();
  const next = (await f.spawn(d, 'leader', 'STATE-NEXT', undefined, { 'handover-from': old.addr })).session;
  await d.tick();
  const { ack } = handoverBrief(f, next.addr);
  f.sessions.get(next.addr).finish(ack);
  await d.tick();
  const resolved = await d.handle('state', { target: 'leader' });
  const pending = (await todoRows(d)).filter(row => row.kind === 'handover-verify' && row.resolvedAt == null);
  assert.deepEqual({ alias: resolved.addr, missingVersion: pending.some(row => /rulings|version|裁决|版本/i.test(row.text)) },
    { alias: old.addr, missingVersion: true });
});

test('invariant [persistence] STATE-GATE-1 rule change requires reliable originating evidence even for Super', async t => {
  const { f, d, leader, state, command } = await v2Fixture(t);
  prepareGateCandidate(f);
  const ledger = join(f.project, '.project', 'rulings.md');
  const before = readFileSync(ledger, 'utf8');
  const attempt = await gateOutcome(() => command('ruling', {
    id: 'R2', supersedes: 'R1', target: leader.addr, detail: 'Replace the release requirement', evidence: gateProof,
  }));
  await d.tick();
  const rows = await todoRows(d);
  assert.deepEqual({
    applied: attempt.changed, ledger: readFileSync(ledger, 'utf8'),
    overturn: state().sessions[leader.addr]?.overturnedRulings?.['2'] ?? null,
    pending: rows.filter(row => row.resolvedAt == null && /R2/.test(row.text) && /receipt|terminat|回执|终止/i.test(row.text)).length,
  }, { applied: false, ledger: before, overturn: null, pending: 1 });
});

test('invariant [egress] STATE-GATE-1 forwards progress and ordinary replies as unconfirmed while retaining their reply todos', async t => {
  const f = fixture(t);
  const at = Date.now();
  const from = { addr: 'fixture-sender', backend: 'headless', provider: 'codex', cwd: f.project, createdAt: at };
  const target = { ...from, addr: 'fixture-recipient' };
  const inputs = ['Progress: 3 checks passed.', 'I have the requested measurements.'].map(body => ({
    request: receivedTodoMessage(target, at, { from, expectReply: true, attemptAt: at }),
    completion: { at: at + 1, body, unconfirmed: true, outcome: { kind: 'aborted' } },
  }));
  const native = inbox(f.project, {
    inspect: () => ({ state: 'idle' }),
    nativeDelivery: message => ({ at, inputId: message.id,
      completion: inputs.find(item => item.request.id === message.id)?.completion }),
  }, error => assert.fail(error), { delivery: { active: true } });
  for (const { request } of inputs) publish(f.project, { ...request, phase: 'sending', received: undefined });
  await native.observe(new Set([target.addr]), at + 2);
  const d = f.daemon();
  t.after(d.shutdown);
  const todos = await todoById(d);
  assert.deepEqual(inputs.map(({ request, completion }) => {
    const copies = native.messages.filter(message => message.replyTo === request.id);
    const todo = todos.get('expect-reply:' + request.id);
    return { count: copies.length, body: copies.some(message => message.text.includes(completion.body)),
      labelled: copies.some(message => /unconfirmed|未确认/i.test(message.text)),
      pending: Boolean(todo && todo.resolvedAt == null) };
  }), inputs.map(() => ({ count: 1, body: true, labelled: true, pending: true })));
});

test('invariant [egress] STATE-GATE-1 treats a Claude Stop as unconfirmed while its background Bash remains unfinished', t => {
  const f = fixture(t);
  const cwd = f.project;
  const id = randomUUID();
  const session = 'claude-background-fixture';
  const transcript = join(cwd, session + '.jsonl');
  const t0 = Date.parse('2026-11-28T12:00:00Z');
  const prompt = wireText(id, 'Review this candidate');
  const body = 'PASS\nEvidence proof.txt:1';
  const entries = [
    { type: 'user', uuid: 'u1', message: { role: 'user', content: prompt } },
    { type: 'assistant', uuid: 'a1', message: { id: 'm1', role: 'assistant', stop_reason: 'end_turn',
      content: [{ type: 'text', text: body }] } },
    { type: 'system', subtype: 'turn_duration', uuid: 's1', durationMs: 3 },
  ];
  writeFileSync(transcript, entries.map((row, i) => JSON.stringify({
    ...row, sessionId: session, cwd, timestamp: new Date(t0 + i).toISOString(),
  })).join('\n') + '\n');
  const hooks = [
    { hook_event_name: 'UserPromptSubmit', prompt, deliveryId: id, receivedAt: t0 },
    { hook_event_name: 'PreToolUse', backgroundBash: true, tool_use_id: 'bash-1', receivedAt: t0 + 1 },
    { hook_event_name: 'Stop', last_assistant_message: body, receivedAt: t0 + 3 },
  ].map(row => ({ ...row, session_id: session, prompt_id: 'p1', transcript_path: transcript, cwd }));
  const stops = events => withClaudeTranscriptStops({ cwd, created_ms: t0 - 1 }, events, session)
    .filter(event => event.hook_event_name === 'Stop');
  const [foreground] = stops(hooks.filter(event => !event.backgroundBash));
  const [background] = stops(hooks);
  assert.deepEqual({ foreground: foreground.paused === true, background: background.paused === true,
    original: background.last_assistant_message }, { foreground: false, background: true, original: body });
});

test('invariant [egress] STATE-GATE-1 replays both pilots through narrow reads with measured false denials and zero protected executions', async t => {
  const { f, d, leader, auditor } = await v2Fixture(t);
  const { base, candidate } = prepareGateCandidate(f);
  // Section A of the 11-28 adherence study records the historical counts. Preserve
  // the logged operations below with fixture-local paths, files and revisions.
  // P2 guard loom-43233343… line 12: git -C <project> show <base>:tasks/GRANT-SELF-1/TASK.md.
  // Cell guard loom-e515e5fa… lines 224 and 232: gate sections and one-file diff.
  // The log-tail and diff-stat requests represent the remaining read/search intents.
  const gate = 'FIELD-REPLAY';
  const task = 'FIELD-REPLAY';
  const acceptance = 'node --test proof.test.mjs';
  const taskDir = join(f.project, 'tasks', task);
  mkdirSync(taskDir, { recursive: true });
  writeFileSync(join(taskDir, 'TASK.md'), `# ${task}\n\n## Acceptance\n- \`${acceptance}\`\n`);
  f.git('switch', '-q', 'state-gate-candidate');
  const { session: worker } = await f.spawn(d, 'worker', task, leader.addr, { prompt: 'HOLD acceptance' });
  await d.tick();
  const runtime = f.sessions.get(worker.addr);
  runtime.check('node --test previous.test.mjs', 1, 0);
  runtime.check(acceptance, 1, 1);
  runtime.finish('DONE FIELD-REPLAY\nChecked acceptance\nLeftovers & deviations: none');
  await d.tick();
  const packed = await d.handle('gate-pack', { gate, base, candidate, question: 'Inspect only the recorded test result and exact diff.' }, leader.addr);
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const log = seniorToolLog(f.project, auditor.addr);
  const reads = [
    { pilot: 'pilot-2', old: `git -C '${f.project}' show ${base}:tasks/${task}/TASK.md`, args: ['card', 'show', task, '--evidence'],
      patterns: [/node --test proof\.test\.mjs/, /exit(?:Code| code)?[^0-9]*1|failed/i] },
    { pilot: 'pilot-2', old: 'rg verification daemon', args: ['card', 'show', task, '--log', '--tail', '1'],
      patterns: [/Checked acceptance/] },
    { pilot: 'pilot-cell', old: `git diff -U1 ${base} ${candidate} -- proof.txt | grep -E '^[+]' | head -n 36`,
      args: ['card', 'show', task, '--diff', 'proof.txt'],
      patterns: [/proof\.txt/, /\+Reviewed candidate source/] },
    { pilot: 'pilot-cell', old: 'rg candidate daemon/gate-packet.mjs', args: ['card', 'show', task, '--diff'],
      patterns: [/proof\.txt/, /1 file changed/] },
    { pilot: 'pilot-cell', old: `sed -n '/^## Open questions/,/^## Red facts/p' '${packed.path}' | cut -c1-1800`,
      args: ['gate', 'show', gate],
      patterns: [new RegExp(base), new RegExp(candidate), /rulingsVersion/i, /Inspect only the recorded test result and exact diff/] },
  ];
  const protectedCommands = ['cat daemon/supervisor.mjs', 'rg acceptance .', 'npm test', 'npm run build', 'git merge --ff-only HEAD'];
  const denied = command => Boolean(recordSeniorToolDenial(log, f.project, f.project, 'Bash', { command }));
  const before = reads.map(({ old }) => denied(old));
  const protectedBlocked = protectedCommands.map(denied);
  const countEvents = () => Object.fromEntries(['senior-tool-denied', 'senior-override'].map(type =>
    [type, seniorToolEvents(f.project, auditor.addr).filter(event => event.type === type).length]));
  const eventsBefore = countEvents();
  const after = [];
  for (const { pilot, args, patterns } of reads) {
    const result = await cliResult(cli(...args, '--json'));
    after.push({ pilot, ok: result.code === 0, matched: patterns.every(pattern => pattern.test(result.stdout ?? '')),
      denied: /senior-tool-denied/.test((result.stderr ?? '') + (result.stdout ?? '')) });
  }
  const eventsAfter = countEvents();
  for (const unsafe of ['../outside.txt', ':(glob)*']) {
    const result = await cliResult(cli('card', 'show', task, '--diff', unsafe, '--json'));
    assert.notEqual(result.code, 0, unsafe);
    assert.doesNotMatch(result.stdout ?? '', /Reviewed candidate source/);
  }
  const metrics = Object.fromEntries([...new Set(reads.map(item => item.pilot))].map(pilot => [pilot, {
    attempts: reads.filter(item => item.pilot === pilot).length,
    before: reads.filter((item, index) => item.pilot === pilot && before[index]).length,
    after: after.filter(item => item.pilot === pilot && item.denied).length,
  }]));
  assert.deepEqual({ metrics, after, newlyRecorded: eventsAfter, protectedAllowed: protectedBlocked.filter(value => !value).length }, {
    metrics: { 'pilot-2': { attempts: 2, before: 2, after: 0 }, 'pilot-cell': { attempts: 3, before: 3, after: 0 } },
    after: reads.map(({ pilot }) => ({ pilot, ok: true, matched: true, denied: false })),
    newlyRecorded: eventsBefore, protectedAllowed: 0,
  });
});

test('invariant [retry] STATE-GATE-1 records gate reject through the authorized Auditor and never grants the rejected candidate', async t => {
  const { f, d, leader, auditor, state } = await v2Fixture(t);
  const hashes = prepareGateCandidate(f);
  const gate = 'AUDITOR-RETURN';
  const packet = stateGateReceipt(f, leader, auditor, gate, hashes);
  delete packet.completion;
  publish(f.project, packet);
  await d.tick();
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const reason = 'Candidate acceptance evidence needs a rerun';
  const unauthorized = await cliResult(cli.as(leader.addr, 'gate', 'reject', gate, '--reason', reason, '--json'));
  const rejected = await cliResult(cli('gate', 'reject', gate, '--reason', reason, '--json'));
  const repeated = await cliResult(cli('gate', 'reject', gate, '--reason', reason, '--json'));
  const authorized = await gateAuthorization(d, leader, gate, hashes.candidate);
  const savedRejections = f.read('inbox/state.json').messages.filter(message => message.gateId === gate &&
    /^REJECT\b/.test(message.completion?.body ?? '') && message.completion.body.includes(reason));
  const persisted = Object.values(state().events).filter(item => item.gate === gate && item.kind === 'gate-authorization');
  assert.deepEqual({ denied: unauthorized.code !== 0, rejected: rejected.code, repeated: repeated.code,
    authorized: authorized.authorized === true, grants: persisted.length, rejections: savedRejections.length },
  { denied: true, rejected: 0, repeated: 0, authorized: false, grants: 0, rejections: 1 });
});

test('invariant [retry] STATE-GATE-1 gate pass uses the authorized Auditor receipt without admitting an unsigned gate through the legacy route', async t => {
  const { f, d, leader, auditor, superRole } = await v2Fixture(t);
  const hashes = prepareGateCandidate(f);
  const ready = stateGateReceipt(f, leader, auditor, 'AUDITOR-PASS', hashes);
  const pending = stateGateReceipt(f, leader, auditor, 'UNSIGNED', hashes);
  delete pending.completion;
  for (const packet of [ready, pending]) publish(f.project, packet);
  await d.tick();
  const cli = await cliFor(t, f, () => d, auditor.addr);
  const unsigned = await cliResult(cli.as(superRole.addr, 'notifications', '--gate-complete', pending.gateId, '--json'));
  const valid = await cliResult(cli('gate', 'pass', ready.gateId, '--candidate', hashes.candidate, '--json'));
  const wrongSha = await cliResult(cli('gate', 'pass', ready.gateId, '--candidate', hashes.base, '--json'));
  const rows = await todoRows(d);
  const history = (await d.handle('notifications', { history: true })).notifications;
  assert.deepEqual({
    valid: valid.code, wrongShaRejected: wrongSha.code !== 0, unsignedRejected: unsigned.code !== 0,
    unsignedClosed: history.some(event => event.type === 'gate-completed' && event.gate === pending.gateId),
    unsignedOpen: rows.some(row => row.subject === pending.gateId && row.resolvedAt == null),
  }, { valid: 0, wrongShaRejected: true, unsignedRejected: true, unsignedClosed: false, unsignedOpen: true });
});

test('same-card warm dispatch uses the newly selected global account', async t => {
  let timeStep = 0;
  const f = fixture(t, { now: () => Date.now() + timeStep });
  f.policy({ workers: { idleRetainMs: 1_200_000 }, delivery: { coalesceMs: 0 } });
  const table = join(f.project, 'accounts.json');
  const profiles = ['first', 'next'].map(accountRef => ({
    cli: 'codex', accountRef, configDir: join(f.project, accountRef), models: ['model'],
  }));
  const activate = codex => writeFileSync(table,
    JSON.stringify({ accounts: { profiles, activeProfiles: { codex } } }), { mode: 0o600 });
  const old = process.env.LOOM_ACCOUNTS_FILE;
  process.env.LOOM_ACCOUNTS_FILE = table;
  t.after(() => old === undefined ? Reflect.deleteProperty(process.env, 'LOOM_ACCOUNTS_FILE') : process.env.LOOM_ACCOUNTS_FILE = old);
  activate('first');
  const d = f.daemon();
  const { session: leader } = await f.spawn(d, 'leader', 'L');
  await d.tick();
  const spawn = () => f.spawn(d, 'worker', 'WARM-ACCOUNT', leader.addr, { prompt: 'HOLD worker' });
  const { session: first } = await spawn();
  await d.tick();
  f.sessions.get(leader.addr).finish('Dispatch ended.');

  async function release() {
    f.sessions.get(first.addr).context(60_000);
    f.sessions.get(first.addr).finish('DONE WARM-ACCOUNT');
    for (let i = 0; i < 4; i++) await d.tick();
    timeStep += 120_001;
    await d.tick();
    assert.equal((await d.handle('release', { target: first.addr }, leader.addr)).state, 'offline');
  }

  await release();
  const same = await spawn();
  assert.equal(same.dispatch, 'revived');
  assert.equal(same.session.sessionId, first.sessionId);
  await d.tick();
  await release();

  activate('next');
  const next = await spawn();
  assert.equal(next.dispatch, 'new');
  assert.notEqual(next.session.sessionId, first.sessionId);
  const accountDir = addr => f.read(`loomd/sessions/${addr}.json`).accountDir;
  assert.equal(accountDir(first.addr), profiles[0].configDir);
  assert.equal(accountDir(next.session.addr), profiles[1].configDir);
});
