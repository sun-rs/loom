import { execFile } from 'node:child_process';
import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const fail = (code, message = code) => Object.assign(new Error(message), { code });
export const safeCode = error => /^[a-z0-9_-]{1,60}$/i.test(error?.code ?? '') ? error.code : 'unexpected-error';
export const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";

export function absolute(path, field) {
  if (typeof path !== 'string' || !isAbsolute(path) || /[\0\r\n]/.test(path)) {
    throw fail('invalid-path', `${field} must be an absolute path`);
  }
  return path;
}

export async function canonical(path, field) {
  return realpath(absolute(path, field)).catch(() => { throw fail('path-unavailable', `${field} is unavailable`); });
}

export async function command(binary, args, opts = {}) {
  const { cwd, env, timeout = 5000 } = opts;
  try {
    const { stdout, stderr } = await exec(binary, args, { cwd, env, timeout, maxBuffer: 2 * 1024 * 1024 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    if (Number.isInteger(error.code)) return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    throw fail(error.killed ? 'command-timeout' : 'command-unavailable');
  }
}

export function json(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export async function readPrefix(path, maxBytes = 65536, { since = 0, whole = false } = {}) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.mtimeMs < since || (whole && stat.size > maxBytes)) return '';
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await file.read(buffer, 0, maxBytes, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes(error.code)) return '';
    throw fail('metadata-unavailable');
  } finally { await file?.close(); }
}

export async function until(read, timeout, interval = 100) {
  const deadline = performance.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    if (performance.now() < deadline) await delay(interval);
  } while (performance.now() < deadline);
  return null;
}
