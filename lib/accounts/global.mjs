import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { CommandError } from '../../cli/sessions.mjs';
import { writeState } from '../../daemon/io.mjs';
import { withFileLock } from './file-lock.mjs';
import { isObject, profileKey, validateAccountProfiles, validateActiveProfiles } from './profiles.mjs';

export function globalAccountsPath(env = process.env) {
  const path = env.LOOM_ACCOUNTS_FILE || join(env.LOOM_HOME || join(userInfo().homedir, '.loom'), 'accounts.json');
  if (!isAbsolute(path) || path.includes('\0')) {
    throw new CommandError('invalid-arguments', 'LOOM_ACCOUNTS_FILE and LOOM_HOME require absolute paths');
  }
  return resolve(path);
}

function privateDirectory(path) {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700) {
    throw new Error('Expected a user-owned directory with mode 0700 and no symlink');
  }
}

function validateGlobalAccounts(accounts) {
  if (!isObject(accounts) || Object.keys(accounts).some(key => !['profiles', 'activeProfiles'].includes(key))) {
    throw new Error('Expected accounts.profiles and accounts.activeProfiles');
  }
  validateAccountProfiles(accounts.profiles);
  validateActiveProfiles(accounts.activeProfiles, accounts.profiles);
}

function readTable(path) {
  let fd;
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error('Global account table must not be a symlink');
    privateDirectory(dirname(path));
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o600) {
      throw new Error('Expected a user-owned regular file with mode 0600');
    }
    let document;
    try { document = JSON.parse(readFileSync(fd, 'utf8')); }
    catch { throw new Error('Invalid account table JSON'); }
    if (!isObject(document) || Object.keys(document).length !== 1) throw new Error('Expected an accounts object');
    validateGlobalAccounts(document.accounts);
    return { activeProfiles: {}, ...document.accounts };
  } catch (error) {
    if (error.code === 'ENOENT' && fd === undefined) return { profiles: [], activeProfiles: {} };
    const reason = error.code === 'ELOOP' ? 'Global account table must not be a symlink' : error.message;
    throw new CommandError('invalid-account-table', `${path}: ${reason}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function mergeAccountSettings(global, project = {}) {
  const profiles = [...new Map([...global.profiles, ...(project.profiles ?? [])].map(row => [profileKey(row), row])).values()];
  const activeProfiles = { ...global.activeProfiles, ...project.activeProfiles };
  try {
    validateAccountProfiles(profiles);
    validateActiveProfiles(activeProfiles, profiles);
  } catch (error) {
    throw new CommandError('invalid-policy', error.message);
  }
  return { ...project, profiles, activeProfiles };
}

export function resolveAccounts(project, env = process.env) {
  return mergeAccountSettings(readTable(globalAccountsPath(env)), project);
}

// Switch and migration take the same lock across read, validation and commit.
export async function updateGlobalAccounts(operation, { env = process.env, dryRun = false } = {}) {
  const path = globalAccountsPath(env);
  const dir = dirname(path);
  if (dryRun) return operation(readTable(path));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { privateDirectory(dir); }
  catch (error) { throw new CommandError('invalid-account-table', `${dir}: ${error.message}`); }
  const commit = accounts => {
    validateGlobalAccounts(accounts);
    writeState(path, JSON.stringify({ accounts }, null, 2) + '\n', { mode: 0o600 });
  };
  return withFileLock(basename(path), { lockDir: dir, deadline: performance.now() + 10_000 },
    () => operation(readTable(path), commit));
}
