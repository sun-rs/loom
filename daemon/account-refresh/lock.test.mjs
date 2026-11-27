import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from '../../fixtures/test-process.mjs';
import { acquireCliRefreshLock, withCliRefreshLock } from './lock.mjs';

test('acquireCliRefreshLock creates atomic O_CREAT|O_EXCL lock file with PID and timestamp and releases on finally', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-lock-basic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = Date.parse('2026-11-26T12:00:00.000Z');

  const lock = await acquireCliRefreshLock('codex', { lockDir: dir, now: () => at });
  assert.equal(lock.waited, false);
  assert.ok(existsSync(lock.lockPath));
  const payload = JSON.parse(readFileSync(lock.lockPath, 'utf8'));
  assert.equal(payload.pid, process.pid);
  assert.equal(payload.cli, 'codex');
  assert.equal(payload.acquiredAt, at);
  assert.equal(typeof payload.token, 'string');

  await lock.release();
  assert.equal(existsSync(lock.lockPath), false);
});

test('acquireCliRefreshLock reclaims stale lock after staleLockMs timeout', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-lock-stale-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'refresh-claude.lock');
  const oldAt = Date.parse('2026-11-26T12:00:00.000Z');
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, cli: 'claude', acquiredAt: oldAt, token: 'stale-token' }), 'utf8');

  const nowAt = oldAt + 120_001;
  const lock = await acquireCliRefreshLock('claude', {
    lockDir: dir,
    staleLockMs: 120_000,
    now: () => nowAt,
  });
  const payload = JSON.parse(readFileSync(lockPath, 'utf8'));
  assert.equal(payload.acquiredAt, nowAt);
  assert.notEqual(payload.token, 'stale-token');
  await lock.release();
  assert.equal(existsSync(lockPath), false);
});

test('acquireCliRefreshLock reclaims lock owned by a dead PID without waiting for full stale timeout', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-lock-deadpid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'refresh-agy.lock');
  const nowAt = Date.parse('2026-11-26T12:00:10.000Z');
  writeFileSync(lockPath, JSON.stringify({ pid: 999999, cli: 'agy', acquiredAt: nowAt - 1_000, token: 'dead-token' }), 'utf8');

  const lock = await acquireCliRefreshLock('agy', {
    lockDir: dir,
    staleLockMs: 120_000,
    now: () => nowAt,
    isPidAlive: pid => pid === process.pid,
  });
  const payload = JSON.parse(readFileSync(lockPath, 'utf8'));
  assert.equal(payload.pid, process.pid);
  assert.notEqual(payload.token, 'dead-token');
  await lock.release();
  assert.equal(existsSync(lockPath), false);
});

test('withCliRefreshLock serializes concurrent cross-process contenders and releases lock on error', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-lock-mp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, 'events.log');
  const lockModuleUrl = new URL('./lock.mjs', import.meta.url).href;

  const workerScript = `
    import { appendFileSync } from 'node:fs';
    import { withCliRefreshLock } from ${JSON.stringify(lockModuleUrl)};
    const [id, dir, logFile] = process.argv.slice(1);
    await withCliRefreshLock('codex', { lockDir: dir, pollMs: 10, staleLockMs: 120_000 }, async ({ waited }) => {
      appendFileSync(logFile, id + ':enter:' + waited + '\\n');
      await new Promise(resolve => setTimeout(resolve, 80));
      appendFileSync(logFile, id + ':exit\\n');
    });
  `;

  const runWorker = id => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', workerScript, id, dir, logFile], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`worker ${id} exited ${code}: ${stderr}`));
    });
  });

  await Promise.all([runWorker('p1'), runWorker('p2'), runWorker('p3')]);
  const lines = readFileSync(logFile, 'utf8').trim().split('\n');
  assert.equal(lines.length, 6);
  // Strict non-overlapping enter/exit pairs prove cross-process mutual exclusion.
  for (let i = 0; i < lines.length; i += 2) {
    const enterId = lines[i].split(':')[0];
    const exitId = lines[i + 1].split(':')[0];
    assert.equal(enterId, exitId, `expected serialized pair, got ${lines.join(', ')}`);
    assert.ok(lines[i].includes(':enter:'));
    assert.ok(lines[i + 1].endsWith(':exit'));
  }

  // Lock must also be released when callback throws.
  await assert.rejects(
    () => withCliRefreshLock('codex', { lockDir: dir }, async () => { throw new Error('boom'); }),
    /boom/,
  );
  assert.equal(existsSync(join(dir, 'refresh-codex.lock')), false);
});

test('acquireCliRefreshLock never reclaims a lock held by a live PID before staleLockMs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-lock-live-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'refresh-codex.lock');
  const acquiredAt = Date.parse('2026-11-26T12:00:00.000Z');
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: process.pid, cli: 'codex', acquiredAt, token: 'live-holder-token' }),
    'utf8',
  );

  await assert.rejects(
    () => acquireCliRefreshLock('codex', {
      lockDir: dir,
      staleLockMs: 120_000,
      pollMs: 10,
      deadline: performance.now() + 60,
      now: () => acquiredAt + 119_999,
      isPidAlive: () => true,
    }),
    error => error?.reason === 'lock-timeout',
  );

  const payload = JSON.parse(readFileSync(lockPath, 'utf8'));
  assert.equal(payload.token, 'live-holder-token');
  assert.equal(payload.pid, process.pid);
});

test('withCliRefreshLock maintains strict mutual exclusion across repeated high-contention rounds and stale-lock races', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-lock-stress-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockModuleUrl = new URL('./lock.mjs', import.meta.url).href;

  const workerScript = `
    import { appendFileSync } from 'node:fs';
    import { withCliRefreshLock } from ${JSON.stringify(lockModuleUrl)};
    const [id, dir, logFile, holdMs] = process.argv.slice(1);
    await withCliRefreshLock('codex', { lockDir: dir, pollMs: 1, staleLockMs: 60_000 }, async ({ waited }) => {
      appendFileSync(logFile, id + ':enter:' + waited + '\\n');
      await new Promise(resolve => setTimeout(resolve, Number(holdMs)));
      appendFileSync(logFile, id + ':exit\\n');
    });
  `;

  const runWorker = (id, logFile, holdMs) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', workerScript, id, dir, logFile, String(holdMs)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`worker ${id} exited ${code}: ${stderr}`));
    });
  });

  // 1) Repeated tight-contention rounds (maximizes release/ENOENT/re-acquire race window).
  for (let round = 0; round < 8; round += 1) {
    const logFile = join(dir, `events-round-${round}.log`);
    const ids = ['w1', 'w2', 'w3', 'w4', 'w5'];
    await Promise.all(ids.map(id => runWorker(id, logFile, 12)));
    const lines = readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(lines.length, ids.length * 2, `round ${round}: expected ${ids.length * 2} lines`);
    for (let i = 0; i < lines.length; i += 2) {
      const enterId = lines[i].split(':')[0];
      const exitId = lines[i + 1].split(':')[0];
      assert.equal(enterId, exitId, `round ${round}: expected serialized pair, got ${lines.join(', ')}`);
      assert.ok(lines[i].includes(':enter:'));
      assert.ok(lines[i + 1].endsWith(':exit'));
    }
  }

  // 2) Concurrent contenders racing to reclaim the same dead-PID stale lock.
  for (let round = 0; round < 5; round += 1) {
    const lockPath = join(dir, 'refresh-codex.lock');
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999999999, cli: 'codex', acquiredAt: Date.now() - 1_000, token: `dead-${round}` }),
      'utf8',
    );
    const logFile = join(dir, `events-reclaim-${round}.log`);
    const ids = ['r1', 'r2', 'r3', 'r4'];
    await Promise.all(ids.map(id => runWorker(id, logFile, 20)));
    const lines = readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(lines.length, ids.length * 2, `reclaim round ${round}: expected ${ids.length * 2} lines`);
    for (let i = 0; i < lines.length; i += 2) {
      const enterId = lines[i].split(':')[0];
      const exitId = lines[i + 1].split(':')[0];
      assert.equal(enterId, exitId, `reclaim round ${round}: expected serialized pair, got ${lines.join(', ')}`);
      assert.ok(lines[i].includes(':enter:'));
      assert.ok(lines[i + 1].endsWith(':exit'));
    }
  }
});
