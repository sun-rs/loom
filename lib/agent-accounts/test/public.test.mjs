import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as api from '../index.mjs';

const { collect, formatView, readSnapshot, refresh } = api;
const fixtures = JSON.parse(readFileSync(new URL('../daemon/account-refresh/fixtures/b-class-responses.json', import.meta.url)));
const claude = JSON.parse(readFileSync(new URL('../adapters/accounts/fixtures/claude-passive.json', import.meta.url)));
const rollout = readFileSync(new URL('../adapters/accounts/fixtures/codex-rollout.jsonl', import.meta.url), 'utf8');
const agy = JSON.parse(readFileSync(new URL('../adapters/accounts/fixtures/agy-statusline-1.5.18.json', import.meta.url)));
const start = Date.parse(fixtures.recordedAt);
const HOUR = 60 * 60_000;

function storage(t, now = start) {
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-accounts-public-'));
  t.after(() => rmSync(storageDir, { recursive: true, force: true }));
  return { storageDir, now };
}

function agyRunner({ args }, payload = fixtures.agy.usageJson) {
  return { code: 0, stdout: args.includes('--version') ? fixtures.versions.agy : JSON.stringify(payload) };
}

test('the package exports four functions and passive reads leave storage untouched', t => {
  assert.deepEqual(Object.keys(api), ['collect', 'formatView', 'readSnapshot', 'refresh']);
  const options = storage(t);
  const view = formatView(readSnapshot(options), options);
  assert.deepEqual(view.accounts.map(row => row.cli), ['codex', 'claude', 'agy', 'opencode']);
  assert.ok(view.accounts.every(row => row.unknownReason === '无快照'));
  assert.deepEqual(readdirSync(options.storageDir), []);
});

test('only a bound Codex rollout is accepted; foreign and untimed replay rows leave the store unchanged', async t => {
  const options = storage(t);
  const sessionId = 'fixture-session';
  const context = { sessionId, startedAt: Date.parse('2026-11-25T00:00:00Z'), cwd: '/synthetic' };
  const meta = JSON.stringify({ type: 'session_meta', payload: { id: sessionId, cwd: context.cwd, cli_version: '0.172.0' } });
  const request = { kind: 'transcript', provider: 'codex', payload: meta + '\n' + rollout, context };
  const wrong = await collect({ ...request, context: { ...context, sessionId: 'other-session' } }, options);
  assert.deepEqual(wrong.observations, []);
  assert.deepEqual(readSnapshot(options).snapshots, []);
  const actual = await collect(request, options);
  assert.ok(actual.observations.some(row => row.window_minutes === 300 || row.window_minutes === 10080));
  assert.ok(readSnapshot(options).accounts[0].windows.length > 0);
  assert.doesNotMatch(JSON.stringify(actual), /account_ref|session_id|fixture-session/);
});

test('Claude headless and agy statusline observations reach the same offline snapshot and view', async t => {
  const options = storage(t);
  const context = { observedAt: start };
  await Promise.all([
    collect({ kind: 'claude-headless', payload: claude.headlessEvent, context }, options),
    collect({ kind: 'agy-statusline', payload: JSON.stringify(agy), context: { ...context, cliVersion: '1.5.18' } }, options),
  ]);
  const snapshot = readSnapshot(options);
  assert.ok(snapshot.snapshots.some(row => row.cli === 'claude'));
  assert.ok(snapshot.snapshots.some(row => row.cli === 'agy'));
  assert.equal(snapshot.diagnostics.length, 0);
  assert.match(formatView(snapshot, { ...options, format: 'text' }), /agy.*Gemini/);
});

test('bound Codex push projects only once at the first recorded receipt time', async t => {
  const options = storage(t);
  const push = JSON.parse(readFileSync(new URL('../adapters/accounts/fixtures/codex-app-server-push.json', import.meta.url)));
  const context = { observedAt: start, accountRef: 'bound-codex', sequence: 1, cliVersion: '0.172.0' };
  const request = { kind: 'codex-app-server-push', payload: push, context };
  await Promise.all([collect(request, options), collect(request, options)]);
  const snapshot = readSnapshot(options);
  assert.equal(snapshot.snapshots.length, 2);
  assert.ok(snapshot.snapshots.every(row => row.observed_at === new Date(start).toISOString()));
  assert.doesNotMatch(JSON.stringify(snapshot), /bound-codex/);
});

test('invariant [persistence] old snapshot shape is readable and corrupt stores survive write attempts', async t => {
  const options = storage(t);
  const file = join(options.storageDir, 'accounts.json');
  const old = {
    version: 1, pending_warnings: [], snapshots: [{
      cli: 'codex', account_ref: 'legacy-ref', masked_account: 'c***@example.com', expires_at: start - HOUR,
      active: false, source: 'codex-rollout', observed_at: start - 3 * HOUR,
      limit_id: 'codex', bucket: 'primary', used_percent: 67, window_minutes: 10080, resets_at: start - HOUR,
    }],
  };
  writeFileSync(file, JSON.stringify(old));
  const [account] = formatView(readSnapshot(options), options).accounts;
  assert.equal(account.expired, true);
  assert.equal(account.active, false);
  assert.equal(account.windows[0].stale, true);
  assert.equal(account.windows[0].usedPercent, 67);
  assert.equal(account.windows[0].observedAt, new Date(start - 3 * HOUR).toISOString());
  assert.doesNotMatch(JSON.stringify(account), /legacy-ref/);
  writeFileSync(file, '{truncated');
  assert.equal(readSnapshot(options).snapshotUnavailable, true);
  await assert.rejects(collect({ kind: 'observations', payload: old.snapshots }, options), SyntaxError);
  assert.equal(readFileSync(file, 'utf8'), '{truncated');
});

test('invariant [persistence] a mismatched refresh preserves prior usage and marks the affected account', async t => {
  let at = start;
  const options = { ...storage(t), now: () => at, providers: [{ provider: 'agy', accountRef: 'fixture-agy' }] };
  await refresh({ ...options, runner: agyRunner });
  const original = readSnapshot(options);
  assert.ok(original.snapshots.length);
  at += 1_000;
  const result = await refresh({
    ...options, force: true, providers: [{ ...options.providers[0], expectedIdentity: 'new-login' }], runner: agyRunner,
  });
  assert.equal(result.outcomes.agy.reason, 'account-mismatch');
  assert.deepEqual(result.snapshots.map(row => [row.used_percent, row.observed_at]),
    original.snapshots.map(row => [row.used_percent, row.observed_at]));
  assert.equal(formatView(readSnapshot(options), options).accounts.find(row => row.cli === 'agy').accountMismatch, true);
  at += 1_000;
  const recovered = await refresh({ ...options, force: true, runner: agyRunner });
  assert.equal(formatView(recovered, options).accounts.find(row => row.cli === 'agy').accountMismatch, undefined);
});

test('invariant [retry] automatic refresh defaults off, skips fresh data, and backs off 15m to 4h', async t => {
  let at = start;
  let attempts = 0;
  const options = { ...storage(t), now: () => at, mode: 'auto', providers: ['agy'], runner: ({ args }) => {
    if (args.includes('--version')) return agyRunner({ args });
    attempts++;
    throw new Error('synthetic probe failure');
  } };
  const disabled = await refresh(options);
  assert.equal(disabled.outcomes.agy.status, 'disabled');
  assert.equal(attempts, 0);
  assert.deepEqual(readdirSync(options.storageDir), []);
  const enabled = { ...options, autoRefresh: true };
  await collect({ kind: 'agy-statusline', payload: agy, context: { observedAt: at, cliVersion: '1.5.18' } }, options);
  assert.equal((await refresh(enabled)).outcomes.agy.status, 'fresh');
  at += 15 * 60_000;
  for (const minutes of [15, 30, 60, 120, 240, 240]) {
    assert.equal((await refresh(enabled)).outcomes.agy.status, 'error');
    const count = attempts;
    const deferred = (await refresh(enabled)).outcomes.agy;
    assert.equal(deferred.retryAt - at, minutes * 60_000);
    assert.equal(deferred.status, 'backoff');
    assert.equal(attempts, count);
    at += minutes * 60_000;
  }
  assert.equal(attempts, 6);
  assert.equal((await refresh({ ...options, mode: 'manual', force: true, runner: agyRunner })).outcomes.agy.status, 'ok');
  assert.equal((await refresh(enabled)).outcomes.agy.status, 'fresh');
});

test('automatic refresh leaves live quota-wait and auth-expired incidents in place', async t => {
  const options = { ...storage(t), mode: 'auto', autoRefresh: true, providers: ['codex', 'agy'] };
  await collect({ kind: 'incident', payload: [
    { cli: 'codex', account_ref: 'c', status: 'quota-wait', observed_at: start, resets_at: start + HOUR },
    { cli: 'agy', account_ref: 'a', status: 'auth-expired', observed_at: start },
  ] }, options);
  const result = await refresh({ ...options, runner: () => assert.fail('live incident should skip probing') });
  assert.deepEqual(Object.values(result.outcomes).map(row => row.reason), ['live-incident', 'live-incident']);
  assert.deepEqual(result.accounts.map(account => account.status).sort(), ['auth-expired', 'quota-wait']);
});

test('invariant [persistence] billed usage from a later profile halts the provider across stores sharing a lock directory', async t => {
  const first = storage(t);
  const second = storage(t);
  const calls = [];
  const notices = [];
  const options = { ...first, lockDir: join(first.storageDir, 'shared-locks'), onHalted: event => notices.push(event) };
  const providers = ['one', 'two', 'three'].map(accountRef => ({ provider: 'agy', accountRef }));
  const result = await refresh({ ...options, providers, runner: request => {
    if (request.args.includes('/usage')) calls.push(request.accountRef);
    return agyRunner(request, request.accountRef === 'two' ? { ...fixtures.agy.usageJson, num_turns: 1 } : fixtures.agy.usageJson);
  } });
  assert.deepEqual(calls, ['one', 'two']);
  assert.deepEqual(Object.values(result.outcomes).map(row => row.status), ['ok', 'unsupported', 'halted']);
  const next = await refresh({ ...options, ...second, providers: ['agy'], force: true, runner: () => assert.fail('halted') });
  assert.equal(next.outcomes.agy.status, 'halted');
  assert.equal(notices.length, 1);
});

test('invariant [retry] cancellation aborts one injected attempt and keeps the previous snapshot', async t => {
  const options = { ...storage(t), providers: ['agy'], force: true };
  const saved = await refresh({ ...options, runner: agyRunner });
  const controller = new AbortController();
  let attempts = 0;
  const cancelled = await refresh({
    ...options, signal: controller.signal,
    runner: ({ signal }) => {
      attempts++;
      controller.abort();
      assert.ok(signal.aborted);
      return Promise.resolve({ code: 1, stdout: '' });
    },
  });
  assert.equal(cancelled.outcomes.agy.reason, 'refresh-cancelled');
  assert.equal(attempts, 1);
  assert.deepEqual(cancelled.snapshots, saved.snapshots);
});

test('D2=A: refresh skips inactive archived Codex accounts with zero runner and transport calls', async t => {
  const options = storage(t);
  const never = () => assert.fail('inactive profile crossed adapter boundary');
  const result = await refresh({
    ...options, providers: [{ provider: 'codex', direct: true, active: false, accountRef: 'archived' }],
    runner: never, transport: never,
  });
  assert.equal(result.outcomes.codex.reason, 'inactive-codex-archived');
  assert.deepEqual(result.snapshots, []);
});

test('invariant [egress] selecting one provider never invokes unselected adapters, and unknown providers fail before I/O', async t => {
  const options = storage(t);
  await assert.rejects(refresh({ ...options, providers: ['invalid-provider'], runner: () => assert.fail() }), /Unknown account provider/);
  assert.deepEqual(readdirSync(options.storageDir), []);
  const selected = [];
  const result = await refresh({ ...options, providers: ['agy', 'agy'], runner: request => {
    selected.push(request.provider);
    return agyRunner(request);
  } });
  assert.deepEqual(selected, ['agy', 'agy']);
  assert.deepEqual(Object.keys(result.outcomes), ['agy']);
  assert.ok(readSnapshot(options).snapshots.every(row => row.cli === 'agy'));
});

test('invariant [persistence] billed evidence imported through collect halts later refresh without replacing the snapshot', async t => {
  const options = storage(t);
  const notices = [];
  const onHalted = event => notices.push(event);
  const saved = await refresh({ ...options, providers: ['agy'], runner: agyRunner });
  const request = {
    kind: 'probe', provider: 'agy', payload: {
      version: fixtures.versions.agy, usage: { ...fixtures.agy.usageJson, num_turns: 1 },
    },
  };
  const results = await Promise.all([collect(request, { ...options, onHalted }), collect(request, { ...options, onHalted })]);
  assert.ok(results.every(result => result.outcome.reason === 'billed-usage-detected'));
  const halted = await refresh({ ...options, providers: ['agy'], force: true, runner: () => assert.fail('halt was lost') });
  assert.equal(halted.outcomes.agy.status, 'halted');
  assert.deepEqual(halted.snapshots, saved.snapshots);
  assert.equal(notices.length, 1);
});
