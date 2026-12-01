import test from 'node:test';
import assert from 'node:assert/strict';
import { printStatus, printStatusSection } from './status.mjs';
import { boardLines } from './status-tui.mjs';

function captureConsole(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { fn(); } finally { console.log = orig; }
  return lines.join('\n');
}

test('printStatus keeps a short Accounts line and preserves live quota and auth alerts', async t => {
  const now = () => Date.parse('2026-12-01T09:00:00Z');
  const report = {
    project: '/tmp/demo',
    running: true,
    stalledDeliveries: [],
    awaitingUser: [],
    sessionHealth: [
      {
        addr: 'loom-worker-1',
        role: 'worker',
        status: 'quota-wait',
        since: Date.parse('2026-11-26T14:20:00Z'),
        reason: '429 rate limit exceeded',
      },
      {
        addr: 'loom-worker-2',
        role: 'worker',
        status: 'auth-expired',
        since: Date.parse('2026-11-26T14:21:00Z'),
        reason: 'login required',
      },
      { addr: 'archived-worker', role: 'worker', status: 'auth-expired' },
    ],
    exits: [],
    suppressedReplies: [],
    sessions: ['loom-worker-1', 'loom-worker-2'].map(addr => ({ addr, role: 'worker', state: 'idle' })),
    waves: [],
    pendingContinuations: [],
    cards: [],
    blocked: [],
    notices: [],
    merges: [],
    rotations: [],
    rotationsToday: {},
    workerMetrics: [],
    rotationNotices: [],
    seniorTools: [],
    routing: { filtered: [] },
    cost: { rawTokens: 0, byRole: {}, usageByRole: {}, pyramid: { state: 'ok', inversions: [] }, missingSessions: 0 },
    accounts: [
      {
        cli: 'codex',
        accountMasked: 'a***@example.com',
        plan: 'pro',
        windows: [{ label: '5h', usedPercent: 58, resetsAt: '2026-12-03T07:00:00.000Z', stale: true }],
      },
    ],
  };

  const output = captureConsole(() => printStatus(report, { now }));
  assert.match(output, /^Accounts · codex 42% left \(stale\) reset 1d 22h$/m);
  assert.match(output, /^Needs attention · .*auth expired 1.*quota waits 1/m);
  assert.doesNotMatch(output, /example\.com|58%|429 rate limit exceeded|archived-worker/);
  const expanded = captureConsole(() => printStatus(report, { all: true, now }));
  assert.match(expanded, /^Accounts · .*a\*\*\*@example\.com.*58%/m);
  assert.match(expanded, /^Quota and authentication · .*quota-wait.*auth-expired/m);

  await t.test('compact Accounts line shows a dash after the quota window resets', () => {
    const now = () => Date.parse('2026-12-03T07:01:00Z');
    const output = captureConsole(() => printStatus(report, { now }));
    assert.match(output, /^Accounts · codex —$/m);
  });
});

test('boardLines renders Accounts section in Status TUI and stays compatible with legacy boards lacking accounts', () => {
  const baseBoard = {
    roles: [],
    workers: [],
    delivery: { counts: { pending: 0 }, oldestAgeMs: null },
    gates: [],
    notifications: { count: 0, last: [] },
    pyramids: [],
    release: { id: 'rel-1', root: '/tmp/rel', cli: '/tmp/cli', warnings: [] },
  };

  // Legacy board without accounts must not throw
  const legacyLines = boardLines('/tmp/demo', { board: baseBoard });
  assert.ok(legacyLines.length > 0);

  // Board with accounts renders Accounts section
  const withAccounts = boardLines('/tmp/demo', {
    board: {
      ...baseBoard,
      accounts: { accounts: [
        {
          cli: 'claude',
          accountMasked: 'b***@fixture-mail-2.test',
          plan: 'max_5x',
          windows: [{ label: '5h', kind: '5h', usedPercent: 87, resetsAt: '2026-11-26T17:00:00.000Z', versionStatus: 'unverified' }],
        },
      ] },
    },
  }, { page: 4 }).join('\n');

  assert.ok(withAccounts.includes('Accounts'), 'Status TUI boardLines must render Accounts section');
  assert.ok(withAccounts.includes('b***@fixture-mail-2.test'));
  assert.ok(withAccounts.includes('87%'));
  assert.match(withAccounts, /unverified version/);
});

test('ACCT-4A: loom accounts JSON, text, and Status TUI consume the same deduplicated 4-CLI view', async () => {
  const { formatAccountsText, runAccounts } = await import('./accounts.mjs');
  const { accountRows } = await import('./status-accounts.mjs');
  const { theme } = await import('./status-layout.mjs');
  const fixedNow = () => Date.parse('2026-11-26T15:00:00Z');
  const raw = {
    accounts: [
      {
        cli: 'codex',
        accountMasked: 'alice@example.com',
        alias: '主力Codex',
        plan: 'Pro',
        active: true,
        windows: [{
          id: 'primary', label: '5h', kind: '5h', usedPercent: 35, windowMinutes: 300,
          resetsAt: '2026-11-26T17:30:00.000Z', source: 'codex-rollout', observedAt: '2026-11-26T14:55:00.000Z',
        }],
      },
      {
        cli: 'codex',
        accountMasked: null,
        plan: null,
        active: null,
        windows: [{
          id: 'codex/primary', label: '5h', kind: '5h', usedPercent: 20, windowMinutes: 300,
          resetsAt: '2026-11-26T17:30:00.000Z', source: 'codex-rollout', observedAt: '2026-11-26T14:10:00.000Z',
        }],
      },
    ],
    outcomes: { claude: { status: 'not-signed-in' } },
  };

  const json = await runAccounts({ project: '/tmp/demo', refresh: false }, { readAccounts: () => raw, now: fixedNow, timeZone: 'UTC' });
  const text = formatAccountsText(raw, { now: fixedNow, timeZone: 'UTC' });
  const tui = accountRows(raw, 120, fixedNow(), theme(1), { timeZone: 'UTC' }).map(line => line.text).join('\n');

  assert.deepEqual(json.accounts.map(a => a.cli), ['codex', 'claude', 'agy', 'opencode']);
  for (const surface of [text, tui]) {
    assert.ok(surface.includes('主力Codex'), 'alias must take precedence across CLI and TUI');
    assert.ok(!surface.includes('alice@example.com'), 'raw email must never appear');
    assert.match(surface, /35%/);
    assert.match(surface, /65%/, 'remaining percentage must appear across CLI and TUI');
    assert.match(surface, /2h\s*30m|2h30m/);
    assert.match(surface, /17:30/);
    for (const cli of ['codex', 'claude', 'agy', 'opencode']) {
      assert.ok(surface.includes(cli), `surface must include ${cli}`);
    }
    assert.match(surface, /未知.*未登录/);
  }
});

test('ACCT-4F: compact status shows one quota fragment per provider and account details preserve policy aliases', async t => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createAccountStore: storeAt, readAccounts: readAt } = await import('../lib/agent-accounts/daemon/accounts.mjs');
  const createAccountStore = (project, options) => storeAt(join(project, '.project/loomd'), options);
  const readAccounts = (project, options) => readAt(join(project, '.project/loomd'), options);
  const { projectStatus } = await import('./status.mjs');
  const { formatAccountsText, runAccounts } = await import('./accounts.mjs');
  const { boardView } = await import('./status-view.mjs');

  const project = mkdtempSync(join(tmpdir(), 'loom-acct-4f-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, '.project', 'loomd'), { recursive: true });
  writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({
    accounts: {
      aliases: {
        'codex:s***@example.com': '工作主号',
        claude: '私人Max',
      },
    },
  }));

  const nowMs = Date.parse('2026-11-26T15:00:00Z');
  const fixedNow = () => nowMs;
  const store = createAccountStore(project, { now: fixedNow });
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
  store.observe(batch);

  // 1. Shared status snapshot used by the compact and full views
  const status = await projectStatus(project, { now: fixedNow, timeZone: 'UTC' });
  assert.deepEqual(status.accounts.map(a => a.cli), ['codex', 'claude', 'agy', 'opencode']);
  const statusCodex = status.accounts.find(a => a.cli === 'codex');
  assert.equal(statusCodex.alias, '工作主号');
  assert.equal(statusCodex.displayName, '工作主号');
  assert.equal(statusCodex.accountMasked, 's***@example.com');
  assert.equal(statusCodex.windows.length, 1);
  assert.equal(statusCodex.windows[0].usedPercent, 43);
  assert.equal(statusCodex.windows[0].remainingPercent, 57);
  assert.equal(statusCodex.windows[0].resetAbsolute, '17:30');
  assert.equal(statusCodex.windows[0].resetCountdown, '2h 30m');
  assert.equal(statusCodex.windows[0].source, 'codex-rollout');
  assert.ok(statusCodex.windows[0].observedAbsolute);
  const statusClaude = status.accounts.find(a => a.cli === 'claude');
  assert.equal(statusClaude.alias, '私人Max');
  assert.equal(statusClaude.displayName, '私人Max');
  assert.equal(statusClaude.unknownReason, '无快照');
  const statusAgy = status.accounts.find(a => a.cli === 'agy');
  assert.match(statusAgy.displayName, /未知/);

  // 2. Compact status shows quota while account details retain aliases.
  const statusText = captureConsole(() => printStatus({ ...status, project }, { now: fixedNow, timeZone: 'UTC' }));
  const accountsText = statusText.split('\n').find(line => line.startsWith('Accounts · '));
  assert.equal(accountsText, 'Accounts · codex 57% left reset 2h30m · claude — · agy — · opencode —');
  const section = await projectStatus(project, { view: 'accounts', now: fixedNow, timeZone: 'UTC' });
  assert.deepEqual(section.accounts, status.accounts);
  const sectionText = captureConsole(() => printStatusSection('accounts', section));
  assert.match(sectionText, /codex.*工作主号/);
  assert.match(sectionText, /claude.*私人Max/);
  const fullAccountsText = captureConsole(() => printStatus({ ...status, project }, { all: true, now: fixedNow, timeZone: 'UTC' }));
  assert.match(fullAccountsText, /57%/);
  assert.match(fullAccountsText, /17:30/);
  assert.match(fullAccountsText, /2h 30m/);

  // 3. loom accounts --json & text
  const acctJson = await runAccounts({ project, refresh: false }, { now: fixedNow, timeZone: 'UTC' });
  assert.deepEqual(acctJson.accounts.map(a => a.cli), ['codex', 'claude', 'agy', 'opencode']);
  assert.equal(acctJson.accounts[0].displayName, '工作主号');
  assert.equal(acctJson.accounts[1].displayName, '私人Max');
  const acctText = formatAccountsText(acctJson, { now: fixedNow, timeZone: 'UTC' });
  const codexLine = acctText.split('\n').find(line => line.startsWith('codex ')) ?? '';
  assert.ok(codexLine.includes('工作主号'));
  assert.match(codexLine, /\[[█░│]+\]/, 'meter with elapsed time marker must appear');
  assert.match(codexLine, /│/, 'time progress marker │ must appear');
  assert.match(codexLine, /43%\s*\/\s*剩余\s*57%/);
  assert.match(codexLine, /17:30.*2h 30m/);
  assert.match(codexLine, /codex-rollout/);

  // 4. Status TUI (Cost page)
  const tuiFrame = boardView(project, { offlineAccounts: readAccounts(project, { now: fixedNow }) }, { page: 4, width: 120, now: nowMs, timeZone: 'UTC' });
  const tuiText = tuiFrame.body.map(line => line.text).join('\n');
  assert.ok(tuiText.includes('工作主号'), 'Status TUI must show configured alias');
  assert.ok(tuiText.includes('私人Max'), 'Status TUI must show CLI alias');
  for (const cli of ['codex', 'claude', 'agy', 'opencode']) {
    assert.ok(tuiText.includes(cli), `Status TUI must include ${cli}`);
  }
});
