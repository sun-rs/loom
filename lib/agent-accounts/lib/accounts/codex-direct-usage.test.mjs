import test from 'node:test';
import assert from 'node:assert/strict';

const NOW_ISO = '2026-11-27T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const NOW_SEC = Math.floor(NOW_MS / 1000);

test('magpie subscription_usage_test.go:TestCodexQuotaUsesProviderWindowDuration maps duration names and windows', async () => {
  const { quotaDurationName, parseCodexWindow } = await import('./codex-direct-usage.mjs');

  for (const [seconds, want] of [
    [5 * 60 * 60, '5 hours'],
    [7 * 24 * 60 * 60, '7 days'],
    [0, 'Allowance'],
    [900, 'Allowance'],
  ]) {
    assert.equal(quotaDurationName(seconds), want, `quotaDurationName(${seconds})`);
  }

  const win = parseCodexWindow(
    { used_percent: 16, limit_window_seconds: 7 * 24 * 60 * 60 },
    'primary',
    { observedAt: NOW_ISO, nowMs: NOW_MS },
  );
  assert.equal(win.name, '7 days');
  assert.equal(win.usedPercent, 16);
  assert.equal(win.remainingPercent, 84);
  assert.equal(win.kind, 'weekly');
});

test('magpie subscription_usage_test.go:TestCompactQuotaNumber formats compact numbers', async () => {
  const { compactNumber } = await import('./codex-direct-usage.mjs');

  for (const [input, want] of [
    [7, '7'],
    [7.5, '7.5'],
    [7.25, '7.25'],
    [62500.0, '62500'],
  ]) {
    assert.equal(compactNumber(input), want, `compactNumber(${input})`);
  }
});

test('magpie subscription_usage.go:elapsed clears expired windows without mutating input', async () => {
  const { codexElapsed, elapsedWindows } = await import('./codex-direct-usage.mjs');
  assert.equal(codexElapsed, elapsedWindows);

  const pastIso = new Date(NOW_MS - 60_000).toISOString();
  const exactIso = new Date(NOW_MS).toISOString();
  const futureIso = new Date(NOW_MS + 60_000).toISOString();
  const input = [
    { id: 'codex/primary', usedPercent: 100, remainingPercent: 0, resetsAt: pastIso },
    { id: 'codex/exact', usedPercent: 80, remainingPercent: 20, resetsAt: exactIso },
    { id: 'codex/secondary', usedPercent: 45, remainingPercent: 55, resetsAt: futureIso },
    { id: 'codex/none', usedPercent: 30, remainingPercent: 70, resetsAt: null },
  ];

  const out = codexElapsed(input, NOW_MS);
  assert.equal(out[0].usedPercent, 0);
  assert.equal(out[0].remainingPercent, 100);
  assert.equal(out[0].resetsAt, null);
  assert.equal(out[1].usedPercent, 0);
  assert.equal(out[1].remainingPercent, 100);
  assert.equal(out[1].resetsAt, null);
  assert.equal(out[2].usedPercent, 45);
  assert.equal(out[2].resetsAt, futureIso);
  assert.equal(out[3].usedPercent, 30);
  // Original input is never mutated
  assert.equal(input[0].usedPercent, 100);
  assert.equal(input[0].resetsAt, pastIso);
});

test('magpie codex_held_test.go:TestCodexUsedUpIsWhatTheAppHolds covers all 26 held/overage/reserve cases', async () => {
  const { isCodexHeld, codexAtLimit } = await import('./codex-direct-usage.mjs');

  const proCreditsBase = () => ({
    plan_type: 'pro',
    rate_limit: {
      allowed: false,
      limit_reached: true,
      primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_after_seconds: 384767, reset_at: 1791640059 },
      secondary_window: null,
    },
    credits: { has_credits: true, unlimited: false, overage_limit_reached: false, balance: '28263.2358130000' },
    spend_control: { reached: false, individual_limit: null },
    rate_limit_reached_type: { type: 'rate_limit_reached', details: 'default' },
  });

  const teamSpendCapBase = () => ({
    plan_type: 'team',
    rate_limit: {
      allowed: false,
      limit_reached: true,
      primary_window: { used_percent: 100, limit_window_seconds: 18000, reset_after_seconds: 9452, reset_at: 1791264745 },
      secondary_window: { used_percent: 63, limit_window_seconds: 604800, reset_after_seconds: 360157, reset_at: 1791615450 },
    },
    credits: { has_credits: true, unlimited: false, overage_limit_reached: false, balance: null },
    spend_control: { reached: true },
    rate_limit_reached_type: { type: 'workspace_owner_usage_limit_reached', details: null },
  });

  const withEdit = (obj, fn) => { fn(obj); return obj; };
  const within = (plan, fn = () => {}) => withEdit(teamSpendCapBase(), m => {
    m.plan_type = plan;
    m.credits.has_credits = false;
    m.spend_control = { reached: false, individual_limit: null };
    m.rate_limit_reached_type = { type: 'rate_limit_reached', details: null };
    fn(m);
  });

  const cases = [
    ['Pro at 100% on its week, with credits', proCreditsBase(), false],
    ['Team at its spend cap, with credits', teamSpendCapBase(), false],
    ['Pro at 100%, credits spent', withEdit(proCreditsBase(), m => { m.credits.has_credits = false; m.credits.balance = '0'; }), true],
    ['Pro at 100%, credits unlimited', withEdit(proCreditsBase(), m => { m.credits.has_credits = false; m.credits.unlimited = true; }), false],
    ['Pro at 100%, no credits said', withEdit(proCreditsBase(), m => { delete m.credits; }), true],
    ['Pro with credits, past its overage', withEdit(proCreditsBase(), m => { m.credits.overage_limit_reached = true; }), false],
    ['Pro with credits, at a spend cap', withEdit(proCreditsBase(), m => { m.spend_control.reached = true; }), false],
    ['limit reached but allowed, no credits', withEdit(proCreditsBase(), m => {
      delete m.credits; m.rate_limit.limit_reached = true; m.rate_limit.allowed = true; m.rate_limit.primary_window.used_percent = 40;
    }), false],
    ['limit reached, allowed not said, no credits', withEdit(proCreditsBase(), m => {
      delete m.credits; m.rate_limit.limit_reached = true; delete m.rate_limit.allowed;
    }), false],
    ['window at 100%, allowed not said, no credits', withEdit(proCreditsBase(), m => {
      delete m.credits; m.rate_limit.limit_reached = false; delete m.rate_limit.allowed;
    }), false],
    ['every window at 100% but allowed, no credits', withEdit(proCreditsBase(), m => {
      delete m.credits; m.rate_limit.limit_reached = false; m.rate_limit.allowed = true; m.rate_limit.primary_window.used_percent = 100;
    }), false],
    ['Plus, 5h window at 100%, week open, not allowed, no credits', withEdit(teamSpendCapBase(), m => {
      m.plan_type = 'plus'; delete m.credits; delete m.spend_control;
      m.rate_limit_reached_type = { type: 'rate_limit_reached', details: 'default' };
    }), true],
    ['5h window at 100%, week open, allowed, no credits', withEdit(proCreditsBase(), m => {
      delete m.credits; m.rate_limit.limit_reached = false; m.rate_limit.allowed = true;
      m.rate_limit.primary_window.used_percent = 100;
      m.rate_limit.secondary_window = { used_percent: 30, limit_window_seconds: 18000 };
    }), false],
    ['window at 99%, allowed, no credits', withEdit(proCreditsBase(), m => {
      delete m.credits; m.rate_limit.limit_reached = false; m.rate_limit.allowed = true; m.rate_limit.primary_window.used_percent = 99;
    }), false],
    ['not allowed, limit not reached, no credits', withEdit(proCreditsBase(), m => {
      delete m.credits; m.rate_limit.limit_reached = false; m.rate_limit.allowed = false;
    }), true],
    ['Business without credits, within its overage', within('business'), false],
    ['K12 without credits, within its overage', within('k12'), false],
    ['Law without credits, within its overage', within('law'), false],
    ['Sci without credits, within its overage', within('sci'), false],
    ['FinServ without credits, within its overage', within('finserv'), false],
    ['Enterprise trial without credits, within its overage', within('enterprise_cbp_trial'), false],
    ['Enterprise view-only without credits, within its overage', within('enterprise_cbp_view_only'), false],
    ['Pro without credits, its overage open', within('pro'), true],
    ['Team without credits, within its overage', within('team'), true],
    ['Business at its spend cap', within('business', m => { m.spend_control.reached = true; }), true],
    ['Business at its owner limit', within('business', m => { m.rate_limit_reached_type.type = 'workspace_owner_usage_limit_reached'; }), true],
    ['Business past its overage', within('business', m => { m.credits.overage_limit_reached = true; }), true],
    ['Business, overage not said', within('business', m => { delete m.credits.overage_limit_reached; }), true],
    ['Team without credits, at its owner limit', withEdit(teamSpendCapBase(), m => { m.credits.has_credits = false; }), true],
  ];

  for (const [name, body, want] of cases) {
    assert.equal(isCodexHeld(body), want, name);
  }
  assert.equal(codexAtLimit({ rate_limit: { allowed: false } }), true);
  assert.equal(codexAtLimit({ rate_limit: { allowed: true } }), false);
  assert.equal(codexAtLimit({ rate_limit: {} }), false);
});

test('magpie codex_limits.go:CodexGoesOnCredits evaluates credits balance rules', async () => {
  const { codexGoesOnCredits } = await import('./codex-direct-usage.mjs');

  assert.equal(codexGoesOnCredits(false, true, '0'), true);
  assert.equal(codexGoesOnCredits(false, false, '100'), false);
  assert.equal(codexGoesOnCredits(true, false, '12.5'), true);
  assert.equal(codexGoesOnCredits(true, false, '0'), false);
  assert.equal(codexGoesOnCredits(true, false, '-5'), false);
  assert.equal(codexGoesOnCredits(true, false, ''), true);
  assert.equal(codexGoesOnCredits(true, false, 'not-a-number'), true);
  assert.equal(codexGoesOnCredits({ credits: { has_credits: true, unlimited: false, balance: '0' } }), false);
  assert.equal(codexGoesOnCredits({ credits: { has_credits: true, unlimited: false, balance: '42.5' } }), true);
});

