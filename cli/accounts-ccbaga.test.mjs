import assert from 'node:assert/strict';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { constants, gzipSync, zstdCompressSync } from 'node:zlib';
import { checkClaudeBinding } from '../daemon/claude-slot.mjs';
import { resolveAccounts } from '../lib/accounts/global.mjs';
import { selectedClaudeAccount } from '../lib/accounts/profiles.mjs';
import { main } from './loom.mjs';
import { CommandError } from './sessions.mjs';

const identity = 'a'.repeat(32);
const generation = 'c'.repeat(32) + '.baga';
const operation = '00000000-0000-4000-8000-000000000001';
const anotherOperation = '00000000-0000-4000-8000-000000000002';
const displayName = 'Private fixture label';
const fixtureSecret = 'synthetic archive OAuth marker';
const fixtureAccount = { accountUuid: 'account-a', emailAddress: 'Team-A@example.test', organizationUuid: 'org-a' };
const credentialName = 'credentials.json';
const sensitive = /OAuth marker|fixture-refresh|fixture-api-key/;

function mockFs(t, method, intercept) {
  const original = fs[method];
  const mock = t.mock.method(fs, method, (...args) => intercept(original, ...args));
  syncBuiltinESMExports();
  return () => {
    mock.mock.restore();
    syncBuiltinESMExports();
  };
}

function tarMember(name, contents, type = '0') {
  const body = Buffer.from(contents);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000600\0', 100);
  header.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar  \0', 257);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512)]);
}

function syntheticArchive(key, accountKey, { legacy, manifestId = identity, linked = false, credentialSource } = {}) {
  const home = '/synthetic-home';
  const sources = [
    { path: home + '/.claude/.credentials.json', category: 'account', keys: ['claudeAiOauth'] },
    { path: home + '/.claude.json', category: 'account', keys: ['oauthAccount'] },
    { path: home + '/Library/Application Support/Claude/Local Storage', category: 'desktop', keys: [] },
  ];
  const secret = accessToken => ({ claudeAiOauth: { accessToken, refreshToken: 'fixture-refresh' } });
  const hasKeychain = ['keychain', 'both'].includes(credentialSource);
  const hasFile = ['file', 'both'].includes(credentialSource);
  const manifest = { version: 1, id: manifestId, home, platform: 'macos', policy: {}, sources,
    credentials: hasKeychain ? [{ service: 'Claude Code-credentials', account: 'fixture',
      data: Buffer.from(JSON.stringify(secret(fixtureSecret))).toString('base64') }] : [],
    fingerprints: [[], [], []], ...(!legacy && { account_key: accountKey }) };
  const longPath = 'data/2/' + 'long'.repeat(27);
  const packed = Buffer.concat([
    tarMember('data/0', JSON.stringify(hasFile ? secret('synthetic file OAuth marker') : {})),
    tarMember('data/1', JSON.stringify({ oauthAccount: { ...fixtureAccount, token: fixtureSecret }, primaryApiKey: 'fixture-api-key' })),
    tarMember('data/2/', '', '5'), tarMember('././@LongLink', longPath + '\0', 'L'),
    tarMember(longPath, randomBytes(70_000), linked ? '2' : '0'),
    tarMember('manifest.json', JSON.stringify(manifest)), Buffer.alloc(1024),
  ]);
  const compressed = legacy ? gzipSync(packed) :
    zstdCompressSync(packed, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  const magic = Buffer.from('BAGAID01');
  const wrapNonce = randomBytes(12);
  const dataKey = randomBytes(32);
  const seal = (secretKey, nonce, aad, bytes) => {
    const cipher = createCipheriv('aes-256-gcm', secretKey, nonce).setAAD(aad);
    return Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  };
  const frames = [magic, wrapNonce, seal(key, wrapNonce, magic, dataKey)];
  for (let counter = 0, start = 0; start <= compressed.length; counter++) {
    const size = Math.min(64 * 1024, compressed.length - start);
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64BE(BigInt(counter), 4);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(size + 16);
    frames.push(length, seal(dataKey, nonce, length, compressed.subarray(start, start + size)));
    if (size === 0) break;
    start += size;
  }
  return Buffer.concat(frames);
}

function fixture(t, options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baga-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = join(root, 'identity-vault');
  const dbPath = join(vault, 'identities.sqlite');
  const archive = join(vault, generation);
  const table = join(root, 'loo\u0301m', 'accounts.json');
  const defaultSlot = join(root, '.claude');
  const key = randomBytes(32);
  const accountKey = createHmac('sha256', key).update('["uuid","account-a","org-a"]').digest('hex');
  const encrypted = syntheticArchive(key, accountKey, options);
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
    identity, displayName, generation, 1700000000000, encrypted.length, '{}', 0, options.catalogKey ?? accountKey);
  db.close();
  for (const [name, value] of Object.entries({ HOME: root, LOOM_ACCOUNTS_FILE: table, LOOM_EXTERNAL_SUPER: '1' })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous);
  }
  const stdout = [], stderr = [];
  const capture = (stream, output) => {
    const write = stream.write.bind(stream);
    t.mock.method(stream, 'write', (chunk, ...args) => {
      if (typeof chunk !== 'string') return write(chunk, ...args);
      output.push(chunk);
      return true;
    });
  };
  capture(process.stdout, stdout);
  capture(process.stderr, stderr);
  const keychain = { put: t.mock.fn(), remove: t.mock.fn() };
  const assertNoKeychain = () => assert.deepEqual([keychain.put.mock.callCount(), keychain.remove.mock.callCount()], [0, 0]);
  const run = async ({ from = vault, ref = 'team-a', id = operation, paused = true,
    email = 'team-a@example.test', account } = {}) => {
    const code = await main(['admin', 'accounts', 'claude', 'ccbaga', 'import', identity, '--project', root,
      '--from-vault', from, '--account-ref', ref, '--operation-id', id, '--expected-email', email,
      ...(account ? ['--expected-identity', account] : []),
      '--cell-egress', 'cell-east', ...(paused ? ['--confirm-source-paused'] : []), '--json'], { ccbagaKeychain: keychain });
    assert.equal(sensitive.test([...stdout, ...stderr].join('')), false, 'CLI output exposed the fixture payload');
    return { code, result: JSON.parse(stdout.at(-1)) };
  };
  return { root, vault, dbPath, archive, table, defaultSlot, assertNoKeychain, run };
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
  const config = join(profile.configDir, '.claude.json');
  assert.equal(statSync(config).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(config)), { oauthAccount: fixtureAccount });
  f.assertNoKeychain();
  assert.equal(existsSync(join(profile.configDir, credentialName)), false);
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

for (const [credentialSource, token] of [['both', fixtureSecret], ['file', 'synthetic file OAuth marker']]) {
  test(`invariant [persistence] CCBaga stores ${credentialSource} OAuth only in the private Loom slot file`, async t => {
    const f = fixture(t, { credentialSource });
    let stored;
    const restore = mockFs(t, 'writeFileSync', (write, target, data, ...options) => {
      if (typeof target === 'number' && Buffer.isBuffer(data)) stored = data.toString('utf8');
      return write(target, data, ...options);
    });
    const first = await f.run().finally(restore);
    f.assertNoKeychain();
    assert.equal(first.result.status, 'stored');
    const { configDir } = first.result;
    const credentialPath = join(configDir, credentialName);
    const info = fs.lstatSync(credentialPath);
    assert.deepEqual([info.isFile(), info.mode & 0o7777, info.nlink], [true, 0o600, 1]);
    assert.deepEqual(readdirSync(configDir).sort(), ['.claude.json', credentialName]);
    const expected = { claudeAiOauth: { accessToken: token, refreshToken: 'fixture-refresh' } };
    assert.equal(stored === JSON.stringify(expected), true, 'unexpected payload written to the Loom slot file');
    assert.equal(info.size, Buffer.byteLength(stored));
    assert.deepEqual(readdirSync(f.defaultSlot), ['fixture-default-marker']);
    const config = join(configDir, '.claude.json');
    assert.equal(statSync(config).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(config)), { oauthAccount: fixtureAccount });
    assert.equal(sensitive.test(readFileSync(f.table, 'utf8')), false, 'credential data reached the account table');
    assert.equal(resolveAccounts().profiles[0].ccbagaImport.status, 'stored');
    rmSync(f.vault, { recursive: true });
    assert.deepEqual(await f.run(), first);
    f.assertNoKeychain();
  });
}

test('invariant [egress] CCBaga rejects managed shells including an empty LOOM_ADDR', async t => {
  const f = fixture(t, { credentialSource: 'keychain' });
  const original = process.env.LOOM_ADDR;
  t.after(() => original === undefined ? delete process.env.LOOM_ADDR : process.env.LOOM_ADDR = original);
  for (const address of ['', 'managed-fixture']) {
    process.env.LOOM_ADDR = address;
    assert.equal((await f.run()).result.error?.code, 'forbidden');
  }
  delete process.env.LOOM_ADDR;
  process.env.LOOM_EXTERNAL_SUPER = '0';
  assert.equal((await f.run()).result.error?.code, 'forbidden');
  f.assertNoKeychain();
  assert.equal(existsSync(f.table), false);
});

test('invariant [retry] CCBaga reclaims its own private files after an interrupted import', async t => {
  const f = fixture(t, { credentialSource: 'keychain' });
  const first = await f.run();
  const { configDir } = first.result;
  const { requestKey } = resolveAccounts().profiles[0].ccbagaImport;
  writeFileSync(join(configDir, '.loom-ccbaga-pending'), JSON.stringify({ requestKey, hasCredentials: true }), { mode: 0o600 });
  fs.unlinkSync(f.table);
  assert.deepEqual(await f.run(), first);
  assert.deepEqual(readdirSync(configDir).sort(), ['.claude.json', credentialName]);
  fs.unlinkSync(join(configDir, credentialName));
  assert.equal((await f.run()).result.error?.code, 'operation-conflict');
  const legacy = resolveAccounts();
  legacy.profiles[0].ccbagaImport.status = 'ready';
  writeFileSync(f.table, JSON.stringify({ accounts: legacy }));
  assert.equal((await f.run()).result.status, 'ready');
  f.assertNoKeychain();
});

test('invariant [persistence] CCBaga rejects a credential symlink without changing its target', async t => {
  const f = fixture(t, { credentialSource: 'keychain' });
  const slot = join(dirname(f.table), 'claude-ccbaga-' + operation);
  const sentinel = join(f.defaultSlot, 'fixture-default-marker');
  mkdirSync(slot, { mode: 0o700 });
  symlinkSync(sentinel, join(slot, credentialName));
  assert.equal((await f.run()).result.error?.code, 'ccbaga-slot-conflict');
  assert.equal(fs.lstatSync(join(slot, credentialName)).isSymbolicLink(), true);
  assert.equal(readFileSync(sentinel, 'utf8'), 'default-slot');
  assert.equal(existsSync(f.table), false);
  f.assertNoKeychain();
});

test('invariant [retry] CCBaga removes a partial private file without leaking the writer error', async t => {
  const f = fixture(t, { credentialSource: 'keychain' });
  const restore = mockFs(t, 'writeFileSync', (write, path, data, ...options) => {
    if (typeof path !== 'number' || !Buffer.isBuffer(data)) return write(path, data, ...options);
    write(path, data.subarray(0, 6), ...options);
    throw new CommandError('fixture', fixtureSecret);
  });
  const attempt = await f.run().finally(restore);
  assert.equal(attempt.result.error?.code, 'ccbaga-import-io');
  f.assertNoKeychain();
  assert.deepEqual(readdirSync(dirname(f.table)), []);
  assert.equal((await f.run()).result.status, 'stored');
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
  const f = fixture(t, { credentialSource: 'keychain' });
  const restore = mockFs(t, 'renameSync', (rename, from, to) => {
    if (to === f.table) throw Object.assign(new Error('injected table failure'), { code: 'EIO' });
    return rename(from, to);
  });
  const attempt = await f.run().finally(restore);
  assert.equal(attempt.result.error.code, 'ccbaga-import-io');
  assert.equal(existsSync(f.table), false);
  assert.deepEqual(readdirSync(dirname(f.table)), []);
  f.assertNoKeychain();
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

test('CCBaga imports a legacy gzip snapshot and compares both requested identity fields', async t => {
  const f = fixture(t, { legacy: true, credentialSource: 'file' });
  assert.equal((await f.run({ email: 'wrong@example.test' })).result.error?.code, 'ccbaga-identity-mismatch');
  assert.equal((await f.run({ account: 'account-a:other-org' })).result.error?.code, 'ccbaga-identity-mismatch');
  assert.equal(existsSync(f.table), false);
  assert.equal((await f.run({ account: 'account-a:org-a' })).result.status, 'stored');
  assert.equal(resolveAccounts().profiles[0].expectedIdentity, 'account-a:org-a');
});

test('invariant [egress] CCBaga rejects damaged frames, wrong keys and invalid archive boundaries', async t => {
  const f = fixture(t, { credentialSource: 'keychain' });
  const initial = readFileSync(f.archive);
  const damaged = Buffer.from(initial);
  damaged[80] ^= 1;
  for (const invalid of [damaged, initial.subarray(0, -1), Buffer.concat([initial, Buffer.of(0)])]) {
    writeFileSync(f.archive, invalid);
    const db = new DatabaseSync(f.dbPath);
    db.prepare('UPDATE identities SET bytes = ?').run(invalid.length);
    db.close();
    const result = await f.run();
    assert.equal(result.result.error?.code, 'invalid-ccbaga-archive');
    assert.equal(existsSync(f.table), false);
  }
  writeFileSync(f.archive, initial);
  const db = new DatabaseSync(f.dbPath);
  db.prepare('UPDATE identities SET bytes = ?').run(initial.length);
  db.close();
  writeFileSync(join(f.vault, 'key.bin'), randomBytes(32));
  assert.equal((await f.run()).result.error?.code, 'invalid-ccbaga-archive');
  f.assertNoKeychain();
});

for (const [name, options] of [
  ['wrong manifest ID', { manifestId: 'd'.repeat(32) }],
  ['mismatched SQLite HMAC', { catalogKey: 'b'.repeat(64) }],
  ['linked tar member', { linked: true }],
]) {
  test('CCBaga rejects authenticated archives with ' + name, async t => {
    const f = fixture(t, options);
    assert.equal((await f.run()).result.error?.code, 'invalid-ccbaga-archive');
    assert.deepEqual(readdirSync(dirname(f.table)), []);
  });
}
