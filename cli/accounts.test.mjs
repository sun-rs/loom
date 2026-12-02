import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, mkdtempSync, spawnSync } from '../fixtures/test-process.mjs';
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-cli-'));
  mkdirSync(join(dir, '.project', 'loomd'), { recursive: true });
  return dir;
}

const now = () => Date.parse('2026-11-26T15:00:00Z');

test('Codex account info explains missing evidence', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const { buildAccountsView } = await import('../lib/agent-accounts/lib/accounts/view.mjs');
  const missing = { accounts: [{ cli: 'codex', accountMasked: 'a***@example.com', active: false, windows: [] }] };
  const info = buildAccountsView(missing, { now }).accounts[0];
  assert.ok(info.unknownFields['5h'] && info.unknownFields.weekly && info.unknownFields.resetCards);
  assert.match(formatAccountsText(missing, { now }), /5h 未知.*周 未知.*重置卡 未知/s);
});

test('invariant [persistence] Codex card IDs and expiry survive a fresh read of the quota cache', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { parseCodexDirectUsage } = await import('../lib/agent-accounts/lib/accounts/codex-direct-usage.mjs');
  const { createAccountStore: storeAt } = await import('../lib/agent-accounts/daemon/accounts.mjs');
  const createAccountStore = (project, options) => storeAt(join(project, '.project/loomd'), options);
  const { formatAccountsText, runAccounts } = await import('./accounts.mjs');
  const expiresAt = '2026-12-05T00:00:00.000Z';
  const weeklyReset = '2026-12-03T15:00:00.000Z';
  const observations = parseCodexDirectUsage({
    plan_type: 'pro', rate_limit_reset_credits: { available_count: 1 }, rate_limit: {
      primary_window: { used_percent: 12, limit_window_seconds: 18000 },
      secondary_window: { used_percent: 34, limit_window_seconds: 604800, reset_at: Date.parse(weeklyReset) / 1000 },
    },
  }, { nowMs: now(), details: { credits: [{ id: 'selected-card', status: 'available', expires_at: expiresAt }] } });
  createAccountStore(project, { now }).observe(observations);
  const result = await runAccounts({ project, cli: 'codex' }, { now, codexVault: { listAccounts: async () => [] } });
  const [account] = result.accounts;
  assert.deepEqual(account.resetCards.cards.map(({ id, expiresAt }) => [id, expiresAt]), [['selected-card', expiresAt]]);
  assert.equal(account.resetCards.availableCount, 1);
  assert.deepEqual(account.windows.map(w => w.kind), ['5h', 'weekly']);
  assert.equal(account.windows[1].resetsAt, weeklyReset);
  assert.match(formatAccountsText(result, { now }), /selected-card.*2026-12-05/);
});

test('manual Codex account refresh uses only read-only app-server requests', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { runAccounts } = await import('./accounts.mjs');
  const calls = [];
  await runAccounts({ project, cli: 'codex', refresh: true }, {
    env: { HOME: project }, codexVault: { listAccounts: async () => [] },
    request: async () => { throw Object.assign(new Error('offline'), { code: 'ENOENT' }); },
    runner: async options => {
      calls.push(...options.requests);
      return { initialize: { result: { userAgent: 'codex-app-server/0.172.0' } },
        account: { result: { account: null, requiresOpenaiAuth: true } }, limits: { result: {} } };
    },
  });
  assert.deepEqual(calls.map(row => row.method), ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']);
  assert.equal(calls[2].params.refreshToken, false);
});
const sampleWindow = {
  id: 'codex-weekly',
  label: 'Weekly',
  kind: 'weekly',
  model: null,
  usedPercent: 58,
  windowMinutes: 10080,
  resetsAt: '2026-12-03T15:00:00.000Z',
  source: 'codex-rollout',
  observedAt: '2026-11-26T14:55:00.000Z',
};
const activeAccount = {
  cli: 'codex',
  accountMasked: 'c***@example.com',
  plan: 'pro',
  active: true,
  resetCredits: 2,
  resetCreditsEvidence: { source: 'codex-app-server', observedAt: '2026-11-26T14:53:00.000Z' },
  expiresAt: '2026-12-19T18:28:28.275Z',
  windows: [
    sampleWindow,
    {
      ...sampleWindow,
      id: 'codex-5h',
      label: '5h',
      kind: '5h',
      usedPercent: 20,
      windowMinutes: 300,
      resetsAt: '2026-11-26T17:30:00.000Z',
      observedAt: '2026-11-26T12:00:00.000Z',
    },
  ],
};
const inactiveAccount = {
  ...activeAccount,
  accountMasked: 'd***@example.com',
  active: false,
  resetCredits: 0,
  expiresAt: '2026-12-26T18:28:28.275Z',
  windows: [{ ...sampleWindow, usedPercent: 12 }],
};
const sampleData = { version: 1, accounts: [activeAccount, inactiveAccount] };

test('running cli/loom.mjs directly emits accounts refresh JSON', () => {
  const project = makeProject();
  try {
    const entry = fileURLToPath(new URL('./loom.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [entry, 'accounts', '--refresh', '--json', '--project', project], {
      encoding: 'utf8',
      env: {
        HOME: project,
        PATH: '',
        LOOM_CODEX_BIN: join(project, 'missing-codex'),
        LOOM_CLAUDE_BIN: join(project, 'missing-claude'),
        LOOM_AGY_BIN: join(project, 'missing-agy'),
        LOOM_OPENCODE_BIN: join(project, 'missing-opencode'),
        LOOM_ACCOUNT_LOCK_DIR: join(project, 'locks'),
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout, 'accounts must write JSON to stdout');
    const output = JSON.parse(result.stdout);
    assert.equal(output.ok, true);
    assert.equal(output.refreshUnavailable, undefined);
    assert.deepEqual(output.resolvedExecutables, {
      codex: 'not-found', claude: 'rejected', agy: 'not-found', opencode: 'not-found',
    });
    assert.deepEqual(output.accounts.map(a => a.cli), ['codex', 'claude', 'agy', 'opencode']);
    assert.ok(output.accounts.every(a => a.windows.length === 0));
    assert.equal(output.accounts[0].unknownReason, '刷新失败');
    assert.ok(output.accounts.slice(1).every(a => a.unknownReason === '刷新失败'));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('accounts --refresh prints each resolved executable in JSON and text only on refresh', async t => {
  const project = realpathSync(makeProject());
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { refreshProjectAccounts } = await import('../lib/account-runtime/index.mjs');
  const { socketPath } = await import('./project.mjs');
  const executables = {};
  const expected = {};
  const ccpDir = join(project, 'ccp', 'bin');
  const localBin = join(project, '.local', 'bin');
  mkdirSync(ccpDir, { recursive: true });
  mkdirSync(localBin, { recursive: true });
  for (const cli of ['codex', 'claude', 'agy', 'opencode']) {
    if (cli === 'claude') {
      const target = join(ccpDir, 'claude-protected');
      writeFileSync(target, '#!/bin/sh\nexit 2\n', { mode: 0o755 });
      const entry = join(localBin, 'claude');
      symlinkSync(target, entry);
      executables.claude = entry;
      expected.claude = entry;
    } else {
      expected[cli] = join(project, cli + '-stub');
      executables[cli] = join(project, cli);
      writeFileSync(expected[cli], '#!/bin/sh\nexit 2\n', { mode: 0o755 });
      symlinkSync(expected[cli], executables[cli]);
    }
  }
  const refresh = await refreshProjectAccounts(project, { executables, env: { HOME: project, PATH: '' } });
  const server = createServer(socket => socket.once('data', () => {
    socket.end(JSON.stringify({ ok: true, accounts: [], outcomes: refresh.outcomes,
      resolvedExecutables: refresh.resolvedExecutables }));
  }));
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath(project), resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const run = (...flags) => promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('./loom.mjs', import.meta.url)), 'accounts', '--project', project, ...flags,
  ]);
  const [json, text, snapshot] = await Promise.all([run('--refresh', '--json'), run('--refresh', '--verbose'), run('--json')]);
  assert.equal(JSON.parse(snapshot.stdout).resolvedExecutables, undefined);
  await t.test('JSON', () => assert.deepEqual(JSON.parse(json.stdout).resolvedExecutables, expected));
  await t.test('text', () => {
    for (const [cli, binary] of Object.entries(expected)) {
      assert.ok(text.stdout.split('\n').includes('可执行文件 · ' + cli + ' · ' + binary));
    }
  });
});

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
    assert.deepEqual(result.accounts.map(a => a.cli), ['codex', 'codex', 'claude', 'agy', 'opencode']);
    assert.equal(result.accounts.find(a => a.active === true).accountMasked, activeAccount.accountMasked);
    assert.equal(result.accounts.find(a => a.active === false).accountMasked, inactiveAccount.accountMasked);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('loom accounts shows full Codex emails in text without generated Magpie references', async t => {
  const home = mkdtempSync(join(tmpdir(), 'codex-email-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { registerGlobalProject } = await import('../daemon/global-registry.mjs');
  const { formatAccountResult, readProjectAccounts } = await import('../lib/account-runtime/index.mjs');
  const { FileVaultStorage } = await import('../lib/accounts/codex-vault/index.mjs');
  const { createAccountStore } = await import('../lib/agent-accounts/daemon/accounts.mjs');
  const { formatAccountsText, runAccounts } = await import('./accounts.mjs');
  const vaultDir = join(home, 'vault');
  const project = join(home, 'project');
  const table = join(home, 'profiles.json');
  const storageDir = join(project, '.project', 'loomd');
  mkdirSync(storageDir, { recursive: true });
  const vault = new FileVaultStorage({ vaultDir });
  const emails = ['codex.primary', 'codex.secondary'].map(name => name + '@example.test');
  const accounts = emails.map((_, index) => ({ id: `fixture-${index}`, accountMasked: 'c***@example.test',
    alias: index === 0 ? 'magpie-0123456789abcdef01234567' : null, active: index === 0 }));
  const profiles = accounts.map(({ id, alias }) => ({ cli: 'codex', accountRef: id,
    ...(alias && { alias }), configDir: join(home, id), models: ['gpt-6.2-sol'] }));
  writeFileSync(table, JSON.stringify({ accounts: { profiles, activeProfiles: { codex: accounts[0].id } } }), { mode: 0o600 });
  createAccountStore(storageDir).observe(accounts.map(({ id, accountMasked, active }, index) => ({
    cli: 'codex', account_ref: id, masked_account: accountMasked, active, source: 'codex-wham-direct',
    limit_id: 'codex', bucket: 'primary', scope: 'account', window_minutes: 300, used_percent: [12, 59][index],
    observed_at: new Date().toISOString(),
  })));
  for (const [index, { id }] of accounts.entries()) {
    const payload = Buffer.from(JSON.stringify({ email: emails[index] })).toString('base64url');
    await vault.writeAccountAuthAtomic(id, JSON.stringify({ tokens: { account_id: id, id_token: `fixture.${payload}.fixture` } }));
  }
  accounts.push({ id: 'fixture-legacy', accountMasked: 'l***@example.test', alias: 'magpie-abcdef0123456789abcdef01' });
  await vault.writeIndexAtomic({ version: 1, accounts });
  const env = { ...process.env, HOME: home, LOOM_PROJECT: '', LOOM_CODEX_VAULT_DIR: vaultDir,
    LOOM_ACCOUNTS_FILE: table, LOOM_GLOBAL_DIR: join(home, 'global') };
  registerGlobalProject(project, {}, env);
  const run = (...flags) => promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('./loom.mjs', import.meta.url)), 'accounts', ...flags,
  ], { cwd: home, env });
  function checkRows(stdout, separator) {
    assert.doesNotMatch(stdout, /magpie-[\da-f]+/i);
    assert.match(stdout, /l\*\*\*@example\.test/);
    const rows = stdout.split(separator).filter(row => row.startsWith('codex'));
    assert.equal(rows.length, 3, stdout);
    assert.equal(rows.filter(row => row.includes('使用中')).length, 1);
    for (const [index, email] of emails.entries()) {
      const block = rows.find(row => row.includes(email));
      assert.ok(block, stdout);
      assert.ok(block.includes(`剩余 ${[88, 41][index]}%`), block);
    }
  }
  for (const flags of [[], ['--project', project], ['--project', project, '--verbose']]) {
    checkRows((await run(...flags)).stdout, flags.includes('--verbose') ? '\n' : '\n\n');
  }
  const refreshed = await runAccounts({ project, refresh: true, includeCodexEmail: true }, {
    env, request: async () => formatAccountResult(readProjectAccounts(project)),
  });
  checkRows(formatAccountsText(refreshed, { includeCodexEmail: true }), '\n');
  const listed = (await run('list', 'codex')).stdout;
  assert.doesNotMatch(listed, /magpie-[\da-f]+/i);
  for (const email of emails) assert.ok(listed.includes(email));
  const { stdout } = await run('--project', project, '--json');
  for (const email of emails) assert.ok(!stdout.includes(email));
  assert.doesNotMatch(stdout, /fixture-(?:0|1|legacy)/);
  assert.match(stdout, /c\*\*\*@example\.test/);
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
          return { ok: true, accounts: sampleData.accounts, outcomes: { claude: { status: 'ok' } } };
        },
      },
    );
    assert.deepEqual(calls, [[project, 'accounts-refresh']]);
    assert.equal(online.ok, true);
    assert.equal(online.outcomes.claude.status, 'ok');
    assert.deepEqual(online.accounts.map(a => a.cli), ['codex', 'codex', 'claude', 'agy', 'opencode']);

    const offlineCalls = [];
    const offline = await runAccounts(
      { project, json: true, refresh: true },
      {
        readAccounts: () => sampleData,
        request: async () => {
          const err = new Error('ENOENT');
          err.code = 'ENOENT';
          throw err;
        },
        refresh: async opts => {
          offlineCalls.push(opts);
          return {
            ok: true,
            refreshed_at: '2026-11-26T15:00:00.000Z',
            outcomes: { codex: { cli: 'codex', status: 'ok' } },
            resolvedExecutables: { codex: '/bin/codex', claude: 'not-selected', agy: 'not-selected', opencode: 'not-selected' },
            observations: [],
          };
        },
      },
    );
    assert.equal(offlineCalls.length, 1);
    assert.equal(offline.ok, true);
    assert.equal(offline.refreshUnavailable, undefined);
    assert.equal(offline.outcomes.codex.status, 'ok');
    assert.deepEqual(offline.accounts.map(a => a.cli), ['codex', 'codex', 'claude', 'agy', 'opencode']);

    const degraded = await runAccounts(
      { project, json: true, refresh: true },
      {
        readAccounts: () => sampleData,
        refresh: false,
        request: async () => {
          const err = new Error('ENOENT');
          err.code = 'ENOENT';
          throw err;
        },
      },
    );
    assert.equal(degraded.ok, true);
    assert.equal(degraded.refreshUnavailable, true);
    assert.deepEqual(degraded.accounts.map(a => a.cli), ['codex', 'codex', 'claude', 'agy', 'opencode']);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('accounts JSON groups snapshots by identity and preserves account and model-window fields', async () => {
  const project = makeProject();
  try {
    const { createAccountStore: storeAt } = await import('../lib/agent-accounts/daemon/accounts.mjs');
    const createAccountStore = (project, options) => storeAt(join(project, '.project/loomd'), options);
    const { runAccounts } = await import('./accounts.mjs');
    const store = createAccountStore(project, { now });
    const observation = {
      cli: 'codex',
      masked_account: activeAccount.accountMasked,
      account_ref: 'fixture-a',
      plan: 'pro',
      active: true,
      reset_credits: 2,
      expires_at: activeAccount.expiresAt,
      limit_id: 'codex',
      bucket: 'primary',
      scope: 'account',
      used_percent: 58,
      window_minutes: 10080,
      resets_at: sampleWindow.resetsAt,
      source: activeAccount.resetCreditsEvidence.source,
      observed_at: activeAccount.resetCreditsEvidence.observedAt,
    };
    const passiveObservation = {
      ...observation,
      reset_credits: null,
      source: sampleWindow.source,
      observed_at: sampleWindow.observedAt,
    };
    store.observe([
      observation,
      passiveObservation,
      { ...observation, account_ref: 'fixture-b', masked_account: inactiveAccount.accountMasked, active: false, reset_credits: 0,
        expires_at: inactiveAccount.expiresAt, used_percent: 12 },
      { ...passiveObservation, bucket: 'secondary', used_percent: 20, window_minutes: 300,
        resets_at: activeAccount.windows[1].resetsAt },
      { ...observation, cli: 'claude', account_ref: 'fixture-claude', masked_account: 'b***@example.com',
        plan: 'max_5x', reset_credits: null, expires_at: null, limit_id: 'default', bucket: 'seven_day_fable',
        scope: 'model', model: 'Fable', used_percent: 0, source: 'claude-cli' },
      ...[['gemini', 'Gemini Models'], ['3p', 'Claude and GPT models']].flatMap(([id, model]) =>
        [['5h', 300], ['weekly', 10080]].map(([bucket, window_minutes]) => ({
          ...observation, cli: 'agy', account_ref: 'fixture-agy', masked_account: null,
          plan: null, active: null, reset_credits: null, expires_at: null, limit_id: `${id}-${bucket}`,
          bucket, scope: 'pool', model, used_percent: 0, window_minutes, resets_at: null, source: 'agy-cli',
        }))),
    ]);

    const result = await runAccounts({ project, json: true, refresh: false });
    const codex = result.accounts.filter(account => account.cli === 'codex');
    assert.equal(codex.length, 2, 'equal masked addresses must still have separate accounts');
    for (const expected of [activeAccount, inactiveAccount]) {
      const account = codex.find(item => item.active === expected.active);
      assert.ok(account);
      const { windows, resetCreditsEvidence, ...metadata } = expected;
      for (const [field, value] of Object.entries(metadata)) assert.equal(account[field], value, field);
      assert.equal(account.resetCreditsEvidence.source, resetCreditsEvidence.source);
      assert.equal(account.resetCreditsEvidence.observedAt, resetCreditsEvidence.observedAt);
      assert.deepEqual(account.windows.map(window => window.kind).sort(), windows.map(window => window.kind).sort());
    }

    const weekly = codex.find(account => account.active).windows.find(window => window.kind === 'weekly');
    assert.equal(typeof weekly.id, 'string');
    assert.ok(weekly.id.trim());
    assert.equal(typeof weekly.label, 'string');
    assert.ok(weekly.label.trim());
    for (const key of ['kind', 'model', 'usedPercent', 'windowMinutes', 'resetsAt', 'source', 'observedAt']) {
      assert.equal(weekly[key], sampleWindow[key], key);
    }
    const claude = result.accounts.find(account => account.cli === 'claude');
    assert.equal(claude.resetCredits, null);
    assert.equal(claude.expiresAt, null);
    assert.equal(claude.windows[0].kind, 'model');
    assert.equal(claude.windows[0].model, 'Fable');
    assert.equal(claude.windows[0].usedPercent, 0);

    const agy = result.accounts.find(account => account.cli === 'agy');
    assert.equal(agy.active, null);
    assert.equal(agy.accountMasked, null);
    assert.equal(agy.windows.length, 4);
    assert.equal(new Set(agy.windows.map(window => window.id)).size, 4);
    assert.deepEqual(
      agy.windows
        .map(window => [window.kind, window.model, window.windowMinutes])
        .sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]) || a[2] - b[2]),
      [
        ['model', 'Claude and GPT models', 300],
        ['model', 'Claude and GPT models', 10080],
        ['model', 'Gemini Models', 300],
        ['model', 'Gemini Models', 10080],
      ],
    );
    assert.ok(agy.windows.every(window => window.resetsAt === null));
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(serialized, /account_ref|fixture-a|fixture-b/);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('formatAccountsText puts each account and its time-marked meters on one line', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const options = { now, timeZone: 'UTC' };
  const text = formatAccountsText(sampleData, options);
  const rows = text.split('\n').filter(line => line.startsWith('codex '));
  assert.equal(rows.length, 2);
  const activeRow = rows.find(line => line.includes('使用中'));
  const inactiveRow = rows.find(line => !line.includes('使用中'));
  assert.ok(activeRow);
  assert.ok(inactiveRow);
  assert.match(activeRow, /codex\s*·\s*pro/i);
  assert.match(activeRow, /2h\s*30m/);
  assert.match(activeRow, /17:30/);
  assert.match(activeRow, /58%/);
  assert.match(activeRow, /20%/);
  assert.match(activeRow, /重置卡\s*2\b/);
  assert.match(inactiveRow, /重置卡\s*0\b/);
  assert.match(activeRow, /有效期.*2026-12-19/);
  assert.match(inactiveRow, /有效期.*2026-12-26/);
  assert.match(text, /数据\s*3\s*小时前.*用 --refresh 刷新/);

  const bars = [...activeRow.matchAll(/\[([█░│]+)\]/g)].map(match => match[1]);
  assert.equal(bars.length, 2);
  assert.equal([...inactiveRow.matchAll(/\[([█░│]+)\]/g)].length, 1);
  const fiveHourMeter = bars.find(bar => bar.indexOf('│') >= (bar.length - 1) / 3);
  assert.ok(fiveHourMeter, 'the five-hour window is halfway through its duration');
  const marker = fiveHourMeter.indexOf('│');
  assert.equal(fiveHourMeter.lastIndexOf('│'), marker);
  assert.ok(Math.abs(marker - (fiveHourMeter.length - 1) / 2) <= 1);
  assert.ok(Math.abs((fiveHourMeter.match(/█/g) ?? []).length - fiveHourMeter.length * 0.2) <= 1);
  const weeklyMeter = bars.find(bar => bar !== fiveHourMeter);
  assert.equal(weeklyMeter.indexOf('│'), 0, 'weekly window is near the start of its duration');
  assert.equal(weeklyMeter.lastIndexOf('│'), 0);
});

test('formatAccountsText offers manual refresh for missing and expired snapshots', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const options = { now, timeZone: 'UTC' };
  assert.match(formatAccountsText({ version: 1, accounts: [] }, options), /暂无快照.*用 --refresh 刷新/);
  const expired = {
    ...sampleWindow,
    resetsAt: '2026-11-26T14:59:00.000Z',
  };
  const text = formatAccountsText({ accounts: [{ ...activeAccount, windows: [expired] }] }, options);
  assert.match(text, /58%/);
  assert.match(text, /数据.*前.*用 --refresh 刷新/);
});

test('accounts distinguishes signed-out, unsupported-version, and stale evidence without guessing usage', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const staleWindow = { ...sampleWindow, observedAt: '2026-11-26T12:00:00.000Z', stale: true };
  const text = formatAccountsText({
    accounts: [{ ...activeAccount, windows: [staleWindow] }],
    outcomes: {
      claude: { status: 'not-signed-in' },
      agy: { status: 'unsupported', reason: 'unsupported-version-shape', version: '999.0.0' },
    },
  }, { now, timeZone: 'UTC' });
  const row = cli => text.split('\n').find(line => line.trim().toLowerCase().startsWith(cli)) ?? '';
  assert.match(row('claude'), /未登录/);
  assert.match(row('agy'), /该版本暂不支持解析/);
  assert.match(row('agy'), /999\.0\.0/);
  assert.doesNotMatch(row('claude'), /%|[█░│]/);
  assert.doesNotMatch(row('agy'), /%|[█░│]/);
  assert.match(row('codex'), /58%/);
  assert.match(row('codex'), /过期/);
});

test('formatAccountsText labels window metrics and reset credits with their own source and observation time', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const text = formatAccountsText({ accounts: [activeAccount] }, { now, timeZone: 'UTC' });
  assert.match(text, /58%.*codex-rollout.*14:55/);
  assert.match(text, /20%.*codex-rollout.*12:00/);
  assert.match(text, /重置卡\s*2\b.*codex-app-server.*14:53/);
});

test('formatAccountsText uses the local date for observed evidence and expiry across UTC midnight', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const evidence = { source: sampleWindow.source, observedAt: '2026-11-26T16:57:14.000Z' };
  const text = formatAccountsText({
    accounts: [{
      ...activeAccount,
      expiresAtEvidence: evidence,
      windows: [{ ...sampleWindow, ...evidence }],
    }],
  }, { now: () => Date.parse('2026-11-26T16:57:19.000Z'), timeZone: 'Asia/Shanghai' });
  assert.match(text, /有效期 2026-12-20 · codex-rollout · 2026-11-27 00:57/);
  assert.match(text, /58%.*codex-rollout · 2026-11-27 00:57/);
});

test('formatAccountsText dates cross-day resets and keeps same-day resets short', async () => {
  const { formatAccountsText } = await import('./accounts.mjs');
  const text = formatAccountsText({
    accounts: [{
      cli: 'codex',
      windows: [
        { ...sampleWindow, resetsAt: '2026-12-02T17:00:00.000Z' },
        { ...activeAccount.windows[1], resetsAt: '2026-11-26T17:00:00.000Z' },
      ],
    }],
  }, { now: () => Date.parse('2026-11-26T16:57:19.000Z'), timeZone: 'Asia/Shanghai' });
  assert.match(text, /Weekly · .* · 重置 12-03 01:00 \([^)]+\) · codex-rollout/);
  assert.match(text, /5h · .* · 重置 01:00 \([^)]+\) · codex-rollout/);
});

test('ACCT-4A: duplicate historical rollout snapshots collapse to one row per account and all 4 CLIs are always shown', async () => {
  const project = makeProject();
  try {
    const { createAccountStore: storeAt } = await import('../lib/agent-accounts/daemon/accounts.mjs');
    const createAccountStore = (project, options) => storeAt(join(project, '.project/loomd'), options);
    const { formatAccountsText, runAccounts } = await import('./accounts.mjs');
    const store = createAccountStore(project, { now });
    const rows = [];
    for (let i = 0; i < 12; i++) {
      rows.push({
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
    store.observe(rows);

    const json = await runAccounts({ project, json: true, refresh: false }, { now, timeZone: 'UTC' });
    assert.deepEqual(json.accounts.map(a => a.cli), ['codex', 'claude', 'agy', 'opencode']);
    const codex = json.accounts.find(a => a.cli === 'codex');
    assert.equal(codex.accountMasked, 's***@example.com');
    assert.equal(codex.windows.length, 1);
    assert.equal(codex.windows[0].usedPercent, 43);
    assert.equal(codex.windows[0].remainingPercent, 57);

    const text = formatAccountsText(json, { now, timeZone: 'UTC' });
    const lines = text.split('\n');
    assert.equal(lines.filter(line => line.startsWith('codex ')).length, 1);
    for (const cli of ['codex', 'claude', 'agy', 'opencode']) {
      assert.ok(lines.some(line => line.startsWith(cli + ' ')), `text output must include ${cli}`);
    }
    assert.match(lines.find(line => line.startsWith('codex ')), /43%.*剩余\s*57%/);
    assert.match(lines.find(line => line.startsWith('claude ')), /未知/);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('ACCT-4A: --refresh always produces non-empty stdout in JSON and text modes even on minimal RPC payload', async () => {
  const project = makeProject();
  try {
    const { formatAccountsText, runAccounts } = await import('./accounts.mjs');
    const result = await runAccounts(
      { project, refresh: true },
      {
        request: async () => ({ ok: true }),
        readAccounts: () => ({ version: 1, accounts: [], diagnostics: [] }),
        now,
        timeZone: 'UTC',
      },
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.accounts.map(a => a.cli), ['codex', 'claude', 'agy', 'opencode']);
    const text = formatAccountsText(result, { now, timeZone: 'UTC' });
    assert.ok(text.trim().length > 0, '--refresh text output must never be empty');
    for (const cli of ['codex', 'claude', 'agy', 'opencode']) {
      assert.ok(text.includes(cli), `--refresh text must include ${cli}`);
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('ACCT-4K: --cli filters offline standalone refresh, skips unselected CLIs, and persists snapshots for loom accounts and status', async () => {
  const project = realpathSync(makeProject());
  try {
    const entry = fileURLToPath(new URL('./loom.mjs', import.meta.url));
    const binDir = join(project, 'fake-bins');
    const lockDir = join(project, 'locks');
    mkdirSync(binDir, { recursive: true });

    const codexBin = join(binDir, 'codex');
    const codexSentinel = join(project, 'codex-sentinel.log');
    writeFileSync(codexBin, `#!/bin/sh
echo called > "${codexSentinel}"
exit 99
`, { mode: 0o755 });
    const { createAccountStore: storeAt } = await import('../lib/agent-accounts/daemon/accounts.mjs');
    const createAccountStore = (project, options) => storeAt(join(project, '.project/loomd'), options);
    createAccountStore(project).observe([{ cli: 'codex', source: 'codex-wham-direct', observed_at: new Date().toISOString(),
      masked_account: 'a***@example.com', limit_id: 'codex', bucket: 'primary', used_percent: 42, window_minutes: 300 }]);

    const agyDir = join(project, 'agy-account');
    mkdirSync(agyDir);
    writeFileSync(join(project, '.project/policy.json'), JSON.stringify({
      accounts: { profiles: [{ cli: 'agy', accountRef: 'test-agy', configDir: agyDir, models: ['model'], authAccount: 'fixture@example.test' }] },
    }));
    const reset = Date.now() + 3 * 60 * 60_000;
    const agyBin = join(binDir, 'agy');
    writeFileSync(agyBin, `#!/bin/sh\nexec "${process.execPath}" "$0.cjs" "$@"\n`, { mode: 0o755 });
    writeFileSync(agyBin + '.cjs', `
      const argStr = process.argv.slice(2).join(' ');
      if (argStr === '--version') { console.log('agy 1.5.18'); process.exit(0); }
      if (argStr === '-p /usage --output-format json') {
        console.log(JSON.stringify({
          status: 'SUCCESS',
          num_turns: 0,
          usage: { total_tokens: 0, input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0 },
          command: {
            name: 'usage',
            data: {
              email: 'bob@example.com',
              plan_tier: 'google_ai_ultra',
              groups: [{
                name: 'Gemini Models',
                buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.85, reset_time: ${JSON.stringify(new Date(reset).toISOString())} }],
              }],
            },
          },
        }));
        process.exit(0);
      }
      process.exit(2);
    `);

    const claudeSentinel = join(project, 'claude-sentinel.log');
    const claudeBin = join(binDir, 'claude');
    writeFileSync(claudeBin, `#!/bin/sh\necho "CALLED $*" >> "${claudeSentinel}"\nexit 99\n`, { mode: 0o755 });

    const opencodeSentinel = join(project, 'opencode-sentinel.log');
    const opencodeBin = join(binDir, 'opencode');
    writeFileSync(opencodeBin, `#!/bin/sh\necho "CALLED $*" >> "${opencodeSentinel}"\nexit 99\n`, { mode: 0o755 });

    const env = {
      HOME: project,
      PATH: '',
      LOOM_CODEX_BIN: codexBin,
      LOOM_CLAUDE_BIN: claudeBin,
      LOOM_AGY_BIN: agyBin,
      LOOM_OPENCODE_BIN: opencodeBin,
      LOOM_ACCOUNT_LOCK_DIR: lockDir,
    };

    const run = args => spawnSync(process.execPath, [entry, ...args, '--project', project], {
      encoding: 'utf8',
      env,
      timeout: 15_000,
    });

    // 1. Comma-separated --cli offline standalone refresh (JSON)
    const refreshJson = run(['accounts', '--refresh', '--cli', 'codex,agy', '--json']);
    assert.ifError(refreshJson.error);
    assert.equal(refreshJson.status, 0, refreshJson.stderr || refreshJson.stdout);
    assert.ok(refreshJson.stdout.trim().length > 0);
    const parsed = JSON.parse(refreshJson.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.refreshUnavailable, undefined);
    assert.equal(parsed.resolvedExecutables.codex, realpathSync(codexBin));
    assert.equal(parsed.resolvedExecutables.agy, realpathSync(agyBin));
    assert.equal(parsed.resolvedExecutables.claude, 'not-selected');
    assert.equal(parsed.resolvedExecutables.opencode, 'not-selected');
    assert.equal(parsed.outcomes.codex.status, 'not-signed-in');
    assert.equal(parsed.outcomes.codex.reason, 'not-signed-in');
    assert.equal(existsSync(codexSentinel), false);
    assert.equal(parsed.outcomes.agy.status, 'ok');
    assert.equal(parsed.outcomes.claude, undefined);
    assert.equal(parsed.outcomes.opencode, undefined);
    assert.equal(parsed.accounts.find(a => a.cli === 'codex').windows[0].usedPercent, 42);
    assert.equal(parsed.accounts.find(a => a.cli === 'agy').windows[0].usedPercent, 15);
    assert.equal(existsSync(claudeSentinel), false, 'claude sentinel must never be called');
    assert.equal(existsSync(opencodeSentinel), false, 'opencode sentinel must never be called');

    // 2. Repeated --cli flags in text mode
    const refreshText = run(['accounts', '--refresh', '--verbose', '--cli', 'codex', '--cli', 'agy']);
    assert.ifError(refreshText.error);
    assert.equal(refreshText.status, 0, refreshText.stderr || refreshText.stdout);
    assert.ok(refreshText.stdout.trim().length > 0);
    assert.match(refreshText.stdout, /可执行文件 · claude · 本次未选中/);
    assert.match(refreshText.stdout, /可执行文件 · opencode · 本次未选中/);
    assert.equal(existsSync(claudeSentinel), false, 'claude sentinel must still have 0 calls');
    assert.equal(existsSync(opencodeSentinel), false, 'opencode sentinel must still have 0 calls');

    // 3. Subsequent offline loom accounts (JSON + text) and loom status immediately see persisted snapshot
    const afterJson = run(['accounts', '--json']);
    assert.equal(afterJson.status, 0, afterJson.stderr);
    const afterParsed = JSON.parse(afterJson.stdout);
    assert.equal(afterParsed.accounts.find(a => a.cli === 'codex').windows[0].usedPercent, 42);
    assert.equal(afterParsed.accounts.find(a => a.cli === 'agy').windows[0].usedPercent, 15);
    assert.equal(afterParsed.accounts.find(a => a.cli === 'claude').unknownReason, '无快照');

    const afterText = run(['accounts']);
    assert.equal(afterText.status, 0, afterText.stderr);
    assert.match(afterText.stdout, /codex\n(?:[^\n]+\n)*?[^\n]*剩余 58%/);
    assert.match(afterText.stdout, /agy\n(?:[^\n]+\n)*?[^\n]*剩余 85%/);

    const statusJson = run(['status', '--json']);
    assert.equal(statusJson.status, 0, statusJson.stderr);
    assert.deepEqual(JSON.parse(statusJson.stdout).accounts, [
      { cli: 'codex', remainingPercent: 58 }, { cli: 'claude' },
      { cli: 'agy', remainingPercent: 85, resetsAt: reset }, { cli: 'opencode' },
    ]);
    for (const args of [['--all'], ['--section', 'accounts']]) {
      const detail = run(['status', ...args, '--json']);
      assert.equal(detail.status, 0, detail.stderr);
      const { accounts } = JSON.parse(detail.stdout);
      assert.equal(accounts.find(a => a.cli === 'codex').windows[0].usedPercent, 42);
      assert.equal(accounts.find(a => a.cli === 'agy').windows[0].usedPercent, 15);
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('ACCT-4K: invalid --cli argument exits with code 2 and clear invalid-arguments error', () => {
  const project = realpathSync(makeProject());
  try {
    const entry = fileURLToPath(new URL('./loom.mjs', import.meta.url));
    for (const badArgs of [
      ['accounts', '--refresh', '--cli', 'unknown'],
      ['accounts', '--refresh', '--cli', 'codex,bogus'],
      ['accounts', '--refresh', '--cli', ''],
      ['accounts', '--refresh', '--cli', 'codex,'],
    ]) {
      const res = spawnSync(process.execPath, [entry, ...badArgs, '--project', project, '--json'], {
        encoding: 'utf8',
        env: { HOME: project, PATH: '' },
      });
      assert.equal(res.status, 2, `expected exit 2 for ${badArgs.join(' ')}, got ${res.status}: ${res.stdout} ${res.stderr}`);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.error.code, 'invalid-arguments');
      assert.match(payload.error.message, /codex.*claude.*agy.*opencode/i);
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('ACCT-4K: runAccounts forwards deduplicated --cli providers to online accounts-refresh RPC', async () => {
  const project = makeProject();
  try {
    const { runAccounts } = await import('./accounts.mjs');
    const calls = [];
    const result = await runAccounts(
      { project, refresh: true, cli: ['codex,agy', 'agy'] },
      {
        readAccounts: () => sampleData,
        request: async (dir, cmd, args) => {
          calls.push([dir, cmd, args]);
          return {
            ok: true,
            accounts: sampleData.accounts,
            outcomes: { codex: { status: 'ok' }, agy: { status: 'ok' } },
            resolvedExecutables: { codex: '/bin/codex', claude: 'not-selected', agy: '/bin/agy', opencode: 'not-selected' },
          };
        },
      },
    );
    assert.deepEqual(calls, [[project, 'accounts-refresh', { providers: ['codex', 'agy'] }]]);
    assert.equal(result.resolvedExecutables.claude, 'not-selected');
    assert.equal(result.resolvedExecutables.opencode, 'not-selected');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('CODEX-SWITCH-4: resetCards, creditsBalance, and agy plan_tier render consistently across accounts text, status summary, and TUI', async () => {
  const { formatAccountsText, accountSummaryLines } = await import('./accounts.mjs');
  const { accountRows } = await import('./status-accounts.mjs');
  const { theme } = await import('./status-layout.mjs');

  const doc = {
    version: 1,
    accounts: [
      {
        cli: 'codex',
        accountMasked: 's***@example.com',
        plan: 'Pro',
        active: true,
        resetCredits: 2,
        resetCards: {
          availableCount: 2,
          canUse: true,
          reason: 'available',
          nextExpiresAt: '2026-12-01T00:00:00.000Z',
          detailsAvailable: true,
          cards: [],
        },
        creditsBalance: { hasCredits: true, unlimited: false, balance: 88.5, overageLimitReached: false },
        windows: [{
          id: 'codex/primary', label: '5h', kind: '5h', usedPercent: 30,
          windowMinutes: 300, resetsAt: '2026-11-26T17:30:00.000Z',
          source: 'codex-wham-direct', observedAt: '2026-11-26T14:55:00.000Z',
        }],
      },
      {
        cli: 'agy',
        plan: 'google_ai_pro',
        windows: [{
          id: 'gemini-5h/5h', label: 'Gemini Models 5h', kind: 'model', model: 'Gemini Models',
          usedPercent: 12, windowMinutes: 300, resetsAt: '2026-11-26T17:30:00.000Z',
          source: 'agy-statusline', observedAt: '2026-11-26T14:55:00.000Z',
        }],
      },
    ],
  };

  const fullText = formatAccountsText(doc, { now, timeZone: 'UTC' });
  const summaryText = accountSummaryLines(doc, { now, timeZone: 'UTC' }).join('\n');
  const tuiText = accountRows(doc, 120, now(), theme(), { timeZone: 'UTC' }).map(r => r.text).join('\n');

  for (const output of [fullText, summaryText, tuiText]) {
    assert.match(output, /重置卡 2 张（可用）/);
    assert.match(output, /Google AI Pro/);
    assert.doesNotMatch(output, /CLI 未提供套餐/);
  }
  assert.match(fullText, /附加额度 88\.5/);

  const idleDoc = {
    version: 1,
    accounts: [{
      ...doc.accounts[0],
      resetCards: { availableCount: 2, canUse: false, reason: 'nothing-to-reset', nextExpiresAt: null, detailsAvailable: true, cards: [] },
      windows: [{ ...doc.accounts[0].windows[0], usedPercent: 0 }],
    }],
  };
  assert.match(formatAccountsText(idleDoc, { now, timeZone: 'UTC' }), /重置卡 2 张（当前无需重置）/);
});
