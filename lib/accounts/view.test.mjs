import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountsView, maskEmail, REQUIRED_CLIS } from './view.mjs';

const now = () => Date.parse('2026-11-26T15:00:00Z');

test('maskEmail preserves first character and domain without leaking raw local part', () => {
  assert.equal(maskEmail('sun.worker@example.com'), 's***@example.com');
  assert.equal(maskEmail('a***@example.com'), 'a***@example.com');
  assert.equal(maskEmail('  Alice@Sub.Domain.Org  '), 'A***@Sub.Domain.Org');
  assert.equal(maskEmail('not-an-email'), null);
  assert.equal(maskEmail(null), null);
});

test('buildAccountsView deduplicates a dozen historical rollout/session snapshots into one row per account', () => {
  const rollouts = Array.from({ length: 10 }, (_, i) => ({
    cli: 'codex',
    accountMasked: i % 3 === 0 ? 's***@example.com' : null,
    plan: i % 2 === 0 ? 'pro' : null,
    active: null,
    windows: [
      {
        id: `codex/primary-${i}`,
        label: '5h',
        kind: '5h',
        usedPercent: 10 + i * 5,
        windowMinutes: 300,
        resetsAt: '2026-11-26T17:30:00.000Z',
        source: 'codex-rollout',
        observedAt: new Date(Date.parse('2026-11-26T14:00:00Z') + i * 60_000).toISOString(),
      },
    ],
  }));
  const identified = {
    cli: 'codex',
    accountMasked: 'sun@example.com',
    plan: 'Pro',
    active: true,
    resetCredits: 2,
    resetCreditsEvidence: { source: 'codex-app-server', observedAt: '2026-11-26T14:58:00.000Z' },
    windows: [
      {
        id: 'weekly',
        label: '周',
        kind: 'weekly',
        usedPercent: 40,
        windowMinutes: 10080,
        resetsAt: '2026-12-03T15:00:00.000Z',
        source: 'codex-app-server',
        observedAt: '2026-11-26T14:58:00.000Z',
      },
    ],
  };

  const view = buildAccountsView({ accounts: [...rollouts, identified] }, { now, timeZone: 'UTC' });
  const codexRows = view.accounts.filter(a => a.cli === 'codex');
  assert.equal(codexRows.length, 1, 'all rollouts and identified snapshots for one account must collapse into 1 row');
  const [codex] = codexRows;
  assert.equal(codex.accountMasked, 's***@example.com');
  assert.equal(codex.displayName, 's***@example.com');
  assert.equal(codex.active, true);
  assert.equal(codex.resetCredits, 2);
  assert.equal(codex.windows.length, 2, 'must keep latest 5h and weekly windows');

  const win5h = codex.windows.find(w => w.kind === '5h');
  assert.equal(win5h.usedPercent, 55, 'must keep the newest 5h rollout observation');
  assert.equal(win5h.remainingPercent, 45);
  assert.equal(win5h.resetCountdown, '2h 30m');
  assert.equal(win5h.resetAbsolute, '17:30');
  assert.equal(win5h.source, 'codex-rollout');
  assert.equal(win5h.observedAt, '2026-11-26T14:09:00.000Z');

  const winWeekly = codex.windows.find(w => w.kind === 'weekly');
  assert.equal(winWeekly.usedPercent, 40);
  assert.equal(winWeekly.remainingPercent, 60);
  assert.equal(winWeekly.resetAbsolute, '12-03 15:00');
  assert.equal(winWeekly.resetCountdown, '7d');
});

test('buildAccountsView always outputs all four CLIs with explicit unknown reasons and no fabricated numbers', () => {
  const view = buildAccountsView({
    accounts: [],
    outcomes: {
      claude: { status: 'not-signed-in' },
      agy: { status: 'unsupported', reason: 'unsupported-version-shape', version: '9.9.9' },
      opencode: { status: 'unsupported', reason: 'usage-unavailable' },
    },
  }, { now, timeZone: 'UTC' });

  assert.deepEqual(view.accounts.map(a => a.cli), REQUIRED_CLIS);
  const byCli = Object.fromEntries(view.accounts.map(a => [a.cli, a]));
  assert.match(byCli.codex.displayName, /未知.*无快照/);
  assert.match(byCli.claude.displayName, /未知.*未登录/);
  assert.match(byCli.agy.displayName, /未知.*该版本暂不支持解析/);
  assert.match(byCli.opencode.displayName, /未知.*用量不可用/);
  for (const cli of REQUIRED_CLIS) {
    assert.deepEqual(byCli[cli].windows, []);
    assert.ok(byCli[cli].unknownReason, `${cli} must carry explicit unknownReason`);
  }
});

test('buildAccountsView prioritizes configured alias over masked email (C26 ②)', () => {
  const view = buildAccountsView({
    accounts: [
      {
        cli: 'codex',
        accountMasked: 'sun@example.com',
        plan: 'Pro',
        active: true,
        windows: [],
      },
      {
        cli: 'claude',
        alias: '主力号',
        accountMasked: 'team@example.org',
        plan: 'Max 5x',
        windows: [],
      },
    ],
  }, {
    now,
    timeZone: 'UTC',
    aliases: { 'codex:s***@example.com': '工作主号' },
  });

  const codex = view.accounts.find(a => a.cli === 'codex');
  const claude = view.accounts.find(a => a.cli === 'claude');
  assert.equal(codex.alias, '工作主号');
  assert.equal(codex.displayName, '工作主号');
  assert.equal(codex.accountMasked, 's***@example.com');
  assert.equal(claude.alias, '主力号');
  assert.equal(claude.displayName, '主力号');
  assert.equal(claude.accountMasked, 't***@example.org');
});

test('ACCT-4F: buildAccountsView preserves live quota-wait over older snapshots and applies CLI alias when snapshots are absent', () => {
  const view = buildAccountsView({
    accounts: [
      {
        cli: 'codex',
        accountMasked: 'c***@example.com',
        status: 'quota-wait',
        windows: [{
          id: 'codex/primary', label: '5h', kind: '5h', usedPercent: null,
          resetsAt: '2026-11-26T17:05:00.000Z', source: 'runtime-error',
          observedAt: '2026-11-26T14:55:00.000Z', status: 'quota-wait',
        }],
      },
      {
        cli: 'codex',
        accountMasked: null,
        windows: [{
          id: 'codex/primary', label: '5h', kind: '5h', usedPercent: 18,
          windowMinutes: 300, resetsAt: '2026-11-26T17:30:00.000Z',
          source: 'codex-rollout', observedAt: '2026-11-26T14:50:00.000Z',
        }],
      },
    ],
  }, {
    now,
    timeZone: 'UTC',
    aliases: { claude: '私人Max' },
  });

  const codex = view.accounts.find(a => a.cli === 'codex');
  assert.equal(codex.status, 'quota-wait');
  assert.equal(codex.windows[0].status, 'quota-wait');
  assert.equal(codex.windows[0].usedPercent, null);

  const claude = view.accounts.find(a => a.cli === 'claude');
  assert.equal(claude.alias, '私人Max');
  assert.equal(claude.displayName, '私人Max');
  assert.equal(claude.unknownReason, '无快照');
});
