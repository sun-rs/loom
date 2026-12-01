import { constants, closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

export function readText(path, fallback = '') {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw new Error('Expected a regular file');
    return readFileSync(fd, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return fallback;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function syncDirectory(path) {
  const dir = openSync(path, 'r');
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

export function writeState(path, text) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
    syncDirectory(directory);
  } finally {
    rmSync(temporary, { force: true });
  }
}
