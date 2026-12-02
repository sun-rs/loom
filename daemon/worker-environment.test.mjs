import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync, mkdtempSync, registerIntegrationDirectory } from '../fixtures/test-process.mjs';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os, { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { beforeEach, test } from 'node:test';
import { promisify } from 'node:util';
import { hostToolDenial } from '../lib/host-tool-guard.mjs';
import { accountEnvironment, sandboxNativeWorker, workerCodexArgs, workerEnvironment, workerGitWritePaths, workerProviderEnvironment } from './worker-environment.mjs';
import { hostWriteBoundary } from './host-worker.mjs';
import { nestedSeatbeltLimited } from './sandbox-test-capability.mjs';
import { integrationPs, integrationProcessRows } from './integration-processes.mjs';
import { socketPath } from '../cli/project.mjs';

beforeEach(t => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'worker-os-home-'));
  const info = userInfo();
  const mock = t.mock.method(os, 'userInfo', () => ({ ...info, homedir: home }));
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
    rmSync(home, { recursive: true, force: true });
  });
});

for (const profile of ['Codex tools', 'native Seatbelt', 'host Seatbelt']) {
  test(`${profile} deny reading default and configured Codex credentials`, { skip: profile === 'host Seatbelt' && process.platform !== 'darwin' }, t => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'loom-credential-boundary-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cwd = join(root, 'work');
    const login = { HOME: join(root, 'login'), ANTIGRAVITY_APP_DATA_DIR: join(root, 'agy') };
    const env = { HOME: join(root, 'isolated'), TMPDIR: join(root, 'tmp') };
    const custom = { LOOM_CODEX_VAULT_DIR: join(root, 'vault'), LOOM_CODEX_HOME: join(root, 'managed'),
      CODEX_HOME: join(root, 'native-codex'), XDG_STATE_HOME: join(root, 'privileged-state') };
    const policyHome = join(root, 'policy-codex');
    for (const path of [cwd, login.HOME, env.HOME, env.TMPDIR, join(root, '.project')]) mkdirSync(path);
    writeFileSync(join(root, '.project', 'policy.json'), JSON.stringify({ accounts: { codexAutoSwitch: { codexHome: policyHome } } }));
    for (const [key, value] of Object.entries({ HOME: login.HOME, ...custom })) {
      const old = process.env[key];
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
      process.env[key] = value;
    }
    const row = { cli: 'codex', addr: `oar-${randomUUID()}`, role: 'worker', cwd, codexHome: join(root, 'session-codex') };
    const nativeRow = { ...row, cli: 'agy', hostGrant: { write: [] } };
    const policy = profile === 'Codex tools' ? workerCodexArgs(root, row, env)[3] : readFileSync(profile === 'native Seatbelt'
      ? sandboxNativeWorker(root, nativeRow, login, env, '/bin/sh')
      : hostWriteBoundary(root, nativeRow, env, '/bin/sh'), 'utf8');
    const defaults = [login.HOME, userInfo().homedir].flatMap(home => [
      [join(home, '.loom', 'accounts', 'codex'), 'subpath'], [join(home, '.loom', 'codex-home', 'auth.json'), 'literal'],
      [join(home, '.local', 'state', 'loom', 'socket-auth'), 'subpath'],
    ]);
    for (const [path, scope] of [...defaults, [custom.LOOM_CODEX_VAULT_DIR, 'subpath'],
      [join(custom.XDG_STATE_HOME, 'loom', 'socket-auth'), 'subpath'],
      ...[custom.LOOM_CODEX_HOME, custom.CODEX_HOME, policyHome, row.codexHome].map(home => [join(home, 'auth.json'), 'literal'])]) {
      const rule = profile === 'Codex tools' ? `${JSON.stringify(path)}="deny"` : `(deny file-read* (${scope} ${JSON.stringify(path)}))`;
      assert.ok(policy.includes(rule), `missing ${rule}`);
    }
    assert.equal(workerProviderEnvironment(row).CODEX_HOME, custom.CODEX_HOME);
  });
}

test('sandbox, integration and host profiles block the shared activity tree', async t => {
  const { activityStorage } = await import('../lib/activity-paths.mjs');
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-history-boundary-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const cwd = join(project, 'work');
  const env = { HOME: join(project, 'isolated'), TMPDIR: join(project, 'tmp') };
  for (const path of [cwd, env.HOME, env.TMPDIR, join(project, '.project')]) mkdirSync(path);
  const row = { cli: 'codex', addr: `oar-${randomUUID()}`, role: 'worker', cwd };
  const fixture = process.env.LOOM_TEST_FIXTURE_ROOT;
  delete process.env.LOOM_TEST_FIXTURE_ROOT;
  t.after(() => { if (fixture !== undefined) process.env.LOOM_TEST_FIXTURE_ROOT = fixture; });
  const user = userInfo();
  const identity = t.mock.method(os, 'userInfo', () => ({ ...user, homedir: env.HOME }));
  syncBuiltinESMExports();
  t.after(() => { identity.mock.restore(); syncBuiltinESMExports(); });
  const root = activityStorage().canonical;
  for (const integration of [false, true]) {
    assert.ok(workerCodexArgs(project, { ...row, integration }, env)[3].includes(`${JSON.stringify(root)}="deny"`));
  }
  if (process.platform === 'darwin') {
    mkdirSync(root, { mode: 0o700 });
    const record = join(root, 'snapshot');
    const alias = join(cwd, 'alias');
    writeFileSync(record, 'fixture', { mode: 0o600 });
    symlinkSync(root, alias);
    await t.test('kernel denial for host unconfined=false', { skip: nestedSeatbeltLimited }, () => {
      const path = hostWriteBoundary(project, { ...row, cli: 'agy', hostGrant: { write: [], unconfined: false } }, env, '/bin/sh');
      assert.match(readFileSync(path, 'utf8'), /deny file-read\*/);
      assert.ok(readFileSync(path, 'utf8').includes(JSON.stringify(root)));
      for (const source of [record, join(alias, 'snapshot')]) {
        const access = spawnSync(path, ['-c', '/bin/cat "$1"', 'loom-fixture', source], { cwd, encoding: 'utf8' });
        assert.equal(access.status, 1, access.stderr);
        assert.match(access.stderr, /Operation not permitted|Permission denied/);
      }
    });
    await t.test('host unconfined=true uses the native executable and keeps the tool guard', () => {
      const hostGrant = { write: [], unconfined: true };
      assert.equal(hostWriteBoundary(project, { ...row, hostGrant }, env, '/bin/sh'), '/bin/sh');
      assert.equal(hostToolDenial('read_file', { path: record }, {
        LOOM_HOST_GUARD: '1', LOOM_HOST_UNCONFINED: '1', LOOM_HOST_EXPIRES: '9999999999999',
      }), 'The host grant excludes private activity storage');
    });
  }
});

test('worker launch grants only its worktree Git metadata and private HOME, XDG and socket paths', t => {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-worker-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: project, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
  const cwd = join(project, 'worker');
  git('worktree', 'add', '-qb', 'topic/worker', cwd);
  const common = join(project, '.git');
  const branch = join('refs', 'heads', 'topic', 'worker');
  const gitWrites = [join(common, 'worktrees', 'worker'), join(common, 'objects'), join(common, 'packed-refs.lock'),
    join(common, branch), join(common, branch) + '.lock', join(common, 'logs', branch)];
  assert.deepEqual(workerGitWritePaths(project, cwd), gitWrites);
  assert.deepEqual(workerGitWritePaths(project, project), []);

  const global = join(project, 'launcher.gitconfig');
  writeFileSync(global, '[user]\n\tname = Loom Test\n\temail = loom@example.invalid\n[credential]\n\thelper = fixture\n');
  const originalGlobal = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  t.after(() => {
    if (originalGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = originalGlobal;
  });
  const row = { role: 'worker', addr: `oar-${randomUUID()}`, cwd };
  const env = workerEnvironment(row);
  const sibling = workerEnvironment({ ...row, addr: `loom-${randomUUID()}` });
  for (const home of [env.HOME, sibling.HOME]) t.after(() => rmSync(dirname(home), { recursive: true, force: true }));
  assert.notEqual(env.HOME, sibling.HOME);
  assert.notEqual(env.TMPDIR, sibling.TMPDIR);
  assert.equal(env.GIT_CONFIG_GLOBAL, join(env.HOME, '.gitconfig'));
  assert.equal(readFileSync(env.GIT_CONFIG_GLOBAL, 'utf8'), '[user]\n\tname = "Loom Test"\n\temail = "loom@example.invalid"\n');
  assert.equal(env.XDG_RUNTIME_DIR, env.TMPDIR);
  assert.equal(env.TMPPREFIX, join(env.TMPDIR, 'zsh'));
  for (const key of ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) {
    assert.equal(dirname(env[key]), env.HOME);
  }
  for (const dir of [env.HOME, env.TMPDIR]) assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  const [, active, , permission, , feature] = workerCodexArgs(project, row, env);
  assert.match(active, /^default_permissions="loom-worker-/);
  assert.equal(feature, 'features.network_proxy=true');
  const writable = [...permission.matchAll(/"([^"]+)"="write"/g)].map(([, path]) => path);
  assert.deepEqual(writable, [cwd, env.HOME, env.TMPDIR, ...gitWrites]);
  assert.ok(permission.includes(`unix_sockets={"${env.TMPDIR}"="allow","${socketPath(project)}"="allow"}`));
  assert.match(permission, /allow_local_binding=false/);
  const rootWorker = workerCodexArgs(project, { ...row, cwd: project }, env)[3];
  assert.ok(rootWorker.includes(`"${dirname(socketPath(project))}"="read"`));
  git('-C', cwd, 'switch', '--detach', '-q');
  assert.deepEqual(workerGitWritePaths(project, cwd), gitWrites.slice(0, 3));
});

function fixtureWorkerEnvironment(row, directory) {
  const previous = process.env.LOOM_WORKER_TMP;
  try {
    process.env.LOOM_WORKER_TMP = directory;
    return workerEnvironment(row);
  } finally {
    if (previous === undefined) delete process.env.LOOM_WORKER_TMP;
    else process.env.LOOM_WORKER_TMP = previous;
  }
}

test('integration permits limited worktree process listings and keeps the worker network policy', async t => {
  const base = realpathSync(tmpdir());
  const cwd = mkdtempSync(join(base, 'loom-integration-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const row = { role: 'worker', addr: `oar-${randomUUID()}`, cwd };
  const env = fixtureWorkerEnvironment(row, base);
  t.after(() => rmSync(dirname(env.HOME), { recursive: true, force: true }));
  assert.equal(await integrationPs(row, env), undefined);
  const profile = { ...row, integration: true };
  const bridge = await integrationPs(profile, env, process.env.PATH);
  registerIntegrationDirectory(dirname(bridge.env.LOOM_TEST_PS));
  t.after(bridge.close);
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)', 'private-fixture-argument']);
  t.after(() => child.kill());
  const table = join(cwd, 'ps-fixture');
  writeFileSync(table, `#!/bin/sh
printf '%s\n' '${child.pid} ${process.pid} ${process.pid} ${process.getuid()} Tue Dec 1 00:00:00 2026 /bin/node'
`, { mode: 0o700 });
  const backend = process.env.LOOM_TEST_PS;
  process.env.LOOM_TEST_PS = table;
  t.after(() => {
    if (backend === undefined) delete process.env.LOOM_TEST_PS;
    else process.env.LOOM_TEST_PS = backend;
  });
  const run = (...args) => promisify(execFile)(bridge.env.LOOM_TEST_PS, args, { cwd, env: { ...process.env, ...env, ...bridge.env } });
  const { stdout } = await run('-p', String(child.pid), '-o', 'pid=,command=');
  assert.match(stdout, new RegExp(`^${child.pid} .*node`));
  assert.doesNotMatch(stdout, /private-fixture-argument/);
  await assert.rejects(run('-p', String(process.ppid), '-o', 'pid='), { code: 1 });
  await assert.rejects(run('-E'), { code: 2 });
  const baseline = workerCodexArgs(cwd, row, env)[3];
  const integration = workerCodexArgs(cwd, profile, env)[3];
  assert.equal(baseline.split('network=')[1], integration.split('network=')[1]);
  for (const profileArgs of [baseline, integration]) {
    assert.ok(profileArgs.includes(`"${join(homedir(), '.codex', 'auth.json')}"="deny"`));
    assert.ok(profileArgs.includes(`"${join(cwd, '.env')}"="deny"`));
  }
  assert.ok(integration.includes(`"${join(cwd, '.project')}"="read"`));
  assert.deepEqual(integrationProcessRows(new Map([[2, { pid: 2, ppid: 1, uid: 501 }],
    [3, { pid: 3, ppid: 2, uid: 501 }], [4, { pid: 4, ppid: 2, uid: 502 }]]), 1, 501).map(row => row.pid), [2, 3]);
});

test('macOS native workers can write their worktree and state without making the login home writable',
  { skip: process.platform !== 'darwin' || nestedSeatbeltLimited }, t => {
    const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-native-worker-'));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const cwd = join(project, 'work');
    const loginHome = join(project, 'login');
    const data = join(loginHome, '.gemini', 'antigravity-cli');
    const simulatedCredential = join(loginHome, '.codex', 'auth.json');
    const runtime = join(project, '.project', 'loomd');
    const login = { HOME: loginHome, ANTIGRAVITY_APP_DATA_DIR: data };
    for (const path of [cwd, join(data, 'brain'), join(data, 'bin'), dirname(simulatedCredential), runtime]) {
      mkdirSync(path, { recursive: true });
    }
    writeFileSync(simulatedCredential, '{"fixture":true}');
    const row = { role: 'worker', cli: 'agy', addr: `oar-${randomUUID()}`, cwd, codexHome: dirname(simulatedCredential) };
    const env = fixtureWorkerEnvironment(row, project);
    t.after(() => rmSync(dirname(env.HOME), { recursive: true, force: true }));
    const launch = sandboxNativeWorker(project, row, login, env, '/bin/sh');
    execFileSync(launch, ['-c', [
      'test "$HOME" = "$1" && : > "$2/work" && : > "$3/log" && : > "$4/brain/session" && : > "$4/bin/agentapi" &&',
      '! ( : > "$1/outside" ) 2>/dev/null && ! ( : > "$4/settings" ) 2>/dev/null && ! ( : > "$4/bin/other" ) 2>/dev/null &&',
      '! /bin/cat "$5" >/dev/null 2>&1 && ! ( : > "$6/outside" ) 2>/dev/null',
    ].join(' '), 'loom-fixture', login.HOME, cwd, env.HOME, data, simulatedCredential, runtime], {
      cwd, env: { ...process.env, ...env, ...login }, stdio: 'pipe',
    });
    const pty = execFileSync(launch, ['-c', '/usr/bin/script -q "$1/pty" /bin/echo loom-pty-fixture',
      'loom-fixture', env.TMPDIR], { cwd, env: { ...process.env, ...env, ...login },
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 });
    assert.match(pty, /loom-pty-fixture/);
  });

test('restricted worker runs zsh heredocs and commits with hooks without the shared packed-refs lock',
  { skip: process.platform !== 'darwin' || nestedSeatbeltLimited }, t => {
    const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-worker-refs-'));
    t.after(() => rmSync(project, { recursive: true, force: true }));
    const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: project, stdio: 'pipe' });
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Loom');
    git('config', 'user.email', 'loom@example.invalid');
    git('config', 'maintenance.auto', 'true');
    git('commit', '--allow-empty', '-qm', 'base');
    const cwd = join(project, 'work');
    git('worktree', 'add', '-qb', 'worker', cwd);
    git('pack-refs', '--all');
    const packed = join(project, '.git', 'packed-refs');
    const original = readFileSync(packed);
    writeFileSync(join(project, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nprintf ran > hook-proof\n', { mode: 0o755 });
    const login = { HOME: join(project, 'login') };
    mkdirSync(login.HOME);
    const row = { role: 'worker', cli: 'claude', addr: `oar-${randomUUID()}`, cwd };
    const env = fixtureWorkerEnvironment(row, project);
    t.after(() => rmSync(dirname(env.HOME), { recursive: true, force: true }));
    const launch = sandboxNativeWorker(project, row, login, env, '/bin/zsh');
    const result = spawnSync(launch, ['-fc', [
      'set -e', '/bin/cat > content <<\'END\'', 'here document', 'END',
      'test "$(/usr/bin/git config --get maintenance.auto)" = false',
      '/usr/bin/git add content', '/usr/bin/git commit -qm worker',
      'test "$(cat hook-proof)" = ran',
    ].join('\n')], { cwd, env: { ...process.env, ...env, ...login }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /packed-refs\.lock|temp file for here document/);
    assert.equal(readFileSync(join(cwd, 'content'), 'utf8'), 'here document\n');
    assert.deepEqual(readFileSync(packed), original);
    assert.equal(lstatSync(packed + '.lock', { throwIfNoEntry: false }), undefined);
  });

test('Worker hc launch scope comes from its project layout and the canonical executable', async t => {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-hc-scope-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { workerHcEnvironment } = await import('./worker-environment.mjs');
  assert.deepEqual(await workerHcEnvironment(project), {});
  const layout = join(project, '.project', 'loomd');
  mkdirSync(layout, { recursive: true });
  writeFileSync(join(layout, 'layout.json'), '{"space":{"id":"s1"}}');
  const hc = join(project, 'hc');
  writeFileSync(hc, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const original = process.env.LOOM_HC_BIN;
  t.after(() => { if (original === undefined) delete process.env.LOOM_HC_BIN; else process.env.LOOM_HC_BIN = original; });
  process.env.LOOM_HC_BIN = hc;
  assert.deepEqual(await workerHcEnvironment(project), { LOOM_WORKER_HC_BIN: hc, LOOM_WORKER_HC_SPACE: 's1' });
});

test('Claude session environment pins both config selectors to the same slot', () => {
  const configDir = join(tmpdir(), 'claude-slot');
  assert.deepEqual(accountEnvironment('claude', { configDir }), {
    CLAUDE_CONFIG_DIR: configDir, CLAUDE_SECURESTORAGE_CONFIG_DIR: configDir,
  });
});
