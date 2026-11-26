import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-cli-'));
  mkdirSync(join(dir, '.project', 'loomd'), { recursive: true });
  return dir;
}

const sampleData = {
  version: 1,
  snapshots: [
    {
      cli: 'claude',
      masked_account: 'b***@meiguoly.com',
      plan: 'max_5x',
      limit_id: 'default',
      bucket: 'five_hour',
      scope: 'account',
      used_percent: 10,
      window_minutes: 300,
      resets_at: '2026-11-26T17:00:00.000Z',
      source: 'claude-cli',
      observed_at: '2026-11-26T11:30:00.000Z',
      stale: true,
      age_ms: 3 * 3_600_000,
    },
    {
      cli: 'agy',
      masked_account: null,
      plan: null,
      limit_id: 'gemini-weekly',
      bucket: 'weekly',
      scope: 'pool',
      used_percent: 13.6,
      window_minutes: 10080,
      resets_at: '2026-12-03T07:02:03.000Z',
      source: 'agy-cli',
      observed_at: '2026-11-26T14:25:00.000Z',
      stale: false,
      age_ms: 5 * 60_000,
    },
  ],
};

test('runAccounts without --refresh reads cached snapshots only and never invokes RPC', async () => {
  const project = makeProject();
  try {
    const { runAccounts } = await import('./accounts.mjs');
    let rpcCalled = 0;
    const result = await runAccounts(
      { project, json: true, refresh: false },
      {
        readAccounts: () => sampleData,
        request: async () => { rpcCalled += 1; throw new Error('RPC must not be called without --refresh'); },
      },
    );
    assert.equal(rpcCalled, 0);
    assert.equal(result.ok, true);
    assert.equal(result.snapshots.length, 2);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('runAccounts with --refresh calls accounts-refresh RPC once and degrades gracefully when daemon is offline', async () => {
  const project = makeProject();
  try {
    const { runAccounts } = await import('./accounts.mjs');
    const calls = [];
    const online = await runAccounts(
      { project, json: true, refresh: true },
      {
        readAccounts: () => sampleData,
        request: async (dir, cmd) => {
          calls.push([dir, cmd]);
          return { ok: true, snapshots: sampleData.snapshots, outcomes: { claude: { status: 'ok' } } };
        },
      },
    );
    assert.deepEqual(calls, [[project, 'accounts-refresh']]);
    assert.equal(online.ok, true);
    assert.equal(online.outcomes.claude.status, 'ok');

    const offline = await runAccounts(
      { project, json: true, refresh: true },
      {
        readAccounts: () => sampleData,
        request: async () => {
          const err = new Error('ENOENT');
          err.code = 'ENOENT';
          throw err;
        },
      },
    );
    assert.equal(offline.ok, true);
    assert.equal(offline.refreshUnavailable, true);
    assert.equal(offline.snapshots.length, 2);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('formatAccountsText includes masked account, plan, used %, local + relative reset time, and stale age', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const text = formatAccountsText(sampleData, {
    now: () => Date.parse('2026-11-26T14:30:00Z'),
    timeZone: 'America/New_York',
  });
  assert.ok(text.includes('b***@meiguoly.com'));
  assert.ok(text.includes('max_5x'));
  assert.ok(text.includes('10%'));
  assert.ok(/stale\s+3h/i.test(text), 'must display stale age like "stale 3h"');
  assert.ok(/in\s+2h|2h\s*30m/i.test(text), 'must include relative time until reset');
  assert.ok(/12:00|12pm|Nov 26/i.test(text), 'must include local reset time');
});
