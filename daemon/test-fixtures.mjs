import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { connectUnix } from '../lib/unix-socket.mjs';
import { promisify } from 'node:util';
import { createOrphanReclaimer } from '../lib/agent-lifecycle/index.mjs';
import { processTable } from './processes.mjs';

const exec = promisify(execFile);
const fixtureName = /^(?:lw|lt)-[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const uid = process.getuid();
const tempRoot = () => realpathSync('/tmp');
const registry = root => join(root, '.loom-test-fixtures-' + uid);
const markerName = '.loom-test-fixture';
const controlPath = (dir, marker) => join(dir, '.stop-' + marker.slice(0, 32) + '.sock');
const sha = text => createHash('sha256').update(text).digest('hex');

function privateRegistry(root) {
  const path = registry(root);
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) || realpathSync(path) !== path) {
    throw new Error('Unsafe Loom fixture registry');
  }
  return path;
}

function processIdentity(pid) {
  try {
    const output = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'comm='], {
      encoding: 'utf8', timeout: 2000, env: { LC_ALL: 'C' },
    }).trim();
    const record = /^(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/.exec(output);
    const startedAt = record && Date.parse(record[1]);
    if (Number.isSafeInteger(startedAt)) return { pid, startedAt, commandFeature: sha(record[2]) };
  } catch { /* A short-lived child can exit before it is observed. */ }
}

export function registerTestFixture(path) {
  const root = tempRoot();
  if (dirname(path) !== root || !fixtureName.test(basename(path))) return;
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077)) throw new Error('Unsafe Loom test fixture');
  const parent = processIdentity(process.pid);
  if (!parent) throw new Error('Cannot establish Loom fixture parent identity');
  const dir = privateRegistry(root);
  const marker = randomBytes(32).toString('hex');
  const receipt = { path, dev: info.dev, ino: info.ino, marker, createdAt: Date.now(),
    parent: { pid: parent.pid, startedAt: parent.startedAt } };
  const file = join(dir, marker + '.json');
  const save = () => {
    const temporary = file + '.tmp';
    writeFileSync(temporary, JSON.stringify(receipt) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temporary, file);
  };
  writeFileSync(join(path, markerName), 'loom-test-v1 ' + marker + '\n', { mode: 0o600, flag: 'wx', flush: true });
  try { save(); }
  catch (error) { rmSync(join(path, markerName), { force: true }); throw error; }
  return {
    control: JSON.stringify({ marker, parent: parent.pid }),
    child(pid) {
      const child = pid && processIdentity(pid);
      if (child) { receipt.child = child; save(); }
    },
    remove() {
      rmSync(file, { force: true });
      rmSync(controlPath(dir, marker), { force: true });
    },
  };
}

export function serveTestFixtureControl(raw) {
  if (!raw) return;
  const { marker, parent } = JSON.parse(raw);
  if (!/^[a-f0-9]{64}$/.test(marker) || process.ppid !== parent) return;
  const self = processIdentity(process.pid);
  if (!self) return;
  const path = controlPath(privateRegistry(tempRoot()), marker);
  const server = createServer(socket => {
    let data = '';
    socket.setEncoding('utf8');
    socket.setTimeout(1000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', async chunk => {
      data += chunk;
      if (data.length > 512) return socket.destroy();
      if (!data.endsWith('\n')) return;
      socket.pause();
      try {
        const request = JSON.parse(data);
        const table = await processTable();
        if (process.ppid !== 1 || request.marker !== marker || request.pid !== self.pid ||
            request.startedAt !== self.startedAt || request.commandFeature !== self.commandFeature ||
            [...table.values()].some(row => row.ppid === self.pid)) return socket.end('refused\n');
        socket.end('accepted\n', () => process.exit(0));
      } catch { socket.destroy(); }
    });
  });
  server.on('error', () => {});
  server.listen(path).unref();
  process.once('exit', () => rmSync(path, { force: true }));
}

async function requestFixtureExit(dir, receipt, evidence) {
  const path = controlPath(dir, receipt.marker);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isSocket() || info.uid !== uid) return false;
  const accepted = await new Promise(resolve => {
    const socket = connectUnix(path);
    socket.once('connect', () => socket.write(JSON.stringify({ marker: receipt.marker,
      pid: evidence.pid, startedAt: evidence.startedAt, commandFeature: evidence.commandFeature }) + '\n'));
    let data = '';
    socket.setTimeout(2000, () => socket.destroy());
    socket.setEncoding('utf8');
    socket.on('data', chunk => { data += chunk; if (data.length > 32) socket.destroy(); });
    socket.on('error', () => resolve(false));
    socket.on('close', () => resolve(data === 'accepted\n'));
  });
  if (!accepted) return false;
  const deadline = Date.now() + 2_000;
  do {
    const current = (await processTable([evidence.pid])).get(evidence.pid);
    if (!current || Date.parse(current.started) !== evidence.startedAt || sha(current.executable) !== evidence.commandFeature) return true;
    await delay(50);
  } while (Date.now() < deadline);
  return false;
}

function receiptsIn(root) {
  const dir = registry(root);
  if (!lstatSync(dir, { throwIfNoEntry: false })) return [];
  privateRegistry(root);
  return readdirSync(dir).flatMap(name => {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) return [];
    const path = join(dir, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.uid !== uid || info.nlink !== 1 || info.size > 4096 || (info.mode & 0o077)) return [];
    try {
      const receipt = JSON.parse(readFileSync(path, 'utf8'));
      return name === receipt.marker + '.json' ? [receipt] : [];
    } catch { return []; }
  });
}

async function inventory(roots) {
  try {
    const [table, files] = await Promise.all([
      processTable(),
      exec('/usr/sbin/lsof', ['-nP', '-F0pfn'], { timeout: 12_000, maxBuffer: 64 * 1024 * 1024 }),
    ]);
    if (files.stderr.trim()) return { complete: false };
    const rows = new Map([...table].map(([pid, record]) => [pid, {
      pid, ppid: record.ppid, uid: record.uid, startedAt: Date.parse(record.started),
      commandFeature: sha(record.executable), references: [],
    }]));
    let row;
    for (const field of files.stdout.split('\0')) {
      const value = field.replace(/^\n/, '');
      if (value.startsWith('p')) {
        const pid = Number(value.slice(1));
        row = rows.get(pid) ?? { pid, references: [] };
        if (Number.isSafeInteger(pid) && pid > 0) rows.set(pid, row);
      } else if (value.startsWith('n') && row) {
        const path = value.slice(1).replace(/ \(deleted\)$/, '');
        if (isAbsolute(path) && roots.some(root => path === root || path.startsWith(root + sep))) {
          row.references.push(resolve(path));
        }
      }
    }
    return { complete: true, processes: [...rows.values()] };
  } catch { return { complete: false }; }
}

export async function testFixtureOrphans({ ids = [], execute = false, protectedPaths = [] } = {}) {
  const root = tempRoot();
  const receipts = receiptsIn(root);
  const roots = receipts.map(receipt => receipt.path).filter(path => typeof path === 'string' && dirname(path) === root);
  if (!roots.length) return { status: 'ready', candidates: [], ...(execute && { results: [] }) };
  const dir = privateRegistry(root);
  const reclaimer = createOrphanReclaimer({
    tempRoot: root, uid, receipts, protectedPaths,
    inventory: () => inventory(roots),
    async signalProcess(evidence) {
      const receipt = receipts.find(row => row.path === evidence.path && sha(row.marker) === evidence.proof);
      return Boolean(receipt && await requestFixtureExit(dir, receipt, evidence));
    },
    async removeDirectory(evidence) {
      const before = lstatSync(evidence.path);
      if (!before.isDirectory() || before.uid !== uid || before.dev !== evidence.dev || before.ino !== evidence.ino) return false;
      const quarantine = join(dir, 'reclaim-' + randomUUID());
      renameSync(evidence.path, quarantine);
      const moved = lstatSync(quarantine);
      if (!moved.isDirectory() || moved.uid !== uid || moved.dev !== evidence.dev || moved.ino !== evidence.ino) {
        if (!lstatSync(evidence.path, { throwIfNoEntry: false })) renameSync(quarantine, evidence.path);
        return false;
      }
      const fresh = await inventory([quarantine, evidence.path]);
      if (!fresh.complete || fresh.processes.some(row => row.references.length)) {
        if (!lstatSync(evidence.path, { throwIfNoEntry: false })) renameSync(quarantine, evidence.path);
        return false;
      }
      rmSync(quarantine, { recursive: true });
      const receipt = receipts.find(row => row.path === evidence.path && sha(row.marker) === evidence.proof);
      if (receipt) rmSync(join(dir, receipt.marker + '.json'), { force: true });
      return true;
    },
    audit(entry) {
      writeFileSync(join(dir, 'audit.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600, flag: 'a', flush: true });
    },
  });
  const listing = await reclaimer.list();
  if (!execute) return listing;
  return { ...listing, results: listing.status === 'ready' ? await reclaimer.reclaim(ids, { execute }) : [] };
}
