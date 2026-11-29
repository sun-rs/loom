import test from 'node:test';
import assert from 'node:assert/strict';
import { formatResetOutcomeText, newRedeemId, selectResetCard, previewCodexResetConsume, postConsumeCodexReset, consumeCodexResetCard } from './codex-reset-consume.mjs';
import { maskResetUser, noteResetUsed, readResetsUsed, listResetsUsed } from './codex-resets-used.mjs';
import { hasWindowsUsed, resetLeadMinutes, resetExpiryNear, computeResetAdvisoryTime, expiringResetSpent, isWeekUsedUp, findWeekUsedUpResetAt, hasResetCardInDays, resetInDays, evaluateExpiringResetAdvisory, spendExpiringNow } from './codex-reset-advisory.mjs';
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inDirectory } from '../../cli/project.mjs';

async function makeResetAuditDir() {
  const tmp = await realpath(tmpdir());
  const repo = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
  assert.ok(!inDirectory(repo, tmp) && !inDirectory(await realpath(process.cwd()), tmp),
    'os.tmpdir() must be outside the worktree and working directory');
  return mkdtemp(join(tmp, '.loom-reset-'));
}

test('reset outcome words mirror magpie', () => {
  assert.equal(formatResetOutcomeText({ code: 'reset', windows: 1 }), '1 window started again');
  assert.equal(formatResetOutcomeText({ code: 'nothing_to_reset' }), 'nothing to reset — no window has been used, and the reset is kept');
  assert.equal(formatResetOutcomeText({ code: 'no_credit' }), 'no reset left on the account');
});

test('consume requires confirm and dry-runs without network', async () => {
  let calls = 0;
  const input = { user: 'a@example.test', cards: [{ id: 'c1', until: '2030-01-01T00:00:00Z' }], windows: [{ usedPercent: 80 }] };
  const preview = await previewCodexResetConsume(input);
  assert.equal(preview.dryRun, true);
  await assert.rejects(() => consumeCodexResetCard(input, { fetch: () => { calls++; }, confirm: false }), /RESET_CONFIRM_REQUIRED/);
  assert.equal(calls, 0);
});

test('invariant [persistence] reset consume leaves no audit fixtures in the repository root', async t => {
  const auditDir = await makeResetAuditDir();
  t.after(() => rm(auditDir, { recursive: true, force: true }));
  const result = await consumeCodexResetCard({ accessToken: 'tok', user: 'a@example.test', cards: [{ id: 'c1' }] }, {
    confirm: true, cardId: 'c1', auditDir, recheck: false,
    fetchImpl: async () => ({ ok: true, json: async () => ({ code: 'reset', windows_reset: 2 }) }),
  });
  assert.equal(result.windows, 2);
  assert.equal((await readResetsUsed({ dir: auditDir })).length, 1);
  assert.deepEqual((await readdir(process.cwd())).filter(name => name.startsWith('.loom-reset-')), []);
});

test('audit masks users and keeps newest records', async () => {
  assert.equal(maskResetUser('alice@example.com'), 'a***@example.com');
  const dir = await makeResetAuditDir();
  try {
    await noteResetUsed({ user: 'alice@example.com', why: 'hand', windows: 2, at: '2026-01-01T00:00:00Z' }, { dir });
    const rows = await readResetsUsed({ dir });
    assert.equal(rows[0].user, 'a***@example.com');
    assert.equal((await listResetsUsed({ dir, user: 'alice@example.com' })).length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('advisory is pure and detects used windows and expiry', () => {
  assert.equal(hasWindowsUsed([{ used: 0 }, { used: 1 }]), true);
  const now = new Date('2026-01-01T00:00:00Z');
  const expires = new Date('2026-01-01T01:00:00Z');
  assert.equal(computeResetAdvisoryTime(expires, now, 30), '2026-01-01T00:30:00.000Z');
  assert.equal(evaluateExpiringResetAdvisory({ now, expiresAt: expires, windows: [{ used: 2 }], cardId: 'c1' }).shouldAdvise, false);
  assert.equal(evaluateExpiringResetAdvisory({ now: new Date('2026-01-01T00:40:00Z'), expiresAt: expires, windows: [{ used: 2 }], cardId: 'c1' }).shouldAdvise, true);
});

test('automatic production boundaries never import or call consume', async () => {
  for (const root of ['daemon', 'lib']) {
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(path);
        else if (entry.name.endsWith('.mjs') && !path.endsWith('codex-reset-consume.mjs') &&
                 path !== 'daemon/codex-manual-rpc.mjs' && !path.endsWith('.test.mjs')) {
          const text = await readFile(path, 'utf8');
          assert.doesNotMatch(text, /codex-reset-consume\.mjs/);
          assert.doesNotMatch(text, /consumeCodexResetCard\s*\(/);
        }
      }
    }
  }
});

test('magpie codex_resets_test.go:ResetOutcome.Text handles plural windows', () => {
  assert.equal(formatResetOutcomeText({ code: 'reset', windows: 0 }), '0 windows started again');
  assert.equal(formatResetOutcomeText({ code: 'already_used' }), 'that reset was already used');
  assert.equal(formatResetOutcomeText({ code: 'none_in_days' }), 'no reset has the days left set for one used by itself, so none was used');
});

test('magpie codex_resets_test.go:newRedeemID creates UUID v4 keys', () => {
  assert.match(newRedeemId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('magpie codex_resets_test.go:UseCodexResetCard chooses the soonest available card', () => {
  assert.equal(selectResetCard([
    { id: 'late', status: 'available', until: '2030-01-01T00:00:00Z' },
    { id: 'soon', status: 'available', until: '2027-01-01T00:00:00Z' },
    { id: 'used', status: 'redeemed', until: '2026-01-01T00:00:00Z' },
  ]).id, 'soon');
  assert.equal(selectResetCard([{ id: 'late', status: 'available' }], 'late').id, 'late');
});

test('magpie codex_resets_test.go:consumeCodexReset refuses missing credentials', async () => {
  await assert.rejects(() => postConsumeCodexReset({ confirm: true, creditId: 'c1', fetchImpl: async () => ({ ok: true, json: async () => ({ code: 'reset' }) }) }), /RESET_AUTH_REQUIRED/);
});

test('magpie codex_resets_test.go:consumeCodexReset sends idempotent POST body', async () => {
  let request;
  const out = await postConsumeCodexReset({ accessToken: 'tok', accountId: 'acct', creditId: 'c1', confirm: true, baseUrl: 'https://example.test', fetchImpl: async (url, init) => { request = { url, init }; return { ok: true, json: async () => ({ code: 'reset', windows_reset: 2 }) }; } });
  assert.equal(out.windows, 2);
  assert.equal(request.init.method, 'POST');
  assert.equal(JSON.parse(request.init.body).credit_id, 'c1');
  assert.match(JSON.parse(request.init.body).redeem_request_id, /^[0-9a-f-]{36}$/);
});

test('magpie codex_resets_used_test.go:noteResetUsed ignores non-reset outcomes', async () => {
  const dir = await makeResetAuditDir();
  try {
    await noteResetUsed({ user: 'alice@example.com', why: 'hand', code: 'no_credit' }, { dir });
    assert.deepEqual(await readResetsUsed({ dir }), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('magpie codex_resets_used_test.go:listResetsUsed shows newest five', async () => {
  const dir = await makeResetAuditDir();
  try {
    for (let i = 0; i < 7; i++) await noteResetUsed({ user: 'bob@example.com', why: 'hand', code: 'reset', windows: i }, { dir });
    const rows = await listResetsUsed({ dir, user: 'bob@example.com' });
    assert.equal(rows.length, 5);
    assert.equal(rows[0].windows, 6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('magpie codex_expiring_test.go:resetLead defaults invalid values', () => {
  assert.equal(resetLeadMinutes(-1), 30);
  assert.equal(resetLeadMinutes(15), 15);
  assert.equal(resetExpiryNear(30), 60 * 60_000);
});

test('magpie codex_expiring_test.go:expiringResetSpent waits until the lead', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  assert.equal(expiringResetSpent('2026-01-01T01:00:00Z', now, false, null, 30), '2026-01-01T00:30:00.000Z');
  assert.equal(expiringResetSpent('2025-12-31T23:00:00Z', now), null);
});

test('magpie codex_expiring_test.go:expiringResetSpent spends a stopped account now', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  assert.equal(expiringResetSpent('2026-01-01T01:00:00Z', now, true, '2026-01-01T01:00:00Z'), '2026-01-01T00:00:00.000Z');
});

test('magpie codex_expiring_test.go:spendExpiringNow picks the checked card', () => {
  const result = spendExpiringNow([{ used: 10 }], [{ id: 'late', until: '2026-01-01T02:00:00Z' }, { id: 'soon', until: '2026-01-01T01:00:00Z' }], new Date('2026-01-01T00:40:00Z'));
  assert.deepEqual(result, { cardId: 'soon', ok: true });
});

test('magpie codex_autoreset_test.go:weekUsedUp requires a future weekly reset', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  assert.equal(isWeekUsedUp([{ used: 100, label: 'weekly' }]), true);
  assert.equal(findWeekUsedUpResetAt([{ used: 100, label: 'weekly', resetsAt: '2026-01-02T00:00:00Z' }], now), '2026-01-02T00:00:00.000Z');
  assert.equal(findWeekUsedUpResetAt([{ used: 100, label: 'weekly', resetsAt: '2025-12-31T00:00:00Z' }], now), null);
});

test('magpie codex_autoreset_test.go:ResetCredits.anyInDays handles never-expiring cards', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  assert.equal(hasResetCardInDays([{ id: 'never' }], now, 1), true);
  assert.equal(hasResetCardInDays([{ until: '2026-01-03T00:00:00Z' }], now, 1), false);
  assert.equal(resetInDays('2026-01-01T12:00:00Z', now, 1), true);
});

test('C39 manual-only guard refuses automatic reasons', async () => {
  await assert.rejects(() => consumeCodexResetCard({ accessToken: 'tok', accountId: 'acct', cards: [{ id: 'c1', status: 'available' }] }, { confirm: true, why: 'week', recheck: false }), /RESET_MANUAL_ONLY/);
});

test('invariant [egress] reset API rejects managed non-Super callers before network access', async () => {
  for (const LOOM_ROLE of ['worker', 'leader', 'auditor']) {
    await assert.rejects(() => consumeCodexResetCard({ cards: [{ id: 'selected' }], accessToken: 'fixture' }, {
      confirm: true, env: { LOOM_ROLE }, fetchImpl: () => assert.fail('unauthorized egress'),
    }), { code: 'forbidden' });
  }
});

test('invariant [persistence] reset audit records an uncertain POST and a provider decline', async t => {
  const dir = await makeResetAuditDir();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const expiresAt = '2030-01-01T00:00:00.000Z';
  const input = { accessToken: 'fixture-token', user: 'alice@example.com', cards: [{ id: 'chosen', expiresAt }] };
  const options = { confirm: true, cardId: 'chosen', recheck: false, auditDir: dir, env: { LOOM_ROLE: 'super' } };
  await assert.rejects(consumeCodexResetCard(input, { ...options, fetchImpl: async () => { throw new Error('fixture-token'); } }));
  await consumeCodexResetCard({ ...input, cards: [{ id: 'other', expiresAt }] }, { ...options, cardId: 'other',
    fetchImpl: async () => new Response('{"code":"nothing_to_reset"}') });
  const rows = await readResetsUsed({ dir });
  assert.deepEqual(rows.map(row => [row.cardId, row.expiresAt, row.user, row.callerRole, row.code]), [
    ['chosen', expiresAt, 'a***@example.com', 'super', 'unknown'], ['other', expiresAt, 'a***@example.com', 'super', 'nothing_to_reset'],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /fixture-token/);
});

test('C39 stale card guard verifies availability before POST', async () => {
  const methods = [];
  await assert.rejects(() => consumeCodexResetCard({ accessToken: 'tok', accountId: 'acct', cards: [{ id: 'c1', status: 'available' }] }, {
    confirm: true,
    cardId: 'c1',
    baseUrl: 'https://example.test',
    fetchImpl: async (_url, init) => { methods.push(init.method); return { ok: true, json: async () => ({ credits: [] }) }; },
  }), /RESET_CREDIT_UNAVAILABLE/);
  assert.deepEqual(methods, ['GET']);
});

test('invariant [egress] reset rejects changed credit and audits the cancellation', async t => {
  const auditDir = await makeResetAuditDir();
  t.after(() => rm(auditDir, { recursive: true, force: true }));
  const input = { accessToken: 'fixture-token', cards: [{ id: 'chosen', expiresAt: '2030-01-01T00:00:00.000Z' }] };
  const calls = [];
  await assert.rejects(consumeCodexResetCard(input, { confirm: true, cardId: 'chosen', auditDir,
    fetchImpl: async (_, init) => {
      calls.push(init.method);
      return new Response(JSON.stringify(init.method === 'GET' ? { credits: [
        { id: 'chosen', status: 'available', expires_at: '2031-01-01T00:00:00.000Z' },
      ] } : { code: 'reset' }));
    },
  }), { code: 'reset-credit-changed' });
  assert.deepEqual(calls, ['GET']);
  assert.equal((await readResetsUsed({ dir: auditDir })).at(-1).code, 'failure');
});

test('invariant [idempotency] uncertain Codex reset cannot be submitted again', async t => {
  const auditDir = await makeResetAuditDir();
  t.after(() => rm(auditDir, { recursive: true, force: true }));
  const input = { accessToken: 'fixture-token', accountId: 'active', cards: [{ id: 'chosen' }] };
  let posts = 0;
  const options = { confirm: true, cardId: 'chosen', auditDir, recheck: false,
    fetchImpl: async () => { posts++; throw new Error('fixture timeout'); } };
  await assert.rejects(consumeCodexResetCard(input, options), { code: 'reset-outcome-unknown' });
  await assert.rejects(consumeCodexResetCard(input, options), { code: 'reset-already-submitted' });
  assert.equal(posts, 1);
});

test('magpie quota_cli.go:resetsCell renders zero cards without a write', async () => {
  const { formatResetCardsCell } = await import('../../cli/accounts.mjs');
  assert.equal(formatResetCardsCell({ availableCount: 0 }), '重置卡 0 张');
});

test('magpie quota_cli.go:printResetsUsed renders masked audit rows', async () => {
  const { formatResetsUsedLines } = await import('../../cli/accounts.mjs');
  assert.deepEqual(formatResetsUsedLines([{ user: 'a***@example.com', at: '2026-01-01T00:00:00Z', why: 'hand', windows: 2 }]), ['a***@example.com · 2026-01-01T00:00:00Z · hand · 2 windows']);
});

test('C39 preview redacts email and never exposes token-like fields', async () => {
  const result = await previewCodexResetConsume({ user: 'alice@example.com', accessToken: 'secret', cards: [{ id: 'c1', until: null }] });
  assert.equal(result.user, 'a***');
  assert.equal(Object.hasOwn(result, 'accessToken'), false);
});

test('C39 unavailable card returns no_credit without a POST', async t => {
  const auditDir = await makeResetAuditDir();
  t.after(() => rm(auditDir, { recursive: true, force: true }));
  let called = false;
  const result = await consumeCodexResetCard({ accessToken: 'tok', accountId: 'acct', cards: [] }, {
    confirm: true, cardId: 'c1', auditDir, fetchImpl: async () => { called = true; },
  });
  assert.deepEqual(result, { code: 'no_credit', windows: 0 });
  assert.equal(called, false);
});

test('C39 POST errors preserve the server status', async () => {
  await assert.rejects(() => postConsumeCodexReset({ accessToken: 'tok', creditId: 'c1', confirm: true, fetchImpl: async () => ({ ok: false, status: 409 }) }), /HTTP 409/);
});

test('magpie codex_expiring_test.go:advisory does not advise after expiry', () => {
  const result = evaluateExpiringResetAdvisory({ now: new Date('2026-01-01T02:00:00Z'), expiresAt: '2026-01-01T01:00:00Z', windows: [{ used: 100 }] });
  assert.equal(result.shouldAdvise, false);
  assert.equal(result.suggestedCommand, null);
});
