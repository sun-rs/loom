import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { checkClaudeBinding } from '../daemon/claude-slot.mjs';
import { resolveAccounts } from '../lib/accounts/global.mjs';
import { selectedClaudeAccount } from '../lib/accounts/profiles.mjs';
import { main } from './loom.mjs';

const identity = 'a'.repeat(32);
const operation = '00000000-0000-4000-8000-000000000001';
const anotherOperation = '00000000-0000-4000-8000-000000000002';
const displayName = 'Private fixture label';
const fixtureSecret = 'synthetic archive OAuth marker';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baga-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = join(root, 'identity-vault');
  const dbPath = join(vault, 'identities.sqlite');
  const archive = join(vault, 'a-generation.baga');
  const table = join(root, 'loom', 'accounts.json');
  const defaultSlot = join(root, '.claude');
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([iv, cipher.update(fixtureSecret), cipher.final(), cipher.getAuthTag()]);
  mkdirSync(vault, { mode: 0o700 });
  mkdirSync(defaultSlot, { mode: 0o700 });
  mkdirSync(dirname(table), { mode: 0o700 });
  writeFileSync(join(defaultSlot, 'fixture-default-marker'), 'default-slot', { mode: 0o600 });
  writeFileSync(join(vault, 'key.bin'), key, { mode: 0o600 });
  writeFileSync(archive, encrypted, { mode: 0o600 });
  writeFileSync(dbPath, '', { mode: 0o600 });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA user_version=3;
    CREATE TABLE identities(id TEXT PRIMARY KEY, name TEXT, archive TEXT, saved_at INTEGER, bytes INTEGER, policy TEXT, empty INTEGER, account_key TEXT);
    CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE identity_summaries(id TEXT PRIMARY KEY, summary TEXT);
    CREATE TABLE browser_bindings(identity TEXT PRIMARY KEY, slot TEXT, seed INTEGER);
    INSERT INTO state VALUES ('active', 'current');
    INSERT INTO browser_bindings VALUES ('${identity}', 'unrelated-browser-slot', 1);`);
  db.prepare('INSERT INTO identities VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    identity, displayName, 'a-generation.baga', 1700000000000, encrypted.length, '{}', 0, 'b'.repeat(64));
  db.close();
  for (const [name, value] of Object.entries({ HOME: root, LOOM_ACCOUNTS_FILE: table, LOOM_EXTERNAL_SUPER: '1' })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous);
  }
  const stdout = [];
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk !== 'string' || !chunk.startsWith('{')) return write(chunk, ...args);
    stdout.push(chunk);
    return true;
  });
  const run = async ({ from = vault, ref = 'team-a', id = operation, paused = true } = {}) => {
    const code = await main(['admin', 'accounts', 'claude', 'ccbaga', 'import', identity, '--project', root,
      '--from-vault', from, '--account-ref', ref, '--operation-id', id, '--expected-email', 'team-a@example.test',
      '--cell-egress', 'cell-east', ...(paused ? ['--confirm-source-paused'] : []), '--json']);
    return { code, result: JSON.parse(stdout.at(-1)) };
  };
  return { root, vault, dbPath, archive, table, defaultSlot, run };
}

test('invariant [idempotency] CCBaga CLI registers an inactive private slot and replays after source removal', async t => {
  const f = fixture(t);
  const sources = [f.dbPath, f.archive, join(f.vault, 'key.bin')];
  const before = sources.map(path => readFileSync(path));
  const first = await f.run();
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.status, 'login-required');
  assert.equal(first.result.operationId, operation);
  const accounts = resolveAccounts();
  assert.deepEqual(accounts.activeProfiles, {});
  assert.equal(selectedClaudeAccount(accounts), undefined);
  assert.equal(await checkClaudeBinding(accounts, {}, f.root), false);
  const [profile] = accounts.profiles;
  assert.equal(profile.accountRef, 'team-a');
  assert.equal(profile.expectedEmail, 'team-a@example.test');
  assert.equal(profile.cellEgress, 'cell-east');
  assert.equal(profile.configDir, first.result.configDir);
  assert.equal(statSync(profile.configDir).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(profile.configDir), []);
  assert.deepEqual(readdirSync(f.defaultSlot), ['fixture-default-marker']);
  assert.deepEqual(sources.map(path => readFileSync(path)), before);
  assert.doesNotMatch(JSON.stringify([first.result, accounts]), new RegExp(displayName + '|' + fixtureSecret + '|unrelated-browser-slot'));
  assert.equal((await f.run({ ref: 'team-b', id: anotherOperation })).result.error.code, 'ccbaga-already-imported');
  rmSync(f.vault, { recursive: true });
  assert.deepEqual(await f.run(), first);
  assert.equal((await f.run({ ref: 'team-b' })).result.error.code, 'operation-conflict');
  assert.equal(await main(['accounts', 'switch', 'claude', 'team-a', '--project', f.root, '--json']), 0);
  assert.equal(selectedClaudeAccount(resolveAccounts()).configDir, profile.configDir);
  await assert.rejects(checkClaudeBinding(resolveAccounts(), {}, f.root), { code: 'resume-mismatch' });
});

test('invariant [egress] CCBaga CLI rejects an unpaused, recovering or symlinked source without registering', async t => {
  const f = fixture(t);
  assert.equal((await f.run({ paused: false })).code, 2);
  const db = new DatabaseSync(f.dbPath);
  db.exec("INSERT INTO state VALUES ('recovery', 'private recovery details')");
  db.close();
  assert.equal((await f.run()).result.error.code, 'ccbaga-source-busy');
  const journal = f.dbPath + '-journal';
  writeFileSync(journal, 'synthetic incomplete journal', { mode: 0o600 });
  assert.equal((await f.run()).result.error.code, 'ccbaga-source-busy');
  rmSync(journal);
  const alias = join(f.root, 'source-link');
  symlinkSync(f.vault, alias);
  assert.equal((await f.run({ from: alias })).result.error.code, 'invalid-ccbaga-source');
  process.env.LOOM_ACCOUNTS_FILE = join(f.defaultSlot, 'accounts.json');
  assert.equal((await f.run()).result.error.code, 'unsafe-ccbaga-destination');
  assert.deepEqual(readdirSync(dirname(f.table)), []);
  assert.deepEqual(readdirSync(f.defaultSlot), ['fixture-default-marker']);
});

test('invariant [retry] CCBaga CLI rolls back a slot when the account table rename fails', async t => {
  const f = fixture(t);
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === f.table) throw Object.assign(new Error('injected table failure'), { code: 'EIO' });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  const attempt = await f.run().finally(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  assert.equal(attempt.result.error.code, 'ccbaga-import-io');
  assert.equal(existsSync(f.table), false);
  assert.deepEqual(readdirSync(dirname(f.table)), []);
  const interruptedSlot = join(dirname(f.table), 'claude-ccbaga-' + operation);
  mkdirSync(interruptedSlot, { mode: 0o700 });
  assert.equal((await f.run()).code, 0);
  assert.equal(resolveAccounts().profiles[0].configDir, interruptedSlot);
});

test('CCBaga import preserves a previously implicit Claude selection', async t => {
  const f = fixture(t);
  const existing = { cli: 'claude', accountRef: 'existing', configDir: join(f.root, 'existing'), models: ['sonnet'] };
  writeFileSync(f.table, JSON.stringify({ accounts: { profiles: [existing] } }), { mode: 0o600 });
  assert.equal((await f.run()).code, 0);
  assert.deepEqual(selectedClaudeAccount(resolveAccounts()), existing);
  assert.deepEqual(resolveAccounts().activeProfiles, {});
});
