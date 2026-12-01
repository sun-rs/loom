import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, rename, rm, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CodexVaultError } from './errors.mjs';

const AUTH_FILENAME = ['auth', 'json'].join('.');
const INDEX_FILENAME = 'index.json';
const JOURNAL_FILENAME = 'switch-journal.json';

function safeAccountDirName(accountId) {
  if (typeof accountId !== 'string' || !accountId.trim()) {
    throw new CodexVaultError('invalid-arguments', '无效的账号标识');
  }
  if (/^[a-z0-9][a-z0-9_.-]{0,95}$/i.test(accountId) && !accountId.includes('..')) {
    return accountId;
  }
  return `acct_${createHash('sha256').update(accountId).digest('hex').slice(0, 32)}`;
}

async function fsyncDir(dirPath, { strict = false } = {}) {
  let fh;
  try {
    fh = await open(dirPath, constants.O_RDONLY);
    await fh.sync();
  } catch (error) {
    if (strict) throw error;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

export async function ensureSecureDir(dirPath) {
  try {
    const info = await lstat(dirPath);
    if (info.isSymbolicLink()) {
      throw new CodexVaultError('unsafe-symlink', '安全目录不能为符号链接');
    }
    if (!info.isDirectory()) {
      throw new CodexVaultError('unsafe-file-permissions', '目标路径不是目录');
    }
    if ((info.mode & 0o077) !== 0) {
      await chmod(dirPath, 0o700);
    }
  } catch (error) {
    if (error instanceof CodexVaultError) throw error;
    if (error?.code !== 'ENOENT') throw error;
    await mkdir(dirPath, { recursive: true, mode: 0o700 });
    await chmod(dirPath, 0o700);
  }
}

export async function readSecureFile(filePath, { requirePrivateMode = true } = {}) {
  let info;
  try {
    info = await lstat(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  if (info.isSymbolicLink()) {
    throw new CodexVaultError('unsafe-symlink', '拒绝读取符号链接凭据或状态文件');
  }
  if (!info.isFile()) {
    throw new CodexVaultError('unsafe-file-permissions', '目标文件不是普通文件');
  }
  if (requirePrivateMode && (info.mode & 0o077) !== 0) {
    throw new CodexVaultError(
      'unsafe-file-permissions',
      `文件权限过于宽松（当前 ${(info.mode & 0o777).toString(8)}，要求 0600），拒绝继续操作`,
    );
  }
  let fh;
  try {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    fh = await open(filePath, flags);
    return await fh.readFile();
  } catch (error) {
    if (error?.code === 'ELOOP') {
      throw new CodexVaultError('unsafe-symlink', '拒绝读取符号链接凭据或状态文件');
    }
    throw error;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

export async function writeAtomicSecure(filePath, data, { mode = 0o600, tempPath, durable = false } = {}) {
  const dir = dirname(filePath);
  await ensureSecureDir(dir);
  try {
    const existing = await lstat(filePath);
    if (existing.isSymbolicLink()) {
      throw new CodexVaultError('unsafe-symlink', '拒绝覆盖符号链接目标文件');
    }
  } catch (error) {
    if (error instanceof CodexVaultError) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }

  const tmpPath = tempPath ?? join(dir, `.tmp.${process.pid}.${randomUUID()}`);
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  let fh;
  try {
    fh = await open(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode);
    await fh.writeFile(buffer);
    await fh.sync();
    await fh.close();
    fh = undefined;
    await chmod(tmpPath, mode);
    await rename(tmpPath, filePath);
    await fsyncDir(dir, { strict: durable });
  } catch (error) {
    if (fh) await fh.close().catch(() => {});
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

/**
 * Abstract VaultStorage interface (D4=A: reserved for future macOS Keychain adapter).
 */
export class VaultStorage {
  async init() { throw new Error('Not implemented'); }
  async readAccountAuth(_accountId) { throw new Error('Not implemented'); }
  async writeAccountAuthAtomic(_accountId, _bytes) { throw new Error('Not implemented'); }
  async removeAccountAuth(_accountId) { throw new Error('Not implemented'); }
  async listAccountIds() { throw new Error('Not implemented'); }
  async readIndex() { throw new Error('Not implemented'); }
  async writeIndexAtomic(_indexDoc) { throw new Error('Not implemented'); }
  async readJournal() { throw new Error('Not implemented'); }
  async writeJournalAtomic(_journalDoc) { throw new Error('Not implemented'); }
  async removeJournal() { throw new Error('Not implemented'); }
  async readLiveAuth(_codexHome) { throw new Error('Not implemented'); }
  async writeLiveAuthAtomic(_codexHome, _bytes) { throw new Error('Not implemented'); }
  async removeLiveAuth(_codexHome) { throw new Error('Not implemented'); }
  async writeLiveAuthIfRefreshMatches(_codexHome, _refreshToken, _bytes) { throw new Error('Not implemented'); }
}

/**
 * Default D4=A implementation: 0700 directory + 0600 single-file archive.
 */
export class FileVaultStorage extends VaultStorage {
  constructor({ vaultDir }) {
    super();
    this.vaultDir = vaultDir;
    this.accountsDir = join(vaultDir, 'accounts');
    this.indexPath = join(vaultDir, INDEX_FILENAME);
    this.journalPath = join(vaultDir, JOURNAL_FILENAME);
  }

  async init() {
    await ensureSecureDir(this.vaultDir);
    await ensureSecureDir(this.accountsDir);
  }

  get handoffDir() { return join(this.vaultDir, 'handoff'); }
  get handoffState() { return join(this.handoffDir, 'state.json'); }

  async readHandoffState() {
    const info = await lstat(this.handoffDir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!info) return [];
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700) {
      throw new CodexVaultError('unsafe-file-permissions', 'Magpie handoff requires a private vault directory');
    }
    const raw = await readSecureFile(this.handoffState);
    if (!raw) return [];
    let rows;
    try { rows = JSON.parse(raw); } catch { /* Parser errors may quote the state file. */ }
    if (!Array.isArray(rows) || rows.some(row => typeof row?.operationId !== 'string' || typeof row.phase !== 'string')) {
      throw new CodexVaultError('handoff-state-conflict', 'Magpie handoff state is unreadable');
    }
    return rows;
  }

  async writeHandoffState(rows) {
    await ensureSecureDir(this.handoffDir);
    await fsyncDir(this.vaultDir, { strict: true });
    const tempPath = join(this.handoffDir, '.state.tmp');
    await rm(tempPath, { force: true });
    await writeAtomicSecure(this.handoffState, JSON.stringify(rows) + '\n', { tempPath, durable: true });
  }

  async cleanHandoffStages() {
    const paths = ['.import', '.export', '.export.tmp', '.state.tmp'];
    for (const name of paths) await rm(join(this.handoffDir, name), { recursive: name === '.import', force: true });
    await rm(join(this.vaultDir, '.handoff-index.tmp'), { force: true });
  }

  async stageHandoffImport(bytes) {
    await writeAtomicSecure(join(this.handoffDir, '.import', AUTH_FILENAME), bytes, { durable: true });
    await fsyncDir(this.handoffDir, { strict: true });
  }

  async commitHandoffImport(accountId) {
    const target = this.accountDirPath(accountId);
    // A commit must never replace an existing archive, even an orphan.
    if (await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; })) {
      throw new CodexVaultError('lineage-conflict', 'A Codex archive already occupies this account slot');
    }
    await rename(join(this.handoffDir, '.import'), target);
    await this.syncHandoffImport();
  }

  async syncHandoffImport() {
    await fsyncDir(this.accountsDir, { strict: true });
    await fsyncDir(this.handoffDir, { strict: true });
  }

  async publishHandoffExport(target, bytes) {
    const stage = join(this.handoffDir, '.export');
    await writeAtomicSecure(stage, bytes, { tempPath: join(this.handoffDir, '.export.tmp'), durable: true });
    await rename(stage, target);
    await this.syncHandoffExport(target);
  }

  async syncHandoffExport(target) {
    await fsyncDir(dirname(target), { strict: true });
    await fsyncDir(this.handoffDir, { strict: true });
  }

  accountAuthPath(accountId) {
    return join(this.accountsDir, safeAccountDirName(accountId), AUTH_FILENAME);
  }

  accountDirPath(accountId) {
    return join(this.accountsDir, safeAccountDirName(accountId));
  }

  liveAuthPath(codexHome) {
    return join(codexHome, AUTH_FILENAME);
  }

  async readAccountAuth(accountId) {
    return readSecureFile(this.accountAuthPath(accountId), { requirePrivateMode: true });
  }

  async writeAccountAuthAtomic(accountId, bytes) {
    await this.init();
    await ensureSecureDir(this.accountDirPath(accountId));
    await writeAtomicSecure(this.accountAuthPath(accountId), bytes, { mode: 0o600 });
  }

  async removeAccountAuth(accountId) {
    await rm(this.accountDirPath(accountId), { recursive: true, force: true });
  }

  async listAccountIds() {
    let entries;
    try {
      entries = await readdir(this.accountsDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    return entries.filter(e => e.isDirectory()).map(e => e.name).sort();
  }

  async readIndex() {
    const raw = await readSecureFile(this.indexPath, { requirePrivateMode: true });
    if (!raw) return null;
    return JSON.parse(raw.toString('utf8'));
  }

  async writeIndexAtomic(indexDoc, { handoff = false } = {}) {
    await this.init();
    const tempPath = handoff ? join(this.vaultDir, '.handoff-index.tmp') : undefined;
    if (tempPath) await rm(tempPath, { force: true });
    await writeAtomicSecure(this.indexPath, JSON.stringify(indexDoc, null, 2) + '\n', { tempPath, durable: handoff });
  }

  async readJournal() {
    const raw = await readSecureFile(this.journalPath, { requirePrivateMode: true });
    if (!raw) return null;
    return JSON.parse(raw.toString('utf8'));
  }

  async writeJournalAtomic(journalDoc) {
    await this.init();
    await writeAtomicSecure(this.journalPath, JSON.stringify(journalDoc, null, 2) + '\n', { mode: 0o600 });
  }

  async removeJournal() {
    await unlink(this.journalPath).catch(error => {
      if (error?.code !== 'ENOENT') throw error;
    });
  }

  async readLiveAuth(codexHome) {
    return readSecureFile(this.liveAuthPath(codexHome), { requirePrivateMode: true });
  }

  async writeLiveAuthAtomic(codexHome, bytes) {
    await ensureSecureDir(codexHome);
    await writeAtomicSecure(this.liveAuthPath(codexHome), bytes, { mode: 0o600 });
  }

  async removeLiveAuth(codexHome) {
    const target = this.liveAuthPath(codexHome);
    try {
      const info = await lstat(target);
      if (info.isSymbolicLink()) {
        throw new CodexVaultError('unsafe-symlink', '拒绝删除符号链接凭据文件');
      }
      await unlink(target);
    } catch (error) {
      if (error instanceof CodexVaultError) throw error;
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  // Ported from magpie internal/provider/codex_store.go@3b7a657:writeLiveAuthIfRefreshMatches
  async writeLiveAuthIfRefreshMatches(codexHome, refreshToken, bytes) {
    const current = await this.readLiveAuth(codexHome);
    let token = null;
    try { token = JSON.parse(current?.toString('utf8') || '').tokens?.refresh_token || null; } catch {}
    if (!current || token !== refreshToken) return { written: false, reason: 'refresh-token-changed' };
    await this.writeLiveAuthAtomic(codexHome, bytes);
    return { written: true };
  }
}
