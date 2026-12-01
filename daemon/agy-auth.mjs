import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { readProjectAccountsConfig } from '../cli/policy.mjs';

const account = '[a-z0-9][a-z0-9_.+-]{0,127}(?:@[a-z0-9][a-z0-9.-]{0,127})?';
const oauthPrefix = '[IWEF]\\d{4} \\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?[ \\t]+\\d+[ \\t]+[^\\]\\r\\n]+\\][ \\t]+OAuth:[ \\t]+';
const verifiedLogin = new RegExp(
  `^(?:(?:\\[[^\\]\\r\\n]+\\][ \t]*)*|${oauthPrefix})(?:authenticated|logged in|signed in)(?: successfully)? (?:as|with account)[ \t]*[:=]?[ \t]*(${account})(?![\\w.@+-])`, 'gim');
const localPart = value => value.toLowerCase().split('@')[0];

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
    const buffer = Buffer.alloc(Math.min(size, 128 * 1024));
    const count = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    const text = buffer.toString('utf8', 0, count);
    const from = size > buffer.length ? text.indexOf('\n') + 1 || text.length : 0;
    const matches = [...text.slice(from).matchAll(verifiedLogin)];
    const actual = matches.at(-1)?.[1]?.toLowerCase();
    if (!actual) return 'unverified';
    const required = expected.toLowerCase();
    return (required.includes('@') ? actual === required : localPart(actual) === required) ? 'verified' : 'mismatch';
  } catch {
    return 'unverified';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
