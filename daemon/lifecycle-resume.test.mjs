import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile, spawnSync } from '../fixtures/test-process.mjs';
import { runGlobalAccounts } from '../cli/global-accounts.mjs';
import { accountEnvironment } from './worker-environment.mjs';
import { projectIndex, socketPath } from '../cli/project.mjs';
import { deliveryId, wireText } from '../inbox/message.mjs';
import { encodeClaudeProjectPaths } from '../adapters/claude/locate.mjs';
import { openNativeTui } from '../runtimes/tui/transport.mjs';
import { createSupervisor } from './supervisor.mjs';
import { createAgentState } from '../lib/agent-state/index.mjs';
import { agentStateDirectory } from './agent-status.mjs';
import { authorizeSocketCommand } from './socket-auth.mjs';
import { readGlobalRegistry, registerGlobalProject, resolveAccountDir, superHandoffPath } from './global-registry.mjs';
import { formatRecoverText, recoverAllProjects, recoverProject, requireSuperCaller } from './recover.mjs';
import { eventPath } from './io.mjs';
import { superUp } from './super-up.mjs';
import { roleCore, skillModules } from '../lib/role-skill.mjs';
import { estimateTokens } from '../lib/agent-memory/lib/token-budget.mjs';

const containsPrompt = (item, id) => item.id === id || item.input.includes(`--- 投递 ${id} ---`);

function restartFixture(t, extraOptions = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'loom-restart-'));
  const home = join(root, 'home');
  const globalDir = join(root, 'global');
  const project = join(root, 'proj-1');
  const worktree = join(project, 'wt-card');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const agyDir = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(agyDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(project, '.project'), { recursive: true, mode: 0o700 });
  mkdirSync(worktree, { recursive: true, mode: 0o700 });
  const env = {
    HOME: home,
    LOOM_GLOBAL_DIR: globalDir,
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(root, 'state'),
  };
  const savedEnv = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({
    accounts: { profiles: [{ cli: 'agy', accountRef: 'fixture-agy', configDir: agyDir, models: ['gemini-4-neon'], authAccount: 'fixture@example.test' }] },
    delivery: { coalesceMs: 0 },
    roles: {
      auditor: { preferred: [{ cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless' }] },
      leader: { maxActiveWorkers: 4, preferred: [{ cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless' }] },
      worker: { preferred: [{ cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium', mode: 'headless' }] },
    },
  }));
  writeFileSync(join(project, '.project', 'rulings.md'), '# R1: All Claude goes through CCP\n');

  const liveSessions = new Map();
  const prompts = [];
  const resumes = [];
  let hangNextResume = false;

  async function open(row, _, resume) {
    if (resume) {
      resumes.push({ addr: row.addr, sessionId: resume, cli: row.cli, model: row.model, cwd: row.cwd, hostGrant: row.hostGrant });
      if (hangNextResume) {
        hangNextResume = false;
        await new Promise(() => {});
      }
    }
    const id = resume ?? randomUUID();
    const transcript = join(project, `${id}.jsonl`);
    writeFileSync(transcript, '', { flag: 'a' });
    let seq = 0;
    let observer;
    let active;
    const session = {
      id,
      records: () => [],
      status: () => ({ value: active ? { kind: 'running', sinceSeq: active.sinceSeq, lastEventAt: active.at } : { kind: 'idle' } }),
      events: notify => { observer = notify; return () => { observer = undefined; }; },
      nativeSessionFile: async () => transcript,
      async dispose() { emit('exited'); },
      async prompt(input) {
        const inputId = deliveryId(input);
        const requestId = randomUUID();
        active = { input, inputId, sinceSeq: seq, spanId: randomUUID(), at: Date.now() };
        prompts.push({ addr: row.addr, id: inputId, input });
        emit('turn_started', { requestId, input });
        emit('turn_active', { inputId });
        if (!input.includes('HOLD')) {
          finish(row.role === 'worker' ? `DONE ${row.task}` : 'NOREPLY');
        }
        return { kind: 'accepted', requestId, seq: seq - 1 };
      },
      async abort() {
        emit('turn_ended', { outcome: { kind: 'aborted' } });
        active = undefined;
        return { kind: 'accepted', requestId: randomUUID(), seq: seq - 1 };
      },
    };
    function emit(kind, data = {}, receivedAt = Date.now()) {
      observer?.({ kind, ...data, agentPath: [], sessionId: id, seq: seq++, receivedAt, spanId: active?.spanId });
    }
    function finish(body, at = Date.now()) {
      const turn_id = active.spanId;
      const rows = [{ type: 'task_started', turn_id }, { type: 'task_complete', turn_id, last_agent_message: body }];
      appendFileSync(transcript, rows.map(payload => JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload }) + '\n').join(''));
      emit('text_delta', { phase: 'final_answer', text: body }, at);
      emit('turn_ended', { inputId: active.inputId, outcome: { kind: 'completed' } }, at);
      active = undefined;
    }
    function crash(at = Date.now()) {
      emit('exited', { code: 137 }, at);
    }
    liveSessions.set(row.addr, { session, finish, crash, emit });
    return session;
  }

  const startDaemon = (opts = {}) => {
    const sup = createSupervisor(project, {
      report: () => {}, externalNotification: async () => {},
      ...extraOptions, ...opts,
      sessionOptions: { open, ...extraOptions.sessionOptions, ...opts.sessionOptions },
    });
    return {
      ...sup,
      handle: (command, args = {}, caller, identity = { external: !caller }) => sup.handle(command, args, caller, identity),
    };
  };

  return {
    root, home, globalDir, project, worktree, env,
    startDaemon, liveSessions, prompts, resumes,
    hangNextResume: () => { hangNextResume = true; },
    read: part => JSON.parse(readFileSync(join(project, '.project', part), 'utf8')),
  };
}

test('full restart flow: loom up -> Super -> loom recover --all-projects -> project up -> resume Auditor -> Leader -> worker', async t => {
  const f = restartFixture(t);
  registerGlobalProject(f.project, { release: 'rel-v1', lastOnlineAt: Date.now() - 10_000, lastShutdown: 'abnormal' }, f.env);

  // Phase 1: Live project before reboot.
  let d = f.startDaemon();
  const { session: auditor } = await d.handle('spawn', {
    role: 'auditor', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start auditor',
  });
  const { session: leader } = await d.handle('spawn', {
    role: 'leader', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start leader',
  });
  // Issue host grant (uses=1) and spawn a host-tier worker in worktree.
  const grantRes = await d.handle('grant', {
    target: 'CARD-1', tier: 'host', reason: 'Need host access', uses: '1', ttl: '1h', write: [],
  });
  assert.ok(grantRes.handoffReminder && !grantRes.handoffReminder.includes('\n'));
  const { session: worker } = await d.handle('spawn', {
    role: 'worker', task: 'CARD-1', wave: 'W1', tier: 'host', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium',
    mode: 'headless', cwd: f.worktree, project: f.project, prompt: 'HOLD do card work',
  }, leader.addr);
  await d.tick();
  await d.tick();

  // Confirm initial turn delivered to leader, then hold leader and queue a follow-up before crash!
  const holdLeader = await d.handle('send', { target: leader.addr, text: 'HOLD active turn', mode: 'queue' });
  await d.tick();
  const queuedLeader = await d.handle('send', { target: leader.addr, text: 'Post-reboot task for leader', mode: 'queue' });
  const queuedWorker = await d.handle('send', { target: worker.addr, text: 'Post-reboot follow-up for worker', mode: 'queue' }, leader.addr);
  assert.ok(queuedLeader.deliveryId);
  assert.ok(queuedWorker.deliveryId);

  // Record a needs-decision notification before reboot.
  await d.handle('notifications', { decision: 'Approve migration path', kind: 'decision' }, leader.addr);

  // Simulate abrupt crash / reboot: all three sessions exit unexpectedly and daemon shuts down.
  f.liveSessions.get(auditor.addr).crash();
  f.liveSessions.get(leader.addr).crash();
  f.liveSessions.get(worker.addr).crash();
  await d.tick();
  await d.shutdown();

  // Verify host grant currently has 1 claim (0 remaining).
  const grantsBefore = f.read('loomd/host-grants.json').grants;
  assert.equal(grantsBefore[0].claims.length, 1);

  // Phase 2: After reboot -> loom up launches fresh Super (writes live.md with project + decision + unrecovered).
  const superLaunch = await superUp({ fresh: true, cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', cwd: f.home }, {
    env: f.env, herdrOptional: true,
    launcher: async () => ({ hcAddress: 't-super', sessionId: randomUUID(), ready: true }),
  });
  assert.equal(superLaunch.ok, true);
  assert.equal(superLaunch.action, 'fresh');
  assert.ok(superLaunch.live.text.includes('proj-1'));
  assert.equal(readGlobalRegistry(f.env).super.hcAddress, 't-super');

  // Phase 3: Super runs loom recover --all-projects (read-only, Super-only).
  assert.throws(() => requireSuperCaller({ LOOM_ADDR: leader.addr, LOOM_PROJECT: f.project }, f.project), { code: 'forbidden' });
  assert.throws(() => requireSuperCaller({}, f.project), { code: 'forbidden' });
  assert.doesNotThrow(() => requireSuperCaller({ ...f.env, LOOM_EXTERNAL_SUPER: '1' }, f.project));

  const recovered = await recoverAllProjects({ env: f.env, checkDaemon: async () => false });
  assert.equal(recovered.projects.length, 1);
  const items = recovered.projects[0].sessions;
  assert.deepEqual(items.map(item => item.role), ['auditor', 'leader', 'worker']);
  const leaderItem = items.find(item => item.addr === leader.addr);
  const workerItem = items.find(item => item.addr === worker.addr);
  assert.equal(leaderItem.sessionId, leader.sessionId);
  assert.ok(leaderItem.pendingDeliveries >= 1);
  assert.equal(leaderItem.nativeResume.supported, true);
  assert.equal(workerItem.task, 'CARD-1');
  assert.equal(workerItem.worktree, f.worktree);
  assert.equal(workerItem.workerTier, 'host');
  assert.equal(workerItem.hasHostGrant, true);

  // Phase 4: Super starts project daemon (`loom project up`), then resumes Auditor -> Leader -> worker.
  d = f.startDaemon();
  t.after(() => d.shutdown());

  // Non-super cannot call resume or recover via RPC.
  assert.throws(() => authorizeSocketCommand('resume', { target: auditor.addr }, { role: 'leader' }), { code: 'forbidden' });
  assert.throws(() => authorizeSocketCommand('recover', {}, { role: 'auditor' }), { code: 'forbidden' });
  assert.doesNotThrow(() => authorizeSocketCommand('resume', { target: auditor.addr }, { role: 'super' }));

  const promptsBeforeResume = f.prompts.length;

  // Resume Auditor -> Leader -> Worker.
  const rAuditor = await d.handle('resume', { target: auditor.addr });
  assert.equal(rAuditor.resumed, true);
  assert.equal(rAuditor.session.addr, auditor.addr);
  assert.equal(rAuditor.session.sessionId, auditor.sessionId);
  assert.equal(rAuditor.session.endedAt, null);

  const rLeader = await d.handle('resume', { target: leader.addr });
  assert.equal(rLeader.resumed, true);
  assert.equal(rLeader.session.addr, leader.addr);
  assert.ok(rLeader.replayedDeliveries.includes(queuedLeader.deliveryId));
  assert.ok(!rLeader.replayedDeliveries.includes(holdLeader.deliveryId));

  const rWorker = await d.handle('resume', { target: worker.addr });
  assert.equal(rWorker.resumed, true);
  assert.equal(rWorker.session.addr, worker.addr);
  assert.equal(rWorker.session.task, 'CARD-1');
  assert.equal(rWorker.session.cwd, f.worktree);
  assert.equal(rWorker.hostGrantPreserved, true);
  assert.ok(rWorker.replayedDeliveries.includes(queuedWorker.deliveryId));

  // Verify host grant was NOT re-debited!
  const grantsAfter = f.read('loomd/host-grants.json').grants;
  assert.equal(grantsAfter[0].claims.length, 1);

  // Tick so replayed deliveries land on resumed sessions, without duplicating already-received messages.
  await d.tick();
  await d.tick();
  const replayedPrompts = f.prompts.slice(promptsBeforeResume);
  assert.equal(replayedPrompts.filter(item => containsPrompt(item, queuedLeader.deliveryId)).length, 1);
  assert.equal(replayedPrompts.filter(item => containsPrompt(item, queuedWorker.deliveryId)).length, 1);
  assert.equal(replayedPrompts.filter(item => containsPrompt(item, holdLeader.deliveryId)).length, 0);
  // Original startup prompt (firstId) must NOT be replayed on resume!
  const firstIds = [auditor, leader, worker].map(row => f.read(`loomd/sessions/${row.addr}.json`).firstId);
  for (const id of firstIds) assert.equal(replayedPrompts.filter(item => containsPrompt(item, id)).length, 0);
});

test('loom resume enforces CLI/model/accountDir verification, 120s timeout abort, unsupported CLI hint, and native Claude rejection', async t => {
  const f = restartFixture(t);
  writeFileSync(join(f.project, '.project', 'policy.json'), JSON.stringify({
    accounts: f.read('policy.json').accounts,
    preferred: [
      { cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless' },
      { cli: 'agy', model: 'gemini-4-neon', effort: 'high', mode: 'headless' },
      { cli: 'claude', model: 'claude-opus-5-5', effort: 'high', mode: 'headless' },
      { cli: 'opencode', model: 'deepseek/deepseek-flash', effort: 'high', mode: 'headless' },
    ],
    deny: [],
  }));
  const d = f.startDaemon();
  t.after(() => d.shutdown());

  const { session: codex } = await d.handle('spawn', {
    role: 'leader', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start',
  });
  await d.tick();
  f.liveSessions.get(codex.addr).crash();
  await d.tick();

  // Mismatch checks reject cleanly before launch.
  await assert.rejects(d.handle('resume', { target: codex.addr, cli: 'agy' }), { code: 'resume-mismatch' });
  await assert.rejects(d.handle('resume', { target: codex.addr, model: 'wrong-model' }), { code: 'resume-mismatch' });
  await assert.rejects(d.handle('resume', { target: codex.addr, accountDir: '/tmp/other-account' }), { code: 'resume-mismatch' });

  // Timeout aborts launch and leaves session ended.
  f.hangNextResume();
  await assert.rejects(d.handle('resume', { target: codex.addr, timeoutMs: 40 }), { code: 'resume-timeout' });
  assert.notEqual(projectIndex(f.project).query({ addr: codex.addr })[0].endedAt, null);

  // Unsupported fixed version (e.g. agy 1.4.0) reports "无法原生续接" + fresh handoff command.
  const { session: agy } = await d.handle('spawn', {
    role: 'auditor', cli: 'agy', model: 'gemini-4-neon', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start agy',
  });
  await d.tick();
  f.liveSessions.get(agy.addr).crash();
  await d.tick();
  await assert.rejects(
    d.handle('resume', { target: agy.addr, cliVersion: '1.4.0' }),
    error => error.code === 'resume-unsupported' && /无法原生续接/.test(error.message) && /loom spawn auditor/.test(error.freshCommand ?? error.message),
  );

  // A native Claude override must still be rejected before launch.
  const { session: claudeRow } = await d.handle('spawn', {
    role: 'worker', task: 'CLAUDE-T', wave: 'W1', cli: 'claude', model: 'claude-opus-5-5', effort: 'high',
    mode: 'headless', cwd: f.project, project: f.project, prompt: 'HOLD',
  }, codex.addr);
  await d.tick();
  f.liveSessions.get(claudeRow.addr).crash();
  await d.tick();

  const resumesBefore = f.resumes.length;
  await assert.rejects(d.handle('resume', { target: claudeRow.addr, entry: join(f.home, '.local/share/claude/versions/2.1.331') }),
    { code: 'ccp-required' });
  assert.equal(f.resumes.length, resumesBefore);
});

async function claudeResumeFixture(t, { eligible = false, registered = false } = {}) {
  const f = restartFixture(t);
  const model = 'claude-sonnet-5-5';
  writeFileSync(join(f.project, '.project', 'policy.json'), JSON.stringify({
    preferred: [{ cli: 'claude', model, effort: 'high', mode: 'tui' }],
  }));
  const slots = ['a', 'b'].map(accountRef => ({
    cli: 'claude', accountRef, configDir: accountRef === 'a' ? f.env.CLAUDE_CONFIG_DIR : join(f.home, accountRef),
    models: [model], expectedEmail: accountRef + '@example.test',
  }));
  const setIdentity = (slot, email, accountUuid = slot.accountRef) =>
    writeFileSync(join(slot.configDir, 'status-fixture'), JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email, accountUuid }));
  if (registered) {
    const table = join(f.home, 'accounts.json');
    const previous = process.env.LOOM_ACCOUNTS_FILE;
    process.env.LOOM_ACCOUNTS_FILE = table;
    t.after(() => {
      if (previous === undefined) delete process.env.LOOM_ACCOUNTS_FILE;
      else process.env.LOOM_ACCOUNTS_FILE = previous;
    });
    for (const slot of slots) {
      mkdirSync(slot.configDir, { recursive: true });
      setIdentity(slot, slot.expectedEmail);
    }
    writeFileSync(table, JSON.stringify({ accounts: { profiles: slots, activeProfiles: { claude: 'a' } } }), { mode: 0o600 });
  }
  const entry = join(f.home, '.local/bin/claude');
  const native = join(f.home, '.local/share/claude/versions/2.1.331');
  const nativeLaunched = join(f.root, 'native-launched');
  for (const executable of [entry, native]) mkdirSync(dirname(executable), { recursive: true });
  writeFileSync(entry, `#!/bin/sh
if [ "$1" = --version ]; then echo "2.1.331 (Claude Code)"
elif [ "$*" = "auth status --json" ] && [ "$CLAUDE_CONFIG_DIR" = "$CLAUDE_SECURESTORAGE_CONFIG_DIR" ]; then
  /bin/cat "$CLAUDE_CONFIG_DIR/status-fixture"
else exit 97; fi
`, { mode: 0o700 });
  writeFileSync(native, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(nativeLaunched)}, '1');
process.exit(98);
`, { mode: 0o700 });

  const launches = [];
  const requests = [];
  const replies = new Map();
  let sessionId = randomUUID();
  const [encoded] = encodeClaudeProjectPaths(f.project);
  let transcript = join(f.env.CLAUDE_CONFIG_DIR, 'projects', encoded, sessionId + '.jsonl');
  const recordTurn = (prompt, reply = 'NOREPLY') => {
    const timestamp = new Date().toISOString();
    const records = [
      { type: 'user', uuid: randomUUID(), message: { role: 'user', content: prompt } },
      { type: 'assistant', uuid: randomUUID(), message: { id: randomUUID(), role: 'assistant', model,
        content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 5 } } },
      { type: 'system', subtype: 'turn_duration', uuid: randomUUID(), durationMs: 40 },
    ];
    mkdirSync(dirname(transcript), { recursive: true });
    appendFileSync(transcript, records.map(record => JSON.stringify({ ...record, sessionId, timestamp, cwd: f.project, version: '2.1.331' }) + '\n').join(''));
  };
  if (eligible && !registered) recordTurn('Verified previous business work.');
  const idleScreen = readFileSync(new URL('../adapters/claude/fixtures/live-idle.txt', import.meta.url), 'utf8');
  mkdirSync(join(f.project, '.project/relay/events'), { recursive: true });
  const paneFile = join(f.root, 'pane.json');
  const argvFile = join(f.root, 'argv.json');
  const fakeHc = join(f.root, 'hc');
  // Exercise the real launcher while the terminal fixture records argv and owns delivery.
  writeFileSync(fakeHc, `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const [command, ...args] = process.argv.slice(2);
if (command === 'run') writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(args.slice(args.indexOf('--') + 1)));
else if (command !== 'get') process.exit(2);
process.stdout.write(readFileSync(${JSON.stringify(paneFile)}));
`, { mode: 0o700 });

  let pane;
  let owner;
  function nativeEvent(hook_event_name, fields = {}) {
    appendFileSync(eventPath(f.project, owner), JSON.stringify({
      hook_event_name, session_id: sessionId, cwd: f.project, receivedAt: Date.now(), ...fields,
    }) + '\n');
  }
  const table = createAgentState({ directory: agentStateDirectory(f.project), hc: false });
  let turn = 0;
  const agentState = { ...table, hcOnline: () => true, lookup(address) {
    if (address !== pane?.address) return table.lookup(address);
    if (pane.state !== 'live') return;
    return { address, loomAddr: owner, cli: 'claude', source: 'hc', created: pane.created_ms, pid: pane.pid, sessionId,
      state: 'idle', turn, seq: turn, since: pane.created_ms, observedAt: Date.now() };
  }, readReply(address, criteria) {
    if (address !== pane?.address || criteria.sessionId !== sessionId || criteria.path !== transcript) return;
    const found = replies.get(criteria.inputId);
    return found && { ...found, turnId: criteria.nativeTurn, sessionId };
  } };
  const d = f.startDaemon({ sessionOptions: {
    agentState,
    async openPane(job, row) {
      const name = `fixture-${launches.length + 1}`;
      pane = { address: `t${launches.length + 1}`, name, cwd: row.cwd, state: 'live',
        created_ms: Date.now(), pid: process.pid, status: { state: 'idle' } };
      writeFileSync(paneFile, JSON.stringify(pane));
      const host = await openNativeTui({
        cli: row.cli, cwd: row.cwd, model: row.model, effort: row.effort, name, hcCommand: fakeHc,
        stateDir: join(f.root, 'pty'), resume: job.resumeNativeId,
        ...(registered && { env: accountEnvironment('claude', job.account) }), previous: { transport: 'plain-hc' },
      });
      if (registered && !job.resumeNativeId) {
        sessionId = host.sessionId;
        transcript = join(job.account.configDir, 'projects', encoded, sessionId + '.jsonl');
        if (eligible) recordTurn('Verified previous business work.');
      }
      launches.push(JSON.parse(readFileSync(argvFile, 'utf8')));
      owner = row.addr;
      nativeEvent('SessionStart', eligible ? { transcript_path: transcript } : {});
      return { terminal: await host.status(), nativeId: host.sessionId };
    },
    async getPane() { return pane; },
    async callHc(command, _address, prompt) {
      if (command === 'get') return pane;
      if (command === 'read') return { how: 'screen', complete: true, text: idleScreen };
      assert.equal(command, 'send');
      const id = deliveryId(prompt);
      turn++;
      requests.push(id);
      nativeEvent('UserPromptSubmit', { prompt, prompt_id: id });
      const proof = prompt.split('\n').filter(line => /^(?:HEAD|Branch|Base SHA|WIP|Rulings|ruleVersion|rulingsVersion): /.test(line));
      const reply = proof.length ? ['DONE Verified recovery work.', ...proof].join('\n') : 'NOREPLY';
      const inputId = /\[agent-delivery:([a-f0-9-]+)\]$/.exec(prompt)?.[1];
      if (inputId) replies.set(inputId, { text: reply, at: Date.now() });
      if (eligible) recordTurn(prompt, reply);
      nativeEvent('Stop', { prompt_id: id, last_assistant_message: reply });
      return { ok: true };
    },
  } });
  t.after(() => d.shutdown());

  const { session } = await d.handle('spawn', { role: 'auditor', cwd: f.project,
    ...(registered ? { prompt: 'Continue reviewing the fixture.' } : { 'resume-session': sessionId }) });
  assert.equal(session.sessionId, sessionId);
  const stop = async () => {
    pane.state = 'finished';
    pane.finished_ms = Date.now();
    await d.tick();
    assert.ok(projectIndex(f.project).query({ addr: session.addr })[0].endedAt);
  };
  return { ...f, d, session, entry, native, nativeLaunched, launches, requests, stop, slots, setIdentity };
}

async function resumeCli(t, f) {
  const server = createServer(socket => socket.once('data', async body => {
    const { command, args } = JSON.parse(body);
    try {
      socket.end(JSON.stringify({ ok: true, ...await f.d.handle(command, args) }));
    } catch ({ code, message }) {
      socket.end(JSON.stringify({ ok: false, error: { code, message } }));
    }
  })).listen(socketPath(f.project));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const loomBin = fileURLToPath(new URL('../bin/loom', import.meta.url));
  return async (command, ...options) => {
    const args = [loomBin, ...command, f.session.addr, '--project', f.project, '--json', ...options];
    try {
      const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: f.project, timeout: 10_000 });
      return { status: 0, body: JSON.parse(stdout) };
    } catch (error) {
      assert.equal(typeof error.code, 'number', error.stderr || error.message);
      return { status: error.code, body: JSON.parse(error.stdout) };
    }
  };
}

for (const command of [['resume'], ['role', 'resume']]) {
  test(`invariant [egress] loom ${command.join(' ')} uses the same Claude CCP launch as spawn --resume-session`, async t => {
    const f = await claudeResumeFixture(t, { eligible: true });
    const run = await resumeCli(t, f);
    await f.stop();

    const rejected = await run(command, '--entry', f.native);
    assert.notEqual(rejected.status, 0);
    assert.equal(rejected.body.error?.code, 'ccp-required');
    assert.equal(f.launches.length, 1, 'a direct native executable must not reach terminal launch');
    assert.equal(existsSync(f.nativeLaunched), false);
    const spawnArgv = f.launches[0].slice(f.launches[0].indexOf(f.entry));
    assert.equal(spawnArgv[0], f.entry);
    assert.equal(spawnArgv[spawnArgv.indexOf('--resume') + 1], f.session.sessionId);

    const { status, body: resumed } = await run(command);
    assert.equal(status, 0, resumed.error?.message);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.session.addr, f.session.addr);
    assert.equal(resumed.session.sessionId, f.session.sessionId);
    assert.equal(resumed.session.endedAt, null);
    assert.equal(f.launches.length, 2);
    const resumeArgv = f.launches[1].slice(f.launches[1].indexOf(f.entry));
    assert.deepEqual(resumeArgv, spawnArgv);
    await f.d.tick();
    assert.equal(existsSync(f.nativeLaunched), false);
    assert.deepEqual(f.requests, [], 'opening the resumed session does not submit a prompt');
  });
}

test('recover keeps pending and unfinished work and lists settled history with --all', async t => {
  const f = restartFixture(t);
  const runtime = join(f.project, '.project', 'loomd');
  mkdirSync(join(runtime, 'sessions'), { recursive: true });
  mkdirSync(join(f.project, '.project', 'inbox'));
  const stopped = { stopping: true };
  const closed = { ...stopped, closed: { reason: 'gate-approved' } };
  for (const [addr, role, job] of [
    ['settled-leader', 'leader', stopped], ['open-card-leader', 'leader', stopped], ['pending-auditor', 'auditor', stopped],
    ['closed-worker', 'worker', closed], ['pending-worker', 'worker', closed],
    ['open-worker', 'worker', stopped], ['interrupted-worker', 'worker', { exit: { code: 137 } }],
  ]) {
    projectIndex(f.project).register({ addr, project: f.project, role, cli: 'codex', backend: 'headless',
      startedAt: 1, endedAt: 2, ...(role === 'worker' && { task: addr }),
      ...(addr === 'open-worker' && { parent: 'open-card-leader' }) });
    writeFileSync(join(runtime, 'sessions', `${addr}.json`), JSON.stringify(job));
  }
  writeFileSync(join(f.project, '.project', 'inbox', 'state.json'), JSON.stringify({ messages:
    ['pending-auditor', 'pending-worker'].map(addr => ({ target: { addr }, phase: 'target-ended' })) }));
  registerGlobalProject(f.project, {}, f.env);
  const otherProject = join(f.root, 'proj-2');
  mkdirSync(otherProject);
  registerGlobalProject(otherProject, {}, f.env);
  const cli = new URL('../bin/loom', import.meta.url);
  const lookup = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [fileURLToPath(cli), 'project',
    'recover', ...args, '--json'], { env: { ...f.env, LOOM_EXTERNAL_SUPER: '1' } })).stdout);
  const list = report => report.sessions.map(item => item.addr);
  assert.deepEqual(list(await lookup('--project', f.project)),
    ['pending-auditor', 'open-card-leader', 'interrupted-worker', 'open-worker', 'pending-worker']);
  const all = await lookup('--all-projects', '--all');
  assert.deepEqual(all.projects.map(item => item.project), [f.project, otherProject]);
  assert.deepEqual(list(all.projects[0]),
    ['pending-auditor', 'open-card-leader', 'settled-leader', 'closed-worker', 'interrupted-worker', 'open-worker', 'pending-worker']);
});

test('recover advertises native Claude resume through CCP without the obsolete CCP-ROUTE-1 hint', async t => {
  const f = await claudeResumeFixture(t, { eligible: true });
  await f.stop();
  const report = await recoverProject(f.project, { checkDaemon: async () => false });
  const recovered = report.sessions.find(item => item.addr === f.session.addr);
  assert.equal(recovered?.sessionId, f.session.sessionId);
  const formatted = formatRecoverText(report);
  assert.doesNotMatch(formatted, /CCP-ROUTE-1|尚未交付|not yet delivered/i);
  assert.equal(recovered.nativeResume.supported, true);
  assert.equal(recovered.nativeResume.viaCcp, true);
  assert.doesNotMatch(recovered.nativeResume.reason ?? '', /尚未交付|not yet delivered/i);
  assert.match(recovered.nativeResume.resumeCommand, /^loom (?:role )?resume /);
  assert.ok(formatted.includes(recovered.nativeResume.resumeCommand));
});

test('invariant [idempotency] repeated Claude resume delivers pending messages once with zero extra model requests', async t => {
  const f = await claudeResumeFixture(t, { eligible: true });
  const { d, session: { addr } } = f;
  const confirmed = await d.handle('send', { target: addr, text: 'Confirmed before exit', mode: 'queue' });
  await d.tick();
  await d.tick();
  assert.deepEqual(f.requests, [confirmed.deliveryId]);
  assert.ok(f.read('inbox/state.json').messages.find(item => item.id === confirmed.deliveryId)?.received);

  const pending = await d.handle('send', { target: addr, text: 'Pending at exit', mode: 'queue' });
  await f.stop();
  assert.deepEqual(f.requests, [confirmed.deliveryId], 'the second message is pending when the session exits');
  const resume = () => d.handle('resume', { target: addr });
  const first = await resume();
  assert.deepEqual(first.replayedDeliveries, [pending.deliveryId]);
  await d.tick();
  await d.tick();
  assert.deepEqual(f.requests, [confirmed.deliveryId, pending.deliveryId], 'one native submission per message');
  assert.ok(f.read('inbox/state.json').messages.find(item => item.id === pending.deliveryId)?.received);

  await f.stop();
  const second = await resume();
  assert.deepEqual(second.replayedDeliveries, []);
  await d.tick();
  await d.tick();
  assert.deepEqual(f.requests, [confirmed.deliveryId, pending.deliveryId], 'no prompts are submitted again');
});

test('Super handoff reminders attach a single line after rulings and before session close without extra requests', async t => {
  const f = restartFixture(t);
  const d = f.startDaemon();
  t.after(() => d.shutdown());
  const { session: leader } = await d.handle('spawn', {
    role: 'leader', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start',
  });
  const { session: superSession } = await d.handle('spawn', {
    role: 'super', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start super',
  });
  await d.tick();

  // Super ruling send attaches one-line handoffReminder.
  const sendRes = await d.handle('send', { target: leader.addr, text: '裁决：按新方案执行。', mode: 'queue' });
  assert.ok(sendRes.handoffReminder && !sendRes.handoffReminder.includes('\n'));
  assert.ok(sendRes.handoffReminder.includes(superHandoffPath(f.env)));

  // Taking a needs-decision notification attaches handoffReminder.
  await d.handle('notifications', { decision: 'Choose A or B', kind: 'decision' }, leader.addr);
  const taken = await d.handle('notifications', { take: true });
  assert.ok(taken.handoffReminder && !taken.handoffReminder.includes('\n'));

  // Stopping Super session attaches handoffReminder and marks cleanExit in global.json.
  const stopped = await d.handle('stop', { target: superSession.addr });
  assert.ok(stopped.handoffReminder && !stopped.handoffReminder.includes('\n'));
  assert.equal(readGlobalRegistry(f.env).super.cleanExit, true);
});

test('Super skill links to the documented restart/recovery steps', () => {
  const index = readFileSync(new URL('../skills/loom/SKILL.md', import.meta.url), 'utf8');
  assert.match(index, /roles\/super\.md/);
  assert.match(roleCore('super'), /references\/role-quickref\.md/);
  const guide = readFileSync(new URL('../skills/loom/references/role-quickref.md', import.meta.url), 'utf8');
  const recovery = guide.match(/^### 中断与恢复\n([\s\S]*?)^### /m);
  assert.ok(recovery);
  assert.match(recovery[1], /`loom up`/);
  assert.match(recovery[1], /"\$LOOM_BIN" project recover/);
  assert.match(recovery[1], /"\$LOOM_BIN" project up/);
  assert.match(recovery[1], /"\$LOOM_BIN" role resume/);
  assert.match(recovery[1], /handoff\.md/);
});

test('invariant [egress] ROLE-TEXT-1 startup, native resume and compaction use existing deliveries', async t => {
  const f = restartFixture(t);
  const d = f.startDaemon();
  t.after(d.shutdown);
  const { session: leader, deliveryId: startup } = await d.handle('spawn', {
    role: 'leader', cwd: f.project, project: f.project, cli: 'codex',
    model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', prompt: 'Start the project',
  });
  const startupVersion = f.read(`loomd/sessions/${leader.addr}.json`).roleSkillVersion;
  await d.tick();
  const wake = async text => {
    const { id } = await d.handle('send', { target: leader.addr, text, mode: 'queue' });
    await d.tick();
    await d.tick();
    return id;
  };
  f.liveSessions.get(leader.addr).crash();
  await d.tick();
  await d.handle('resume', { target: leader.addr });
  const resumed = await wake('Continue the original project');
  const { emit } = f.liveSessions.get(leader.addr);
  emit('compaction_started');
  emit('compaction_ended', { outcome: 'completed' });
  await d.tick();
  const compacted = await wake('Review the next card after compaction');
  const ordinary = await wake('Review the following card');
  assert.deepEqual(f.prompts.map(item => item.id), [startup, resumed, compacted, ordinary]);

  const core = roleCore('leader');
  const postCompaction = skillModules(['post-compaction']).text;
  const sizes = f.prompts.map(({ input }) => {
    const cores = input.split(core).length - 1;
    const modules = input.split(postCompaction).length - 1;
    assert.ok(cores <= 1, 'A single delivery can carry at most one role core.');
    const injected = [cores && core, modules && postCompaction].filter(Boolean).join('\n\n');
    return { cores, modules, bytes: Buffer.byteLength(injected), tokens: estimateTokens(injected) };
  });
  assert.equal(sizes[0].cores, 1);
  assert.deepEqual(sizes.map(size => size.modules), [0, 0, 1, 0]);
  const average = field => sizes.reduce((sum, size) => sum + size[field], 0) / sizes.length;
  const perTurn = { bytes: average('bytes'), tokens: average('tokens') };
  // The approved ROLE-RULES-1 refresh adds one baseline Leader core and its
  // separator. Keep the previous allowance for the startup and module.
  const limit = { bytes: (2550 + 236) * 11 / 40 + (2567 + 2) / 4,
    tokens: (866 + 83) * 11 / 40 + (868 + 2) / 4 };
  t.diagnostic(JSON.stringify({ startup: sizes[0], perTurn, limit }));
  assert.ok(startupVersion > 2, 'Startup must record a rule version newer than CLI-CONSOLIDATE-1.');
  assert.ok(perTurn.bytes <= limit.bytes && perTurn.tokens <= limit.tokens, 'Mean role guidance injection exceeds its budget.');
});

test('invariant [idempotency] repeated resume never duplicates delivered messages and rejects expired host grants', async t => {
  let offset = 0;
  const f = restartFixture(t, { now: () => Date.now() + offset });
  const d = f.startDaemon();
  t.after(() => d.shutdown());

  const { session: leader } = await d.handle('spawn', {
    role: 'leader', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start leader',
  });
  await d.handle('grant', { target: 'EXP-1', tier: 'host', reason: 'Short TTL', uses: '1', ttl: '10s', write: [] });
  const { session: worker } = await d.handle('spawn', {
    role: 'worker', task: 'EXP-1', wave: 'W1', tier: 'host', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium',
    mode: 'headless', cwd: f.worktree, project: f.project, prompt: 'HOLD card',
  }, leader.addr);
  await d.tick();

  // Deliver one message and confirm it completes, then queue another, then crash twice.
  const firstMsg = await d.handle('send', { target: leader.addr, text: 'Completed before crash', mode: 'queue' });
  await d.tick();
  const secondMsg = await d.handle('send', { target: leader.addr, text: 'HOLD active before crash', mode: 'queue' });
  await d.tick();
  const thirdMsg = await d.handle('send', { target: leader.addr, text: 'Pending across crash', mode: 'queue' });
  f.liveSessions.get(leader.addr).crash();
  f.liveSessions.get(worker.addr).crash();
  await d.tick();

  const resumed1 = await d.handle('resume', { target: leader.addr });
  assert.ok(resumed1.replayedDeliveries.includes(thirdMsg.deliveryId));
  assert.ok(!resumed1.replayedDeliveries.includes(firstMsg.deliveryId));
  assert.ok(!resumed1.replayedDeliveries.includes(secondMsg.deliveryId));
  await d.tick();
  await d.tick();
  assert.equal(f.prompts.filter(item => containsPrompt(item, firstMsg.deliveryId)).length, 1);
  assert.equal(f.prompts.filter(item => containsPrompt(item, secondMsg.deliveryId)).length, 1);
  assert.equal(f.prompts.filter(item => containsPrompt(item, thirdMsg.deliveryId)).length, 1);

  // Second crash & resume: nothing already delivered is replayed.
  f.liveSessions.get(leader.addr).crash();
  await d.tick();
  const resumed2 = await d.handle('resume', { target: leader.addr });
  assert.deepEqual(resumed2.replayedDeliveries, []);
  await d.tick();
  assert.equal(f.prompts.filter(item => containsPrompt(item, thirdMsg.deliveryId)).length, 1);

  // Advance past host grant TTL -> resuming expired host worker is rejected.
  offset = 20_000;
  await assert.rejects(d.handle('resume', { target: worker.addr }), { code: 'host-grant-expired' });
});

test('TUI Codex resume passes original sessionId and CODEX_HOME to openPane and rejects OpenCode TUI resume', async t => {
  const f = restartFixture(t);
  writeFileSync(join(f.project, '.project', 'policy.json'), JSON.stringify({
    preferred: [
      { cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'tui' },
      { cli: 'opencode', model: 'deepseek/deepseek-flash', effort: 'high', mode: 'tui' },
    ],
    deny: [],
  }));
  const opened = [];
  const panes = new Map();
  let seq = 0;
  const openPane = async (job, row) => {
    opened.push({ addr: row.addr, cli: row.cli, resumeNativeId: job.resumeNativeId, accountDir: job.accountDir });
    const address = `t${++seq}`;
    const nativeId = job.resumeNativeId ?? randomUUID();
    const terminal = { address, name: `pane-${seq}`, cwd: row.cwd, state: 'live', created_ms: Date.now(), pid: 5000 + seq, status_ms: Date.now() };
    panes.set(row.addr, terminal);
    return { terminal, nativeId };
  };
  const getPane = async (_job, row) => panes.get(row.addr);
  const callHc = async (cmd, target) => {
    const entry = [...panes.values()].find(pane => pane.address === target || pane.name === target);
    if (cmd === 'read') return { text: '› \n', turn: 1, state: entry?.state ?? 'finished' };
    return entry ?? { state: 'finished' };
  };

  const fakeOpencode = join(f.root, 'opencode');
  writeFileSync(fakeOpencode, `#!${process.execPath}
const idx = process.argv.indexOf('export');
console.log(JSON.stringify({ info: { id: process.argv[idx + 1] }, messages: [] }));
`, { mode: 0o700 });
  const prevOpencode = process.env.LOOM_OPENCODE_BIN;
  process.env.LOOM_OPENCODE_BIN = fakeOpencode;
  t.after(() => {
    if (prevOpencode === undefined) delete process.env.LOOM_OPENCODE_BIN;
    else process.env.LOOM_OPENCODE_BIN = prevOpencode;
  });

  const d = f.startDaemon({ sessionOptions: { openPane, getPane, callHc, exportOpenCode: async () => ({ events: [] }) } });
  t.after(() => d.shutdown());

  const { session: codexTui, deliveryId: firstId } = await d.handle('spawn', {
    role: 'leader', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'tui', cwd: f.project, project: f.project, prompt: 'start tui',
  });
  const { session: opencodeTui } = await d.handle('spawn', {
    role: 'auditor', cli: 'opencode', model: 'deepseek/deepseek-flash', effort: 'high', mode: 'tui', cwd: f.project, project: f.project, prompt: 'start opencode',
  });
  // OpenCode TUI sets plannedNativeId; simulate SessionStart so sessionId is persisted in index before crash.
  const openJob = f.read(`loomd/sessions/${opencodeTui.addr}.json`);
  projectIndex(f.project).update(opencodeTui.addr, { sessionId: openJob.plannedNativeId });
  await d.tick();

  // Native acceptance can precede the first durable inbox receipt.
  const hook = fileURLToPath(new URL('../adapters/codex/hook-capture.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [hook, eventPath(f.project, codexTui.addr)], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: codexTui.sessionId,
      cwd: codexTui.cwd, prompt: wireText(firstId, 'start tui') }),
  });
  assert.equal(result.status, 0);

  // Crash both TUI panes.
  panes.get(codexTui.addr).state = 'finished';
  panes.get(codexTui.addr).finished_ms = Date.now();
  panes.get(opencodeTui.addr).state = 'finished';
  panes.get(opencodeTui.addr).finished_ms = Date.now();
  await d.tick();

  // Codex TUI resumes with original sessionId and CODEX_HOME accountDir.
  const resumed = await d.handle('resume', { target: codexTui.addr });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.session.sessionId, codexTui.sessionId);
  assert.ok(resumed.deduplicatedDeliveries.includes(firstId));
  assert.ok(!resumed.replayedDeliveries.includes(firstId));
  const resumeCall = opened.find(item => item.addr === codexTui.addr && item.resumeNativeId);
  assert.ok(resumeCall);
  assert.equal(resumeCall.resumeNativeId, codexTui.sessionId);
  assert.equal(resumeCall.accountDir, resolveAccountDir('codex', f.env));

  // OpenCode 2.3.0 TUI reports "无法原生续接" and provides a fresh-with-handoff command.
  await assert.rejects(
    d.handle('resume', { target: opencodeTui.addr }),
    error => error.code === 'resume-unsupported' && /无法原生续接/.test(error.message) && /loom spawn auditor/.test(error.freshCommand ?? error.message),
  );
});

test('CLI loom project up, deprecated loom up --project, loom recover, and loom super --close work end-to-end', async t => {
  const f = restartFixture(t);
  const loomBin = fileURLToPath(new URL('../bin/loom', import.meta.url));
  const runLoom = (args, extraEnv = {}) => spawnSync(process.execPath, [loomBin, ...args], {
    cwd: f.project,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, ...f.env, LOOM_HERDR_LAYOUT: '0', ...extraEnv },
  });

  // 1. loom project up DIR starts loomd and registers project in global.json.
  const up = runLoom(['project', 'up', f.project], { LOOM_EXTERNAL_SUPER: '1' });
  assert.equal(up.status, 0, up.stderr || up.stdout);
  const upJson = JSON.parse(up.stdout);
  assert.equal(upJson.ok, true);
  assert.equal(upJson.project, f.project);
  assert.equal(readGlobalRegistry(f.env).projects.some(item => item.dir === f.project && item.lastShutdown === 'abnormal'), true);

  // 2. The legacy spelling keeps the same receipt in non-interactive scripts.
  const legacy = runLoom(['up', '--project', f.project], { LOOM_EXTERNAL_SUPER: '1' });
  assert.equal(legacy.status, 0, legacy.stderr || legacy.stdout);
  assert.equal(legacy.stderr, '');
  assert.equal(legacy.stdout, up.stdout);

  // 3. loom daemon stop marks project lastShutdown: 'normal' in global.json.
  const stopped = runLoom(['daemon', 'stop', '--project', f.project], { LOOM_EXTERNAL_SUPER: '1' });
  assert.equal(stopped.status, 0, stopped.stderr || stopped.stdout);
  assert.equal(readGlobalRegistry(f.env).projects.find(item => item.dir === f.project).lastShutdown, 'normal');

  // 4. loom recover requires Super (rejects non-Super, succeeds for external Super).
  const denied = runLoom(['recover', '--all-projects', '--json'], { LOOM_EXTERNAL_SUPER: '' });
  assert.notEqual(denied.status, 0);
  assert.equal(JSON.parse(denied.stdout).error.code, 'forbidden');

  const allowed = runLoom(['recover', '--all-projects', '--json'], { LOOM_EXTERNAL_SUPER: '1' });
  assert.equal(allowed.status, 0, allowed.stderr || allowed.stdout);
  assert.equal(JSON.parse(allowed.stdout).ok, true);
  assert.equal(JSON.parse(allowed.stdout).projects.length, 1);

  // 5. loom super --close records cleanExit: true and emits one-line handoffReminder.
  const closed = runLoom(['super', '--close']);
  assert.equal(closed.status, 0, closed.stderr || closed.stdout);
  const closedJson = JSON.parse(closed.stdout);
  assert.equal(closedJson.cleanExit, true);
  assert.ok(closedJson.handoffReminder && !closedJson.handoffReminder.includes('\n'));
  assert.equal(readGlobalRegistry(f.env).super.cleanExit, true);
});

test('invariant [egress] ROLE-RULES-1 Claude recovery requires eligible CCP evidence even for an explicit Super selection', async t => {
  const f = await claudeResumeFixture(t);
  await f.stop();
  const { addr } = f.session;
  const before = [...f.launches];
  assert.throws(() => authorizeSocketCommand('resume', { target: addr }, { role: 'leader' }), { code: 'forbidden' });
  // The installed CCP entry can launch. This session has no verified end of
  // business work, context sample or first-action verification receipt.
  const report = await f.d.handle('recover', {});
  const row = report.sessions.find(item => item.addr === addr);
  assert.deepEqual(f.launches, before, 'reading the recovery options does not open a session');
  assert.equal(row?.nativeResume.supported, false, 'unverified restart defaults to a fresh briefing');
  assert.ok(row.nativeResume.freshCommand);
  await assert.rejects(f.d.handle('resume', { target: addr }), error =>
    ['resume-unsupported', 'not-ready'].includes(error.code));
  assert.deepEqual(f.launches, before, 'even an explicit request cannot bypass missing recovery evidence');
  assert.deepEqual(f.requests, []);
  assert.equal(existsSync(f.nativeLaunched), false);
});

test('new roles follow the global Codex profile and native resume compares the recorded home', async t => {
  const f = restartFixture(t);
  const table = join(f.root, 'accounts.json');
  const profiles = ['first', 'next'].map(accountRef => ({
    cli: 'codex', accountRef, configDir: join(f.root, accountRef), models: ['gpt-6.2-sol'],
  }));
  const setActive = accountRef => writeFileSync(table,
    JSON.stringify({ accounts: { profiles, activeProfiles: { codex: accountRef } } }), { mode: 0o600 });
  const previous = process.env.LOOM_ACCOUNTS_FILE;
  process.env.LOOM_ACCOUNTS_FILE = table;
  t.after(() => previous === undefined ? Reflect.deleteProperty(process.env, 'LOOM_ACCOUNTS_FILE') : process.env.LOOM_ACCOUNTS_FILE = previous);
  setActive('first');
  const d = f.startDaemon();
  t.after(d.shutdown);
  const spawn = role => d.handle('spawn', {
    role, cli: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'headless', cwd: f.project, project: f.project, prompt: 'start',
  });
  const { session: leader } = await spawn('leader');
  const stored = addr => f.read(`loomd/sessions/${addr}.json`).accountDir;
  assert.equal(stored(leader.addr), profiles[0].configDir);

  setActive('next');
  const { session: auditor } = await spawn('auditor');
  assert.equal(stored(auditor.addr), profiles[1].configDir);
  assert.equal(stored(leader.addr), profiles[0].configDir);
  f.liveSessions.get(leader.addr).crash();
  await d.tick();
  await assert.rejects(d.handle('resume', { target: leader.addr }), { code: 'resume-mismatch' });

  setActive('first');
  const resumed = await d.handle('resume', { target: leader.addr, accountDirs: { codex: f.env.CODEX_HOME } });
  assert.equal(resumed.resumed, true);
  assert.equal(stored(leader.addr), profiles[0].configDir);
});

test('registering Claude slots cannot confer a binding on a legacy session or external UUID', async t => {
  const f = await claudeResumeFixture(t, { eligible: true });
  await f.stop();
  const path = join(f.project, '.project/policy.json');
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const profiles = ['a', 'b'].map(accountRef => ({
    cli: 'claude', accountRef, configDir: accountRef === 'a' ? f.env.CLAUDE_CONFIG_DIR : join(f.home, accountRef),
    models: ['claude-sonnet-5-5'], expectedEmail: accountRef + '@example.test',
  }));
  doc.accounts = { profiles, activeProfiles: { claude: 'a' } };
  writeFileSync(path, JSON.stringify(doc));
  await assert.rejects(f.d.handle('resume', { target: f.session.addr }), { code: 'resume-mismatch' });
  await assert.rejects(f.d.handle('spawn', { role: 'auditor', cwd: f.project, 'resume-session': randomUUID() }),
    { code: 'resume-mismatch' });
  assert.equal(f.launches.length, 1);
});

test('Claude switch preserves the active job and resume uses the historical verified slot', async t => {
  const f = await claudeResumeFixture(t, { eligible: true, registered: true });
  const [a, b] = f.slots;
  const jobPath = `loomd/sessions/${f.session.addr}.json`;
  const before = f.read(jobPath);
  assert.equal(before.accountRef, a.accountRef);
  assert.equal((await runGlobalAccounts(['switch', 'claude', b.accountRef], { project: f.project })).accountRef, b.accountRef);
  assert.deepEqual(f.read(jobPath), before);
  assert.equal(f.launches.length, 1);
  await f.stop();
  await assert.rejects(f.d.handle('resume', { target: f.session.addr, accountDir: b.configDir }), { code: 'resume-mismatch' });
  const result = await f.d.handle('resume', { target: f.session.addr });
  assert.equal(result.session.sessionId, f.session.sessionId);
  assert.ok(f.launches.at(-1).includes('CLAUDE_CONFIG_DIR=' + a.configDir));
  assert.ok(f.launches.at(-1).includes('CLAUDE_SECURESTORAGE_CONFIG_DIR=' + a.configDir));
  await f.stop();
  f.setIdentity(a, a.expectedEmail, 'other-account-id');
  await assert.rejects(f.d.handle('resume', { target: f.session.addr }), { code: 'resume-mismatch' });
  assert.equal(f.launches.length, 2);
});

test('standalone Claude Super obeys the global pointer and verifies its recorded slot on resume', async t => {
  const f = await claudeResumeFixture(t, { eligible: true, registered: true });
  const [a, b] = f.slots;
  const launches = [];
  const deps = { env: { ...f.env, LOOM_ACCOUNTS_FILE: process.env.LOOM_ACCOUNTS_FILE }, herdrOptional: true, checkDaemon: async () => false,
    launcher: async spec => {
      launches.push(spec);
      return { hcAddress: 't-super', sessionId: spec.resumeSessionId ?? spec.plannedSessionId, ready: true };
    } };
  const fresh = await superUp({ fresh: true, cli: 'claude', cwd: f.project }, deps);
  assert.equal(fresh.super.accountRef, a.accountRef);
  const [bucket] = encodeClaudeProjectPaths(f.project);
  const transcript = join(a.configDir, 'projects', bucket, fresh.super.sessionId + '.jsonl');
  writeFileSync(transcript, '');
  await runGlobalAccounts(['switch', 'claude', b.accountRef], { project: f.project });
  const resumed = await superUp({ resume: true, cwd: f.project }, deps);
  assert.equal(resumed.super.sessionId, fresh.super.sessionId);
  assert.equal(launches.at(-1).env.CLAUDE_CONFIG_DIR, a.configDir);
  assert.equal(launches.at(-1).env.CLAUDE_SECURESTORAGE_CONFIG_DIR, a.configDir);
  f.setIdentity(a, b.expectedEmail);
  await assert.rejects(superUp({ resume: true, cwd: f.project }, deps), { code: 'resume-mismatch' });
  assert.equal(launches.length, 2);
});
