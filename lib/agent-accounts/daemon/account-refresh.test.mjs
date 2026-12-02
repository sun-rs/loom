import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { collect, formatView, readSnapshot, refresh } from '../index.mjs';

const fixtures = JSON.parse(readFileSync(new URL('./account-refresh/fixtures/b-class-responses.json', import.meta.url)));
const now = () => Date.parse(fixtures.recordedAt);
const cliReply = (value, code = 0) => ({
  code, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '',
});

function storage(t, directory = 'refresh') {
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-accounts-' + directory + '-'));
  t.after(() => rmSync(storageDir, { recursive: true, force: true }));
  return { storageDir, now };
}

function codexPayload(version = fixtures.versions.codex0172, {
  account = fixtures.codex0172.accountRead, limits = fixtures.codex0172.rateLimitsRead,
} = {}) {
  return {
    initialize: { id: 0, result: { userAgent: 'codex-stub/' + version } },
    account: { id: 1, result: account },
    limits: { id: 2, result: limits },
  };
}

function runnerFor(request, overrides = {}) {
  const { provider, operation, args } = request;
  if (operation === 'app-server') return overrides.codex ?? codexPayload();
  if (args[0] === '--version') return cliReply(overrides.version ?? fixtures.versions[provider]);
  if (args[0] === 'auth') return cliReply(overrides.auth ?? fixtures.claude.authStatus, overrides.authCode);
  return overrides[provider] ?? cliReply(fixtures[provider].usageJson ?? fixtures.opencode.goAndBudgets);
}

test('refreshAccounts gives a provider at least 45 seconds by default', async t => {
  const before = performance.now();
  let calls = 0;
  const result = await refresh({
    ...storage(t), providers: ['agy'], runner: request => {
      if (request.args[0] === '-p') calls++;
      assert.ok(request.deadline >= before + 45_000);
      return runnerFor(request);
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.outcomes.agy.status, 'ok');
});

test('agy refresh extracts nested account identity and subscription fields', async () => {
  const email = ['agy.user', 'example.com'].join('@');
  const usage = structuredClone(fixtures.agy.usageJson);
  usage.command.data.user = { email, tier: 'google_ai_ultra' };
  const result = await collect({ kind: 'probe', provider: 'agy', payload: { version: 'agy 1.5.17', usage } }, { now });
  assert.equal(result.observations[0].masked_account, 'a***@example.com');
  assert.equal(result.observations[0].plan, 'google_ai_ultra');
  assert.ok(!JSON.stringify(result).includes(email));
});

test('agy refresh extracts top-level identity/plan and ignores unknown plan values', async () => {
  const email = ['top.user', 'example.com'].join('@');
  const usage = { ...structuredClone(fixtures.agy.usageJson), email, account_id: 'agy-acct-42', plan_tier: 'Google AI Ultra' };
  usage.command.data.plan = 'UNKNOWN';
  const result = await collect({ kind: 'probe', profile: { provider: 'agy', expectedIdentity: 'agy-acct-42' },
    payload: { version: 'agy 1.5.17', usage } }, { now });
  assert.equal(result.observations[0].masked_account, 't***@example.com');
  assert.equal(result.observations[0].plan, 'Google AI Ultra');
  assert.doesNotMatch(JSON.stringify(result), /agy-acct-42|top\.user/);
});

test('codex refresh falls back to scoped rateLimitsByLimitId planType when top-level planType is missing', async () => {
  const account = { ...fixtures.codex.accountRead, account: { ...fixtures.codex.accountRead.account, planType: 'unknown' } };
  const limits = {
    rateLimits: { limitId: 'codex', planType: null, primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1796281323 } },
    rateLimitsByLimitId: { codex_extra: { limitId: 'codex_extra', planType: 'pro',
      secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1796281323 } } },
  };
  const result = await collect({ kind: 'probe', provider: 'codex', payload: codexPayload(undefined, { account, limits }) }, { now });
  assert.ok(result.observations.every(row => row.plan === 'pro'));
});

test('refresh calls each B-class probe once with zero polling, no write RPCs, and masks emails', async t => {
  const calls = [];
  const result = await refresh({
    ...storage(t), runner: request => {
      calls.push(request);
      return runnerFor(request, request.provider === 'codex' ? { codex: codexPayload(undefined, {
        account: fixtures.codex.accountRead, limits: fixtures.codex.dualWindowRateLimitsRead,
      }) } : {});
    },
  });
  assert.deepEqual(Object.values(result.outcomes).map(row => row.status), ['ok', 'ok', 'ok', 'ok']);
  const callsFor = provider => calls.filter(row => row.provider === provider);
  assert.equal(callsFor('codex').length, 1);
  assert.deepEqual(callsFor('codex')[0].requests.map(frame => frame.method),
    ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']);
  assert.deepEqual(callsFor('codex')[0].requests[2].params, { refreshToken: false });
  assert.deepEqual(callsFor('claude').map(row => row.args), [
    ['auth', 'status', '--json'], ['--version'], ['-p', '/usage', '--no-session-persistence', '--output-format', 'json'],
  ]);
  assert.deepEqual(callsFor('agy').map(row => row.args), [['--version'], ['-p', '/usage', '--output-format', 'json']]);
  assert.deepEqual(callsFor('opencode').map(row => row.args), [
    ['--version'], ['--standalone', 'api', 'GET', '/api/experimental/usage/limits'],
  ]);
  assert.ok(result.accounts.every(account => account.accountMasked === null || /^.\*\*\*@/.test(account.accountMasked)));
  assert.doesNotMatch(JSON.stringify(result), /account_ref|account_id|Bearer\s/);
});

test('refreshAccounts accepts the Codex 0.172.0 host response fixture', async t => {
  const options = storage(t);
  const result = await refresh({ ...options, providers: ['codex'], runner: runnerFor });
  assert.equal(result.outcomes.codex.version, fixtures.versions.codex0172);
  assert.equal(result.outcomes.codex.status, 'ok');
  assert.equal(result.snapshots.length, 1);
  const [weekly] = result.snapshots;
  assert.equal(weekly.masked_account, 'c***@example.com');
  assert.match(JSON.parse(readFileSync(join(options.storageDir, 'accounts.json'))).snapshots[0].account_ref, /^[a-f0-9]{64}$/);
  assert.equal(weekly.plan, 'pro');
  assert.equal(weekly.active, true);
  assert.equal(weekly.reset_credits, 3);
  assert.equal(weekly.limit_id, 'codex');
  assert.equal(weekly.bucket, 'primary');
  assert.equal(weekly.used_percent, 67);
  assert.equal(weekly.window_minutes, 10080);
  assert.equal(weekly.resets_at, '2026-11-27T08:43:22.000Z');
});

test('refreshAccounts isolates partial provider failures and rejects non-zero model turns', async t => {
  const result = await refresh({
    ...storage(t), providers: ['codex', 'claude', 'agy'], runner: request => {
      if (request.provider === 'codex') throw new Error('SYNTHETIC_STDERR_MARKER');
      return runnerFor(request, { claude: cliReply({ ...fixtures.claude.usageJson, num_turns: 1 }) });
    },
  });
  assert.equal(result.outcomes.agy.status, 'ok');
  assert.ok(result.snapshots.some(o => o.cli === 'agy'));
  assert.notEqual(result.outcomes.codex.status, 'ok');
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_STDERR_MARKER/);
  assert.equal(result.outcomes.claude.reason, 'billed-usage-detected');
});

test('refresh probes independent profile references and cools down each account separately', async t => {
  const options = storage(t);
  const refs = [];
  const runner = request => {
    if (request.args[0] === '-p') refs.push(request.accountRef);
    return runnerFor(request);
  };
  const providers = ['one', 'two'].map(accountRef => ({ provider: 'agy', accountRef }));
  const first = await refresh({ ...options, runner, providers: [providers[0]] });
  const second = await refresh({ ...options, runner, providers });
  assert.equal(first.outcomes.agy.status, 'ok');
  assert.equal(second.outcomes.agy.status, 'cooldown');
  assert.equal(second.outcomes['agy:2'].status, 'ok');
  assert.deepEqual(refs, ['one', 'two']);
  assert.equal(second.accounts.length, 2);
});

test('refreshAccounts tags structurally valid newer versions and omits incompatible payloads', async () => {
  const version = '999.0.0';
  const compatible = fixtures.agy.usageJson_1_5_18;
  for (const usage of [compatible, { ...compatible, command: { name: 'usage', data: { groups: {} } } }]) {
    const { observations, outcome } = await collect({ kind: 'probe', provider: 'agy', payload: { version, usage } }, { now });
    assert.equal(outcome.version, version);
    if (usage === compatible) {
      assert.equal(outcome.status, 'ok');
      assert.equal(outcome.versionStatus, 'unverified');
      assert.ok(observations.length && observations.every(row => row.version_status === 'unverified' && row.cli_version === version));
    } else {
      assert.equal(outcome.status, 'unsupported');
      assert.equal(outcome.reason, 'unsupported-version-shape');
      assert.deepEqual(observations, []);
    }
  }
});

test('refreshAccounts accepts agy 1.5.18 recorded fixture alongside 1.5.17', async () => {
  const { observations, outcome } = await collect({
    kind: 'probe', provider: 'agy', payload: { version: fixtures.versions.agy1518, usage: fixtures.agy.usageJson_1_5_18 },
  }, { now });
  assert.equal(outcome.status, 'ok');
  assert.equal(observations.length, 4);
  const geminiWeekly = observations.find(o => o.limit_id === 'gemini-weekly');
  const gemini5h = observations.find(o => o.limit_id === 'gemini-5h');
  const thirdPartyWeekly = observations.find(o => o.limit_id === '3p-weekly');
  assert.equal(geminiWeekly.used_percent, 19.22);
  assert.equal(geminiWeekly.window_minutes, 10080);
  assert.equal(geminiWeekly.resets_at, '2026-12-03T07:02:03.000Z');
  assert.equal(gemini5h.used_percent, 49.64);
  assert.equal(gemini5h.window_minutes, 300);
  assert.equal(gemini5h.resets_at, '2026-11-26T17:02:03.000Z');
  assert.equal(thirdPartyWeekly.used_percent, 0);
  assert.equal(thirdPartyWeekly.resets_at, null);
});

test('refreshAccounts verifies the recorded agy 1.5.20 /usage response', async () => {
  const usage = JSON.parse(readFileSync(new URL('./account-refresh/fixtures/agy-usage-1.5.20.json', import.meta.url)));
  const { outcome, observations, diagnostics } = await collect({
    kind: 'probe', provider: 'agy', payload: { version: '1.5.20', usage },
  }, { now });
  assert.equal(outcome.status, 'ok');
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(observations.map(row => [row.limit_id, row.used_percent, row.resets_at]), [
    ['gemini-weekly', 1.97, '2026-12-08T06:07:24.000Z'],
    ['gemini-5h', 7.48, '2026-12-01T11:07:24.000Z'],
    ['3p-weekly', 0, null], ['3p-5h', 0, null],
  ]);
});

test('refreshAccounts with a shared lock refreshes both projects and preserves their own cooldown', async t => {
  const first = storage(t, 'first-project');
  const second = storage(t, 'second-project');
  let at = now();
  const options = { mode: 'auto', autoRefresh: true, now: () => at,
    providers: [{ provider: 'agy', accountRef: 'shared-agy' }], lockDir: join(first.storageDir, '.locks'),
    runner: request => runnerFor(request) };
  const initial = await refresh({ ...first, ...options });
  at += 30_000;
  const other = await refresh({ ...second, ...options });
  assert.equal(initial.outcomes.agy.status, 'ok');
  assert.equal(other.outcomes.agy.status, 'ok');
  assert.equal(other.snapshots[0]?.observed_at, new Date(at).toISOString());
  assert.equal((await refresh({ ...first, ...options })).outcomes.agy.status, 'fresh');
  assert.equal((await refresh({ ...second, ...options })).outcomes.agy.status, 'fresh');
});

test('refreshAccounts reports a signed-out Claude without attempting usage', async t => {
  const calls = [];
  const result = await refresh({
    ...storage(t), providers: ['claude'], runner: request => {
      calls.push(request.args);
      return runnerFor(request, { auth: fixtures.claude.authLoggedOut, authCode: 1 });
    },
  });
  assert.equal(result.outcomes.claude.status, 'not-signed-in');
  assert.deepEqual(result.snapshots, []);
  assert.deepEqual(calls, [['auth', 'status', '--json']]);
});

test('refreshAccounts reports remaining_percent and Codex dual 5h/weekly windows', async () => {
  const payload = codexPayload(undefined, { account: {
    ...fixtures.codex.accountRead,
    account: { ...fixtures.codex.accountRead.account, email: ['alice.tester', 'example.com'].join('@') },
  }, limits: fixtures.codex.dualWindowRateLimitsRead });
  const { observations, outcome } = await collect({ kind: 'probe', provider: 'codex', payload }, { now });
  assert.equal(outcome.status, 'ok');
  assert.equal(observations.length, 2);
  const fiveHour = observations.find(row => row.window_minutes === 300);
  const weekly = observations.find(row => row.window_minutes === 10080);
  assert.equal(fiveHour.masked_account, 'a***@example.com');
  assert.equal(fiveHour.used_percent, 22);
  assert.equal(fiveHour.remaining_percent, 78);
  assert.equal(weekly.used_percent, 61.5);
  assert.equal(weekly.remaining_percent, 38.5);
});

test('refreshAccounts reports not-signed-in for Codex, agy, and OpenCode', async t => {
  const codex = codexPayload(undefined, { account: fixtures.codex.unauthenticatedAccountRead });
  codex.limits = { id: 2, error: fixtures.codex.unauthenticatedRateLimitsError };
  const result = await refresh({
    ...storage(t), providers: ['codex', 'agy', 'opencode'], runner: request => runnerFor(request, { codex,
      agy: cliReply(fixtures.agy.unauthenticated, 1), opencode: cliReply(fixtures.opencode.unauthenticated, 1) }),
  });
  for (const cli of ['codex', 'agy', 'opencode']) assert.equal(result.outcomes[cli].status, 'not-signed-in');
  assert.deepEqual(result.snapshots, []);
});

test('refreshAccounts returns structured Chinese reason for OpenCode unsupported and parses Go/budgets', async () => {
  const read = usage => collect({ kind: 'probe', provider: 'opencode', payload: { version: fixtures.versions.opencode, usage } }, { now });
  const unsupported = await read(fixtures.opencode.noGoData);
  assert.equal(unsupported.outcome.status, 'unsupported');
  assert.equal(unsupported.outcome.reason, 'usage-unavailable');
  assert.match(formatView({ outcomes: { opencode: unsupported.outcome } }, { format: 'text', now }), /opencode.*用量不可用/);
  const ok = await read(fixtures.opencode.goAndBudgets);
  assert.equal(ok.outcome.status, 'ok');
  assert.equal(ok.observations.length, 4);
  const rolling = ok.observations.find(row => row.bucket === 'rolling');
  const budget = ok.observations.find(row => row.limit_id === 'opencode-budget-team-cap');
  assert.equal(rolling.used_percent, 35);
  assert.equal(rolling.remaining_percent, 65);
  assert.equal(budget.used_percent, 25);
  assert.equal(budget.remaining_percent, 75);
});

test('refreshAccounts enforces zero-token model guard on Claude and agy and parses optional agy account metadata', async () => {
  for (const provider of ['claude', 'agy']) {
    const fixture = fixtures[provider];
    const usage = { ...fixture.usageJson, usage: { ...fixture.usageJson.usage, input_tokens: 5 } };
    const result = await collect({ kind: 'probe', provider, payload: { usage, auth: fixture.authStatus } }, { now });
    assert.equal(result.outcome.status, 'unsupported');
    assert.equal(result.outcome.reason, 'billed-usage-detected');
    assert.deepEqual(result.observations, []);
  }
  const result = await collect({ kind: 'probe', provider: 'agy', payload: {
    version: fixtures.versions.agy1518, usage: fixtures.agy.usageWithAccount,
  } }, { now });
  assert.equal(result.outcome.status, 'ok');
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].masked_account, 'd***@example.com');
  assert.equal(result.observations[0].plan, 'google_ai_ultra');
  assert.equal(result.observations[0].used_percent, 25);
  assert.equal(result.observations[0].remaining_percent, 75);
});

test('refreshAccounts handles version mismatch (unverified vs incompatible shape) for Codex, Claude, and OpenCode', async () => {
  const version = '9.9.9';
  for (const [provider, compatible, invalid] of [
    ['codex', codexPayload(version), codexPayload(version, { limits: { rateLimits: {} } })],
    ['claude', { version, auth: fixtures.claude.authStatus, usage: fixtures.claude.usageJson },
      { version, auth: fixtures.claude.authStatus, usage: { ...fixtures.claude.usageJson, result: 'Usage temporarily unavailable' } }],
    ['opencode', { version, usage: fixtures.opencode.goAndBudgets }, { version, usage: { data: { workspace: {}, budgets: 'invalid' } } }],
  ]) {
    const valid = await collect({ kind: 'probe', provider, payload: compatible }, { now });
    assert.equal(valid.outcome.status, 'ok');
    assert.equal(valid.outcome.versionStatus, 'unverified');
    assert.ok(valid.observations.some(row => row.version_status === 'unverified'));
    const bad = await collect({ kind: 'probe', provider, payload: invalid }, { now });
    assert.equal(bad.outcome.status, 'unsupported');
    assert.equal(bad.outcome.reason, 'unsupported-version-shape');
    assert.deepEqual(bad.observations, []);
  }
});

test('refresh serializes concurrent refreshes and skips duplicates via in-lock double-check', async t => {
  let calls = 0;
  const options = {
    ...storage(t), providers: ['codex'], force: true, runner: async request => {
      calls++;
      await delay(70);
      return runnerFor(request);
    },
  };
  const results = await Promise.all([refresh(options), refresh(options)]);
  assert.equal(calls, 1);
  assert.deepEqual(results.map(row => row.outcomes.codex.status).sort(), ['cooldown', 'ok']);
  assert.equal(readSnapshot(options).snapshots.length, 1);
});

test('C44 billing evidence is a distinct durable halt reason for Claude and agy', async t => {
  const notices = [];
  const providers = ['claude', 'agy'];
  const options = { ...storage(t), providers, onHalted: notice => notices.push(notice) };
  const result = await refresh({ ...options, runner: request => runnerFor(request, {
    claude: cliReply({ ...fixtures.claude.usageJson, total_cost_usd: 0.01 }),
    agy: cliReply({ ...fixtures.agy.usageJson, num_turns: 1 }),
  }) });
  assert.ok(Object.values(result.outcomes).every(row => row.reason === 'billed-usage-detected'));
  const next = await refresh({ ...options, force: true, runner: () => assert.fail('halted runner executed') });
  assert.ok(Object.values(next.outcomes).every(row => row.status === 'halted'));
  assert.deepEqual(notices.map(row => row.cli).sort(), providers.toSorted());
});

for (const [cli, sample, stream = 'stdout', code = 0] of [
  ['agy', { total_cost_usd: 0.01 }], ['agy', { cost_usd: 0.01 }],
  ['agy', { duration_api_ms: 5 }], ['agy', { api_duration_ms: 5 }],
  ['agy', { usage: { cache_read_tokens: 9 } }], ['agy', { usage: { cache_write_tokens: 9 } }],
  ['agy', { num_turns: 1 }, 'stdout', 2], ['agy', { num_turns: 1 }, 'stderr', 2],
  ['claude', { num_turns: 1 }, 'stdout', 2], ['claude', { num_turns: 1 }, 'stderr', 2],
]) {
  test(`C44 ${cli} halts for ${JSON.stringify(sample)} on ${stream} with exit ${code}`, async () => {
    const fixture = fixtures[cli];
    const usage = { ...fixture.usageJson, ...sample, usage: { ...fixture.usageJson.usage, ...sample.usage } };
    const usageReply = { code, stdout: '', stderr: '', [stream]: JSON.stringify(usage) + '\n' };
    const { outcome, observations } = await collect({ kind: 'probe', provider: cli, payload: {
      auth: fixture.authStatus, version: fixtures.versions[cli], usageReply,
    } }, { now });
    assert.equal(outcome.reason, 'billed-usage-detected');
    assert.equal(outcome.status, 'unsupported');
    assert.deepEqual(observations, []);
  });
}

test('registered Claude probes serialize by slot and retain stale good usage after identity changes', async t => {
  const base = storage(t);
  const providers = ['a', 'b'].map(accountRef => ({
    provider: 'claude', accountRef, registered: true, expectedEmail: accountRef + '@example.test',
  }));
  const calls = [];
  let changed = false;
  const runner = request => {
    const { accountRef, args } = request;
    calls.push([accountRef, args[0]]);
    const email = changed && accountRef === 'a' && args[0] === 'auth' &&
      calls.filter(([ref, command]) => ref === 'a' && command === 'auth').length === 2
      ? undefined : accountRef + '@example.test';
    return runnerFor(request, { auth: { ...fixtures.claude.authStatus, email } });
  };
  const fresh = await refresh({ ...base, providers, force: true, runner });
  assert.equal(fresh.outcomes['claude:a'].status, 'ok');
  assert.equal(fresh.outcomes['claude:b'].status, 'ok');
  assert.deepEqual(calls.map(([ref]) => ref), ['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b']);
  changed = true;
  calls.length = 0;
  const failed = await refresh({ ...base, now: () => now() + 1000, providers, force: true, runner });
  assert.equal(failed.outcomes['claude:a'].reason, 'account-mismatch');
  assert.equal(failed.outcomes['claude:b'].status, 'ok');
  const view = formatView(readSnapshot(base), base);
  assert.equal(view.accounts.find(row => row.accountRef === 'a').windows[0].stale, true);
  assert.equal(view.accounts.find(row => row.accountRef === 'b').windows[0].stale, false);
});
