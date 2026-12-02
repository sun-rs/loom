import { createHash } from 'node:crypto';
import {
  closeSync, constants, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { CommandError } from '../../cli/sessions.mjs';
import { syncDirectory, writeState } from '../../daemon/io.mjs';
import { readCcbagaArchive } from './ccbaga-archive.mjs';
import { requireClaudeSlotDirectory } from './claude.mjs';
import { globalAccountsPath, mergeAccountSettings, resolveAccounts, updateGlobalAccounts } from './global.mjs';
import { accountOperationIdPattern, validateAccountProfiles } from './profiles.mjs';

const sourceIdPattern = /^[\da-f]{32}$/;
const archivePattern = /^[\da-f]{32}\.baga$/;
const accountKeyPattern = /^[\da-f]{64}$/;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const absolutePath = value => typeof value === 'string' && isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value);
const stat = path => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const normalize = path => resolve(path).normalize('NFC').toLowerCase();
function within(root, path) {
  root = normalize(root);
  path = normalize(path);
  return root === path || path.startsWith(root.endsWith(sep) ? root : root + sep);
}
const overlaps = (left, right) => within(left, right) || within(right, left);
const fail = (code, message) => { throw new CommandError(code, message); };
const invalidSource = () => fail('invalid-ccbaga-source', 'Expected a private CCBaga v3 directory and a recognized saved identity');
const busySource = () => fail('ccbaga-source-busy', 'Finish CCBaga recovery and pause source writers before retrying');
const importIo = () => fail('ccbaga-import-io', 'CCBaga import could not be completed. Retry the original operation UUID.');
const pendingName = '.loom-ccbaga-pending';
const configName = '.claude.json';
const credentialName = 'credentials.json';

function checkParents(path, reject) {
  const parents = [];
  for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) {
    parents.unshift(parent);
  }
  for (const parent of parents) {
    const info = stat(parent);
    if (!info) return;
    if (!info.isDirectory()) reject();
  }
}

function privateNode(info, directory = false) {
  if (!info || info.uid !== BigInt(process.getuid())) return false;
  return directory ? info.isDirectory() && (info.mode & 0o7777n) === 0o700n :
    info.isFile() && info.nlink === 1n && (info.mode & 0o7777n) === 0o600n;
}

function stamp(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

async function openSnapshot(path, before) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    if (!privateNode(info) || stamp(info) !== stamp(before)) busySource();
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function readSource(directory, identityId, { expectedIdentity, expectedEmail }) {
  const catalog = join(directory, 'identities.sqlite');
  const key = join(directory, 'key.bin');
  const checkSidecars = () => {
    if (['-journal', '-wal', '-shm'].some(suffix => stat(catalog + suffix))) busySource();
  };
  let account;
  let transferred = false;
  try {
    checkParents(directory, invalidSource);
    if (!privateNode(stat(directory), true)) invalidSource();
    checkSidecars();
    const catalogInfo = stat(catalog);
    const keyInfo = stat(key);
    if (!privateNode(catalogInfo) || !privateNode(keyInfo) || keyInfo.size !== 32n) invalidSource();

    // Immutable SQLite access opens only the catalog and never maintains journal sidecars.
    const database = new DatabaseSync(pathToFileURL(catalog).href + '?mode=ro&immutable=1', { readOnly: true });
    let record;
    try {
      database.exec('PRAGMA trusted_schema=OFF');
      if (database.prepare('PRAGMA user_version').get().user_version !== 3) invalidSource();
      if (database.prepare("SELECT 1 FROM state WHERE key = 'recovery' LIMIT 1").get()) busySource();
      const rows = database.prepare(`SELECT archive, saved_at, bytes, account_key
        FROM identities WHERE id = ? AND empty = 0 AND typeof(account_key) = 'text'
        AND length(account_key) = 64 LIMIT 2`).all(identityId);
      if (rows.length !== 1) invalidSource();
      [record] = rows;
    } finally {
      database.close();
    }
    if (typeof record.archive !== 'string' || !archivePattern.test(record.archive) ||
      !accountKeyPattern.test(record.account_key) || !Number.isSafeInteger(record.saved_at) || record.saved_at < 0 ||
      !Number.isSafeInteger(record.bytes) || record.bytes <= 0) invalidSource();
    const archive = join(directory, record.archive);
    const archiveInfo = stat(archive);
    if (!privateNode(archiveInfo)) invalidSource();
    const invalidArchive = () => fail('invalid-ccbaga-archive', 'CCBaga archive could not be authenticated or does not match its catalog');
    if (archiveInfo.size !== BigInt(record.bytes)) invalidArchive();
    const assertUnchanged = () => {
      checkParents(directory, busySource);
      if (!privateNode(stat(directory), true)) busySource();
      checkSidecars();
      for (const [path, before] of [[catalog, catalogInfo], [key, keyInfo], [archive, archiveInfo]]) {
        const after = stat(path);
        if (!privateNode(after) || stamp(before) !== stamp(after)) busySource();
      }
    };
    const master = Buffer.alloc(32);
    let keyFile;
    let archiveFile;
    try {
      keyFile = await openSnapshot(key, keyInfo);
      archiveFile = await openSnapshot(archive, archiveInfo);
      const { bytesRead } = await keyFile.read(master, 0, master.length, 0);
      if (bytesRead !== master.length) invalidSource();
      account = await readCcbagaArchive(archiveFile, record.bytes, master, identityId, record.account_key);
    } catch (error) {
      if (error instanceof CommandError) throw error;
      invalidArchive();
    } finally {
      master.fill(0);
      await Promise.all([keyFile?.close(), archiveFile?.close()]);
    }
    assertUnchanged();
    const { accountUuid, organizationUuid, email } = account;
    const accountAndOrg = accountUuid && organizationUuid && accountUuid + ':' + organizationUuid;
    if ((expectedIdentity && expectedIdentity !== accountUuid && expectedIdentity !== accountAndOrg) ||
      (expectedEmail && expectedEmail.toLowerCase() !== email)) {
      fail('ccbaga-identity-mismatch', 'Requested Claude identity does not match the CCBaga snapshot');
    }
    transferred = true;
    return { savedAt: record.saved_at, assertUnchanged, oauthAccount: account.oauthAccount, credentials: account.credentials };
  } catch (error) {
    if (error instanceof CommandError) throw error;
    invalidSource();
  } finally {
    if (!transferred) account?.credentials?.fill(0);
  }
}

function checkDestination(table, slot, source, env) {
  const unsafe = () => fail('unsafe-ccbaga-destination', 'Use an independent Loom account table outside Claude and CCBaga state');
  const restricted = [source, ...[env.CLAUDE_CONFIG_DIR, env.CLAUDE_SECURESTORAGE_CONFIG_DIR].filter(absolutePath)];
  for (const home of new Set([userInfo().homedir, env.HOME].filter(absolutePath))) {
    restricted.push(join(home, '.claude'), join(home, '.claude.json'),
      join(home, 'Library', 'Application Support', 'ai.local.requirement-french'));
  }
  if (restricted.some(path => overlaps(path, table) || overlaps(path, slot))) unsafe();
  checkParents(table, unsafe);
  const existing = stat(table);
  if (existing && !privateNode(existing)) unsafe();
}

function prepareSlot(path, requestKey) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const conflict = () => fail('ccbaga-slot-conflict', 'The operation slot already holds unrelated data or is not private');
  if (!privateNode(stat(path), true)) conflict();
  const files = readdirSync(path);
  if (!files.length) return;
  if (!files.includes(pendingName) || files.some(name =>
    ![pendingName, configName, credentialName].includes(name) || !privateNode(stat(join(path, name))))) conflict();
  let pending;
  try { pending = JSON.parse(readFileSync(join(path, pendingName), 'utf8')); }
  catch { conflict(); }
  if (pending?.requestKey !== requestKey || typeof pending.hasCredentials !== 'boolean' ||
      files.includes(credentialName) && !pending.hasCredentials) conflict();
  return pending;
}

function unlinkSlotFile(path) {
  try { unlinkSync(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function receipt(profile) {
  return { ok: true, cli: 'claude', source: 'ccbaga', status: profile.ccbagaImport.status ?? 'login-required',
    operationId: profile.ccbagaImport.operationId, accountRef: profile.accountRef, configDir: profile.configDir };
}

export async function importClaudeCcbaga({
  identityId, sourceDir, accountRef, operationId, sourcePausedConfirmed, expectedIdentity, expectedEmail, cellEgress,
}, { env = process.env, projectAccounts } = {}) {
  if (Object.hasOwn(env, 'LOOM_ADDR') || env.LOOM_EXTERNAL_SUPER !== '1') {
    fail('forbidden', 'CCBaga import requires an external Super shell');
  }
  if (sourcePausedConfirmed !== true || !absolutePath(sourceDir) || typeof identityId !== 'string' ||
    !sourceIdPattern.test(identityId) || typeof operationId !== 'string' || !accountOperationIdPattern.test(operationId) ||
    typeof accountRef !== 'string' || accountRef.toLowerCase() === 'default' || !(expectedIdentity || expectedEmail)) {
    fail('invalid-arguments', 'Supply a paused source, vault directory, identity ID, account reference, operation UUID and expected identity');
  }
  sourceDir = resolve(sourceDir);
  operationId = operationId.toLowerCase();
  const table = globalAccountsPath(env);
  const configDir = join(dirname(table), 'claude-ccbaga-' + operationId);
  const profile = { cli: 'claude', accountRef, configDir, models: ['sonnet'],
    ...(expectedIdentity !== undefined && { expectedIdentity }),
    ...(expectedEmail !== undefined && { expectedEmail }),
    ...(cellEgress !== undefined && { cellEgress }) };
  const requestKey = hash([sourceDir, identityId, profile]);
  const sourceIdentityKey = hash(['ccbaga', identityId]);
  const pendingPath = join(configDir, pendingName);
  const configPath = join(configDir, configName);
  const credentialPath = join(configDir, credentialName);
  const rollback = ownsCredentials => {
    if (ownsCredentials) unlinkSlotFile(credentialPath);
    unlinkSlotFile(configPath);
    unlinkSlotFile(pendingPath);
    rmdirSync(configDir);
    syncDirectory(dirname(configDir));
  };
  let source;
  try {
    checkDestination(table, configDir, sourceDir, env);
    try { validateAccountProfiles([profile]); }
    catch { fail('invalid-arguments', 'Invalid Claude account reference, slot, expected identity or cell egress'); }
    const preflight = global => {
      const prior = global.profiles.find(row => row.ccbagaImport?.operationId === operationId);
      if (prior) {
        if (prior.ccbagaImport.requestKey !== requestKey || prior.configDir !== configDir ||
          prior.accountRef !== accountRef || !privateNode(stat(configDir), true)) {
          fail('operation-conflict', 'The operation UUID belongs to a different request or its slot is missing');
        }
        requireClaudeSlotDirectory(configDir);
        if (prior.ccbagaImport.status === 'stored') {
          const info = stat(credentialPath);
          if (!privateNode(info) || info.size === 0n) {
            fail('operation-conflict', 'The registered Loom credential file is missing or no longer private');
          }
        }
        if (prior.ccbagaImport.status && stat(pendingPath)) {
          unlinkSlotFile(pendingPath);
          syncDirectory(configDir);
        }
        syncDirectory(dirname(configDir));
        return receipt(prior);
      }
      if (global.profiles.some(row => row.ccbagaImport?.sourceIdentityKey === sourceIdentityKey)) {
        fail('ccbaga-already-imported', 'This CCBaga identity is already registered');
      }
      const known = [...global.profiles, ...(projectAccounts?.profiles ?? [])];
      if (known.some(row => overlaps(row.configDir, configDir) ||
        row.cli === 'claude' && row.accountRef.toLowerCase() === accountRef.toLowerCase())) {
        fail('ccbaga-slot-conflict', 'The account reference or slot is already registered');
      }
    };
    const prior = await updateGlobalAccounts(preflight, { env, dryRun: true });
    if (prior) return prior;

    // Verifying large backups must not hold the shared account table lock.
    source = await readSource(sourceDir, identityId, profile);
    return await updateGlobalAccounts(async (global, commit) => {
      const prior = preflight(global);
      if (prior) return prior;
      source.assertUnchanged();
      const hasCredentials = Boolean(source.credentials);
      const status = hasCredentials ? 'stored' : 'login-required';
      const imported = { ...profile, ccbagaImport: { operationId, requestKey, sourceIdentityKey, savedAt: source.savedAt, status } };
      const next = { ...global, profiles: [...global.profiles, imported] };
      mergeAccountSettings(next, projectAccounts);
      const pending = prepareSlot(configDir, requestKey);
      if (pending) {
        rollback(pending.hasCredentials);
        mkdirSync(configDir, { mode: 0o700 });
      }
      let ownsCredentials = false;
      try {
        writeState(pendingPath, JSON.stringify({ requestKey, hasCredentials }), { mode: 0o600 });
        writeState(configPath, JSON.stringify({ oauthAccount: source.oauthAccount }, null, 2) + '\n', { mode: 0o600 });
        syncDirectory(dirname(configDir));
        if (source.credentials) {
          try {
            const fd = openSync(credentialPath,
              constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
            ownsCredentials = true;
            try {
              fchmodSync(fd, 0o600);
              writeFileSync(fd, source.credentials);
              fsyncSync(fd);
            } finally {
              closeSync(fd);
            }
            syncDirectory(configDir);
          } catch {
            importIo();
          } finally {
            source.credentials.fill(0);
          }
        }
        commit(next);
      } catch (error) {
        // A sync error can occur after the table rename. Only roll back a confirmed unpublished row.
        if (!resolveAccounts(undefined, env).profiles.some(row => row.ccbagaImport?.operationId === operationId)) {
          rollback(ownsCredentials);
        }
        throw error;
      }
      unlinkSlotFile(pendingPath);
      syncDirectory(configDir);
      return receipt(imported);
    }, { env });
  } catch (error) {
    if (error instanceof CommandError) throw error;
    importIo();
  } finally {
    source?.credentials?.fill(0);
  }
}
