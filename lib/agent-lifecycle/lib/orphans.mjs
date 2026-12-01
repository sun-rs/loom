import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { codeOf, failure, pathValue, timestamp } from './roster.mjs';
import { defaults } from './policy.mjs';

const markerName = '.loom-test-fixture';
const fixtureName = /^(?:lw|lt)-[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const fingerprint = /^[a-f0-9]{64}$/;
const pid = value => Number.isSafeInteger(value) && value > 0;
const under = (parent, child) => child === parent || child.startsWith(parent + sep);
const oldEnough = (time, start, age) => timestamp(start) && time - start > age;
const sameNode = (stat, identity) => stat.dev === identity.dev && stat.ino === identity.ino;

async function withinRepository(path) {
  for (let directory = path; dirname(directory) !== directory; directory = dirname(directory)) {
    try { await lstat(join(directory, '.git')); return true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return false;
}

async function treeSafe(path, dev, uid) {
  for (const entry of await readdir(path)) {
    if (['.git', '.project', '.worktrees'].includes(entry)) return false;
    const child = join(path, entry);
    const info = await lstat(child);
    if (info.dev !== dev || info.uid !== uid || info.isSymbolicLink()) return false;
    if (info.isDirectory()) {
      if (!(await treeSafe(child, dev, uid))) return false;
    } else if (!info.isFile() || info.nlink !== 1) return false;
  }
  return true;
}

async function validMarker(path, receipt, uid) {
  const marker = join(path, markerName);
  const info = await lstat(marker);
  if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o077) !== 0 || info.size > 120) return false;
  const fd = await open(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await fd.stat();
    if (!sameNode(opened, info) || !opened.isFile()) return false;
    const bytes = Buffer.alloc(121);
    const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead).toString() === `loom-test-v1 ${receipt.marker}\n`;
  } finally { await fd.close(); }
}

export function createOrphanReclaimer({ tempRoot, uid, receipts = [], inventory, clock = Date.now,
  minAgeMs = defaults.orphanMinAgeMs, protectedPaths = [], removeDirectory, signalProcess, audit } = {}) {
  if (!pathValue(tempRoot) || dirname(tempRoot) === tempRoot || !timestamp(uid) || !Array.isArray(receipts) ||
      !Array.isArray(protectedPaths) || !protectedPaths.every(pathValue) || typeof inventory !== 'function' ||
      !timestamp(minAgeMs)) throw failure('invalid-orphan-config');
  const known = structuredClone(receipts);
  let listed = new Map();
  let executing = false;

  async function scan() {
    const root = await realpath(tempRoot);
    if (resolve(tempRoot) !== root || dirname(root) === root ||
        root.split(sep).some(part => ['.git', '.project', '.worktrees'].includes(part)) ||
        await withinRepository(root)) throw failure('unsafe-temp-root');
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || (rootInfo.mode & 0o022) && !(rootInfo.mode & 0o1000) ||
        rootInfo.uid !== uid && rootInfo.uid !== 0) throw failure('unsafe-temp-root');
    const time = clock();
    if (!timestamp(time)) throw failure('invalid-clock');
    const protectedRoots = [];
    for (const path of protectedPaths) {
      protectedRoots.push(resolve(path));
      try { protectedRoots.push(await realpath(path)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const snapshot = await inventory();
    const processes = snapshot?.processes;
    if (snapshot?.complete !== true || !Array.isArray(processes) ||
        !processes.every(row => pid(row?.pid) && Array.isArray(row.references) && row.references.every(path =>
          pathValue(path) && resolve(path) === path)) || new Set(processes.map(row => row.pid)).size !== processes.length) {
      return { status: 'inventory-incomplete', candidates: [] };
    }
    const live = new Map(processes.map(row => [row.pid, row]));
    const candidates = [];
    for (const receipt of known) {
      if (!pathValue(receipt?.path) || dirname(receipt.path) !== root || !fixtureName.test(basename(receipt.path)) ||
          !fingerprint.test(receipt.marker) || !timestamp(receipt.dev) || !timestamp(receipt.ino) ||
          !pid(receipt.parent?.pid) || receipt.parent.pid === 1 || !timestamp(receipt.parent.startedAt) ||
          receipt.parent.startedAt > receipt.createdAt || live.has(receipt.parent.pid) ||
          !oldEnough(time, receipt.createdAt, minAgeMs) ||
          (receipt.child != null && (!pid(receipt.child.pid) || receipt.child.pid === 1 ||
            !timestamp(receipt.child.startedAt) || !fingerprint.test(receipt.child.commandFeature))) ||
          under(receipt.path, homedir()) ||
          protectedRoots.some(path => under(path, receipt.path) || under(receipt.path, path))) continue;
      const { path } = receipt;
      try {
        const info = await lstat(path);
        if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== uid || info.dev !== rootInfo.dev ||
            !sameNode(info, receipt) || await realpath(path) !== path || !(await validMarker(path, receipt, uid)) ||
            !(await treeSafe(path, info.dev, uid))) continue;
        const common = { path, uid, dev: info.dev, ino: info.ino,
          parent: { pid: receipt.parent.pid, startedAt: receipt.parent.startedAt }, createdAt: receipt.createdAt,
          marker: markerName, proof: createHash('sha256').update(receipt.marker).digest('hex') };
        const users = processes.filter(row => row.references.some(reference => under(path, reference)));
        const child = receipt.child;
        const process = live.get(child?.pid);
        if (!users.length && !process) candidates.push({ kind: 'directory', ...common });
        if (process && process.pid > 1 && process.ppid === 1 && process.uid === uid &&
            oldEnough(time, process.startedAt, minAgeMs) && process.startedAt >= receipt.parent.startedAt &&
            process.startedAt === child.startedAt && fingerprint.test(child.commandFeature) &&
            process.commandFeature === child.commandFeature && users.every(row => row.pid === process.pid) &&
            !processes.some(row => row.ppid === process.pid)) {
          candidates.push({ kind: 'process', ...common, pid: child.pid, startedAt: child.startedAt, commandFeature: child.commandFeature });
        }
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'EPERM', 'ELOOP', 'ENOTDIR'].includes(error.code)) throw error;
      }
    }
    return { status: 'ready', candidates: [...new Map(candidates.map(evidence => {
      const id = createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
      return [id, { id, ...evidence }];
    })).values()] };
  }

  async function list() {
    const result = await scan();
    listed = new Map(result.candidates.map(row => [row.id, structuredClone(row)]));
    return result;
  }

  async function reclaim(ids, { execute = false } = {}) {
    if (!Array.isArray(ids) || !ids.every(id => listed.has(id)) || new Set(ids).size !== ids.length) {
      throw failure('orphan-selection-not-listed');
    }
    if (executing) throw failure('orphan-reclaim-in-progress');
    const results = [];
    executing = execute === true;
    try {
      for (const id of ids) {
        const expected = listed.get(id);
        const observed = (await scan()).candidates.find(candidate => candidate.id === id);
        let action = 'skipped';
        let reason = 'evidence-changed';
        if (observed && execute !== true) { action = 'would_reclaim'; reason = null; }
        if (observed && execute === true) {
          const apply = expected.kind === 'process' ? signalProcess : removeDirectory;
          if (typeof audit !== 'function' || typeof apply !== 'function') {
            reason = 'scoped-action-unavailable';
          } else {
            await audit({ phase: 'before', ...expected });
            try {
              const fresh = (await scan()).candidates.some(candidate => candidate.id === id);
              if (fresh && await apply(structuredClone(expected)) === true) {
                action = 'reclaimed';
                reason = null;
                listed.delete(id);
              } else reason = fresh ? 'action-identity-unconfirmed' : 'evidence-changed';
            } catch (error) { action = 'error'; reason = codeOf(error); }
            await audit({ phase: 'after', ...expected, action, reason });
          }
        }
        results.push({ id, action, reason });
      }
      return results;
    } finally { if (execute === true) executing = false; }
  }

  return { list, reclaim };
}
