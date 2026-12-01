import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { readProjectAccountsConfig } from '../cli/policy.mjs';

const account = '[a-z0-9][a-z0-9_.+-]{0,127}(?:@[a-z0-9][a-z0-9.-]{0,127})?';
const oauthPrefix = '[IWEF]\\d{4} \\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?[ \\t]+\\d+[ \\t]+[^\\]\\r\\n]+\\][ \\t]+OAuth:[ \\t]+';
const verifiedLogin = new RegExp(
  `^(?:(?:\\[[^\\]\\r\\n]+\\][ \t]*)*|${oauthPrefix})(?:authenticated|logged in|signed in)(?: successfully)? (?:as|with account)[ \t]*[:=]?[ \t]*(${account})(?![\\w.@+-])`, 'gim');
const localPart = value => value.toLowerCase().split('@')[0];
const logWindowBytes = 128 * 1024;

export function legacyAgyLaunchDirectory(terminal, logPath) {
  const argv = terminal?.argv;
  if (!logPath || !Array.isArray(argv) || argv[0] !== '/usr/bin/env') return;
  let index = 1;
  while (argv[index] === '-u' && typeof argv[index + 1] === 'string') index += 2;
  const name = 'ANTIGRAVITY_APP_DATA_DIR=';
  let directory;
  while (typeof argv[index] === 'string' && /^[a-z_]\w*=/i.test(argv[index])) {
    if (argv[index].startsWith(name)) directory = argv[index].slice(name.length);
    index++;
  }
  const logIndex = argv.indexOf('--log-file', index);
  if (directory && isAbsolute(directory) && logIndex >= index && argv[logIndex + 1] === logPath) return directory;
}

export function expectedAgyAccount(project, job) {
  if (job.account?.authAccount) return job.account.authAccount;
  const accounts = readProjectAccountsConfig(project);
  const profiles = accounts.profiles.filter(profile => profile.cli === 'agy');
  const profile = profiles.find(profile => job.account?.accountRef ?
    profile.accountRef === job.account.accountRef : profile.configDir === job.accountDir);
  if (job.account || job.accountDir) return profile?.authAccount;
  return accounts.agyAuthAccount;
}

export function agyAuthEvidence(path, expected) {
  if (!expected || !path) return 'unverified';
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || process.getuid?.() !== stat.uid) return 'unverified';
    const { size } = stat;
    const buffer = Buffer.alloc(Math.min(size, logWindowBytes));
    const readLogin = offset => {
      const count = readSync(fd, buffer, 0, buffer.length, offset);
      const text = buffer.toString('utf8', 0, count);
      const from = offset > 0 ? text.indexOf('\n') + 1 || text.length : 0;
      return [...text.slice(from, text.lastIndexOf('\n') + 1).matchAll(verifiedLogin)].at(-1)?.[1]?.toLowerCase();
    };
    // Authentication normally happens at startup. Check the newest lines first
    // for reauthentication, then the start of this launch's log.
    const tail = Math.max(0, size - buffer.length);
    const actual = readLogin(tail) ?? (tail > 0 ? readLogin(0) : undefined);
    if (!actual) return 'unverified';
    const required = expected.toLowerCase();
    return (required.includes('@') ? actual === required : localPart(actual) === required) ? 'verified' : 'mismatch';
  } catch {
    return 'unverified';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
