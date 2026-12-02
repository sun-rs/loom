import assert from 'node:assert/strict';
import { execFile, mkdtempSync, spawn } from '../fixtures/test-process.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { inDirectory, projectIndex, projectReceipt, socketPath } from '../cli/project.mjs';
import { connectUnix } from '../lib/unix-socket.mjs';
import { authorizeSocketCommand, clientCapability, crossProjectUpgradeProof, mayUseLegacyCaller, requireClientProjectScope,
  managesProject, projectManagementCommands, socketCapabilities } from './socket-auth.mjs';
import { preparePeerAuth } from './peer-auth.mjs';
import { createSupervisor } from './supervisor.mjs';
import { lookup, publish } from '../inbox/store.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/loom', import.meta.url));
const daemon = fileURLToPath(new URL('../bin/loomd', import.meta.url));

test('project scope rejects managed identities with a missing or invalid source', t => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'ld-scope-')));
  t.after(() => rmSync(project, { force: true, recursive: true }));
  for (const identity of [{ LOOM_ROLE: 'leader' }, { LOOM_ROLE: 'auditor' }, { LOOM_ROLE: 'worker' },
    { LOOM_ADDR: 'fixture' }, { LOOM_CAPABILITY: 'fixture' }]) {
    for (const LOOM_PROJECT of [undefined, '', join(project, 'missing')]) {
      assert.throws(() => requireClientProjectScope(project, { ...identity, LOOM_PROJECT, LOOM_EXTERNAL_SUPER: '1' }),
        { code: 'forbidden' });
    }
  }
  assert.throws(() => authorizeSocketCommand('layout-adopt', {}, { role: 'super' }, { project }), { code: 'forbidden' });
});

test('every project management route accepts its authenticated root with a legacy index name and rejects foreign scope', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ld-pair-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const local = projectReceipt(join(root, 'p'));
  const foreign = projectReceipt(join(root, 'q'));
  mkdirSync(local.project);
  mkdirSync(foreign.project);
  const cases = [
    ['rotate', 'leader', { self: true, prepare: true }], ['rotate', 'super', { target: 'leader' }],
    ['rotation-policy', 'super', { action: 'scope' }], ['stop', 'leader'], ['spawn', 'leader', { role: 'worker' }],
    ['assign', 'leader'], ['release', 'leader'], ['keep', 'leader'],
    ...['queue', 'steer', 'interrupt'].map(mode => ['send', 'leader', { mode }]),
    ['grant', 'leader', { request: true }], ['grant', 'super', { standing: true }], ['grant', 'super', { revoke: 'fixture' }],
    ['handover', 'leader'], ['layout-adopt', 'super'], ['layout-up', 'super'], ['cli-alias', 'leader'],
    ['switch', 'super'], ['resume', 'super'], ['resume', 'leader', { tier: 'host' }],
    ['project-resume', 'super'], ['worker-resume', 'leader'], ['pause', 'super'], ['pause', 'super', { clear: true }],
    ['worker-check', 'worker'], ['worker-handoff', 'worker'], ['worker-handoff', 'leader', { target: 'task' }], ['senior-override', 'auditor'],
    ['gate-pack', 'leader'], ['gate-pass', 'auditor'], ['gate-reject', 'auditor'], ['escalate', 'leader'],
    ['audit-findings', 'auditor', { id: 'fixture' }], ['todo', 'worker', { action: 'add' }], ['todo', 'worker', { action: 'done' }],
    ...['take', 'complete', 'decision', 'gateComplete', 'resolveDecision'].map(key => ['notifications', 'super', { [key]: true }]),
    ['notifications', 'auditor', { decision: 'fixture', auditEscalation: 'blocking-disagreement' }],
    ['mem', 'leader', { action: 'write' }], ['mem', 'leader', { action: 'update' }], ['mem', 'leader', { action: 'invalidate' }],
    ['memory-proposals', 'auditor', { decision: 'approve' }], ['memory-review', 'auditor', { decision: 'reject' }],
    ['memory-index', 'super'], ['memory-show', 'super'], ['activity-history', 'leader', { raw: true }],
    ...['daemon-stop', 'upgrade', 'upgrade-apply', 'upgrade-holder', 'accounts-switch-agy', 'accounts.codexHotswap',
      'accounts-codex-hotswap', 'accounts.codexAdd', 'accounts.codexRemove', 'accounts.codexReset',
      'accounts.codexMagpieImport', 'accounts.codexMagpieReconcile', 'accounts.codexMagpieExport', 'accounts.codexMagpieAck']
      .map(command => [command, 'super']),
    ['accounts-refresh', 'super'], ...['mark-delivered', 'cancel', 'release'].map(action => ['delivery-admin', 'super', { action }]),
  ];
  assert.deepEqual(new Set(cases.map(([command]) => command).filter(command => !command.startsWith('accounts.codex') &&
    command !== 'accounts-codex-hotswap')), new Set(projectManagementCommands));
  for (const [command, args] of [['send', { mode: 'queue' }], ['stop', {}]]) {
    assert.throws(() => authorizeSocketCommand(command, args, { role: 'leader', project: local.project }, { project: local.project }),
      { code: 'forbidden' });
  }
  for (const [command, args] of [['recover', {}], ['upgrade-plan', {}], ['upgrade-plan-authority', {}], ['status', {}],
    ['todo', { action: 'list' }], ['notifications', { history: true }], ['delivery-admin', { action: 'check' }]]) {
    assert.equal(managesProject(command, args), false);
  }
  for (const [command, role, args = {}] of cases) {
    await t.test(command + (Object.keys(args).length ? ' ' + JSON.stringify(args) : ''), () => {
      const actor = { role, addr: 'fixture-' + role, project: 'P' };
      assert.equal(managesProject(command, args), true);
      assert.doesNotThrow(() => authorizeSocketCommand(command, { ...args, ...local }, actor,
        { project: local.project, authenticatedProject: local }));
      assert.throws(() => authorizeSocketCommand(command, { ...args, ...foreign }, actor,
        { project: foreign.project, authenticatedProject: local }), { code: 'forbidden' });
      assert.throws(() => authorizeSocketCommand(command, { ...args, ...foreign }, actor,
        { project: local.project, authenticatedProject: local }), { code: 'forbidden' });
      assert.throws(() => authorizeSocketCommand(command, { ...args, ...local, projectId: foreign.projectId }, actor,
        { project: local.project, authenticatedProject: local }), { code: 'forbidden' });
    });
  }
});

test('real CLI and daemon use one rule scope for equivalent project paths', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ld-rule-')));
  const project = join(root, 'p');
  const link = join(root, 'link');
  const metadata = join(project, '.project');
  mkdirSync(metadata, { recursive: true });
  symlinkSync(project, link, 'dir');
  writeFileSync(join(metadata, 'policy.json'), JSON.stringify({ rotation: { mode: 'v2' } }));
  const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH, XDG_STATE_HOME: join(root, 'state'),
    LOOM_HERDR_LAYOUT: '0', LOOM_DESKTOP_NOTIFY: '0', LOOM_EXTERNAL_SUPER: '1' };
  const child = spawn(process.execPath, [daemon, '--project', project], { cwd: root, env, stdio: 'ignore' });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill('SIGTERM');
    await exited;
    rmSync(root, { recursive: true, force: true });
  });
  await until(() => wire(project, 'daemon-status', {}).catch(() => undefined));
  for (const [i, path] of [project, project + '/.', project + '/', link, './link/'].entries()) {
    const phase = 'phase' + i;
    const { stdout } = await exec(process.execPath, [cli, 'rule', 'scope', '--phase', phase, '--project', path], { cwd: root, env });
    const scope = JSON.parse(stdout);
    assert.equal(scope.project, project);
    assert.equal(scope.rotationPolicy.phase, i + 1);
  }
  const capability = clientCapability(project, env);
  const scope = path => wire(project, 'rotation-policy', { project: path, action: 'scope', phase: 'raw' }, { capability });
  assert.equal((await scope('.')).rotationPolicy.phase, 6);
  assert.equal((await scope('..')).error?.code, 'forbidden');
});

function simulatedUserHome(root) {
  const file = join(root, 'fixture-user.mjs');
  writeFileSync(file, `
    import os from 'node:os';
    import { syncBuiltinESMExports } from 'node:module';
    const userInfo = os.userInfo;
    os.homedir = () => process.env.HOME;
    os.userInfo = options => ({ ...userInfo(options), homedir: process.env.HOME });
    syncBuiltinESMExports();
  `);
  return file;
}

test('a launched Leader can manage its Workers with an old project name in the index', async t => {
  for (const oldIndex of [false, true]) {
    await t.test(oldIndex ? 'old project name' : 'empty index', async t => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'lr-')));
      const project = join(root, 'p');
      const metadata = join(project, '.project');
      const codex = join(root, 'codex');
      const probe = join(project, 'self-rotation.json');
      const workspace = join(project, 'w');
      mkdirSync(metadata, { recursive: true });
      const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH, XDG_STATE_HOME: join(root, 'state'),
        CODEX_HOME: join(root, 'cx'), LOOM_CODEX_BIN: codex, OAR_CODEX_BIN: codex, LOOM_WORKER_TMP: root,
        LOOM_HERDR_LAYOUT: '0', LOOM_DESKTOP_NOTIFY: '0' };
      mkdirSync(env.CODEX_HOME);
      const git = (...args) => exec('/usr/bin/git', args, { cwd: project, env });
      await git('init', '-q');
      await git('-c', 'user.name=Loom Fixture', '-c', 'user.email=loom@invalid', 'commit', '--allow-empty', '-qm', 'Fixture');
      await git('worktree', 'add', '-qb', 'fixture-worker', workspace);
      writeFileSync(join(metadata, 'policy.json'), JSON.stringify({ deny: [], preferred: [], accounts: { autoRefresh: { enabled: false } } }));
      if (oldIndex) projectIndex(project).register({ addr: 't21', role: 'worker', project: 'P', cwd: project, backend: 'tui',
        cli: 'codex', startedAt: 1, endedAt: 2 });
      const native = new URL('../tasks/PROTO-HARDEN-0/fixtures/native.mjs', import.meta.url);
      writeFileSync(codex, '#!' + process.execPath + '\n' + `
        import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
        import { execFile } from 'node:child_process';
        if (process.env.LOOM_ROLE === 'leader' && process.argv.includes('app-server')) {
          const run = (...args) => new Promise(resolve => execFile(process.env.LOOM_BIN, args, (error, stdout) => {
            const result = JSON.parse(stdout);
            resolve({ exit: error?.code ?? 0, result: result.error?.code ?? result.rotation?.status ?? 'ok',
              addr: result.session?.addr ?? result.rotation?.addr ?? result.addr, projectId: result.projectId,
              message: result.error?.message });
          }));
          const timer = setInterval(async () => {
            if (!existsSync('start-probe')) return;
            clearInterval(timer);
            const worker = readFileSync('start-probe', 'utf8');
            const rotate = await run('role', 'rotate', 'self', '--prepare', '--json');
            const send = await run('send', process.env.LOOM_ADDR, 'Same-project delivery', '--json');
            const keep = await run('card', 'keep', worker);
            const stop = await run('role', 'stop', worker, '--json');
            const spawn = await run('role', 'spawn', 'worker', '--task', 'NEW', '--wave', 'W', '--cwd', ${JSON.stringify(workspace)},
              '--cli', 'codex', '--mode', 'headless', '--model', 'fixture', '--effort', 'high', 'start', '--json');
            writeFileSync('self-rotation.tmp', JSON.stringify({ project: process.env.LOOM_PROJECT,
              projectId: process.env.LOOM_PROJECT_ID, rotate, send, keep, stop, spawn }));
            renameSync('self-rotation.tmp', 'self-rotation.json');
          }, 25);
        }
        await import(${JSON.stringify(native.href)});
      `, { mode: 0o700 });
      const daemonEnv = { ...env, NODE_OPTIONS: `--import=${JSON.stringify(simulatedUserHome(root))}` };
      const child = spawn(process.execPath, [daemon, '--project', project], { cwd: project, env: daemonEnv, stdio: 'ignore' });
      const exited = once(child, 'exit');
      const run = (...args) => exec(process.execPath, [cli, ...args, '--project', project],
        { cwd: project, env: { ...env, LOOM_EXTERNAL_SUPER: '1' }, timeout: 30_000 });
      t.after(async () => {
        try {
          for (const { addr } of projectIndex(project).query({ endedAt: null }).reverse()) await run('role', 'stop', addr, '--json');
        }
        finally {
          child.kill('SIGTERM');
          await exited;
          rmSync(root, { recursive: true, force: true });
        }
      });
      await until(() => wire(project, 'daemon-status', {}).catch(() => undefined));
      const { stdout } = await run('role', 'spawn', 'leader', '--cwd', project, '--cli', 'codex', '--mode', 'headless',
        '--model', 'fixture', '--effort', 'high', 'start', '--json');
      const leader = JSON.parse(stdout).session;
      assert.equal(leader.project, oldIndex ? 'P' : project);
      const named = JSON.parse((await run('role', 'rotate', 'leader', '--prepare', '--json')).stdout);
      assert.equal(named.rotation?.status, 'write-note');
      const worker = JSON.parse((await run('role', 'spawn', 'worker', '--cwd', workspace, '--task', 'OLD', '--wave', 'W',
        '--parent', leader.addr, '--cli', 'codex', '--mode', 'headless', '--model', 'fixture', '--effort', 'high', 'start', '--json')).stdout).session;
      assert.equal(worker.parent, leader.addr);
      writeFileSync(join(project, 'start-probe'), worker.addr);
      const result = await until(() => existsSync(probe) && JSON.parse(readFileSync(probe, 'utf8')));
      assert.equal(result.project, project);
      assert.equal(result.projectId, projectReceipt(project).projectId);
      assert.deepEqual(result.rotate, { exit: 0, result: 'write-note', addr: leader.addr, projectId: result.projectId });
      for (const action of ['send', 'keep', 'stop', 'spawn']) {
        assert.equal(result[action].exit, 0, JSON.stringify({ action, ...result[action] }));
      }
      assert.equal(result.send.addr, leader.addr);
      for (const action of ['keep', 'stop']) assert.equal(result[action].addr, worker.addr);
      assert.ok(result.spawn.addr && result.spawn.addr !== worker.addr);
      assert.equal(projectIndex(project).query({ addr: result.spawn.addr })[0].parent, leader.addr);
      assert.equal(projectIndex(project).query({ addr: leader.addr })[0].project, leader.project);
    });
  }
});

test('Codex mutation socket routes require a capability and an authenticated Super', () => {
  for (const command of ['accounts.codexHotswap', 'accounts-codex-hotswap', 'accounts.codexReset', 'accounts.codexAdd', 'accounts.codexRemove']) {
    for (const actor of [undefined, ...['leader', 'auditor', 'worker'].map(role => ({ role }))]) {
      assert.throws(() => authorizeSocketCommand(command, {}, actor), { code: 'forbidden' });
    }
    assert.doesNotThrow(() => authorizeSocketCommand(command, {}, { role: 'super' }));
    assert.equal(mayUseLegacyCaller(command), false);
  }
});

test('Magpie custody routes deny every caller without an authenticated Super capability', () => {
  for (const command of ['accounts.codexMagpieImport', 'accounts.codexMagpieReconcile',
    'accounts.codexMagpieExport', 'accounts.codexMagpieAck']) {
    assert.equal(mayUseLegacyCaller(command), false);
    for (const actor of [undefined, ...['leader', 'auditor', 'worker'].map(role => ({ role }))]) {
      assert.throws(() => authorizeSocketCommand(command, {}, actor), { code: 'permission-denied' });
    }
    assert.doesNotThrow(() => authorizeSocketCommand(command, {}, { role: 'super' }));
  }
});

function wire(project, command, args, identity = {}) {
  return new Promise((resolve, reject) => {
    const socket = connectUnix(socketPath(project));
    let text = '';
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(JSON.stringify({ command, args, ...identity }) + '\n'));
    socket.on('data', chunk => { text += chunk; });
    socket.once('error', reject);
    socket.once('end', () => resolve(JSON.parse(text)));
  });
}

async function until(read) {
  const deadline = Date.now() + 10_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(80);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for fixture');
}

test('T215 committed daemon protects the queue before authenticated Super rescue', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ld-'));
  const project = join(root, 'p');
  const runtime = join(project, '.project/loomd');
  mkdirSync(runtime, { recursive: true });
  const id = randomUUID();
  const upgradeId = randomUUID();
  const at = Date.now();
  const current = { root: dirname(dirname(daemon)) };
  writeFileSync(join(runtime, 'release.json'), JSON.stringify({ current, upgradeId }));
  writeFileSync(join(runtime, 'upgrade.json'), JSON.stringify({ id: upgradeId, phase: 'committed', target: current,
    startedAt: at, finishedAt: at }));
  publish(project, { id, target: { addr: 'old-leader', provider: 'agy' }, mode: 'queue', requestedMode: 'queue',
    createdAt: at - 61 * 60_000, phase: 'queued', text: 'archived delivery' });
  const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH, XDG_STATE_HOME: join(root, 'state'),
    LOOM_DESKTOP_NOTIFY: '0', LOOM_HERDR_LAYOUT: '0' };
  const child = spawn(process.execPath, [daemon, '--project', project], { cwd: project, env, stdio: 'ignore' });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill('SIGTERM');
    await exited;
    rmSync(root, { recursive: true, force: true });
  });
  await until(() => wire(project, 'daemon-status', {}).catch(() => undefined));
  const external = clientCapability(project, { ...env, LOOM_EXTERNAL_SUPER: '1' });
  for (const action of ['mark-delivered', 'cancel', 'release', 'check']) {
    const args = { action, id, reason: 'fixture rescue' };
    for (const role of ['leader', 'auditor', 'worker']) {
      assert.throws(() => authorizeSocketCommand('delivery-admin', args, { role }), { code: 'forbidden' });
    }
    assert.equal((await wire(project, 'delivery-admin', args, { caller: 'super' })).error?.code, 'forbidden');
  }
  assert.equal(lookup(project, id).phase, 'upgrade-held');
  const resolved = await wire(project, 'delivery-admin', { action: 'cancel', id, reason: 'fixture rescue' }, { capability: external });
  assert.equal(resolved.delivery?.status, 'cancelled');
});


test('invariant [egress] Magpie commands redact the socket, CLI stdout and stderr, and audit', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'm-'));
  const project = join(root, 'p');
  const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH, XDG_STATE_HOME: join(root, 'state'),
    LOOM_DESKTOP_NOTIFY: '0', LOOM_HERDR_LAYOUT: '0' };
  mkdirSync(join(project, '.project'), { recursive: true });
  const sourcePath = join(root, 'logins.json');
  const marker = 'synthetic-must-stay-private-186';
  const tokens = { account_id: 'synthetic-account-id-192', access_token: marker + '-access',
    refresh_token: marker + '-refresh', id_token: marker + '-id' };
  const selector = 'magpie-entry-id';
  const operationId = randomUUID();
  writeFileSync(sourcePath, JSON.stringify([{ id: selector, agent: 'codex', auth: { tokens } }]), { mode: 0o600 });
  const child = spawn(process.execPath, [daemon, '--project', project], { cwd: project, env, stdio: 'ignore' });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null) child.kill('SIGTERM'); await exited; rmSync(root, { recursive: true, force: true }); });
  await until(() => wire(project, 'daemon-status', {}).catch(() => undefined));
  const args = { selector, sourcePath, operationId, sourcePausedConfirmed: true };
  const denied = await wire(project, 'accounts.codexMagpieImport', args, { caller: 'super' });
  assert.equal(denied.error?.code, 'permission-denied');
  const cliEnv = { ...env, LOOM_EXTERNAL_SUPER: '1' };
  const run = (...argv) => exec(process.execPath, [cli, 'admin', 'accounts', 'codex', 'magpie', ...argv, '--project', project],
    { cwd: project, env: cliEnv });
  const importArgs = ['import', selector, '--from-logins', sourcePath, '--operation-id', operationId];
  const errors = [];
  for (const [flags, code] of [[[], 'source-pause-required'], [['--' + marker], 'invalid-arguments']]) {
    await assert.rejects(run(...importArgs, ...flags, '--json'), error => {
      errors.push(error.stdout, error.stderr);
      return JSON.parse(error.stdout).error?.code === code;
    });
  }
  const printed = await run(...importArgs, '--confirm-source-paused');
  assert.match(printed.stdout, /active/);
  const receipt = await wire(project, 'accounts.codexMagpieImport', args, { capability: clientCapability(project, cliEnv) });
  assert.equal(receipt.phase, 'active');
  const observed = [JSON.stringify({ denied, receipt }), printed.stdout, printed.stderr, ...errors,
    readFileSync(join(project, '.project', 'loomd', 'codex-vault-audit.jsonl'), 'utf8')].join('');
  assert.equal(observed.includes(marker), false);
  assert.equal(observed.includes(tokens.account_id), false);
  assert.doesNotMatch(observed, /(?:access|id|refresh)_token/);
});

// This fixture launches a daemon, three native-session probes and many CLI/socket
// requests. Full-suite CPU and process contention can stretch it well beyond the
// normal per-test budget while leaving every functional assertion unchanged.
test('loomd trusts launch capabilities over caller, sender, and role hints', { timeout: 120_000 }, async t => {
  const base = realpathSync(process.env.LOOM_WORKER_TMP || process.env.LOOM_TEST_PS ? tmpdir() : '/tmp');
  const root = mkdtempSync(join(base, 'lsa-'));
  const project = join(root, 'p');
  const metadata = join(project, '.project');
  const state = join(root, 'state');
  const codex = join(root, 'codex');
  const authDir = join(state, 'loom', 'socket-auth', createHash('sha256').update(project).digest('hex'));
  const workerTmp = process.env.LOOM_WORKER_TMP && inDirectory(process.env.LOOM_WORKER_TMP, project)
    ? process.env.LOOM_WORKER_TMP
    : Buffer.byteLength(join(root, 's', '0'.repeat(32) + '.sock')) <= 103 ? root : base;
  const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH, XDG_STATE_HOME: state, CODEX_HOME: join(root, 'cx'),
    LOOM_CODEX_BIN: codex, OAR_CODEX_BIN: codex, LOOM_DESKTOP_NOTIFY: '0', LOOM_HERDR_LAYOUT: '0',
    LOOM_WORKER_TMP: workerTmp,
    ...(process.env.LOOM_TEST_PS && { LOOM_TEST_PS: process.env.LOOM_TEST_PS }),
    ...(process.env.LOOM_TEST_PS_BACKEND && { LOOM_TEST_PS_BACKEND: process.env.LOOM_TEST_PS_BACKEND }),
    ...(process.env.LOOM_TEST_INTEGRATION_BIN && { LOOM_TEST_INTEGRATION_BIN: process.env.LOOM_TEST_INTEGRATION_BIN }) };
  mkdirSync(metadata, { recursive: true });
  mkdirSync(env.CODEX_HOME);
  const git = (...args) => exec('/usr/bin/git', args, { cwd: project, env });
  await git('init', '-q');
  await git('-c', 'user.name=Loom Fixture', '-c', 'user.email=loom@invalid', 'commit', '--allow-empty', '-qm', 'Fixture candidate');
  // The native probes can write while a Worker is checking its starting WIP.
  writeFileSync(join(project, '.git', 'info', 'exclude'),
    '\n/.native/\n/*.probe\n/*.probe.tmp\n/runtime-pids.jsonl\n/native-deliveries.jsonl\n', { flag: 'a' });
  writeFileSync(join(metadata, 'policy.json'), JSON.stringify({ deny: [], preferred: [], delivery: { coalesceMs: 0 } }));
  const native = new URL('../tasks/PROTO-HARDEN-0/fixtures/native.mjs', import.meta.url);
  // The mock's own process calls the CLI with its inherited launch env. The
  // attestation records only booleans and the result code.
  writeFileSync(codex, '#!' + process.execPath + '\n' + `
    import { execFile } from 'node:child_process';
    import { renameSync, writeFileSync } from 'node:fs';
    const { LOOM_ADDR, LOOM_BIN, LOOM_CAPABILITY } = process.env;
    if (LOOM_ADDR && process.argv.includes('app-server')) {
      execFile(LOOM_BIN, ['notifications', '--needs-decision', 'Launch probe', '--kind', 'decision', '--json'], (_error, stdout) => {
        const result = JSON.parse(stdout);
        const path = LOOM_ADDR + '.probe';
        writeFileSync(path + '.tmp', JSON.stringify({ launched: Boolean(LOOM_CAPABILITY),
          inArguments: Boolean(LOOM_CAPABILITY && process.argv.some(arg => arg.includes(LOOM_CAPABILITY))),
          outcome: result.ok ? 'ok' : result.error.code }));
        renameSync(path + '.tmp', path);
      });
    }
    await import(${JSON.stringify(native.href)});
  `, { mode: 0o700 });
  // Keep both home lookups used by Worker credential policy inside this fixture.
  const daemonEnv = { ...env, NODE_OPTIONS: `--import=${JSON.stringify(simulatedUserHome(root))}` };
  const child = spawn(process.execPath, [daemon, '--project', project], { cwd: project, env: daemonEnv, stdio: 'ignore' });
  const exited = once(child, 'exit');
  let external;
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const roster = await wire(project, 'status', {}).catch(() => ({}));
      for (const { addr } of roster.sessions ?? []) await wire(project, 'stop', { target: addr }, { capability: external }).catch(() => {});
      child.kill('SIGTERM');
    }
    await exited;
    rmSync(root, { recursive: true, force: true });
  });
  await until(() => wire(project, 'daemon-status', {}).catch(() => undefined));
  const superEnv = { ...env, LOOM_EXTERNAL_SUPER: '1' };
  external = clientCapability(project, superEnv);
  assert.ok(external);
  assert.equal(lstatSync(join(authDir, 'external-super')).mode & 0o777, 0o600);
  assert.equal(lstatSync(authDir).mode & 0o777, 0o700);
  const spawnArgs = role => ({ role, cwd: project, cli: 'codex', mode: 'headless', model: 'fixture', effort: 'high',
    prompt: 'start', ...(role === 'worker' && { task: 'CARD', wave: 'G1' }) });
  const spawnRole = async (role, capability, overrides = {}) => {
    const response = await wire(project, 'spawn', { ...spawnArgs(role), ...overrides }, { capability });
    assert.equal(response.ok, true, JSON.stringify(response));
    const { addr } = response.session;
    const path = join(authDir, addr);
    assert.equal(lstatSync(path).mode & 0o777, 0o600);
    return { addr, token: readFileSync(path, 'utf8').trim() };
  };
  const leader = await spawnRole('leader', external);
  const auditor = await spawnRole('auditor', external);
  const worker = await spawnRole('worker', leader.token);
  const probes = await Promise.all([leader, auditor, worker].map(({ addr }) => until(() => {
    const path = join(project, addr + '.probe');
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  })));
  assert.deepEqual(probes, ['ok', 'ok', 'forbidden'].map(outcome => ({ launched: true, inArguments: false, outcome })));

  const denied = async (command, args, identity, code = 'forbidden') => {
    const result = await wire(project, command, args, identity);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.error.code, code);
  };
  await t.test('Codex denied attempts leave masked audit receipts', async () => {
    await denied('accounts.codexHotswap', { targetAccount: 'private@example.com' }, { capability: worker.token });
    await denied('accounts.codexReset', { cardId: 'untrusted-credential', confirm: true }, { capability: auditor.token });
    for (const { token } of [worker, leader, auditor]) {
      for (const command of ['Import', 'Reconcile', 'Export', 'Ack']) {
        await denied('accounts.codexMagpie' + command, {}, { capability: token }, 'permission-denied');
      }
    }
    const switches = readFileSync(join(project, '.project', 'loomd', 'codex-switch-audit.jsonl'), 'utf8');
    const resets = readFileSync(join(root, '.loom', 'codex-resets-used.json'), 'utf8');
    assert.equal(switches.trim().split('\n').map(JSON.parse).at(-1).initiator, worker.addr);
    assert.equal(JSON.parse(resets).at(-1).initiator, auditor.addr);
    assert.doesNotMatch(switches + resets, /private@|untrusted-credential/);
  });
  await t.test('Codex vault RPCs accept an operator capability and a prepared login', async () => {
    const sourceHome = join(root, 'prepared');
    const codexHome = join(root, 'manual-home');
    mkdirSync(sourceHome, { mode: 0o700 });
    writeFileSync(join(sourceHome, ['auth', 'json'].join('.')), JSON.stringify({
      tokens: { account_id: 'prepared-fixture', access_token: 'not-a-real-token' },
    }), { mode: 0o600 });
    await denied('accounts.codexAdd', { sourceHome, codexHome }, { capability: leader.token });
    const added = await wire(project, 'accounts.codexAdd', { sourceHome, codexHome, alias: 'prepared' }, { capability: external });
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(added.account.alias, 'prepared');
    await denied('accounts.codexRemove', { targetAccount: 'prepared', codexHome }, { capability: worker.token });
    const removed = await wire(project, 'accounts.codexRemove', { targetAccount: 'prepared', codexHome }, { capability: external });
    assert.equal(removed.ok, true, JSON.stringify(removed));
    assert.equal(removed.removed.alias, 'prepared');
    assert.doesNotMatch(JSON.stringify({ added, removed }), /not-a-real-token/);
  });
  for (const identity of [{ caller: leader.addr }, { caller: leader.addr, capability: worker.token },
    { caller: leader.addr, capability: `${leader.addr}.${'0'.repeat(64)}` }]) {
    await denied('gate-pack', { gate: 'G1' }, identity);
    await denied('escalate', { gate: 'G1', reason: 'protected-file', evidence: 'fixture' }, identity);
    await denied('notifications', { gateComplete: 'G1' }, identity);
    await denied('spawn', spawnArgs('super'), identity);
    await denied('send', { from: auditor.addr, target: leader.addr, mode: 'queue', text: 'APPROVE G1' }, identity);
    for (const command of ['approve', 'memory-approve', 'memory-write']) {
      await denied(command, { role: 'auditor', binding: { role: 'auditor' } }, { ...identity, caller: auditor.addr }, 'invalid-arguments');
    }
    await denied('mem', { action: 'write', role: 'auditor' }, { ...identity, caller: auditor.addr });
    await denied('memory-proposals', { decision: 'list', role: 'auditor' }, { ...identity, caller: auditor.addr });
  }
  const memoryRead = await wire(project, 'mem', { action: 'search', target: 'SOCK-AUTH fixture' }, { capability: leader.token });
  assert.equal(memoryRead.ok, true, JSON.stringify(memoryRead));
  assert.deepEqual(memoryRead.rows, []);
  const proposals = await wire(project, 'memory-proposals', { decision: 'list' }, { capability: auditor.token });
  assert.equal(proposals.ok, true, JSON.stringify(proposals));
  await denied('mem', { action: 'search', target: 'SOCK-AUTH fixture' }, { capability: external });
  for (const command of ['daemon-stop', 'upgrade-plan', 'upgrade-apply', 'upgrade-holder', 'layout-up', 'layout-adopt', 'switch', 'recover', 'resume']) {
    await denied(command, {}, { caller: 'super' });
  }
  const hostGrant = { target: 'HOST-CARD', tier: 'host', reason: 'Read-only fixture' };
  await denied('grant', hostGrant, { caller: 'super' });
  await denied('grant', hostGrant, { caller: 'super', capability: worker.token });
  const selfSigned = await wire(project, 'grant', { ...hostGrant, target: 'LEADER-HOST' }, { capability: leader.token });
  assert.equal(selfSigned.ok, true, JSON.stringify(selfSigned));
  assert.equal(selfSigned.grant.issuedBy, leader.addr);
  await denied('grant', { ...hostGrant, request: true }, { caller: leader.addr, capability: worker.token });
  const requested = await wire(project, 'grant', { ...hostGrant, request: true }, { capability: leader.token });
  assert.equal(requested.requested.uses, 1);
  const issued = await wire(project, 'grant', hostGrant, { capability: external });
  assert.equal(issued.grant.remaining, 1);
  assert.match(issued.warning, /not fail-closed for Codex tool paths/);
  const unconfinedGrant = { ...hostGrant, target: 'HOST-UNCONFINED', unconfined: true };
  await denied('grant', unconfinedGrant, { caller: 'super' });
  await denied('grant', unconfinedGrant, { caller: 'super', capability: leader.token });
  await denied('grant', unconfinedGrant, { caller: worker.addr, capability: worker.token });
  const issuedUnconfined = await wire(project, 'grant', unconfinedGrant, { capability: external });
  assert.equal(issuedUnconfined.grant.unconfined, true);
  assert.match(issuedUnconfined.warning, /unconfined/i);
  await t.test('host and integration Workers can preflight but cannot apply an upgrade', async () => {
    const host = await spawnRole('worker', leader.token, { task: hostGrant.target, tier: 'host' });
    const integration = await spawnRole('worker', leader.token, { task: 'INTEGRATION', tier: 'integration' });
    const target = join(root, 'candidate');
    const args = { target };
    await denied('upgrade-plan', { ...args, tier: 'host' }, { capability: worker.token });
    for (const elevated of [host, integration]) {
      const plan = await wire(project, 'upgrade-plan', args, { capability: elevated.token });
      assert.equal(plan.ok, true, JSON.stringify(plan));
      assert.ok(plan.preflight.sessions.some(session => session.addr === elevated.addr));
      for (const command of ['upgrade', 'upgrade-apply', 'upgrade-holder']) {
        await denied(command, args, { capability: elevated.token });
      }
    }
    const replacement = await wire(project, 'grant', hostGrant, { capability: external });
    assert.equal(replacement.ok, true, JSON.stringify(replacement));
    await denied('upgrade-plan', args, { capability: host.token });
  });
  await t.test('cross-project upgrade check keeps Worker credentials and candidate execution in scope', async t => {
    const other = join(root, 'q');
    mkdirSync(join(other, '.project'), { recursive: true });
    writeFileSync(join(other, '.project/policy.json'), '{"preferred":[],"deny":[]}');
    const child = spawn(process.execPath, [daemon, '--project', other], { cwd: other, env: daemonEnv, stdio: 'ignore' });
    const exited = once(child, 'exit');
    t.after(async () => { child.kill('SIGTERM'); await exited; });
    await until(() => wire(other, 'daemon-status', {}).catch(() => undefined));
    await t.test('cross-project role management is bound to the destination socket', async () => {
      const destination = { capability: clientCapability(other, superEnv) };
      const spawnInput = { ...spawnArgs('leader'), cwd: other, project: other };
      const commands = { rotate: { target: 'leader', project: other, prepare: true },
        stop: { target: 'leader', project: other }, spawn: spawnInput };
      for (const actor of [leader, auditor, worker]) {
        for (const [command, args] of Object.entries(commands)) {
          const result = await wire(other, command, args, { capability: actor.token });
          assert.equal(result.error?.code, 'forbidden', command);
        }
      }
      const wrongScope = await wire(project, 'stop', { target: 'missing-fixture', project: other }, { capability: leader.token });
      assert.equal(wrongScope.error?.code, 'forbidden');
      const own = projectReceipt(project);
      const destinationProject = projectReceipt(other);
      const self = { self: true, prepare: true };
      for (const [socket, scope] of [[other, destinationProject], [project, destinationProject],
        [project, { ...own, projectId: destinationProject.projectId }]]) {
        const result = await wire(socket, 'rotate', { ...self, ...scope }, { capability: leader.token });
        assert.equal(result.error?.code, 'forbidden');
      }
      const legacySelf = await wire(project, 'rotate', self, { capability: leader.token });
      assert.equal(legacySelf.rotation?.status, 'write-note', legacySelf.error?.message);
      const linked = join(root, 'linked');
      symlinkSync(project, linked, 'dir');
      for (const own of [project + '/.', project + '/', linked, '.']) {
        const checked = await wire(project, 'todo', { action: 'add', project: own }, { capability: leader.token });
        assert.equal(checked.error?.code, 'invalid-arguments', checked.error?.message);
      }
      const spawned = await wire(other, 'spawn', spawnInput, destination);
      assert.equal(spawned.session?.project, other, spawned.error?.message);
      try {
        for (const mode of ['queue', 'steer', 'interrupt']) {
          const sent = await wire(other, 'send', { mode, target: spawned.session.addr, text: 'Foreign scope' },
            { capability: leader.token, projectId: destinationProject.projectId });
          assert.equal(sent.error?.code, 'forbidden', mode);
        }
        const missingBearer = await wire(other, 'send', { mode: 'queue', target: spawned.session.addr, text: 'Managed caller' },
          { managed: true, projectId: destinationProject.projectId });
        assert.equal(missingBearer.error?.code, 'forbidden');
        await assert.rejects(exec(process.execPath, [cli, 'send', spawned.session.addr, 'Foreign scope', '--json', '--project', other],
          { cwd: project, env: { ...env, LOOM_PROJECT: project, LOOM_PROJECT_ID: own.projectId,
            LOOM_ROLE: 'leader', LOOM_ADDR: leader.addr, LOOM_CAPABILITY: leader.token } }),
        error => error.code === 3 && JSON.parse(error.stdout).error.code === 'forbidden');
        const rotated = await wire(other, 'rotate', commands.rotate, destination);
        assert.equal(rotated.rotation?.status, 'write-note', rotated.error?.message);
      } finally {
        const stopped = await wire(other, 'stop', commands.stop, destination);
        assert.equal(stopped.addr, spawned.session.addr);
        assert.ok(Number.isFinite(stopped.endedAt));
      }
    });
    const host = await spawnRole('worker', leader.token, { task: unconfinedGrant.target, tier: 'host' });
    const target = join(root, 'candidate');
    for (const name of 'adapters bin cli daemon evidence handover inbox index lib memory relay runtimes schema tui watch'.split(' ')) {
      mkdirSync(join(target, name), { recursive: true });
    }
    for (const file of ['package.json', 'package-lock.json']) writeFileSync(join(target, file), '{}');
    writeFileSync(join(target, 'bin', 'loomd'), `
      import { releaseDigest } from ${JSON.stringify(new URL('./release.mjs', import.meta.url).href)};
      const root = process.cwd();
      if (!process.env.LOOM_PREFLIGHT_FIXTURE || process.env.LOOM_CAPABILITY) process.exit(1);
      console.log(JSON.stringify({ root, digest: releaseDigest(root), daemonProtocol: 1, socketAuthVersion: 1,
        hostProtocol: 1, hostProtocols: [1, 2, 3], ptyProtocol: 3, ptyProtocols: [0, 1, 2, 3],
        storageVersions: [0, 1, 2], platform: process.platform, arch: process.arch, node: process.versions.node }));
    `);
    const callerEnv = identity => ({ ...env, LOOM_PROJECT: project, LOOM_ADDR: identity.addr, LOOM_CAPABILITY: identity.token,
      LOOM_PREFLIGHT_FIXTURE: '1', LOOM_AGY_BIN: codex, LOOM_OPENCODE_BIN: codex });
    const run = (identity, ...flags) => exec(process.execPath,
      [cli, 'admin', 'upgrade', '--project', other, '--release', target, '--json', ...flags],
      { cwd: project, env: callerEnv(identity) });
    const foreignBearer = await wire(other, 'upgrade-plan', { target }, { capability: host.token });
    assert.equal(foreignBearer.error?.code, 'forbidden');
    const proof = crossProjectUpgradeProof(other, callerEnv(host));
    await denied('upgrade-plan', { target, proof }, {});
    const crossApply = await wire(other, 'upgrade-apply', { target, proof });
    assert.equal(crossApply.error?.code, 'forbidden');
    const result = await run(host, '--check').catch(error => assert.fail(error.stdout || error.message));
    const plan = JSON.parse(result.stdout);
    assert.equal(plan.eligible, true, result.stdout);
    assert.equal(plan.project, other);
    assert.equal(plan.target.root, target);
    const forbidden = error => JSON.parse(error.stdout).error.code === 'forbidden';
    await assert.rejects(run(host), forbidden);
    await assert.rejects(run(worker, '--check'), forbidden);
    assert.equal((await wire(project, 'grant', unconfinedGrant, { capability: external })).ok, true);
    await assert.rejects(run(host, '--check'), forbidden);
    for (const file of ['upgrade.json', 'release.json', 'prompt-smoke.json']) {
      assert.equal(existsSync(join(other, '.project', 'loomd', file)), false);
    }
  });
  await denied('accounts-refresh', {}, { caller: 'super' });
  await denied('accounts-refresh', {}, { capability: leader.token });
  await denied('accounts-refresh', {}, { capability: worker.token });
  await denied('notifications', { take: true }, { caller: 'super' });
  await denied('send', { from: 'super', target: auditor.addr, mode: 'queue', text: 'spoof' }, { caller: 'super' });
  const anon = await wire(project, 'send', { target: auditor.addr, mode: 'queue', id: randomUUID(), text: 'unattributed' });
  assert.equal(anon.deliveryStatus, 'refused');
  const accepted = await wire(project, 'send', { target: leader.addr, mode: 'queue', text: 'unattributed' });
  assert.equal(accepted.ok, true);
  const privileged = await wire(project, 'gate-pack', { gate: 'G1', candidate: 'HEAD' }, { capability: leader.token, caller: worker.addr });
  assert.equal(privileged.ok, true, JSON.stringify(privileged));
  assert.equal((await wire(project, 'escalate', { gate: 'G1', reason: 'protected-file', evidence: 'fixture' },
    { capability: leader.token })).ok, true);
  assert.equal((await wire(project, 'send', { from: 'super', target: auditor.addr, mode: 'queue', text: 'Super message' },
    { capability: external })).ok, true);
  await assert.rejects(exec(process.execPath, [cli, 'gate', 'pack', 'G1', '--reuse', '--project', project, '--json'], {
    cwd: project, env: { ...superEnv, LOOM_ADDR: leader.addr, HC_TERMINAL_ID: auditor.addr },
  }), error => JSON.parse(error.stdout).error.code === 'forbidden');
  assert.equal((await wire(project, 'stop', { target: auditor.addr }, { capability: external })).ok, true);
  assert.equal(existsSync(join(authDir, auditor.addr)), false);
  await denied('notifications', { decision: 'stale', kind: 'decision' }, { capability: auditor.token });
});

test('project capabilities are distinct and state inside a worktree is refused', t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'lsa-state-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = join(root, 'first');
  const second = join(root, 'second');
  mkdirSync(first);
  mkdirSync(second);
  mkdirSync(join(second, '.git'));
  const env = { XDG_STATE_HOME: join(root, 'state'), LOOM_EXTERNAL_SUPER: '1' };
  socketCapabilities(first, env);
  const other = socketCapabilities(second, env);
  const firstToken = clientCapability(first, env);
  assert.ok(firstToken && firstToken !== clientCapability(second, env));
  assert.equal(other.identify(firstToken, () => undefined), undefined);
  assert.equal(clientCapability(second, { LOOM_PROJECT: first, LOOM_CAPABILITY: firstToken }), undefined);
  assert.throws(() => socketCapabilities(second, { XDG_STATE_HOME: join(second, 'state') }), /outside the project/);
  assert.throws(() => socketCapabilities(first, { XDG_STATE_HOME: join(second, 'state') }), /outside Git worktrees/);
});

test('kernel ancestry binds a legacy TUI descendant to its recorded pane birth', async t => {
  const peers = preparePeerAuth();
  if (!peers.available) return t.skip('Kernel peer identity is unavailable');
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'lsa-pane-'));
  mkdirSync(join(project, '.project'));
  writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({ preferred: [], deny: [] }));
  const rootSource = join(project, 'pane.mjs');
  const submitter = join(project, 'submitter.mjs');
  writeFileSync(submitter, `
    import { createConnection } from 'node:net';
    const socket = createConnection(process.argv[2]);
    socket.on('connect', () => socket.write('{}\\n'));
    socket.on('data', chunk => process.stdout.write(chunk));
  `);
  writeFileSync(rootSource, `
    import { execFile } from 'node:child_process';
    process.on('message', () => execFile(process.execPath, [${JSON.stringify(submitter)}, ${JSON.stringify(socketPath(project))}],
      (error, stdout) => process.send(error ? null : JSON.parse(stdout))));
  `);
  const created = Date.now();
  const pane = spawn(process.execPath, [rootSource], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = once(pane, 'exit');
  let terminal;
  let server;
  const supervisor = createSupervisor(project, { report: () => {}, sessionOptions: {
    async openPane() {
      terminal = { address: 't1', cwd: project, state: 'live', pid: pane.pid, created_ms: created, status_ms: created };
      return { terminal, nativeId: randomUUID() };
    },
    async getPane() { return terminal; },
    async callHc(command) {
      if (command === 'kill') terminal = { ...terminal, state: 'finished', finished_ms: Date.now() };
      return terminal;
    },
  } });
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await supervisor.shutdown();
    pane.kill('SIGTERM');
    await exited;
    rmSync(project, { recursive: true, force: true });
  });
  const { session } = await supervisor.handle('spawn', { role: 'leader', cwd: project, cli: 'codex', mode: 'tui',
    model: 'fixture', effort: 'high', prompt: 'Fixture startup' });
  const eligible = new Set(supervisor.legacySessions().map(row => row.addr));
  let changedBirth = false;
  server = createServer(socket => socket.once('data', async () => {
    const ancestors = peers.ancestors(socket);
    const proof = changedBirth ? ancestors.map(row => row.pid === pane.pid ? { ...row, birth: row.birth + 1 } : row) : ancestors;
    const actor = await supervisor.legacyPeerCaller(proof, eligible);
    socket.end(JSON.stringify({ addr: actor?.addr ?? null }));
  })).listen(socketPath(project));
  await once(server, 'listening');
  const fromPane = async () => {
    const reply = once(pane, 'message');
    pane.send(true);
    return (await reply)[0];
  };
  assert.deepEqual(await fromPane(), { addr: session.addr });
  assert.deepEqual(await wire(project, 'state', {}, { caller: session.addr }), { addr: null });
  changedBirth = true;
  assert.deepEqual(await fromPane(), { addr: null });
  changedBirth = false;
  await supervisor.handle('stop', { target: session.addr });
  assert.deepEqual(await fromPane(), { addr: null });
});
