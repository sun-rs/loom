import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { accountName, normalizedAgyAccount } from '../lib/agent-session/lib/providers.mjs';
import { readPrefix, until } from '../lib/agent-session/lib/system.mjs';

const login = /^[IWEF]\d{4} [\d:.]+[ \t]+(\d+)[ \t]+[^\]\r\n]+\][ \t]+(?:OAuth:[ \t]+)?(?:authenticated|logged in|signed in)(?: successfully)? (?:as|with account)[ \t]*[:=]?[ \t]*([\w.+@-]+)(?=[ \t\r]*\n)/gim;

export const agyAccountFingerprint = account => createHash('sha256').update(normalizedAgyAccount(account)).digest('hex');

export async function observeAgyAccount(directory, pid, since, ended) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const logDir = join(directory, 'log');
  const observed = await until(async () => {
    // Only use login evidence written for this launch.
    const info = await lstat(logDir).catch(() => null);
    const files = info?.isDirectory() ? await readdir(logDir, { withFileTypes: true }).catch(() => []) : [];
    for (const file of files) {
      if (!file.isFile() || !/^cli-.*\.log$/.test(file.name)) continue;
      const path = join(logDir, file.name);
      const stat = await lstat(path).catch(() => null);
      if (!stat?.isFile() || stat.birthtimeMs < since) continue;
      const text = await readPrefix(path, 128 * 1024, { since }).catch(() => '');
      const account = accountName([...text.matchAll(login)].findLast(match => Number(match[1]) === pid)?.[2]);
      if (account) return account;
    }
    return ended() ? true : null;
  }, 10_000, 200);
  return typeof observed === 'string' ? observed : undefined;
}

if (import.meta.main) {
  const [directory, pidText, start, expected] = process.argv.slice(2);
  const pid = Number(pidText);
  const actual = await observeAgyAccount(directory, pid, Number(start), () => {
    try { process.kill(pid, 0); return false; }
    catch (error) { return error.code === 'ESRCH'; }
  });
  if (actual && agyAccountFingerprint(actual) !== expected) {
    process.stderr.write('agy 账号不匹配，请用 loom accounts 核对。\n');
  }
}
