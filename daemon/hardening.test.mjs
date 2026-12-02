import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn as spawnProcess, spawnSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { opencodeRuntime } from '@botiverse/oar';
import { projectIndex } from '../cli/project.mjs';
import { activityStorage } from '../lib/activity-paths.mjs';
import { providers } from '../tui/providers.mjs';
import { retainedRecords } from '../handover/index.mjs';
import { collect } from '../lib/agent-accounts/index.mjs';
import codex from '../adapters/codex/index.mjs';
import { deliveryId } from '../inbox/message.mjs';
import { addCodexStartHook } from '../runtimes/tui/codex-start.mjs';
import { request } from './rpc.mjs';
import { clientCapability } from './socket-auth.mjs';
import { hostDirectory, hostHello, hostRequest, hostSocket } from './host-control.mjs';
import { processCommand, processTable, sameProcess } from './processes.mjs';
import { nextController, releaseId } from './release.mjs';
import { nestedSeatbeltLimited } from './sandbox-test-capability.mjs';
import { openOar } from './oar.mjs';
import { openTui } from './tui.mjs';
import { workerTemporary } from './worker-environment.mjs';

const fixture = path => fileURLToPath(new URL('../tasks/PROTO-HARDEN-0/fixtures/' + path, import.meta.url));
const repository = fileURLToPath(new URL('..', import.meta.url));
const exec = promisify(execFile);
const fixtureProjects = new Set();

function signal(pid, name) {
  try { process.kill(pid, name); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM' && pid < 0 && process.platform === 'darwin') {
      // A process group consisting only of zombies can still have a PGID on
      // macOS. Verify there is no signalable fixture process before accepting
      // EPERM as cleanup, including when the child exits between ps and kill.
      const rows = execFileSync(processCommand(), ['-axo', 'pgid=,uid=,state='], { encoding: 'utf8', timeout: 2000 });
      const live = rows.trim().split('\n').some(row => {
        const [group, uid, state] = row.trim().split(/\s+/);
        return Number(group) === -pid && Number(uid) === process.getuid() && !state.startsWith('Z');
      });
      if (!live) return false;
    }
    throw error;
  }
}

after(async () => {
  if (!fixtureProjects.size) return;
  const { stdout } = await exec(processCommand(), ['-axww', '-o', 'pid=,pgid=,command='], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
  const leftovers = stdout.trimEnd().split('\n').flatMap(line => {
    const [, pid, group, command] = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line) ?? [];
    if (!command || ![...fixtureProjects].some(path => command.includes(` ${path} `) ||
      command.includes(` ${path}/codex `) || command.includes(` ${path}/agy `))) return [];
    return [{ pid: Number(pid), group: Number(group) }];
  });
  const ownedGroups = new Set(leftovers.filter(({ pid, group }) => pid === group).map(({ group }) => group));
  for (const group of ownedGroups) signal(-group, 'SIGKILL');
  for (const { pid, group } of leftovers) if (!ownedGroups.has(group)) signal(pid, 'SIGKILL');
  assert.deepEqual(leftovers, [], 'A process from this run’s lh-* projects survived fixture cleanup');
});

test('the launch-only Codex SessionStart hook records the reported cwd and ignores compact or subagent events', t => {
  const f = fixtureProject(t);
  const sink = join(f.project, "it's the root events.jsonl");
  const { argv } = codex.launch({ cwd: f.project, hookSink: sink });
  addCodexStartHook(argv, sink, f.project);
  const settings = argv.find(arg => arg.startsWith('hooks.state='));
  assert.match(settings, /:user_prompt_submit:0:0/);
  assert.match(settings, /:session_start:0:0/);
  const rule = argv.find(arg => arg.startsWith('hooks.SessionStart='));
  const quoted = rule.slice(rule.indexOf('command=') + 'command='.length, rule.lastIndexOf(',timeout='));
  const run = payload => {
    const result = spawnSync('/bin/sh', ['-c', JSON.parse(quoted)], { input: JSON.stringify(payload) });
    assert.equal(result.status, 0, String(result.stderr));
  };
  const input = { hook_event_name: 'SessionStart', source: 'startup', cwd: f.project, session_id: randomUUID() };
  run({ ...input, source: 'compact' });
  run({ ...input, agent_id: 'child' });
  assert.equal(existsSync(sink), false);
  const cwd = join(f.project, '.project');
  run({ ...input, cwd });
  const [recorded] = f.lines("it's the root events.jsonl");
  assert.equal(recorded.session_id, input.session_id);
  assert.equal(recorded.cwd, cwd);
});

async function until(read, message, wait = 18_000) {
  const deadline = Date.now() + wait;
  let last;
  do {
    try { if ((last = await read())) return last; }
    catch (error) { last = error.message; }
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail(message + ': ' + JSON.stringify(last));
}
function fixtureProject(t, options = {}) {
  const root = process.env.LOOM_HARDEN_TEST_ROOT ?? realpathSync(tmpdir());
  const project = mkdtempSync(join(root, 'lh-'));
  const home = mkdtempSync(join(root, 'lh-home-'));
  const authState = mkdtempSync(join(root, 'lh-state-'));
  fixtureProjects.add(project);
  const read = name => JSON.parse(readFileSync(join(project, name), 'utf8'));
  const write = (name, data) => writeFileSync(join(project, name), JSON.stringify(data) + '\n');
  const lines = name => {
    const path = join(project, name);
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  };
  const mail = () => read('.project/inbox/state.json').messages;
  const waveState = () => read('.project/relay/state.json');
  const native = () => lines('native-deliveries.jsonl');
  const deliveries = id => native().filter(row => deliveryId(row.text) === id);
  const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    ['PATH', 'TMPDIR', 'LOOM_TEST_PS', 'LOOM_TEST_PS_BACKEND', 'LOOM_TEST_INTEGRATION_BIN', 'LOOM_TEST_FIXTURE_ROOT',
      'LOOM_WORKER_TMP', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'].includes(key)));
  const codex = join(project, 'codex');
  const agy = join(project, 'agy');
  for (const cli of [codex, agy]) writeFileSync(cli, '#!' + process.execPath + '\nimport(' +
    JSON.stringify(new URL('../tasks/PROTO-HARDEN-0/fixtures/native.mjs', import.meta.url).href) + ');\n', { mode: 0o700 });
  for (const dir of ['codex-local', 'xdg-config', 'xdg-data']) mkdirSync(join(project, dir));
  mkdirSync(join(project, '.project'));
  const policy = { preferred: [], deny: [], delivery: { coalesceMs: 0 } };
  if (options.agyAccount) {
    const configDir = join(home, '.gemini', 'antigravity-cli');
    mkdirSync(configDir, { recursive: true });
    policy.accounts = { profiles: [{ cli: 'agy', accountRef: 'fixture-agy', configDir, models: ['fixture'], authAccount: 'fixture@example.test' }] };
  }
  write('.project/policy.json', policy);
  Object.assign(fixtureEnv, { HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    LOOM_CODEX_BIN: codex, LOOM_AGY_BIN: agy,
    OAR_CODEX_BIN: codex, OAR_ANTIGRAVITY_BIN: agy, CODEX_HOME: join(project, 'codex-local'),
    XDG_STATE_HOME: authState, XDG_CONFIG_HOME: join(project, 'xdg-config'),
    XDG_DATA_HOME: join(project, 'xdg-data'), LOOM_FAULT_PROJECT: project, LOOM_DESKTOP_NOTIFY: '0',
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + new URL('../tasks/HOTSWAP-1/fault-host.mjs', import.meta.url).href]
      .filter(Boolean).join(' '), ...options.env });
  write('panes.json', []);
  const children = [];
  const extraHosts = [];
  const authDir = join(authState, 'loom', 'socket-auth', createHash('sha256').update(project).digest('hex'));
  const rpc = (command, args, caller = command === 'send' ? args.from : undefined) => request(project, command, args, { capability: caller ?
    readFileSync(join(authDir, caller), 'utf8').trim() :
    clientCapability(project, { XDG_STATE_HOME: authState, LOOM_EXTERNAL_SUPER: '1' }) });
  function launch() {
    const child = spawnProcess(process.execPath, ['--import', fixture('fault.mjs'), fixture('loomd.mjs'), project], {
      env: fixtureEnv, cwd: repository, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exit = once(child, 'exit');
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
    const childState = { child, exit, log: () => log };
    children.push(childState);
    return childState;
  }
  async function start() {
    const proc = launch();
    await until(async () => {
      if (proc.child.exitCode != null || proc.child.signalCode) throw new Error(proc.log());
      const result = await rpc('daemon-status');
      return result.pid === proc.child.pid && result;
    }, 'loomd did not start: ' + project);
    return proc;
  }
  function arm(stage, moment) {
    write('fault.json', { stage, moment });
  }
  async function killed(proc, stage, moment) {
    assert.deepEqual(await Promise.race([proc.exit, delay(18_000, null, { ref: false })]), [null, 'SIGKILL'], proc.log());
    assert.deepEqual(read('fault-fired.json'), { stage, moment });
    write('verified-fault.json', { stage, moment, signal: 'SIGKILL' });
  }
  const spawn = (role, task, options = {}) => rpc('spawn', { role, project, task, wave: role === 'worker' ? 'FAULT-W' : 'ROOT',
    cli: 'codex', mode: 'headless', model: 'fixture', effort: 'high', cwd: project, prompt: 'start', ...options });
  const send = (target, text, options = {}) => rpc('send', { target, mode: 'queue', id: randomUUID(), text, ...options });
  const waitMail = (id, check = value => value?.completion?.body) => until(() => {
    const message = mail().find(value => value.id === id);
    return check(message) && message;
  }, 'mail ' + id);
  t.after(async () => {
    try {
      if (children.some(({ child }) => child.exitCode === null && child.signalCode === null)) {
        await Promise.all(projectIndex(project).query({ backend: 'headless', endedAt: null }).map(row =>
          rpc('stop', { target: row.addr }).catch(() => {})));
      }
    } finally {
      for (const proc of children.toReversed()) {
        signal(-proc.child.pid, 'SIGTERM');
        const result = await Promise.race([proc.exit, delay(3500, null, { ref: false })]);
        signal(-proc.child.pid, 'SIGKILL');
        await proc.exit;
        if (process.env.LOOM_HARDEN_TEST_ROOT) write('loomd-' + proc.child.pid + '.json', { result, log: proc.log() });
      }
      const hosts = join(project, '.project', 'loomd', 'hosts');
      const owners = existsSync(hosts) ? readdirSync(hosts, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name === 'owner.json')
        .map(entry => JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8')))
        .filter(owner => owner.project === project && owner.identity?.pid > 1 && owner.identity.pid === owner.identity.pgid)
        .map(owner => owner.identity) : [];
      const live = await processTable(owners.map(({ pid }) => pid));
      let remaining = owners.filter(owner => sameProcess(owner, live.get(owner.pid)));
      for (const { pid } of remaining) signal(pid, 'SIGTERM');
      const deadline = Date.now() + 3500;
      while (remaining.length && Date.now() < deadline) {
        await delay(50);
        const current = await processTable(remaining.map(({ pid }) => pid));
        remaining = remaining.filter(owner => sameProcess(owner, current.get(owner.pid)));
      }
      for (const { pid } of remaining) signal(-pid, 'SIGKILL');
      for (const { child, exit } of extraHosts) {
        if (child.exitCode === null && child.signalCode === null) signal(-child.pid, 'SIGKILL');
        await exit;
      }
      rmSync(authState, { recursive: true, force: true });
      if (!process.env.LOOM_HARDEN_TEST_ROOT) rmSync(project, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
  function launchHost(args) {
    const child = spawnProcess(process.execPath, args, { cwd: project, env: fixtureEnv, detached: true, stdio: 'ignore' });
    const exit = once(child, 'exit');
    extraHosts.push({ child, exit });
    return { child, exit };
  }
  return { project, home, read, write, lines, mail, waveState, native, deliveries, rpc, launch, start, arm, killed, spawn, send, waitMail, launchHost };
}

const perSender = process.env.LOOM_HARDEN_STRESS ? 500 : 12;

for (const trigger of ['missing project state', 'expired controller lease', 'SIGTERM without a controller']) {
  test(`a detached OAR session host exits on ${trigger}`, { timeout: 30_000 }, async t => {
    const f = fixtureProject(t);
    const addr = 'oar-' + randomUUID();
    const incarnation = randomUUID();
    const dir = hostDirectory(f.project, addr, incarnation);
    mkdirSync(dir, { recursive: true });
    const row = { addr, role: 'leader', project: f.project, cwd: f.project, backend: 'headless',
      cli: 'codex', runtimeId: 'codex', model: 'fixture', effort: 'high' };
    writeFileSync(join(dir, 'launch.json'), JSON.stringify({ row }));
    const controller = nextController(f.project);
    const entry = new URL('./session-host.mjs', import.meta.url).href;
    const grace = trigger === 'expired controller lease' ? 1800 : 60_000;
    const host = f.launchHost(['--input-type=module', '-e', `import { main } from ${JSON.stringify(entry)};
      await main(...process.argv.slice(1), { ownerGraceMs: ${grace}, checkIntervalMs: 50 });`,
    f.project, addr, incarnation, releaseId()]);
    const socket = hostSocket(f.project, addr, incarnation);
    const hello = await until(() => hostHello(socket, incarnation), 'session host ready');
    if (trigger !== 'SIGTERM without a controller') await hostRequest(socket, incarnation, 'claim', undefined, hello.protocol, controller);
    const native = f.lines('runtime-pids.jsonl')[0];
    assert(signal(native.pid, 0));
    if (trigger === 'missing project state') rmSync(dir, { recursive: true });
    else if (trigger === 'expired controller lease') {
      // A health probe without the controller token must not extend the lease.
      await delay(1200);
      await hostRequest(socket, incarnation, 'state', undefined, hello.protocol);
    } else assert(host.child.kill('SIGTERM'));
    assert.deepEqual(await Promise.race([host.exit, delay(13_000, null, { ref: false })]), [0, null]);
    await until(() => !signal(native.pid, 0), 'fixture provider process reaped');
    assert.equal(existsSync(socket), false);
    if (trigger !== 'missing project state') assert.ok(existsSync(join(dir, 'ended.json')));
  });
}

test(`real OAR and hc-shaped TUI prompts share durable idempotency for two concurrent senders and ${2 * perSender} messages`, { timeout: 240_000 }, async t => {
  const f = fixtureProject(t);
  await f.start();
  const leader = await f.spawn('leader', 'HEADLESS');
  const terminal = await f.spawn('auditor', 'TUI', { mode: 'tui' });
  await f.waitMail(leader.deliveryId);
  await f.waitMail(terminal.deliveryId);
  // The agent table reports a completed, writable turn as done, equivalent to legacy idle.
  assert.equal((await f.rpc('state', { target: leader.session.addr })).state, 'done');
  assert.equal((await f.rpc('status', { summary: true })).sessions.find(row => row.addr === leader.session.addr).state, 'done');
  const receipt = await f.send(leader.session.addr, 'HOLD for two publishers');
  await f.waitMail(receipt.id, message => message?.received);
  assert.equal((await f.rpc('state', { target: leader.session.addr })).state, 'working');
  assert.equal((await f.rpc('status', { summary: true })).sessions.find(row => row.addr === leader.session.addr).state, 'working');
  const ids = [[], []];
  const producer = async (target, sender) => {
    for (let i = 0; i < perSender; i++) {
      const result = await f.send(target, 'Sender ' + sender + ' message ' + i);
      assert.equal(result.deliveryStatus, 'accepted');
      ids[sender].push(result.id);
    }
  };
  await Promise.all([producer(leader.session.addr, 0), producer(terminal.session.addr, 1)]);
  assert.equal(f.native().filter(row => row.text.includes('Sender 0 message')).length, 0);
  const interrupt = await f.send(leader.session.addr, 'release', { mode: 'interrupt' });
  await f.waitMail(interrupt.id);
  await until(() => f.mail().filter(message => message.completion?.body && message.text.startsWith('Sender ')).length === 2 * perSender,
    'all deliveries completed', 100_000);
  for (let sender = 0; sender < 2; sender++) {
    const ordered = f.native().filter(row => row.text.includes('Sender ' + sender + ' message')).flatMap(row => {
      const batch = [...row.text.matchAll(/--- 投递 ([0-9a-f-]+) ---/g)].map(match => match[1]);
      return batch.length ? batch : [deliveryId(row.text)];
    });
    assert.deepEqual(ordered, ids[sender]);
  }
  const repeated = await f.send(leader.session.addr, 'Sender 0 message 0', { id: ids[0][0] });
  assert.equal(repeated.deliveryStatus, 'answered');
  await assert.rejects(f.send(leader.session.addr, 'different', { id: ids[0][0] }), { code: 'id-conflict' });
  assert.equal(f.native().filter(row => deliveryId(row.text) === repeated.id || row.text.includes('--- 投递 ' + repeated.id + ' ---')).length, 1);
  assert.ok(f.native().some(row => [...row.text.matchAll(/--- 投递 /g)].length > 1));
  f.write('verified-concurrency.json', { accepted: 2 * perSender, delivered: 2 * perSender, answered: 2 * perSender, duplicates: 0, fifo: true });
});

test('Worker native provider probes and launches record a canonical CLI path', { timeout: 25_000 }, async t => {
  const f = fixtureProject(t);
  const executable = join(f.project, 'codex');
  const binary = join(f.project, 'codex-native');
  renameSync(executable, binary);
  symlinkSync(binary, executable);
  await f.start();
  const leader = await f.spawn('leader', 'LEADER');
  const worker = await f.spawn('worker', 'CLI-PATH', { parent: leader.session.addr });
  await f.waitMail(worker.deliveryId);
  const journal = f.lines(`.project/loomd/sessions/${worker.session.addr}.executables.jsonl`);
  assert.deepEqual(journal.map(({ at, ...entry }) => entry), [
    { cli: 'codex', path: binary, operation: 'probe' },
    { cli: 'codex', path: binary, operation: 'launch' },
  ]);
  assert.ok(journal.every(entry => Number.isSafeInteger(entry.at)));
});

test('real ACP text chunks without a final boundary produce an UNCONFIRMED wave wakeup',
  { timeout: 25_000, skip: nestedSeatbeltLimited }, async t => {
  const f = fixtureProject(t, { agyAccount: true });
  await f.start();
  const leader = await f.spawn('leader', 'LEADER', { mode: 'tui' });
  await f.waitMail(leader.deliveryId);
  const worker = await f.spawn('worker', 'ACP', { cli: 'agy', parent: leader.session.addr });
  const delivery = await f.waitMail(worker.deliveryId, message => message?.completion?.unconfirmed);
  assert.equal(delivery.completion.body, undefined);
  assert.match(delivery.completion.unconfirmedBody, /ACP body without/);
  const message = await until(() => f.mail().find(message => message.waveBatch && message.completion?.body), 'ACP wave wakeup');
  assert.match(message.text, /UNCONFIRMED.*未确认正文/s);
  assert.equal(f.deliveries(message.id).length, 1);
});

test('Codex host launches without Seatbelt and keeps the host tool guard', { timeout: 25_000, skip: nestedSeatbeltLimited }, async t => {
  const f = fixtureProject(t);
  f.write('codex-host-probes.json', true);
  await f.start();
  const { grant } = await f.rpc('grant', { target: 'host', tier: 'host', reason: 'Fixture' });
  const { session } = await f.spawn('worker', 'host', { tier: 'host' });
  for (const tier of ['integration', 'sandbox']) await f.spawn('worker', tier, { tier });
  const [host, ...restricted] = f.lines('codex-host-launches.jsonl');
  assert.deepEqual(host, { sandbox: ['sandbox_mode="danger-full-access"'], wrapped: false,
    sandboxExec: 'ok', pty: 'ok', guard: true, hooks: true });
  assert.equal(restricted.length, 2);
  for (const launch of restricted) {
    assert.deepEqual(launch.sandbox, []);
    assert.match(launch.profile, /^default_permissions="loom-worker-/);
  }
  const [entry] = f.read('.project/loomd/host-grants.json').grants;
  assert.equal(entry.id, grant.id);
  assert.deepEqual(entry.claims.map(claim => claim.addr), [session.addr]);
});

test('macOS sandbox Codex Workers start and apply a single Seatbelt profile',
  { skip: process.platform !== 'darwin', timeout: 30_000 }, async t => {
    for (const transport of ['OAR', 'holder-pipes', 'TUI']) await t.test(transport, async t => {
      const f = fixtureProject(t, { env: { LOOM_TEST_CODEX_PIPES: transport === 'holder-pipes' ? '1' : '0' } });
      assert.equal(dirname(f.home), process.env.LOOM_TEST_FIXTURE_ROOT);
      const previousHome = process.env.HOME;
      process.env.HOME = f.home;
      t.after(() => { process.env.HOME = previousHome; });
      const activity = activityStorage().canonical;
      mkdirSync(activity, { mode: 0o700 });
      writeFileSync(join(activity, 'record'), 'fixture');
      f.write('codex-seatbelt.json', activity);
      if (transport === 'TUI') {
        mkdirSync(join(f.project, '.project', 'loomd'));
        const binary = process.env.LOOM_CODEX_BIN;
        process.env.LOOM_CODEX_BIN = join(f.project, 'codex');
        t.after(() => { if (binary === undefined) delete process.env.LOOM_CODEX_BIN; else process.env.LOOM_CODEX_BIN = binary; });
        const row = { addr: 'loom-' + randomUUID(), role: 'worker', cli: 'codex', cwd: f.project };
        const start = providers.codex.start;
        const stop = new Error('fixture captured launch arguments');
        let argv;
        t.mock.method(providers.codex, 'start', options => { ({ argv } = start(options)); throw stop; });
        await assert.rejects(openTui({ isolatedWorkerHome: true }, row, f.project), stop);
        assert.equal(existsSync(join(workerTemporary(row).root, 'activity-native')), false);
        assert.equal(argv.includes('--sandbox'), false);
        assert.ok(argv.some(arg => arg.startsWith('permissions.') && arg.includes(`${JSON.stringify(activity)}="deny"`)));
      } else {
        await f.start();
        const { session, deliveryId } = await f.spawn('worker', 'SEATBELT', { tier: 'sandbox' });
        assert.ok(session.sessionId);
        await f.waitMail(deliveryId);
        const proof = f.lines('codex-seatbelt.jsonl');
        assert.deepEqual(proof.map(({ configured, wrapped, status }) => [configured, wrapped, status]), [[true, false, 0]], JSON.stringify(proof));
        assert.equal(readFileSync(join(activity, 'record'), 'utf8'), 'fixture');
      }
    });
  });

test('a detached Codex Worker resumes its native card with a supplemental host grant', { timeout: 25_000 }, async t => {
  const f = fixtureProject(t);
  f.write('codex-host-probes.json', true);
  await f.start();
  const { session: leader } = await f.spawn('leader', 'LEADER');
  const task = 'HOST-PROMOTION';
  const { session: worker, deliveryId } = await f.spawn('worker', task, { parent: leader.addr, prompt: 'HOLD active card' });
  await f.waitMail(deliveryId, message => message?.received);
  const spec = { target: task, tier: 'host', reason: 'Fixture supplemental grant' };
  const { grant } = await f.rpc('grant', spec, leader.addr);
  const { session, hostGrant } = await f.rpc('resume', { target: worker.addr, tier: 'host' }, leader.addr);
  assert.deepEqual([session.addr, session.sessionId, hostGrant.id], [worker.addr, worker.sessionId, grant.id]);
  assert.equal(f.lines('codex-host-launches.jsonl').at(-1).guard, true);
  const { id } = await f.send(worker.addr, `RETURN DONE ${task}`, { from: leader.addr });
  await f.waitMail(id);
  await until(() => f.read('.project/loomd/host-grants.json').grants[0].closeReason === 'card-ended', 'host grant revocation');
});

test('new OpenCode headless Worker passes a final question denial to OAR', async t => {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'loom-opencode-args-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const executable = join(cwd, 'opencode');
  writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const prior = { action: 'question', resource: '*', effect: 'allow' };
  const saved = process.env;
  process.env = { ...saved, LOOM_OPENCODE_BIN: executable, OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions: [prior] }) };
  t.after(() => { process.env = saved; });
  t.mock.method(opencodeRuntime, 'installation', async () => ({ kind: 'available', command: executable, version: '2.0.0' }));
  const stop = new Error('fixture captured the launch');
  const session = t.mock.method(opencodeRuntime, 'session', async () => { throw stop; });
  await assert.rejects(openOar({ cwd, role: 'worker', addr: `oar-${randomUUID()}`, cli: 'opencode',
    runtimeId: 'opencode', hostGrant: { unconfined: true, expiresAt: Date.now() + 30_000 } }, cwd), stop);
  const config = JSON.parse(session.mock.calls[0].arguments[1].env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(config.permissions, [prior, { ...prior, effect: 'deny' }]);
});

test('agy host worker bypasses sandbox-exec under --unconfined grant and keeps it under default grant',
  { timeout: 25_000, skip: process.platform !== 'darwin' || nestedSeatbeltLimited }, async t => {
  const f = fixtureProject(t, { agyAccount: true });
  f.write('agy-host-probes.json', true);
  await f.start();
  await f.rpc('grant', { target: 'AGY-CONFINED', tier: 'host', reason: 'Fixture confined' });
  const { grant: unconfinedGrant, warning } = await f.rpc('grant',
    { target: 'AGY-UNCONFINED', tier: 'host', reason: 'Fixture unconfined', unconfined: true });
  assert.equal(unconfinedGrant.unconfined, true);
  assert.match(warning, /unconfined/i);
  const confinedSpawn = await f.spawn('worker', 'AGY-CONFINED', { cli: 'agy', tier: 'host' });
  const unconfinedSpawn = await f.spawn('worker', 'AGY-UNCONFINED', { cli: 'agy', tier: 'host' });
  assert.equal(confinedSpawn.unconfined, undefined);
  assert.equal(confinedSpawn.hostGrant.unconfined, undefined);
  assert.equal(unconfinedSpawn.unconfined, true);
  assert.equal(unconfinedSpawn.hostGrant.unconfined, true);
  const [confined, unconfined] = f.lines('agy-host-launches.jsonl');
  assert.deepEqual(confined, { wrapped: true, sandboxExecInWrapper: true, sandboxExecStatus: 71, guard: true, unconfinedEnv: false });
  assert.deepEqual(unconfined, { wrapped: false, sandboxExecInWrapper: false, sandboxExecStatus: 0, guard: true, unconfinedEnv: true });
  await assert.rejects(f.spawn('worker', 'AGY-UNCONFINED', { cli: 'agy', tier: 'host' }), { code: 'host-grant-exhausted' });
});

test('headless agy tiers launch with the recorded 1.5.18 ACP flags',
  { timeout: 25_000, skip: nestedSeatbeltLimited }, async t => {
  const f = fixtureProject(t, { agyAccount: true });
  await f.start();
  await f.rpc('grant', { target: 'host', tier: 'host', reason: 'Fixture' });
  for (const tier of ['host', 'integration', 'sandbox']) {
    const { session } = await f.spawn('worker', tier, { cli: 'agy', tier });
    assert.ok(session.sessionId);
  }
  const [host, integration, sandbox] = f.lines('agy-acp-argv.jsonl');
  assert.ok(host.includes('--add-dir'));
  assert.ok(integration.includes('--log-file') && sandbox.includes('--log-file'));
});

test('invariant [idempotency] agy preflight leaves the host grant available for a successful retry',
  { timeout: 25_000, skip: nestedSeatbeltLimited }, async t => {
  const f = fixtureProject(t, { agyAccount: true });
  const task = 'ACP-PREFLIGHT';
  const spawn = () => f.spawn('worker', task, { cli: 'agy', tier: 'host' });
  const claims = () => f.read('.project/loomd/host-grants.json').grants[0].claims;
  await f.start();
  await f.rpc('grant', { target: task, tier: 'host', reason: 'Fixture' });
  f.write('agy-omit-acp-flag.json', '--sandbox');
  await assert.rejects(spawn(), /agy ACP preflight.*--sandbox/);
  assert.deepEqual(claims(), []);
  assert.deepEqual(f.lines('agy-acp-argv.jsonl'), []);
  rmSync(join(f.project, 'agy-omit-acp-flag.json'));
  const { session } = await spawn();
  assert.deepEqual(claims().map(claim => claim.addr), [session.addr]);
  await assert.rejects(spawn(), { code: 'host-grant-exhausted' });
});

test('invariant [persistence] a failed native host startup releases its reservation and cannot use a replacement grant',
  { timeout: 25_000, skip: nestedSeatbeltLimited }, async t => {
  const f = fixtureProject(t, { agyAccount: true });
  const task = 'ACP-FAILED-START';
  const spawn = () => f.spawn('worker', task, { cli: 'agy', tier: 'host' });
  const grant = () => f.rpc('grant', { target: task, tier: 'host', reason: 'Fixture' });
  const ledger = () => f.read('.project/loomd/host-grants.json').grants;
  const first = await f.start();
  await grant();
  f.write('agy-fail-start.json', true);
  await assert.rejects(spawn(), /fixture rejected ACP startup/);
  assert.deepEqual(ledger()[0].claims, []);
  assert.deepEqual(ledger()[0].reservations, []);
  const index = projectIndex(f.project);
  const [failed] = index.query({ task });
  assert.ok(failed.endedAt);
  assert.equal(f.lines('agy-acp-argv.jsonl').length, 1);
  rmSync(join(f.project, 'agy-fail-start.json'));
  const { grant: replacement } = await grant();
  assert.equal(replacement.remaining, 1);
  signal(-first.child.pid, 'SIGTERM');
  await first.exit;
  // Replay an error record whose index and grant-binding cleanup was interrupted.
  const jobFile = `.project/loomd/sessions/${failed.addr}.json`;
  const { id, expiresAt, write } = replacement;
  const stale = f.read(jobFile);
  delete stale.stopping;
  delete stale.host;
  stale.pendingHostGrant = { id, expiresAt, write };
  f.write(jobFile, stale);
  index.update(failed.addr, { endedAt: null });
  await f.start();
  await until(() => index.query({ addr: failed.addr })[0].endedAt, 'failed host recovery did not close the job');
  assert.deepEqual(ledger()[1].claims, []);
  const { session } = await spawn();
  assert.notEqual(session.addr, failed.addr);
  assert.deepEqual(ledger()[1].claims.map(claim => claim.addr), [session.addr]);
  assert.equal(f.lines('agy-acp-argv.jsonl').length, 2);
});

test('definitive Codex native refusals do not escalate as uncertain', { timeout: 25_000 }, async t => {
  const f = fixtureProject(t, { env: { LOOM_UNCERTAIN_MS: '1500' } });
  await f.start();
  const { session, deliveryId: startup } = await f.spawn('leader', 'RPC-REFUSALS');
  await f.waitMail(startup);
  const held = await f.send(session.addr, 'HOLD for the native guard');
  await f.waitMail(held.id, message => message?.received);
  const downgraded = [];
  for (const error of [{ message: 'no active turn to steer' }, { message: 'not steerable',
    data: { codexErrorInfo: { activeTurnNotSteerable: { turnKind: 'review' } } } },
  { message: 'active turn uses a different output schema' }]) {
    f.write('codex-rpc-case.json', { method: 'turn/steer', error: { code: -32600, ...error } });
    const queued = await f.send(session.addr, 'deliver after the guard', { mode: 'steer', urgent: true });
    await f.waitMail(queued.id, message => message?.mode === 'queue' && message.phase === 'queued');
    downgraded.push(queued.id);
  }
  f.write('codex-rpc-case.json', { method: 'turn/interrupt', error: { code: -32600, message: 'no active turn to interrupt' } });
  const refused = await f.send(session.addr, 'do not submit this', { mode: 'interrupt' });
  const rejected = await f.waitMail(refused.id, message => message?.phase === 'refused');
  assert.equal(rejected.issue, 'target-turn-ended');
  const release = await f.send(session.addr, 'release the native turn', { mode: 'interrupt' });
  await f.waitMail(release.id);
  for (const id of downgraded) {
    await f.waitMail(id);
    assert.equal(f.native().filter(row => deliveryId(row.text) === id || row.text.includes('--- 投递 ' + id + ' ---')).length, 1);
  }
  const todos = (await f.rpc('board')).todos;
  assert.ok(todos.every(todo => todo.subject !== refused.id || todo.resolvedAt != null && !todo.overdue));
  assert.equal(f.deliveries(refused.id).length, 0);
});

test('an unanswered OAR control is bounded, reported as an error, and never resubmitted', { timeout: 28_000 }, async t => {
  const f = fixtureProject(t);
  await f.start();
  const { session, deliveryId } = await f.spawn('leader', 'ACK-DEADLINE');
  await f.waitMail(deliveryId);
  const formed = await f.send(session.addr, 'A\uD800B');
  await f.waitMail(formed.id);
  assert.equal(f.deliveries(formed.id)[0].text.split('\n').at(-1), 'A\uFFFDB');
  f.write('codex-rpc-case.json', { method: 'turn/start', noAck: true });
  const input = await f.send(session.addr, 'No native acknowledgement');
  await f.waitMail(input.id, message => message?.issue === 'uncertain');
  const state = await f.rpc('state', { target: session.addr });
  // The agent table reports the request timeout as error, formerly stuck.
  assert.equal(state.state, 'error');
  assert.equal(state.reason, 'request-timeout');
  assert.equal((await f.rpc('status', { summary: true })).sessions.find(row => row.addr === session.addr).state, 'error');
  assert.equal(f.lines('silent-requests.jsonl').length, 1);
  assert.equal(f.deliveries(input.id).length, 0);
  await f.rpc('stop', { target: session.addr });
});

test('SIGKILL around delivery, registry, relay and history durability boundaries', { concurrency: 3 }, async t => {
  const stages = [];
  for (const stage of ['accepted', 'attempt', 'native-ack', 'receipt', 'completion', 'turn-start', 'input-received', 'turn-end']) {
    for (const moment of ['before', 'after']) stages.push({ kind: 'send', stage, moment });
  }
  for (const stage of ['job', 'index-insert', 'pane-binding', 'stream-opened', 'wave-registration', 'evidence-json', 'evidence-text', 'relay-result', 'reply-archive',
    'relay-published', 'worker-view', 'outbox-intent', 'wave-inbox', 'outbox-sent', 'outbox-prune']) {
    for (const moment of ['before', 'after']) stages.push({ kind: 'wave', stage, moment });
  }
  for (const stage of ['abort-intent', 'abort-ack', 'stopped']) {
    for (const moment of ['before', 'after']) stages.push({ kind: 'interrupt', stage, moment });
  }
  await Promise.all(stages.map(({ kind, stage, moment }) => t.test(stage + ' ' + moment, { timeout: 60_000 }, async t => {
    const f = fixtureProject(t);
    const proc = await f.start();
    const leader = await f.spawn('leader', 'LEADER', kind === 'send' || kind === 'interrupt' ? {} : { mode: 'tui' });
    await f.waitMail(leader.deliveryId);
    const target = leader.session.addr;
    const id = randomUUID();
    if (kind === 'send') {
      const sender = await f.spawn('super', 'SENDER', { mode: 'tui' });
      await f.waitMail(sender.deliveryId);
      const options = { id, from: sender.session.addr, expectReply: true };
      f.arm(stage, moment);
      await f.send(target, 'RETURN DONE FAULT REQUEST', options).catch(() => {});
      await f.killed(proc, stage, moment);
      await f.start();
      const retry = await f.send(target, 'RETURN DONE FAULT REQUEST', options);
      assert.equal(retry.id, id);
      const result = await f.waitMail(id);
      assert.equal(result.completion.body, 'DONE FAULT REQUEST');
      const routed = await until(() => f.mail().find(message => message.replyTo === id && message.completion?.body), 'routed reply');
      assert.equal(f.deliveries(id).length, 1);
      assert.equal(f.deliveries(routed.id).length, 1);
      assert.equal(f.mail().filter(message => message.replyTo === id).length, 1);
    } else if (kind === 'wave') {
      f.arm(stage, moment);
      const startWorker = () => f.spawn('worker', 'FAULT-WORKER', { parent: target, prompt: 'RETURN DONE FAULT-WORKER',
        ...(stage === 'pane-binding' && { mode: 'tui' }) });
      await startWorker().catch(() => {});
      await f.killed(proc, stage, moment);
      await f.start();
      if (stage === 'job' && moment === 'before') await startWorker();
      const batch = await until(() => f.mail().find(message => message.waveBatch && message.completion?.body), 'recovered wave');
      assert.equal(f.deliveries(batch.id).length, 1);
      assert.match(batch.text, /DONE FAULT-WORKER/);
      assert.equal(f.native().filter(row => row.text.split('\n')[1] === 'RETURN DONE FAULT-WORKER').length, 1);
      assert.equal(f.mail().filter(message => message.waveBatch).length, 1);
      assert.equal(projectIndex(f.project).query({ role: 'worker' }).length, 1);
    } else {
      const hold = await f.send(target, 'HOLD interrupted turn');
      await f.waitMail(hold.id, value => value?.received);
      f.arm(stage, moment);
      await f.send(target, 'replacement', { id, mode: 'interrupt' }).catch(() => {});
      await f.killed(proc, stage, moment);
      await f.start();
      assert.equal((await f.waitMail(id)).completion.body, 'OK replacement');
      assert.equal(f.deliveries(id).length, 1);
    }
  })));
});

test('a detached host with a live socket keeps its incarnation and receipts when ps omits its PID', { timeout: 35_000 }, async t => {
  const outer = mkdtempSync(join(realpathSync(tmpdir()), 'ps-miss-'));
  const ps = join(outer, 'ps');
  const omitted = join(outer, 'omitted');
  writeFileSync(ps, `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const index = process.argv.indexOf('-p');
if (index >= 0 && fs.existsSync(${JSON.stringify(omitted)}) &&
    process.argv[index + 1].split(',').includes(fs.readFileSync(${JSON.stringify(omitted)}, 'utf8'))) process.exit(1);
const result = spawnSync(${JSON.stringify(processCommand())}, process.argv.slice(2), { stdio: 'inherit' });
process.exit(result.status ?? 1);
`, { mode: 0o700 });
  const f = fixtureProject(t, { env: { LOOM_TEST_PS: ps } });
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const initial = await f.start();
  const { session, deliveryId: startup } = await f.spawn('leader', 'PS-MISS');
  await f.waitMail(startup);
  const binding = () => f.read(`.project/loomd/sessions/${session.addr}.json`).host;
  const original = binding();
  const owner = f.read(`.project/loomd/hosts/${session.addr}/${original.incarnation}/owner.json`);
  writeFileSync(omitted, String(owner.identity.pid));
  initial.child.kill('SIGKILL');
  await initial.exit;
  const reattached = await f.start();
  const sent = await f.send(session.addr, 'RETURN DONE PS-MISS');
  assert.equal((await f.waitMail(sent.id)).completion.sessionId, session.sessionId);
  assert.deepEqual(binding(), original);
  assert.equal(f.deliveries(startup).length, 1);
  const socket = hostSocket(f.project, session.addr, original.incarnation);
  reattached.child.kill('SIGKILL');
  await reattached.exit;
  renameSync(socket, socket + '.hidden');
  try {
    await f.start();
    const observed = await until(async () => {
      const state = await f.rpc('state', { target: session.addr });
      return state.reason === 'liveness-unknown' && state;
    }, 'missing socket and ps row leave the host protected');
    // This is the last completed turn. The missing host remains offline.
    assert.equal(observed.state, 'done');
    assert.equal((await f.rpc('status', { summary: true })).sessions.find(row => row.addr === session.addr).offline, true);
    assert.deepEqual(binding(), original);
  } finally { renameSync(socket + '.hidden', socket); }
});

test('real OAR child exit refuses queued work and retains accepted input and leader-exited notification', { timeout: 30_000 }, async t => {
  const f = fixtureProject(t);
  await f.start();
  const leader = await f.spawn('leader', 'LEADER');
  await f.waitMail(leader.deliveryId);
  const id = leader.session.addr;
  const hold = await f.send(id, 'HOLD until runtime dies');
  await f.waitMail(hold.id, message => message?.received);
  const queued = await f.send(id, 'WAITING');
  const runtime = f.lines('runtime-pids.jsonl').find(row => row.session === leader.session.sessionId);
  process.kill(runtime.pid, 'SIGKILL');
  assert.equal((await f.waitMail(queued.id, message => message?.phase === 'target-ended')).issue, 'target-ended');
  assert.equal((await f.waitMail(hold.id, message => message?.received)).received.sessionId, leader.session.sessionId);
  assert.equal(f.mail().find(message => message.id === hold.id).phase, 'received');
  assert.equal(f.deliveries(queued.id).length, 0);
  assert.equal(f.deliveries(hold.id).length, 1);
  await until(async () => (await f.rpc('state', { target: id })).notifications
    .some(event => event.type === 'leader-exited'), 'leader exit published');
  await assert.rejects(f.rpc('notifications', { complete: 'controlled run complete' }), { code: 'notification-pending' });
  const taken = await f.rpc('notifications', { take: true });
  assert.deepEqual(taken.notifications.map(event => event.type).sort(), ['leader-exited', 'project-completed']);
  assert.deepEqual((await f.rpc('notifications', { take: true })).notifications, []);
});

test('isolated delivery monitor keeps native delivery and notifies the other senior role on short error', { timeout: 28_000 }, async t => {
  const f = fixtureProject(t, { env: { LOOM_MONITOR_SHORT_MS: '3000', LOOM_MONITOR_REPLY_WAIT_MS: '1000' } });
  await f.start();
  const leader = await f.spawn('leader', 'MONITOR-LEADER');
  const auditor = await f.spawn('auditor', 'MONITOR-AUDITOR');
  await f.waitMail(leader.deliveryId);
  await f.waitMail(auditor.deliveryId);
  const result = await f.send(leader.session.addr, 'ERROR-AFTER-BINDING');
  const first = await f.waitMail(result.id, message => message?.phase === 'received');
  const notices = await until(() => {
    const rows = f.native().filter(row => row.session === auditor.session.sessionId && row.text.includes('短回合出错'));
    return rows.length && rows;
  }, 'OA short error reached the auditor');
  assert.equal(notices.length, 1);
  assert.equal(f.deliveries(result.id).length, 1);
  assert.equal(f.mail().find(message => message.id === result.id).phase, 'received');
  t.diagnostic(JSON.stringify({ delivery: first.id, phase: first.phase, writes: 1,
    inputId: first.received.inputId, notice: notices[0].text.match(/agent-reminders:[0-9a-f-]+/)?.[0],
    auditor: auditor.session.addr, noticeWrites: notices.length }));
});

test('bare Claude text cannot bind a reply even when HC confirms delivery', { timeout: 30_000 }, async t => {
  const f = fixtureProject(t, { env: { LOOM_UNCERTAIN_MS: '0' } });
  await f.start();
  const leader = await f.spawn('leader', 'LEADER', { mode: 'tui' });
  await f.waitMail(leader.deliveryId);
  const worker = await f.spawn('worker', 'CLAUDE', { mode: 'tui', cli: 'claude', parent: leader.session.addr });
  await f.waitMail(worker.deliveryId, value => value?.received);
  const input = await f.send(worker.session.addr, 'NO MARKER');
  const message = await f.waitMail(input.id, value => value?.received);
  assert.equal(message.completion?.body, undefined);
  await until(() => f.deliveries(input.id).length === 1, 'one fixture input');
  await delay(400);
  assert.equal(f.mail().find(value => value.id === input.id).completion?.body, undefined);
  assert.equal(f.deliveries(input.id).length, 1);
  await assert.rejects(f.send(worker.session.addr, 'never type Escape', { mode: 'interrupt' }), { code: 'unsupported' });
});

test('stale lock permits a single takeover and a malformed committed SQLite file is preserved', { timeout: 30_000 }, async t => {
  const f = fixtureProject(t);
  const first = await f.start();
  first.child.kill('SIGKILL');
  await first.exit;
  const candidates = [f.launch(), f.launch(), f.launch()];
  const status = await until(() => f.rpc('daemon-status').catch(() => null), 'single takeover');
  const winner = candidates.find(proc => proc.child.pid === status.pid);
  assert.ok(winner);
  for (const proc of candidates.filter(proc => proc !== winner)) assert.deepEqual(await proc.exit, [1, null]);
  winner.child.kill('SIGKILL');
  await winner.exit;
  const path = join(f.project, '.project', 'index.sqlite');
  const original = readFileSync(path);
  writeFileSync(path, Buffer.concat([Buffer.from('corrupt SQLite!!'), original.subarray(16)]));
  const corrupted = readFileSync(path);
  const broken = f.launch();
  assert.deepEqual(await broken.exit, [1, null]);
  assert.match(broken.log(), /not a database|malformed/i);
  assert.deepEqual(readFileSync(path), corrupted);
  writeFileSync(path, original);
  assert.equal((await f.start()).child.exitCode, null);
});

test('SQLite rolls back a SIGKILL transaction with pages spilled before commit', { timeout: 30_000 }, async t => {
  const f = fixtureProject(t);
  const index = projectIndex(f.project);
  const row = index.register({ addr: 'original', role: 'leader', project: f.project, backend: 'headless', cwd: f.project });
  const path = join(f.project, '.project/index.sqlite');
  const script = [
    "import { DatabaseSync } from 'node:sqlite'",
    "const db = new DatabaseSync(process.argv[1])",
    "db.exec('PRAGMA journal_mode=DELETE; PRAGMA cache_size=2; BEGIN IMMEDIATE')",
    "db.exec(\"UPDATE sessions SET task='not committed' WHERE addr='original'\")",
    "const put = db.prepare(\"INSERT INTO sessions(addr, project, backend, task) VALUES (?, ?, 'headless', ?)\")",
    "for (let n = 0; n < 96; n++) put.run('partial-' + n, '/fixture', 'x'.repeat(6000))",
    "process.kill(process.pid, 'SIGKILL')",
  ].join('\n');
  const child = spawnProcess(process.execPath, ['--input-type=module', '-e', script, path], { stdio: 'ignore' });
  assert.deepEqual(await once(child, 'exit'), [null, 'SIGKILL']);
  const journal = readFileSync(path + '-journal');
  assert.ok(journal.length > 512);
  assert.equal(journal.subarray(0, 8).toString('hex'), 'd9d505f920a163d7');
  index.initialize();
  assert.deepEqual(index.query(), [row]);
  f.write('verified-sqlite.json', { recovered: true, rows: index.query().length, rollbackBytes: journal.length });
});

test('watch, notifications, queued TUI delivery and handover recover across daemon SIGKILL', { concurrency: 3, timeout: 65_000 }, async t => {
  const rates = ['before', 'after', 'torn'].map(moment => ['watch-stuck', moment]);
  const stages = [...rates, ['notification', 'before'], ['notification', 'after'], ['retention', 'before'], ['retention', 'after']];
  await Promise.all(stages.map(([stage, moment]) => t.test(stage + ' ' + moment, async t => {
    const f = fixtureProject(t);
    const proc = await f.start();
    const retention = stage === 'retention';
    const { session, deliveryId } = await f.spawn('leader', 'LEADER', retention ? {} : { mode: 'tui' });
    const startup = await f.waitMail(deliveryId);
    const paneStatus = (state, kind) => {
      const panes = f.read('panes.json');
      const pane = panes.find(pane => pane.address === session.pane);
      pane.status = { state, kind };
      pane.status_ms = Date.now();
      f.write('panes-next.json', panes);
      renameSync(join(f.project, 'panes-next.json'), join(f.project, 'panes.json'));
      return pane.status_ms;
    };
    let queued;
    if (!retention) {
      paneStatus('working');
      queued = await f.send(session.addr, 'recover queued TUI delivery');
      await f.waitMail(queued.id, message => message?.deliveryModule && message.phase === 'queued');
      assert.equal(f.deliveries(queued.id).length, 0);
    }
    f.arm(stage, moment);
    let incidentId;
    if (retention) {
      const native = f.lines('runtime-pids.jsonl').find(row => row.session === session.sessionId);
      process.kill(native.pid, 'SIGKILL');
    } else {
      const since = paneStatus('error', 'quota');
      incidentId = `${session.addr}:liveness:quota-wait:${since}`;
    }
    await f.killed(proc, stage, moment);
    // After the journal commits, recovery must also work if HC has already left quota-wait.
    const journalCommitted = !retention && (stage === 'notification' || moment === 'after');
    if (journalCommitted) paneStatus('done');
    await f.start();
    const event = await until(async () => {
      const { notifications } = await f.rpc('state', { target: session.addr });
      return notifications.find(event => retention ? event.type === 'leader-exited' :
        event.type === 'session-liveness' && event.reason === 'quota-wait');
    }, stage + ' recovered external event');
    assert.ok(event.id);
    if (retention) {
      const [row] = projectIndex(f.project).query({ addr: session.addr });
      assert.notEqual(row.endedAt, null);
      const manifests = await retainedRecords(f.project, row);
      assert.equal(manifests.length, 1);
      assert.equal(manifests[0].kind, 'session-end');
    } else {
      const stuck = f.lines('.project/watch/events.jsonl').filter(event => event.type === 'stuck');
      assert.equal(stuck.length, 1);
      assert.equal(stuck[0].incidentId, incidentId);
      assert.equal(event.id, incidentId);
    }
    const take = async () => (await f.rpc('notifications', { take: true })).notifications
      .filter(notice => retention || notice.id === event.id);
    assert.equal((await take()).length, 1);
    assert.equal((await take()).length, 0);
    if (queued) {
      if (!journalCommitted) {
        assert.equal(f.deliveries(queued.id).length, 0);
        paneStatus('done');
      }
      // A real quota pause also requires fresh account evidence before dispatch resumes.
      const storage = { storageDir: join(f.project, '.project/loomd') };
      const account = { cli: 'codex', account_ref: 'default', observed_at: new Date().toISOString() };
      await collect({ kind: 'incident', payload: { ...account, session_id: session.addr, status: 'recovered' } }, storage);
      await collect({ kind: 'observations', payload: [{ ...account, source: 'codex-rollout',
        limit_id: 'codex', bucket: 'primary', used_percent: 20 }] }, storage);
      const received = await f.waitMail(queued.id);
      assert.equal(received.completion.body, 'OK recover queued TUI delivery');
      assert.ok(startup.completion.sessionId);
      assert.equal(received.completion.sessionId, startup.completion.sessionId);
      assert.equal(f.deliveries(queued.id).length, 1);
    }
  })));
});
