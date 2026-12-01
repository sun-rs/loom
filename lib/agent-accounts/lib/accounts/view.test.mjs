import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountsView, maskEmail, REQUIRED_CLIS } from './view.mjs';

const now = () => Date.parse('2026-11-26T15:00:00Z');

test('maskEmail preserves first character and domain without leaking raw local part', () => {
  assert.equal(maskEmail(['sun.worker', 'example.com'].join('@')), 's***@example.com');
  assert.equal(maskEmail('a***@example.com'), 'a***@example.com');
  assert.equal(maskEmail(['  Alice', 'Sub.Domain.Org  '].join('@')), 'A***@Sub.Domain.Org');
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
    accountMasked: ['sun', 'example.com'].join('@'),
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
        accountMasked: ['sun', 'example.com'].join('@'),
        plan: 'Pro',
        active: true,
        windows: [],
      },
      {
        cli: 'claude',
        alias: '主力号',
        accountMasked: ['team', 'example.org'].join('@'),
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

test('ACCT-4L: active quota account without CLI-exposed identity or plan uses clear non-signed-out labels and supports alias override', () => {
  const input = {
    accounts: [
      {
        cli: 'agy',
        accountMasked: null,
        plan: null,
        windows: [{
          id: 'gemini-5h/5h', label: 'Gemini Models 5h', kind: 'model', model: 'Gemini Models',
          usedPercent: 53.94, windowMinutes: 300, resetsAt: '2026-11-26T16:00:00.000Z',
          source: 'agy-cli', observedAt: '2026-11-26T14:55:00.000Z',
        }],
      },
    ],
  };
  const view = buildAccountsView(input, { now, timeZone: 'UTC' });
  const agy = view.accounts.find(a => a.cli === 'agy');
  assert.equal(agy.unknownReason, null);
  assert.equal(agy.displayName, 'CLI 未提供账号（可设别名）');
  assert.equal(agy.planDisplay, 'CLI 未提供套餐');

  const aliased = buildAccountsView(input, { now, timeZone: 'UTC', aliases: { agy: 'Google 主号' } });
  const agyAliased = aliased.accounts.find(a => a.cli === 'agy');
  assert.equal(agyAliased.displayName, 'Google 主号');
  assert.equal(agyAliased.planDisplay, 'CLI 未提供套餐');
});

test('CODEX-SWITCH-4: buildAccountsView projects resetCards, creditsBalance, tokenStatus, and agy plan_tier', () => {
  const view = buildAccountsView({
    accounts: [
      {
        cli: 'codex',
        accountMasked: 's***@example.com',
        plan: 'pro',
        planLabel: 'Pro',
        active: true,
        resetCards: {
          availableCount: 2,
          canUse: true,
          reason: 'available',
          nextExpiresAt: '2026-12-01T00:00:00.000Z',
          detailsAvailable: true,
          cards: [
            { id: 'rc_1', resetType: 'all', status: 'available', grantedAt: '2026-11-01T00:00:00.000Z', expiresAt: '2026-12-01T00:00:00.000Z' },
            { id: 'rc_2', resetType: 'all', status: 'available', grantedAt: '2026-11-02T00:00:00.000Z', expiresAt: null },
          ],
        },
        creditsBalance: {
          hasCredits: true,
          unlimited: false,
          balance: 250.5,
          overageLimitReached: false,
        },
        tokenStatus: 'access-token-expired',
        windows: [{
          id: 'codex/primary', label: '5h', kind: '5h', usedPercent: 45,
          windowMinutes: 300, resetsAt: '2026-11-26T17:30:00.000Z',
          source: 'codex-wham-direct', observedAt: '2026-11-26T14:55:00.000Z',
        }],
      },
      {
        cli: 'agy',
        plan_tier: 'google_ai_ultra',
        windows: [{
          id: 'gemini-5h/5h', label: 'Gemini Models 5h', kind: 'model', model: 'Gemini Models',
          usedPercent: 25, windowMinutes: 300, resetsAt: '2026-11-26T17:00:00.000Z',
          source: 'agy-statusline', observedAt: '2026-11-26T14:55:00.000Z',
        }],
      },
    ],
  }, { now, timeZone: 'UTC' });

  const codex = view.accounts.find(a => a.cli === 'codex');
  assert.equal(codex.resetCredits, 2);
  assert.equal(codex.resetCards.availableCount, 2);
  assert.equal(codex.resetCards.canUse, true);
  assert.equal(codex.resetCards.reason, 'available');
  assert.deepEqual(codex.creditsBalance, {
    hasCredits: true,
    unlimited: false,
    balance: 250.5,
    overageLimitReached: false,
  });
  assert.equal(codex.tokenStatus, 'access-token-expired');
  assert.equal(codex.windows[0].usedPercent, 45, 'last good snapshot preserved when token expired');

  const agy = view.accounts.find(a => a.cli === 'agy');
  assert.equal(agy.plan, 'google_ai_ultra');
  assert.equal(agy.planDisplay, 'Google AI Ultra');
  assert.notEqual(agy.planDisplay, 'CLI 未提供套餐');

  const agyPro = buildAccountsView({
    accounts: [{
      cli: 'agy',
      plan: 'google_ai_pro',
      windows: [{
        id: 'gemini-5h/5h', label: 'Gemini Models 5h', kind: 'model', model: 'Gemini Models',
        usedPercent: 10, windowMinutes: 300, resetsAt: '2026-11-26T17:00:00.000Z',
        source: 'agy-statusline', observedAt: '2026-11-26T14:55:00.000Z',
      }],
    }],
  }, { now, timeZone: 'UTC' }).accounts.find(a => a.cli === 'agy');
  assert.equal(agyPro.planDisplay, 'Google AI Pro');
});
