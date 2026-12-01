import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { parseCodexAuth } from './codex-vault/auth-parser.mjs';
import { CodexVaultError } from './codex-vault/errors.mjs';
import { readSecureFile } from './codex-vault/storage.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const lineage = id => hash(id.normalize('NFKC').trim().toLowerCase());
const accountRef = id => 'magpie-' + lineage(id).slice(0, 24);
const refreshFingerprint = tokens => typeof tokens?.refresh_token === 'string' ? hash(tokens.refresh_token.trim()) : null;
const pendingImport = row => ['prepared', 'staged', 'committed'].includes(row.phase);
const pendingExport = row => ['handback-prepared', 'handback-exported'].includes(row.phase);
const latest = rows => [...new Map(rows.map(row => [row.operationId, row])).values()];
const fail = (code, message) => { throw new CodexVaultError(code, message); };
const unavailable = () => fail('handoff-unavailable', 'This Codex account is reserved for Magpie custody');
const conflict = () => fail('lineage-conflict', 'This Codex refresh lineage is already recorded or in use');
const present = value => typeof value === 'string' && value.trim().length > 0;
const validPath = value => present(value) && isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value);
const overlaps = (left, right) => {
  const rel = relative(left, right);
  return rel === '' || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};

function operationId(value) {
  if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
    fail('invalid-arguments', 'Supply an operation UUID');
  }
  return value.toLowerCase();
}

function publicReceipt(row) {
  const { operationId, phase, source, accountRef, lineageFingerprint, owner, authGeneration, at, reason } = row;
  return { operationId, phase, source, accountRef, lineageFingerprint, owner, authGeneration, at, reason };
}

async function readMagpie(sourcePath, selector) {
  const raw = await readSecureFile(sourcePath, { requirePrivateMode: false });
  let entries;
  try { entries = raw && JSON.parse(raw); } catch { /* Do not expose parser excerpts. */ }
  if (!Array.isArray(entries)) fail('invalid-magpie-source', 'Expected a Magpie saved-login array');
  const matches = entries.filter(row => row?.agent === 'codex' && row.id === selector);
  if (!matches.length) fail('account-not-found', 'No Codex account matches the Magpie ID');
  if (matches.length > 1) fail('ambiguous-account', 'The Magpie ID identifies multiple Codex accounts');
  const entry = matches[0];
  if (entry.accessOnly === true) fail('access-only-account', 'Magpie account lacks renewal capability');
  const tokens = entry.auth?.tokens;
  if (!['access_token', 'refresh_token', 'id_token'].every(key => present(tokens?.[key]))) {
    fail('invalid-auth-payload', 'Magpie account lacks required OAuth credentials');
  }
  const bytes = Buffer.from(JSON.stringify(entry.auth));
  return { bytes, parsed: parseCodexAuth(bytes), refresh: refreshFingerprint(tokens) };
}

export function createMagpieHandoff({
  backend, withLocks, home, nowIso, loadIndex, saveIndex, recoverBeforeMutation, checkDrained, guardHome,
}) {
  const readRows = () => backend.readHandoffState?.() ?? [];
  const fileKey = id => hash(basename(backend.accountDirPath(id)));
  async function append(rows, row, phase, owner, reason) {
    const next = { ...row, phase, owner, reason, at: nowIso() };
    await backend.writeHandoffState([...rows, next]);
    rows.push(next);
    return next;
  }

  async function run(fn) {
    try {
      guardHome(home);
      return await withLocks(home, async () => {
        if (!backend.readHandoffState) fail('unsupported-storage', 'Magpie handoff requires the file vault');
        await backend.init();
        return fn(await readRows());
      });
    } catch (error) {
      if (error instanceof CodexVaultError) throw error;
      fail('handoff-io-failed', 'Magpie handoff storage operation failed');
    }
  }

  async function assertUnique(rows, index, parsed, refresh) {
    const fingerprint = lineage(parsed.accountId);
    if (rows.some(row => row.phase !== 'aborted' && (row.lineageFingerprint === fingerprint ||
      row.refreshFingerprint === refresh))) conflict();
    if (index.accounts.some(row => lineage(row.id) === fingerprint)) conflict();
    const ref = accountRef(parsed.accountId);
    if (index.accounts.some(row => [row.id, row.alias].some(value => value?.toLowerCase() === ref))) {
      fail('account-ref-conflict', 'The generated Magpie reference is already in use');
    }
    const homes = new Set([home, ...index.accounts.map(row => row.boundCodexHome).filter(Boolean)]);
    const check = bytes => {
      if (bytes && (lineage(parseCodexAuth(bytes).accountId) === fingerprint ||
        refreshFingerprint(JSON.parse(bytes).tokens) === refresh)) conflict();
    };
    for (const slot of await backend.listAccountIds()) check(await backend.readAccountAuth(slot));
    for (const target of homes) check(await backend.readLiveAuth(guardHome(target)));
  }

  async function finishImport(rows, row) {
    const slot = (await backend.listAccountIds()).find(name => hash(name) === row.fileKey);
    const bytes = slot && await backend.readAccountAuth(slot);
    if (!bytes) {
      if (row.phase === 'committed') fail('handoff-state-conflict', 'The committed Magpie archive is missing');
      await backend.cleanHandoffStages();
      return append(rows, row, 'aborted', 'magpie', 'archive-not-committed');
    }
    const parsed = parseCodexAuth(bytes);
    if (lineage(parsed.accountId) !== row.lineageFingerprint || parsed.authSha256 !== row.archiveDigest) {
      fail('handoff-state-conflict', 'The Magpie archive differs from the committed handoff');
    }
    if (row.phase !== 'committed') {
      await backend.syncHandoffImport();
      row = await append(rows, row, 'committed', 'loom', 'archive-committed');
    }
    const index = await loadIndex();
    const account = index.accounts.find(entry => entry.id === parsed.accountId);
    if (!account) {
      index.accounts.push({ id: parsed.accountId, alias: row.accountRef, accountMasked: parsed.emailMasked,
        generation: row.authGeneration, authSha256: parsed.authSha256, lastRefresh: parsed.lastRefresh,
        addedAt: row.at, updatedAt: row.at, active: false, boundCodexHome: null });
      await saveIndex(index, { handoff: true });
    }
    return append(rows, { ...row, authGeneration: Math.max(row.authGeneration, account?.generation ?? 0) },
      'active', 'loom', 'archive-available');
  }

  async function importMagpie({ sourcePath, selector, sourcePausedConfirmed, operationId: id } = {}) {
    if (sourcePausedConfirmed !== true) fail('source-pause-required', 'Confirm that Magpie renewal is paused');
    id = operationId(id);
    if (!validPath(sourcePath) || !present(selector)) fail('invalid-arguments', 'Supply an absolute logins path and a Magpie ID');
    return run(async rows => {
      const prior = latest(rows).find(row => row.operationId === id);
      if (prior) {
        if (prior.kind !== 'import') fail('operation-conflict', 'The operation UUID belongs to another action');
        return publicReceipt(pendingImport(prior) ? await finishImport(rows, prior) : prior);
      }
      if (latest(rows).some(pendingImport)) fail('reconcile-required', 'Reconcile the interrupted Magpie import first');

      const sourceKey = hash(await realpath(sourcePath).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        fail('invalid-magpie-source', 'The Magpie saved-login file is missing');
      }));
      const { bytes, parsed, refresh } = await readMagpie(sourcePath, selector);
      const index = await loadIndex();
      await assertUnique(latest(rows), index, parsed, refresh);
      await recoverBeforeMutation();
      const base = { operationId: id, kind: 'import', source: 'magpie', sourceKey, fileKey: fileKey(parsed.accountId),
        accountRef: accountRef(parsed.accountId), lineageFingerprint: lineage(parsed.accountId),
        refreshFingerprint: refresh, archiveDigest: parsed.authSha256, authGeneration: 1 };
      await backend.cleanHandoffStages();
      const prepared = await append(rows, base, 'prepared', 'magpie', 'source-pause-confirmed');
      await backend.stageHandoffImport(bytes);
      const staged = await append(rows, prepared, 'staged', 'magpie', 'archive-staged');
      await backend.commitHandoffImport(parsed.accountId);
      const committed = await append(rows, staged, 'committed', 'loom', 'archive-committed');
      return publicReceipt(await finishImport(rows, committed));
    });
  }

  async function exportPath(value, rows) {
    const unsafe = () => fail('unsafe-export-path', 'Use a new package path in a private receiver directory');
    if (!validPath(value) || !/\.json$/i.test(value) || /^(?:auth|logins)\.json$/i.test(basename(value))) unsafe();
    const parent = dirname(value);
    const info = await lstat(parent).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!info?.isDirectory() || (info.mode & 0o7777) !== 0o700 || info.uid !== process.getuid()) unsafe();
    const path = join(await realpath(parent), basename(value));
    const vaultRoot = await realpath(backend.vaultDir);
    const liveRoot = await realpath(home).catch(error => { if (error.code !== 'ENOENT') throw error; return home; });
    guardHome(dirname(path));
    if (info.dev !== (await lstat(vaultRoot)).dev) unsafe();
    if (overlaps(vaultRoot, path) || overlaps(liveRoot, path) || rows.some(row => row.sourceKey === hash(path))) unsafe();
    return path;
  }

  async function exportMagpieHandback({ accountRef: ref, outputPath, operationId: id, checkActiveSessions } = {}) {
    id = operationId(id);
    if (typeof ref !== 'string' || !/^magpie-[0-9a-f]{24}$/.test(ref) || !validPath(outputPath)) {
      fail('invalid-arguments', 'Supply the Magpie account reference and absolute package path');
    }
    return run(async rows => {
      const current = latest(rows);
      const prior = current.find(row => row.operationId === id);
      if (prior && (prior.kind !== 'handback' || prior.accountRef !== ref)) {
        fail('operation-conflict', 'The operation UUID belongs to another action or account');
      }
      if (prior && prior.phase !== 'handback-prepared') return publicReceipt(prior);
      if (current.some(pendingImport)) fail('reconcile-required', 'Reconcile the interrupted Magpie import first');
      if (current.some(row => row.accountRef === ref && row.kind === 'handback' && row !== prior)) unavailable();
      const imported = current.find(row => row.accountRef === ref && row.kind === 'import' && row.phase === 'active');
      if (!imported) fail('account-not-found', 'The Magpie custody reference was not found');

      await recoverBeforeMutation();
      const index = await loadIndex();
      const account = index.accounts.find(row => lineage(row.id) === imported.lineageFingerprint);
      if (!account) fail('handoff-state-conflict', 'The Magpie account is missing from the vault index');
      if (account.active || account.boundCodexHome) fail('account-not-drained', 'Switch away and drain the Codex account first');
      await checkDrained(checkActiveSessions, id => lineage(id) === imported.lineageFingerprint);
      const path = await exportPath(outputPath, rows);
      const outputKey = hash(path);
      const bytes = await backend.readAccountAuth(account.id);
      if (!bytes) fail('handoff-state-conflict', 'The latest Codex archive is missing');
      const digest = hash(bytes);
      if (lineage(parseCodexAuth(bytes).accountId) !== imported.lineageFingerprint) {
        fail('handoff-state-conflict', 'The latest Codex archive has a different lineage');
      }
      const generation = Math.max(account.generation + Number(account.authSha256 !== digest), imported.authGeneration);
      const existing = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (prior && (outputKey !== prior.outputKey || digest !== prior.archiveDigest || generation !== prior.authGeneration)) {
        fail('handoff-state-conflict', 'Use the original receiver path and preserved Codex generation');
      }
      if (existing && (!prior || !existing.isFile() || (existing.mode & 0o777) !== 0o600 ||
        hash(await readSecureFile(path)) !== digest)) {
        fail('unsafe-export-path', 'The receiver path already contains a different file');
      }
      const prepared = prior ?? await append(rows, { operationId: id, kind: 'handback', source: 'magpie',
        accountRef: ref, lineageFingerprint: imported.lineageFingerprint, refreshFingerprint: refreshFingerprint(JSON.parse(bytes).tokens),
        outputKey, archiveDigest: digest, authGeneration: generation }, 'handback-prepared', 'loom', 'renewal-frozen');
      if (existing) await backend.syncHandoffExport(path);
      else {
        await backend.cleanHandoffStages();
        await backend.publishHandoffExport(path, bytes);
      }
      return publicReceipt(await append(rows, prepared, 'handback-exported', 'loom', 'awaiting-receipt'));
    });
  }

  async function purgeHandedBack(row) {
    const index = await loadIndex();
    const removed = index.accounts.find(account => lineage(account.id) === row.lineageFingerprint);
    if (removed) await backend.removeAccountAuth(removed.id);
  }

  async function confirmMagpieHandback({ operationId: id, receivedConfirmed } = {}) {
    if (receivedConfirmed !== true) fail('receipt-required', 'Confirm receipt of the exported Codex generation');
    id = operationId(id);
    return run(async rows => {
      const prior = latest(rows).find(row => row.operationId === id);
      if (!['handback-exported', 'handed-back'].includes(prior?.phase)) {
        fail('export-required', 'Finish exporting this handback before confirming receipt');
      }
      let result = prior;
      if (prior.phase === 'handback-exported') {
        const index = await loadIndex();
        const account = index.accounts.find(row => lineage(row.id) === prior.lineageFingerprint);
        const bytes = account && await backend.readAccountAuth(account.id);
        if (!bytes || hash(bytes) !== prior.archiveDigest || account.generation > prior.authGeneration) {
          fail('handoff-state-conflict', 'The vault no longer matches the exported generation');
        }
        result = await append(rows, prior, 'handed-back', 'magpie', 'receipt-confirmed');
      }
      await purgeHandedBack(result);
      return publicReceipt(result);
    });
  }

  async function reconcileMagpie() {
    return run(async rows => {
      await backend.cleanHandoffStages();
      const operations = [];
      for (const row of latest(rows)) {
        if (pendingImport(row)) operations.push(publicReceipt(await finishImport(rows, row)));
        if (pendingExport(row)) operations.push(publicReceipt(row));
        if (row.phase === 'handed-back') await purgeHandedBack(row);
      }
      return { operations };
    });
  }

  function blocked(rows, id) {
    return rows.some(row => row.kind === 'handback' && row.lineageFingerprint === lineage(id));
  }

  async function requireReconciled() {
    if (latest(await readRows()).some(pendingImport)) fail('reconcile-required', 'Reconcile the interrupted Magpie import first');
  }

  async function assertAddable(parsed, bytes) {
    const refresh = refreshFingerprint(JSON.parse(bytes).tokens);
    if (latest(await readRows()).some(row => row.phase !== 'aborted' &&
      (row.lineageFingerprint === lineage(parsed.accountId) || refresh && row.refreshFingerprint === refresh))) unavailable();
  }

  return { importMagpie, exportMagpieHandback, confirmMagpieHandback, reconcileMagpie,
    requireReconciled, assertAddable, readRows, blocked, unavailable,
    isManaged: (rows, id) => rows.some(row => row.phase === 'active' && row.lineageFingerprint === lineage(id)) };
}
