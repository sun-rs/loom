import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { globalAccountsPath } from '../lib/accounts/global.mjs';
import { configuredAgyAccount, configuredSessionAccount } from '../daemon/worker-environment.mjs';
import { main } from './loom.mjs';

const profile = (accountRef, configDir = '/profiles/' + accountRef) =>
  ({ cli: 'agy', accountRef, configDir, models: ['gemini-4-neon'], authAccount: 'test-' + accountRef });
const accounts = (profiles, agy) => ({ profiles, ...(agy && { activeProfiles: { agy } }) });
const h = profile('h');
const c = profile('c');
const clone = path => JSON.parse(readFileSync(path, 'utf8'));

function captureStdout(t) {
  const write = process.stdout.write.bind(process.stdout);
  const chunks = [];
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk !== 'string') return write(chunk, ...args);
    chunks.push(chunk);
    return true;
  });
  return chunks;
}

function setEnv(t, name, value) {
  const old = process.env[name];
  process.env[name] = value;
  t.after(() => old === undefined ? Reflect.deleteProperty(process.env, name) : process.env[name] = old);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ga-'));
  const table = join(root, 'global', 'accounts.json');
  const project = join(root, 'project');
  setEnv(t, 'LOOM_ACCOUNTS_FILE', table);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const policy = (rows, dir = project) => {
    mkdirSync(join(dir, '.project'), { recursive: true });
    const path = join(dir, '.project', 'policy.json');
    writeFileSync(path, JSON.stringify({ note: 'keep formatting', accounts: rows }, null, 4) + '\n', { mode: 0o640 });
    chmodSync(path, 0o640);
    return path;
  };
  const global = rows => {
    mkdirSync(join(root, 'global'), { recursive: true, mode: 0o700 });
    writeFileSync(table, JSON.stringify({ accounts: rows }), { mode: 0o600 });
  };
  mkdirSync(project);
  return { root, table, project, global, policy };
}

for (const [name, global, local, expected] of [
  ['global only', accounts([h, c], 'h'), undefined, h],
  ['project only', undefined, accounts([h, c], 'c'), c],
  ['same active, local profile wins', accounts([h, c], 'h'), accounts([profile('h', '/custom/h')], 'h'), profile('h', '/custom/h')],
  ['different active, local wins', accounts([h, c], 'h'), accounts([], 'c'), c],
  ['project adds profiles, uses global active', accounts([h], 'h'), accounts([c]), h],
  ['missing project ref', accounts([h], 'h'), accounts([c], 'missing'), /activeProfiles.agy/],
  ['invalid project directory', accounts([h], 'h'), accounts([profile('h', 'relative')]), /configDir/],
  ['missing global and local', undefined, undefined, /agy.*(accounts|账号)/i],
]) test('agy account precedence: ' + name, t => {
  const f = fixture(t);
  setEnv(t, 'HOME', join(f.root, 'slot-home'));
  if (global) f.global(global);
  if (local) f.policy(local);
  if (expected instanceof RegExp) assert.throws(() => configuredAgyAccount(f.project), expected);
  else assert.deepEqual(configuredAgyAccount(f.project), expected);
});

test('global account metadata rejects invalid fields, widened permissions, and symlinks', t => {
  const f = fixture(t);
  for (const [rows, error] of [
    [accounts([{ ...h, authAccount: undefined }], 'h'), /authAccount/],
    [accounts([{ ...h, cli: 'claude' }]), /authAccount/],
    [accounts([{ ...h, token: 'fake-secret' }]), /profiles/],
    [accounts([h, { ...c, configDir: h.configDir }]), /Duplicate.*configDir/],
  ]) {
    f.global(rows);
    assert.throws(() => configuredAgyAccount(f.project), error);
  }
  f.global(accounts([h], 'h'));
  chmodSync(f.table, 0o644);
  assert.throws(() => configuredAgyAccount(f.project), /0600/);
  rmSync(f.table);
  symlinkSync(f.project, f.table);
  assert.throws(() => configuredAgyAccount(f.project), /symlink/i);
});

test('invariant idempotency accounts switch changes global activation and explains project override', async t => {
  const f = fixture(t);
  f.global(accounts([h, c], 'h'));
  const local = f.policy(accounts([], 'h'));
  const previous = readFileSync(local);
  const log = captureStdout(t);
  const run = (ref, project = f.project) => main(['accounts', 'switch', 'agy', ref, '--project', project]);
  assert.equal(await run('c'), 0);
  assert.match(log.at(-1), /project override.*h/i);
  assert.equal(clone(f.table).accounts.activeProfiles.agy, 'c');
  assert.deepEqual(readFileSync(local), previous);
  assert.equal(configuredAgyAccount(f.project).accountRef, 'h');
  assert.equal(configuredAgyAccount(f.root).accountRef, 'c');
  const inode = statSync(f.table).ino;
  assert.equal(await run('c'), 0);
  assert.notEqual(await run('missing'), 0);
  assert.equal(statSync(f.table).ino, inode);
});

test('invariant persistence migration preflights both pilots, backs up original modes, and retries safely', async t => {
  const f = fixture(t);
  const peer = join(f.root, 'peer');
  const original = f.policy(accounts([h, c], 'h'));
  const conflict = f.policy(accounts([profile('h', '/different/h')], 'h'), peer);
  const report = captureStdout(t);
  const run = (...flags) => main(['accounts', 'migrate', f.project, peer, ...flags, '--json']);
  assert.notEqual(await run('--apply'), 0);
  assert.match(report.at(-1), /conflict/i);
  assert.equal(existsSync(f.table), false);
  f.policy(accounts([h, c], 'c'), peer);
  assert.equal(await run(), 0);
  assert.equal(existsSync(f.table), false);
  const before = new Map([original, conflict].map(path => [path, readFileSync(path, 'utf8')]));
  assert.equal(await run('--apply'), 0);
  assert.deepEqual(clone(f.table).accounts, accounts([h, c], 'h'));
  assert.equal(statSync(f.table).mode & 0o777, 0o600);
  assert.equal(statSync(join(f.root, 'global')).mode & 0o777, 0o700);
  assert.equal(clone(original).accounts, undefined);
  assert.deepEqual(clone(conflict).accounts, { activeProfiles: { agy: 'c' } });
  for (const [path, bytes] of before) {
    const folder = join(path, '..');
    const backups = readdirSync(folder).filter(name => name.startsWith('policy.json.bak-'));
    assert.equal(backups.length, 1);
    const backup = join(folder, backups[0]);
    assert.equal(readFileSync(backup, 'utf8'), bytes);
    assert.equal(statSync(backup).mode & 0o777, 0o640);
    assert.match(readFileSync(path, 'utf8'), /\n {4}"note": "keep formatting"/);
  }
  const inode = statSync(f.table).ino;
  assert.equal(await run('--apply'), 0);
  assert.equal(statSync(f.table).ino, inode);
});

test('redacted pilot policies migrate to the original refs and switch new user and project sessions together', async t => {
  const f = fixture(t);
  const projects = ['loom-pilot2', 'loom-pilot-cell'].map(name => {
    const project = join(f.root, name);
    const snapshot = JSON.parse(readFileSync(new URL(`./fixtures/${name}-accounts.json`, import.meta.url)));
    const path = f.policy(snapshot.accounts, project);
    writeFileSync(path, JSON.stringify(snapshot, null, 4) + '\n');
    return project;
  });
  const log = captureStdout(t);
  assert.equal(await main(['accounts', 'migrate', ...projects, '--apply', '--json']), 0);
  const result = JSON.parse(log.at(-1));
  for (const plan of result.projects) {
    assert.deepEqual(plan.remainingAccountKeys, []);
    const { accounts: _formerAccounts, ...nonAccountPolicy } = clone(plan.backup);
    assert.deepEqual(clone(join(plan.project, '.project', 'policy.json')), nonAccountPolicy);
  }
  assert.deepEqual(clone(f.table).accounts.profiles.map(row => [row.accountRef, row.authAccount]), [
    ['agy-hevroncandler434', 'hevroncandler434'], ['agy-conquer9799', 'conquer9799'],
  ]);
  setEnv(t, 'HC_TERMINAL_ID', 'tfixture');
  for (const ref of ['agy-hevroncandler434', 'agy-conquer9799', 'agy-hevroncandler434']) {
    assert.equal(await main(['accounts', 'switch', 'agy', ref, '--project', projects[0]]), 0);
    const profile = configuredAgyAccount(projects[0]);
    assert.equal(profile.accountRef, ref);
    assert.equal(configuredAgyAccount(projects[1]).accountRef, ref);
    assert.equal(await main(['agy', '--version'], {
      cwd: projects[0], resolveExecutable: () => '/fixture/agy', report: () => {},
      runForeground(argv) { assert.ok(argv.includes(`ANTIGRAVITY_APP_DATA_DIR=${profile.configDir}`)); return 0; },
    }), 0);
  }
});

test('invariant persistence concurrent switches retain activations for both providers', async t => {
  const f = fixture(t);
  const kimi = { cli: 'kimi', accountRef: 'other', configDir: '/fixture/kimi', models: ['model'] };
  f.global({ profiles: [h, c, kimi], activeProfiles: { agy: 'h' } });
  captureStdout(t);
  const switchTo = (cli, ref) => main(['accounts', 'switch', cli, ref, '--project', f.project]);
  assert.deepEqual(await Promise.all([switchTo('agy', 'c'), switchTo('kimi', 'other')]), [0, 0]);
  assert.deepEqual(clone(f.table).accounts.activeProfiles, { agy: 'c', kimi: 'other' });
});

test('native role HOME does not choose the global table path', () => {
  assert.equal(globalAccountsPath({ HOME: '/native-role-slot' }), join(userInfo().homedir, '.loom', 'accounts.json'));
  assert.equal(globalAccountsPath({ LOOM_HOME: '/override/root', HOME: '/native-role-slot' }), '/override/root/accounts.json');
  assert.equal(globalAccountsPath({ LOOM_ACCOUNTS_FILE: '/override/table.json', LOOM_HOME: '/override/root' }), '/override/table.json');
});

test('migration rejects missing auth before writes and preserves profiles with project-specific models', async t => {
  const f = fixture(t);
  f.global(accounts([h, c], 'h'));
  const tableBefore = readFileSync(f.table);
  const policy = f.policy(accounts([h, { ...c, authAccount: undefined }], 'c'));
  const log = captureStdout(t);
  const run = () => main(['accounts', 'migrate', f.project, '--apply', '--json']);
  assert.notEqual(await run(), 0);
  assert.match(log.at(-1), /authAccount for agy:c/);
  assert.deepEqual(readFileSync(f.table), tableBefore);
  assert.deepEqual(readdirSync(join(f.project, '.project')), ['policy.json']);
  const projectC = { ...c, models: ['project-model'] };
  f.policy(accounts([h, projectC], 'c'));
  assert.equal(await run(), 0);
  assert.deepEqual(clone(policy).accounts, accounts([projectC], 'c'));
  assert.deepEqual(readFileSync(f.table), tableBefore);
});

test('Claude registration validates slot isolation and preserves cell and identity metadata on switch', async t => {
  const f = fixture(t);
  const slot = (accountRef, configDir = join(f.root, accountRef)) => ({
    cli: 'claude', accountRef, configDir, models: ['sonnet'],
    expectedEmail: accountRef + '@example.test', cellEgress: 'cell-' + accountRef,
  });
  const a = slot('a');
  const b = slot('b');
  const link = join(f.root, 'linked');
  mkdirSync(a.configDir);
  symlinkSync(a.configDir, link);
  for (const [profiles, reason] of [
    [[a, slot('b', link)], /symlink/i],
    [[a, slot('b', join(a.configDir, 'nested'))], /overlap/i],
    [[slot('a', '/loom-claude-fixture/slot-2319'), slot('b', '/loom-claude-fixture/slot-20837')], /Keychain.*collision/i],
    [[{ ...a, cellEgress: {} }], /cellEgress/],
  ]) {
    f.global({ profiles });
    assert.throws(() => configuredSessionAccount(f.project, 'claude'), reason);
  }
  f.global({ profiles: [a, b], activeProfiles: { claude: 'a' } });
  mkdirSync(b.configDir);
  const old = configuredSessionAccount(f.project, 'claude');
  assert.equal(await main(['accounts', 'switch', 'claude', 'b', '--project', f.project]), 0);
  assert.deepEqual(old, a);
  assert.deepEqual(configuredSessionAccount(f.project, 'claude'), b);
  assert.deepEqual(clone(f.table).accounts.profiles, [a, b]);
});
