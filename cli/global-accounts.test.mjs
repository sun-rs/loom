import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configuredAgyAccount } from '../daemon/worker-environment.mjs';
import { main } from './loom.mjs';

const profile = (accountRef, configDir = '/profiles/' + accountRef) =>
  ({ cli: 'agy', accountRef, configDir, models: ['gemini-4-neon'], authAccount: 'test-' + accountRef });
const accounts = (profiles, agy) => ({ profiles, ...(agy && { activeProfiles: { agy } }) });
const h = profile('h');
const c = profile('c');
const clone = path => JSON.parse(readFileSync(path, 'utf8'));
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
  const log = t.mock.method(console, 'log', () => {});
  const run = (ref, project = f.project) => main(['accounts', 'switch', 'agy', ref, '--project', project]);
  assert.equal(await run('c'), 0);
  assert.match(log.mock.calls.at(-1).arguments[0], /project override.*h/i);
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
  const report = t.mock.method(console, 'log', () => {});
  const run = (...flags) => main(['accounts', 'migrate', f.project, peer, ...flags, '--json']);
  assert.notEqual(await run('--apply'), 0);
  assert.match(report.mock.calls.at(-1).arguments[0], /conflict/i);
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
