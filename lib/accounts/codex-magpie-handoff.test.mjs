import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createCodexVault } from './codex-vault/index.mjs';

const secret = ['fake-access-7a85', 'fake-refresh-710c', 'fake-identity-8ab2'];
const auth = (id = 'fixture-a', refresh = secret[1]) => ({
  auth_mode: 'chatgpt', tokens: { account_id: id, access_token: secret[0], refresh_token: refresh, id_token: secret[2] },
});

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'magpie-handoff-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vaultDir = join(root, 'vault');
  const codexHome = join(root, 'live');
  const vault = createCodexVault({ vaultDir, codexHome, env: { HOME: root }, lockDir: join(root, 'locks') });
  const sourcePath = join(root, 'logins.json');
  const entry = { id: 'saved-a', agent: 'codex', user: 'person@example.test', auth: auth() };
  const save = (entries = [entry]) => writeFile(sourcePath, JSON.stringify(entries, null, 2) + '\n', { mode: 0o600 });
  await save([{ ...entry, agent: 'claude' }, entry]);
  const args = { sourcePath, selector: entry.id, sourcePausedConfirmed: true, operationId: randomUUID() };
  const log = join(vaultDir, 'handoff', 'state.json');
  const phases = async () => JSON.parse(await readFile(log, 'utf8')).map(row => row.phase);
  return { root, vaultDir, codexHome, vault, sourcePath, entry, save, args, log, phases };
}

const privateMode = async path => (await stat(path)).mode & 0o777;
function redacted(text) {
  for (const token of secret) assert.equal(text.includes(token), false);
  assert.doesNotMatch(text, /person@example\.test|(?:id|access|refresh)_token/);
}

test('invariant [persistence] imports read-only into a private archive and records a redacted handoff', async t => {
  const { vault, vaultDir, sourcePath, args, log, phases } = await fixture(t);
  const before = await readFile(sourcePath);
  const result = await vault.importMagpie(args);
  assert.deepEqual(await readFile(sourcePath), before);
  assert.equal(result.phase, 'active');
  assert.equal(result.owner, 'loom');
  assert.equal(result.authGeneration, 1);
  assert.match(result.lineageFingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(await phases(), ['prepared', 'staged', 'committed', 'active']);
  assert.equal(await privateMode(vaultDir), 0o700);
  assert.equal(await privateMode(join(vaultDir, 'handoff')), 0o700);
  assert.equal(await privateMode(log), 0o600);
  assert.equal(await privateMode(vault.storage.accountAuthPath('fixture-a')), 0o600);
  const [account] = await vault.listAccounts();
  assert.equal(account.alias, result.accountRef);
  assert.equal(account.active, false);
  redacted(JSON.stringify(result) + await readFile(log, 'utf8'));
});

test('invariant [retry] rejects unconfirmed, invalid, ambiguous and duplicate lineages', async t => {
  const { vault, entry, save, args, log } = await fixture(t);
  await assert.rejects(vault.importMagpie({ ...args, sourcePath: '/nonexistent', sourcePausedConfirmed: false }),
    { code: 'source-pause-required' });
  for (const [entries, code] of [
    [[{ ...entry, accessOnly: true }], 'access-only-account'],
    [[entry, entry], 'ambiguous-account'],
    [[{ ...entry, auth: null }], 'invalid-auth-payload'],
    [[{ ...entry, auth: { tokens: { account_id: 'fixture-a', access_token: secret[0] } } }], 'invalid-auth-payload'],
  ]) {
    await save(entries);
    await assert.rejects(vault.importMagpie(args), { code });
  }
  await writeFile(args.sourcePath, '[' + secret[0]);
  await assert.rejects(vault.importMagpie(args), error => {
    redacted(error.message);
    return error.code === 'invalid-magpie-source';
  });
  await assert.rejects(stat(log), { code: 'ENOENT' });
  await save();
  await vault.importMagpie(args);
  await vault.switchAccount('fixture-a');
  for (const duplicate of [auth('FIXTURE-A', 'another-refresh'), auth('different')]) {
    await save([{ ...entry, auth: duplicate }]);
    await assert.rejects(vault.importMagpie({ ...args, operationId: randomUUID() }), { code: 'lineage-conflict' });
  }
});

test('invariant [idempotency] import replay uses the same terminal result without reopening source', async t => {
  const { vault, args, sourcePath, phases } = await fixture(t);
  const [first, parallel] = await Promise.all([vault.importMagpie(args), vault.importMagpie(args)]);
  await rm(sourcePath);
  assert.deepEqual(parallel, first);
  assert.deepEqual(await vault.importMagpie(args), first);
  assert.equal((await phases()).length, 4);
});

for (const [method, expected, lastPhase] of [
  ['stageHandoffImport', 'aborted', 'prepared'],
  ['commitHandoffImport', 'aborted', 'staged'],
  ['commitHandoffImport', 'active', 'staged'],
  ['writeIndexAtomic', 'active', 'committed'],
]) {
  test(`invariant [persistence] reconciles interruption after ${lastPhase}`, async t => {
    const { vault, vaultDir, args, phases } = await fixture(t);
    const original = vault.storage[method];
    vault.storage[method] = async (...args) => {
      if (expected === 'active' && lastPhase === 'staged') await original.apply(vault.storage, args);
      throw new Error('simulated interruption');
    };
    await assert.rejects(vault.importMagpie(args), { code: 'handoff-io-failed' });
    vault.storage[method] = original;
    assert.equal((await phases()).at(-1), lastPhase);
    const [result] = (await vault.reconcileMagpie()).operations;
    assert.equal(result.operationId, args.operationId);
    assert.equal(result.phase, expected);
    assert.equal(result.owner, expected === 'aborted' ? 'magpie' : 'loom');
    assert.deepEqual(await vault.importMagpie(args), result);
    assert.deepEqual(await vault.reconcileMagpie(), { operations: [] });
    assert.deepEqual(await readdir(join(vaultDir, 'handoff')), ['state.json']);
    assert.equal((await vault.listAccounts()).length, expected === 'active' ? 1 : 0);
    assert.equal((await vault.storage.listAccountIds()).length, expected === 'active' ? 1 : 0);
  });
}

test('invariant [persistence] handback exports the newest generation, freezes switching and requires ack', async t => {
  const { root, vault, codexHome, sourcePath, save, entry, args, log, phases } = await fixture(t);
  const { accountRef } = await vault.importMagpie(args);
  const exportDir = join(root, 'receiver');
  await mkdir(exportDir, { mode: 0o700 });
  const outputPath = join(exportDir, 'handoff.json');
  const handback = { accountRef, outputPath, operationId: randomUUID() };
  await vault.switchAccount(accountRef);
  await assert.rejects(vault.exportMagpieHandback(handback), { code: 'account-not-drained' });
  const rotated = auth('fixture-a', 'fake-rotated-2aa0');
  await vault.storage.writeLiveAuthAtomic(codexHome, JSON.stringify(rotated));
  await save([{ ...entry, auth: auth('fixture-b', 'fake-refresh-b') }]);
  const other = await vault.importMagpie({ ...args, operationId: randomUUID() });
  await vault.switchAccount(other.accountRef);
  await assert.rejects(vault.exportMagpieHandback({ ...handback, checkActiveSessions: async () => true }),
    { code: 'account-not-drained' });
  await assert.rejects(vault.exportMagpieHandback({ ...handback, outputPath: sourcePath }), { code: 'unsafe-export-path' });
  await assert.rejects(vault.confirmMagpieHandback(handback), { code: 'receipt-required' });
  const original = vault.storage.publishHandoffExport;
  vault.storage.publishHandoffExport = async (...parameters) => {
    await original.call(vault.storage, ...parameters);
    throw new Error('simulated interruption after atomic publication');
  };
  await assert.rejects(vault.exportMagpieHandback(handback), { code: 'handoff-io-failed' });
  vault.storage.publishHandoffExport = original;
  const pending = (await vault.reconcileMagpie()).operations[0];
  assert.equal(pending.phase, 'handback-prepared');
  assert.equal(pending.authGeneration, 2);
  assert.deepEqual(JSON.parse(await vault.storage.readAccountAuth('fixture-a')), rotated);
  await assert.rejects(vault.switchAccount(accountRef), { code: 'handoff-unavailable' });
  const exported = await vault.exportMagpieHandback(handback);
  assert.equal(exported.phase, 'handback-exported');
  assert.equal(exported.owner, 'loom');
  assert.equal((await vault.reconcileMagpie()).operations[0].phase, 'handback-exported');
  assert.equal(await privateMode(outputPath), 0o600);
  assert.deepEqual(JSON.parse(await readFile(outputPath, 'utf8')), rotated);
  const ack = { ...handback, receivedConfirmed: true };
  const done = await vault.confirmMagpieHandback(ack);
  assert.equal(done.phase, 'handed-back');
  assert.equal(done.owner, 'magpie');
  assert.equal(done.authGeneration, 2);
  assert.deepEqual(await vault.confirmMagpieHandback(ack), done);
  assert.deepEqual(await vault.exportMagpieHandback(handback), done);
  await assert.rejects(vault.switchAccount(accountRef), { code: 'handoff-unavailable' });
  assert.equal(await vault.storage.readAccountAuth('fixture-a'), null);
  await save();
  await assert.rejects(vault.importMagpie({ ...args, operationId: randomUUID() }), { code: 'lineage-conflict' });
  await writeFile(join(exportDir, 'auth.json'), JSON.stringify(auth('new-id', rotated.tokens.refresh_token)), { mode: 0o600 });
  await assert.rejects(vault.addAccount({ sourceHome: exportDir }), { code: 'handoff-unavailable' });
  await assert.rejects(vault.switchAccount('next'), { code: 'no-switch-target' });
  assert.deepEqual((await phases()).slice(-3), ['handback-prepared', 'handback-exported', 'handed-back']);
  const output = JSON.stringify([pending, exported, done]) + await readFile(log, 'utf8');
  redacted(output);
  assert.doesNotMatch(output, /fake-rotated-2aa0/);
});
