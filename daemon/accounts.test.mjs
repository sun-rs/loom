import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-store-'));
  mkdirSync(join(dir, '.project', 'loomd'), { recursive: true });
  return dir;
}

test('readAccounts returns empty snapshots when accounts.json is absent', async () => {
  const project = makeProject();
  try {
    const { readAccounts } = await import('./accounts.mjs');
    const data = readAccounts(project, { now: () => Date.parse('2026-11-26T15:00:00Z') });
    assert.equal(data.version, 1);
    assert.deepEqual(data.snapshots, []);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('createAccountStore persists snapshots, disambiguates colliding masked emails, and strips account_ref from public reads', async () => {
  const project = makeProject();
  try {
    const { createAccountStore, readAccounts, accountsPath } = await import('./accounts.mjs');
    let nowMs = Date.parse('2026-11-26T15:00:00Z');
    const store = createAccountStore(project, { now: () => nowMs });

    store.observe([
      {
        cli: 'codex',
        masked_account: 'c***@gmail.com',
        account_ref: 'ref-acct-1',
        plan: 'pro',
        limit_id: 'codex',
        bucket: 'primary',
        scope: 'account',
        used_percent: 58,
        window_minutes: 10080,
        resets_at: '2026-12-03T07:00:00.000Z',
        source: 'codex-rollout',
        observed_at: '2026-11-26T14:50:00.000Z',
      },
      {
        cli: 'codex',
        masked_account: 'c***@gmail.com',
        account_ref: 'ref-acct-2',
        plan: 'pro',
        limit_id: 'codex',
        bucket: 'primary',
        scope: 'account',
        used_percent: 12,
        window_minutes: 10080,
        resets_at: '2026-12-03T07:00:00.000Z',
        source: 'codex-rollout',
        observed_at: '2026-11-26T14:55:00.000Z',
      },
    ]);

    const raw = JSON.parse(readFileSync(accountsPath(project), 'utf8'));
    assert.equal(raw.version, 1);
    assert.equal(raw.snapshots.length, 2, 'distinct account_ref with same masked_account must not collide');

    const pub = readAccounts(project, { now: () => nowMs });
    assert.equal(pub.snapshots.length, 2);
    for (const snap of pub.snapshots) {
      assert.equal(Object.hasOwn(snap, 'account_ref'), false, 'public JSON must omit internal account_ref');
      assert.equal(snap.stale, false);
    }

    // Advance 2 hours -> stale becomes true
    nowMs += 2 * 3_600_000;
    const stalePub = readAccounts(project, { now: () => nowMs });
    assert.ok(stalePub.snapshots.every(s => s.stale === true));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('createAccountStore preserves other buckets on partial update, rejects older reset cycles, and never wipes on empty observe', async () => {
  const project = makeProject();
  try {
    const { createAccountStore, readAccounts } = await import('./accounts.mjs');
    const nowMs = Date.parse('2026-11-26T15:00:00Z');
    const store = createAccountStore(project, { now: () => nowMs });

    store.observe([
      {
        cli: 'claude',
        masked_account: 'b***@meiguoly.com',
        account_ref: 'ref-claude-1',
        plan: 'max_5x',
        limit_id: 'default',
        bucket: 'five_hour',
        scope: 'account',
        used_percent: 40,
        window_minutes: 300,
        resets_at: '2026-11-26T17:00:00.000Z',
        source: 'claude-cli',
        observed_at: '2026-11-26T14:50:00.000Z',
      },
      {
        cli: 'claude',
        masked_account: 'b***@meiguoly.com',
        account_ref: 'ref-claude-1',
        plan: 'max_5x',
        limit_id: 'default',
        bucket: 'seven_day',
        scope: 'account',
        used_percent: 15,
        window_minutes: 10080,
        resets_at: '2026-12-02T17:00:00.000Z',
        source: 'claude-cli',
        observed_at: '2026-11-26T14:50:00.000Z',
      },
    ]);

    // Partial update for five_hour only -> seven_day preserved
    store.observe([
      {
        cli: 'claude',
        masked_account: 'b***@meiguoly.com',
        account_ref: 'ref-claude-1',
        plan: 'max_5x',
        limit_id: 'default',
        bucket: 'five_hour',
        scope: 'account',
        used_percent: 55,
        window_minutes: 300,
        resets_at: '2026-11-26T17:00:00.000Z',
        source: 'claude-headless',
        observed_at: '2026-11-26T14:55:00.000Z',
      },
    ]);

    // Older reset cycle or older timestamp must be rejected
    store.observe([
      {
        cli: 'claude',
        masked_account: 'b***@meiguoly.com',
        account_ref: 'ref-claude-1',
        plan: 'max_5x',
        limit_id: 'default',
        bucket: 'five_hour',
        scope: 'account',
        used_percent: 99,
        window_minutes: 300,
        resets_at: '2026-11-26T12:00:00.000Z',
        source: 'claude-transcript',
        observed_at: '2026-11-26T14:59:00.000Z',
      },
    ]);

    // Empty observe must not clear existing snapshots
    store.observe([]);

    const pub = readAccounts(project, { now: () => nowMs });
    assert.equal(pub.snapshots.length, 2);
    assert.equal(pub.snapshots.find(s => s.bucket === 'five_hour').used_percent, 55);
    assert.equal(pub.snapshots.find(s => s.bucket === 'seven_day').used_percent, 15);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
