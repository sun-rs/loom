import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createOrphanReclaimer } from '../index.mjs';

const uid = process.getuid();
const commandFeature = 'a'.repeat(64);
const child = { pid: 40, ppid: 1, uid, startedAt: 21, commandFeature, references: [] };
const parent = { pid: 30, startedAt: 10 };

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orphan-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audit = [];
  const signals = [];
  let processes = [];
  let complete = true;
  async function fixture(name, markerPresent = true) {
    const path = join(root, name);
    await mkdir(path, { mode: 0o700 });
    const marker = randomBytes(32).toString('hex');
    if (markerPresent) await writeFile(join(path, '.loom-test-fixture'), `loom-test-v1 ${marker}\n`, { mode: 0o600 });
    const { dev, ino } = await lstat(path);
    return { path, marker, dev, ino, parent, createdAt: 20 };
  }
  const build = (receipts, extra) => createOrphanReclaimer({ tempRoot: root, uid, receipts, minAgeMs: 50,
    clock: () => 100, inventory: () => ({ complete, processes }),
    audit: event => { audit.push(event); },
    async removeDirectory(expected) {
      const actual = await lstat(expected.path);
      if (actual.ino !== expected.ino || actual.dev !== expected.dev) return false;
      await rm(expected.path, { recursive: true });
      return true;
    },
    signalProcess(expected) { signals.push(expected.pid); return true; }, ...extra });
  return { root, fixture, build, audit, signals, processes(next) { processes = next; }, incomplete() { complete = false; } };
}

test('orphan dry run only selects trusted, aged, unreferenced Loom test directories', async t => {
  const f = await setup(t);
  const good = await f.fixture('lw-good');
  const unregistered = await f.fixture('lt-unregistered');
  const unmarked = await f.fixture('lt-unmarked', false);
  const used = await f.fixture('lt-open-handle');
  const protectedDir = await f.fixture('lt-protected');
  const linked = await f.fixture('lt-symlink');
  const repository = await f.fixture('lw-repo');
  await writeFile(join(repository.path, '.git'), 'fixture');
  await symlink(unregistered.path, join(linked.path, 'escape'));
  f.processes([{ ...child, references: [join(used.path, 'held')] }]);
  const orphan = f.build([good, unmarked, used, protectedDir, linked, repository, { ...good, createdAt: 90 }],
    { protectedPaths: [protectedDir.path] });
  const plan = await orphan.list();
  assert.deepEqual(plan.candidates.map(x => x.path), [good.path]);
  await assert.rejects(orphan.reclaim(['unknown'], { execute: true }), { code: 'orphan-selection-not-listed' });
  const ids = plan.candidates.map(x => x.id);
  assert.equal((await orphan.reclaim(ids))[0].action, 'would_reclaim');
  assert.equal(existsSync(good.path), true);
  assert.equal((await orphan.reclaim(ids, { execute: true }))[0].action, 'reclaimed');
  assert.equal(existsSync(good.path), false);
  assert.equal(existsSync(unregistered.path), true);
  assert.equal(existsSync(unmarked.path), true);
  assert.deepEqual(f.audit.map(row => row.phase), ['before', 'after']);
});

test('orphan requires absent parent and complete inventory; decline changed inode or newly busy directory', async t => {
  const f = await setup(t);
  const dir = await f.fixture('lw-race');
  const orphan = f.build([dir]);
  f.processes([{ ...parent, references: [] }]);
  assert.deepEqual((await orphan.list()).candidates, []);
  f.processes([]);
  const { id } = (await orphan.list()).candidates[0];
  f.processes([{ ...child, references: [dir.path] }]);
  assert.equal((await orphan.reclaim([id], { execute: true }))[0].reason, 'evidence-changed');
  f.processes([]);
  await rm(dir.path, { recursive: true });
  await symlink(f.root, dir.path);
  assert.equal((await orphan.reclaim([id], { execute: true }))[0].action, 'skipped');
  f.incomplete();
  assert.deepEqual(await orphan.list(), { status: 'inventory-incomplete', candidates: [] });
  assert.deepEqual(f.audit, []);
});

test('orphan process requires matching identity at execution and rejects reused PID', async t => {
  const f = await setup(t);
  const dir = await f.fixture('lw-process');
  f.processes([{ ...child, references: [dir.path] }]);
  const orphan = f.build([{ ...dir, child }]);
  const [entry] = (await orphan.list()).candidates;
  assert.equal(entry.kind, 'process');
  assert.deepEqual([entry.pid, entry.startedAt, entry.commandFeature], [child.pid, child.startedAt, commandFeature]);
  f.processes([{ ...child, startedAt: 50 }]);
  assert.equal((await orphan.reclaim([entry.id], { execute: true }))[0].reason, 'evidence-changed');
  f.processes([{ ...child, commandFeature: 'b'.repeat(64) }]);
  assert.equal((await orphan.reclaim([entry.id], { execute: true }))[0].reason, 'evidence-changed');
  assert.deepEqual(f.signals, []);
  f.processes([child]);
  assert.equal((await orphan.reclaim([entry.id], { execute: true }))[0].action, 'reclaimed');
  assert.deepEqual(f.signals, [40]);
  assert.equal(existsSync(dir.path), true);
});

test('orphan refuses execution without scoped mutation and audit adapters', async t => {
  const f = await setup(t);
  const dir = await f.fixture('lt-adapter');
  const orphan = f.build([dir], { removeDirectory: undefined, audit: undefined });
  const { id } = (await orphan.list()).candidates[0];
  assert.equal((await orphan.reclaim([id], { execute: true }))[0].reason, 'scoped-action-unavailable');
  assert.equal(existsSync(dir.path), true);
});
