import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-store-'));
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
    const { accountStaleMs, createAccountStore, readAccounts, accountsPath } = await import('./accounts.mjs');
    assert.equal(accountStaleMs, 7_200_000);
    let nowMs = Date.parse('2026-11-26T15:00:00Z');
    const store = createAccountStore(project, { now: () => nowMs });

    store.observe([
      {
        cli: 'codex',
        masked_account: 'c***@fixture-mail-1.test',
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
        masked_account: 'c***@fixture-mail-1.test',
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

    // Advance 1 hour (age 1h5m-1h10m <= 2h default threshold) -> still fresh
    nowMs += 3_600_000;
    const oneHourPub = readAccounts(project, { now: () => nowMs });
    assert.ok(oneHourPub.snapshots.every(s => s.stale === false));

    // Advance another 1 hour (age 2h5m-2h10m > 2h default threshold) -> stale becomes true
    nowMs += 3_600_000;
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
        masked_account: 'b***@fixture-mail-2.test',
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
        masked_account: 'b***@fixture-mail-2.test',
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
        masked_account: 'b***@fixture-mail-2.test',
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
        masked_account: 'b***@fixture-mail-2.test',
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

const passiveWindow = {
  cli: 'codex',
  account_ref: 'fixture-codex',
  masked_account: 'c***@example.com',
  plan: 'pro',
  limit_id: 'codex',
  bucket: 'primary',
  scope: 'account',
  used_percent: 58,
  window_minutes: 300,
  resets_at: '2026-11-26T17:00:00.000Z',
  source: 'codex-rollout',
  observed_at: '2026-11-26T14:50:00.000Z',
};

test('version rejection persists separately and preserves the previous window numbers and evidence', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { accountsPath, createAccountStore } = await import('./accounts.mjs');
  const options = { now: () => Date.parse('2026-11-26T15:00:00Z') };
  const store = createAccountStore(project, options);
  store.observe([passiveWindow]);
  const diagnostic = {
    cli: 'codex', status: 'unsupported', reason: 'unsupported-version-shape',
    cliVersion: '999.0.0', source: 'codex-app-server-push',
    observedAt: '2026-11-26T14:59:00.000Z', accountRef: passiveWindow.account_ref,
  };
  store.observeDiagnostics([diagnostic]);

  const { snapshots, diagnostics } = JSON.parse(readFileSync(accountsPath(project), 'utf8'));
  assert.deepEqual(diagnostics, [diagnostic]);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].used_percent, passiveWindow.used_percent);
  assert.equal(snapshots[0].source, passiveWindow.source);
  assert.equal(snapshots[0].observed_at, passiveWindow.observed_at);

  const { accounts } = createAccountStore(project, options).read();
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].windows.length, 1);
  const [window] = accounts[0].windows;
  assert.equal(window.usedPercent, passiveWindow.used_percent);
  assert.equal(window.source, passiveWindow.source);
  assert.equal(window.observedAt, passiveWindow.observed_at);
});

test('fresh passive evidence takes precedence over a newer on-demand reading until it becomes stale', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { createAccountStore } = await import('./accounts.mjs');
  let time = Date.parse('2026-11-26T15:00:00Z');
  const store = createAccountStore(project, { now: () => time, staleMs: 3_600_000 });
  const refreshed = { ...passiveWindow, source: 'codex-app-server', used_percent: 70 };
  store.observe([passiveWindow]);
  store.observe([{ ...refreshed, observed_at: '2026-11-26T14:59:00.000Z' }]);
  const readWindow = () => store.read().accounts[0].windows[0];
  assert.equal(readWindow().usedPercent, passiveWindow.used_percent);
  assert.equal(readWindow().source, passiveWindow.source);
  assert.equal(readWindow().observedAt, passiveWindow.observed_at);
  assert.equal(readWindow().stale, false);

  time += 3_600_000;
  store.observe([{ ...refreshed, observed_at: new Date(time).toISOString() }]);
  assert.equal(readWindow().usedPercent, refreshed.used_percent);
  assert.equal(readWindow().source, refreshed.source);
  assert.equal(readWindow().observedAt, new Date(time).toISOString());
  assert.equal(readWindow().stale, false);
});

test('quota and auth incidents override replayed usage for the affected account only', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { createAccountStore, readAccounts } = await import('./accounts.mjs');
  const now = () => Date.parse('2026-11-26T15:00:00Z');
  const store = createAccountStore(project, { now });
  const authWindow = { ...passiveWindow, account_ref: 'fixture-auth', masked_account: 'a***@example.com' };
  const unaffected = { ...passiveWindow, account_ref: 'fixture-other', masked_account: 'o***@example.com' };
  const since = '2026-11-26T14:55:00.000Z';
  const reset = '2026-11-26T17:05:00.000Z';
  const observations = [passiveWindow, authWindow, unaffected];
  store.observe(observations);
  store.observeIncidents([
    { cli: 'codex', account_ref: passiveWindow.account_ref, status: 'quota-wait',
      limit_id: passiveWindow.limit_id, bucket: passiveWindow.bucket, resets_at: reset, observed_at: since },
    { cli: 'codex', account_ref: authWindow.account_ref, status: 'auth-expired', observed_at: since },
  ]);
  store.observe(observations.map(item => ({ ...item, observed_at: '2026-11-26T14:54:00.000Z' })));

  const { accounts } = readAccounts(project, { now });
  const account = observation => accounts.find(item => item.accountMasked === observation.masked_account);
  const window = account(passiveWindow).windows[0];
  assert.equal(window.status, 'quota-wait');
  assert.equal(window.usedPercent, null);
  assert.equal(window.resetsAt, reset);
  assert.equal(window.source, 'runtime-error');
  assert.equal(window.observedAt, since);
  assert.equal(account(authWindow).status, 'auth-expired');
  assert.equal(account(authWindow).windows[0].usedPercent, null);
  assert.equal(account(unaffected).windows[0].usedPercent, unaffected.used_percent);
});

test('ACCT-4F: storage and projection compact multi-session rollouts by canonical account key', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { accountsPath, createAccountStore, readAccounts } = await import('./accounts.mjs');
  const { writeFileSync } = await import('node:fs');
  const now = () => Date.parse('2026-11-26T15:00:00Z');
  const store = createAccountStore(project, { now });

  // 12 historical rollout sessions + 1 refresh generation for the same codex account
  const batch = [];
  for (let i = 0; i < 12; i++) {
    batch.push({
      cli: 'codex',
      session_id: `rollout-sess-${i}`,
      masked_account: i < 4 ? 's***@example.com' : null,
      plan: i % 2 === 0 ? 'pro' : null,
      limit_id: 'codex',
      bucket: 'primary',
      scope: 'account',
      used_percent: 10 + i * 3,
      window_minutes: 300,
      resets_at: '2026-11-26T17:30:00.000Z',
      source: 'codex-rollout',
      observed_at: new Date(Date.parse('2026-11-26T14:00:00Z') + i * 60_000).toISOString(),
    });
  }
  batch.push({
    cli: 'codex',
    generation: 'refresh:codex',
    masked_account: 's***@example.com',
    plan: 'pro',
    limit_id: 'codex',
    bucket: 'secondary',
    scope: 'account',
    used_percent: 25,
    window_minutes: 10080,
    resets_at: '2026-12-03T15:00:00.000Z',
    source: 'codex-app-server',
    observed_at: '2026-11-26T14:55:00.000Z',
  });
  store.observe(batch);

  const raw = JSON.parse(readFileSync(accountsPath(project), 'utf8'));
  assert.equal(raw.snapshots.length, 2, '12 sessions + 1 refresh across 2 buckets must compact to 2 snapshots on disk');
  const primary = raw.snapshots.find(s => s.bucket === 'primary');
  assert.equal(primary.used_percent, 43);
  assert.equal(primary.masked_account, 's***@example.com');
  assert.equal(primary.plan, 'pro');

  const pub = readAccounts(project, { now });
  assert.equal(pub.accounts.length, 1, 'projection must emit a single canonical codex account');
  assert.equal(pub.accounts[0].accountMasked, 's***@example.com');
  assert.equal(pub.accounts[0].plan, 'pro');
  assert.equal(pub.accounts[0].windows.length, 2);

  // Reverse arrival order: anonymous sessions arrive first, then identified observation merges them
  const project2 = makeProject();
  t.after(() => rmSync(project2, { recursive: true, force: true }));
  const store2 = createAccountStore(project2, { now });
  store2.observe([
    {
      cli: 'codex', session_id: 'anon-1', masked_account: null, plan: null,
      limit_id: 'codex', bucket: 'primary', scope: 'account', used_percent: 20,
      window_minutes: 300, resets_at: '2026-11-26T17:30:00.000Z',
      source: 'codex-rollout', observed_at: '2026-11-26T14:10:00.000Z',
    },
    {
      cli: 'codex', session_id: 'anon-2', masked_account: null, plan: 'pro',
      limit_id: 'codex', bucket: 'primary', scope: 'account', used_percent: 35,
      window_minutes: 300, resets_at: '2026-11-26T17:30:00.000Z',
      source: 'codex-rollout', observed_at: '2026-11-26T14:20:00.000Z',
    },
  ]);
  store2.observe([
    {
      cli: 'codex', account_ref: 'ref-codex-main', masked_account: 's***@example.com', plan: 'pro',
      limit_id: 'codex', bucket: 'secondary', scope: 'account', used_percent: 15,
      window_minutes: 10080, resets_at: '2026-12-03T15:00:00.000Z',
      source: 'codex-app-server', observed_at: '2026-11-26T14:25:00.000Z',
    },
  ]);
  const raw2 = JSON.parse(readFileSync(accountsPath(project2), 'utf8'));
  assert.equal(raw2.snapshots.length, 2, 'anonymous sessions must merge into the identified canonical account');
  const pub2 = readAccounts(project2, { now });
  assert.equal(pub2.accounts.length, 1);
  assert.equal(pub2.accounts[0].windows.length, 2);

  // Legacy bloated accounts.json on disk is compacted on readAccounts
  const project3 = makeProject();
  t.after(() => rmSync(project3, { recursive: true, force: true }));
  writeFileSync(accountsPath(project3), JSON.stringify({
    version: 1,
    snapshots: batch,
    refresh_fallbacks: [], pending_warnings: [], diagnostics: [], incidents: [], metadata: [], warned: [],
  }));
  const pub3 = readAccounts(project3, { now });
  assert.equal(pub3.accounts.length, 1, 'legacy bloated accounts.json must project as 1 deduplicated account');
});

test('ACCT-4F: session-level or older snapshot never overrides live quota-wait or auth-expired after canonical merge', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { createAccountStore, readAccounts } = await import('./accounts.mjs');
  const now = () => Date.parse('2026-11-26T15:00:00Z');
  const store = createAccountStore(project, { now });

  store.observe([passiveWindow]);
  store.observeIncidents([
    {
      cli: 'codex', account_ref: passiveWindow.account_ref, status: 'quota-wait',
      limit_id: passiveWindow.limit_id, bucket: passiveWindow.bucket,
      resets_at: '2026-11-26T17:05:00.000Z', observed_at: '2026-11-26T14:55:00.000Z',
    },
  ]);
  // Session-level snapshot without account_ref arrives for same codex account
  store.observe([
    {
      cli: 'codex', session_id: 'rollout-late-session', masked_account: 'c***@example.com', plan: 'pro',
      limit_id: passiveWindow.limit_id, bucket: passiveWindow.bucket, scope: 'account',
      used_percent: 12, window_minutes: 300, resets_at: '2026-11-26T17:00:00.000Z',
      source: 'codex-rollout', observed_at: '2026-11-26T14:54:00.000Z',
    },
  ]);

  const { accounts } = readAccounts(project, { now });
  assert.equal(accounts.length, 1, 'session snapshot must merge into canonical account, not split');
  assert.equal(accounts[0].status, 'quota-wait');
  assert.equal(accounts[0].windows[0].status, 'quota-wait');
  assert.equal(accounts[0].windows[0].usedPercent, null);
  assert.equal(accounts[0].windows[0].source, 'runtime-error');
});

test('invariant [persistence] fresh Claude quota clears a prior incident for its own account and windows', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { accountsPath, createAccountStore, readAccounts, refreshAccountSources } = await import('./accounts.mjs');
  let at = Date.parse('2026-11-26T15:00:00Z');
  const now = () => at;
  const store = createAccountStore(project, { now });
  const sample = { cli: 'claude', account_ref: 'main', scope: 'account', limit_id: 'claude',
    bucket: 'five_hour', window_minutes: 300, source: 'claude-headless', used_percent: 100,
    observed_at: new Date(at - 60_000).toISOString(), resets_at: new Date(at + 60 * 60_000).toISOString(), };
  const week = { ...sample, bucket: 'seven_day', window_minutes: 10080 };
  const state = { now, aliases: { 'claude:main': 'main', 'claude:other': 'other' } };
  const account = () => readAccounts(project, state).accounts.find(row => row.alias === 'main');
  store.observe([sample, week]);
  store.observeIncidents([{ cli: 'claude', account_ref: 'main', status: 'quota-wait', observed_at: new Date(at).toISOString() }]);
  assert.equal(account().status, 'quota-wait');
  const fresh = { source: refreshAccountSources.claude, used_percent: 10, observed_at: new Date(++at).toISOString() };
  store.observe([{ ...sample, ...fresh, account_ref: 'other' }, { ...sample, ...fresh }]);
  assert.equal(account().status, 'quota-wait');
  store.observe([{ ...week, ...fresh }]);
  assert.equal(account().status, undefined);
  assert.deepEqual(account().windows.map(window => window.usedPercent), [10, 10]);
  const path = accountsPath(project);
  const legacy = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(legacy.incidents[0].cleared_at, fresh.observed_at);
  delete legacy.incidents[0].cleared_at;
  writeFileSync(path, JSON.stringify(legacy));
  store.reconcileQuotaIncidents();
  at += 2 * 60 * 60_000;
  assert.equal(account().status, undefined);
  assert.ok(account().windows.every(window => window.stale));
});

test('account-quota-warning fires once per window/reset cycle, re-alerts on next cycle, and skips unknown reset or stale samples', async t => {
  const storageDir = makeProject();
  t.after(() => rmSync(storageDir, { recursive: true, force: true }));
  const { createAccountStore } = await import('./accounts.mjs');
  const now = Date.parse('2026-11-26T15:00:00Z');
  const iso = offset => new Date(now + offset).toISOString();
  const store = createAccountStore(storageDir, { now });
  const row = {
    cli: 'codex', source: 'codex-rollout', account_ref: 'scope', limit_id: 'codex', bucket: 'primary',
    used_percent: 88, window_minutes: 300, observed_at: iso(-100), resets_at: iso(60_000),
  };
  store.observe([row, { ...row, observed_at: iso(-50) }]);
  const [first] = store.pendingWarnings();
  assert.equal(store.pendingWarnings().length, 1);
  assert.equal(first.type, 'account-quota-warning');
  assert.match(first.text, /88%/);
  store.ackWarnings([first.id]);
  store.observe([{ ...row, observed_at: iso(-30) }]);
  assert.deepEqual(store.pendingWarnings(), []);
  store.observe([{ ...row, observed_at: iso(-20), resets_at: iso(120_000) }]);
  assert.equal(store.pendingWarnings().length, 1);
  assert.notEqual(store.pendingWarnings()[0].id, first.id);
  store.observe([{ ...row, bucket: 'unknown', resets_at: null },
    { ...row, bucket: 'stale', observed_at: iso(-10_000_000) }]);
  assert.equal(store.pendingWarnings().length, 1);
});
