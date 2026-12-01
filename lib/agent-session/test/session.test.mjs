import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { CLIS, CODEX_MODEL, createSessionManager } from '../index.mjs';
import { projectNative } from '../lib/native-evidence.mjs';
import { headlessOptions, launchEnvironment, nativeId, tuiSpec } from '../lib/providers.mjs';
import { command } from '../lib/system.mjs';
import { parseArgs, runAcceptance } from '../scripts/live-accept.mjs';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const fixtureUrl = name => new URL('../fixtures/' + name, import.meta.url);
const replay = JSON.parse(await readFile(fixtureUrl('replay.json'), 'utf8'));

function env(t, key, value) {
  const original = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
}

async function setup(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'agent-session-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fakeConfig = join(root, 'mock-config');
  const agyDataDir = join(root, 'agy-data');
  await mkdir(fakeConfig);
  await mkdir(agyDataDir);
  env(t, 'AGENT_SESSION_TEST_ROOT', root);
  env(t, 'AGENT_SESSION_TEST_PROJECTION', join(packageDir, 'lib/native-evidence.mjs'));
  env(t, 'CLAUDE_CONFIG_DIR', fakeConfig);
  const binaries = {};
  for (const [source, names] of [['tty.mjs', ['hc', 'herdr']], ['vendor.mjs', CLIS.filter(cli => cli !== 'claude')]]) {
    const fixture = await readFile(fixtureUrl(source), 'utf8');
    if (source === 'vendor.mjs') await writeFile(join(root, source), fixture);
    for (const name of names) {
      const path = join(root, 'mock-' + name);
      await writeFile(path, '#!' + process.execPath + '\n' + fixture);
      await chmod(path, 0o700);
      binaries[name] = path;
    }
  }
  const probeCalls = [];
  const agyProbeRun = async (path, args, options) => {
    probeCalls.push(args.at(-1));
    assert.match(path, /\/sandbox-exec$/);
    assert.match(args[1], /\(deny default\)/);
    assert.match(args[1], /\(deny network\*\)/);
    assert.match(args[1], /\(literal "\/"\)/);
    assert.match(args[1], /\(allow network-bind \(local ip "localhost:\*"\)\)/);
    assert.match(args[1], /\(allow network-inbound \(local ip "localhost:\*"\)\)/);
    assert.doesNotMatch(args[1], /allow network-outbound/);
    assert.equal(options.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
    assert.equal(options.env.HOME, options.cwd);
    assert.notEqual(options.env.ANTIGRAVITY_APP_DATA_DIR, agyDataDir);
    if (args.at(-1) === '--version') return { code: 0, stdout: replay.storage.version, stderr: '' };
    return { code: 1, stdout: '', stderr: replay.storage.diagnostic };
  };
  const accounts = join(root, 'identities.json');
  const accountEvidence = async (agyAccount = 'hevroncandler434', observedAt = new Date().toISOString()) => {
    await writeFile(accounts, JSON.stringify(Object.fromEntries(CLIS.map(cli => [
      cli, { account: cli === 'agy' ? agyAccount : 'fixture-user', observedAt, ...(cli === 'agy' && { dataDir: agyDataDir }) },
    ]))));
  };
  await accountEvidence();
  return {
    root, accounts, agyDataDir, accountEvidence, probeCalls,
    paths: ['--space', 'space-test', '--tab', 'tab-test', '--agy-data-dir', agyDataDir, '--account-evidence', accounts],
    config: {
      scratchRoot: root,
      manager: { binaries, agyProbeRun, oarFixture: fixtureUrl('oar.mjs').href, startupTimeout: 5000, closeTimeout: 900 },
    },
  };
}

test('recorded shapes project the native IDs and AGY status fields', () => {
  assert.deepEqual(projectNative('codex', replay.codex), {
    sessionId: replay.codex.session_id, cwd: '/fixture/work', account: null,
  });
  assert.equal(projectNative('codex', { ...replay.codex, source: 'compact' }), null);
  assert.deepEqual(projectNative('agy', replay.agy), {
    sessionId: replay.agy.session_id, cwd: '/fixture/work', account: null, agent_state: 'idle', task_count: 2,
  });
  assert.equal(projectNative('agy', { ...replay.agy, task_count: undefined }).task_count, 0);
});

test('all five providers exercise identity, resume and both close modes on both channels', async t => {
  const fixture = await setup(t);
  const report = await runAcceptance(fixture.paths, fixture.config);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.cases.length, 10);
  assert.equal(report.ok, true, JSON.stringify(report.cases.filter(row => row.status !== 'passed')));
  for (const row of report.cases) {
    assert.equal(row.steps.open.sessionId, row.steps.resume.sessionId);
    assert.notEqual(row.steps.open.hcAddress ?? row.steps.open.oarId, row.steps.resume.hcAddress ?? row.steps.resume.oarId);
    assert.deepEqual(row.steps.verifyIdentity, { ok: true, sessionId: 'match', cwd: 'match', account: 'match',
      accountSource: 'observer', differences: [] });
    assert.equal(row.steps.gracefulClose.forced, false);
    assert.equal(row.steps.forceClose.forced, true);
    assert.deepEqual(row.steps.processCheck.remainingPids, []);
    if (row.cli === 'codex') assert.equal(row.steps.open.model, CODEX_MODEL);
  }
  assert.deepEqual(fixture.probeCalls, ['--version', 'models']);
  const panes = JSON.parse(await readFile(join(fixture.root, 'panes.json'), 'utf8'));
  const codex = report.cases.find(row => row.cli === 'codex' && row.channel === 'tui');
  const kimi = report.cases.find(row => row.cli === 'kimi' && row.channel === 'tui');
  const codexPane = panes.find(row => row.address === codex.steps.open.hcAddress);
  assert.equal(codexPane.finishCommand, 'keys');
  assert.deepEqual(codexPane.finishKeys, ['ctrl+d']);
  assert.equal(panes.find(row => row.address === kimi.steps.open.hcAddress).promptCommand, 'send');
  assert.equal((await readdir(fixture.root)).some(file => file.startsWith('.accept-')), false);
});

test('nonmatching, stale and absent AGY account evidence stop before the storage probe or launch', async t => {
  const fixture = await setup(t);
  const args = ['--cli', 'agy', ...fixture.paths];
  for (const [account, observedAt, reason] of [
    ['somebody-else', new Date().toISOString(), 'agy-account-mismatch'],
    ['hevroncandler434', '2020-01-01T00:00:00Z', 'agy-account-unconfirmed'],
    ['', new Date().toISOString(), 'agy-account-unconfirmed'],
  ]) {
    await fixture.accountEvidence(account, observedAt);
    const report = await runAcceptance(args, fixture.config);
    assert.equal(report.ok, false);
    assert.ok(report.cases.every(row => row.status === 'blocked' && row.reason === reason && !Object.keys(row.steps).length));
  }
  assert.deepEqual(fixture.probeCalls, []);
  assert.equal((await readdir(fixture.root)).includes('panes.json'), false);
});

test('unknown storage diagnostics stop AGY before its conversation starts', async t => {
  const fixture = await setup(t);
  const { agyProbeRun } = fixture.config.manager;
  fixture.config.manager.agyProbeRun = async (...args) => {
    const reply = await agyProbeRun(...args);
    return { ...reply, stderr: 'storage information unavailable' };
  };
  const report = await runAcceptance(['--cli', 'agy', '--channel', 'headless', ...fixture.paths], fixture.config);
  assert.equal(report.cases[0].reason, 'agy-file-storage-unconfirmed');
  assert.deepEqual(report.cases[0].steps, {});
});

test('fresh AGY identity is checked again after storage preflight', async t => {
  const fixture = await setup(t);
  const { agyProbeRun } = fixture.config.manager;
  fixture.config.manager.agyProbeRun = async (...args) => {
    const result = await agyProbeRun(...args);
    if (args[1].at(-1) === 'models') await fixture.accountEvidence('changed');
    return result;
  };
  const report = await runAcceptance(['--cli', 'agy', '--channel', 'tui', ...fixture.paths], fixture.config);
  assert.equal(report.cases[0].reason, 'agy-account-mismatch');
  assert.ok(report.cases[0].steps.agyProbe.fileStorage);
  assert.equal((await readdir(fixture.root)).includes('panes.json'), false);
});

test('exact model validation on module and acceptance entry points', async () => {
  for (const model of ['free', 'luna', CODEX_MODEL + '-free', 'default']) {
    assert.throws(() => parseArgs(['--channel', 'headless', '--codex-model', model]), { code: 'codex-model-forbidden' });
    await assert.rejects(createSessionManager().open({ cli: 'codex', model }), { code: 'codex-model-forbidden' });
  }
});

test('AGY uses the slot private home in both channels', () => {
  const agyDataDir = '/fixture/slot/.gemini/antigravity-cli';
  const options = { cli: 'agy', binary: '/fixture/agy', cwd: '/fixture/work', agyDataDir };
  assert.equal(launchEnvironment('agy', options.binary, agyDataDir).HOME, '/fixture/slot');
  assert.equal(headlessOptions(options).env.HOME, '/fixture/slot');
  assert.ok(tuiSpec(options, '/fixture/state').argv.includes('HOME=/fixture/slot'));
  assert.equal(headlessOptions({ ...options, model: 'Gemini 4 Neon' }).model, 'gemini-4-neon');
});

test('AGY native Gmail account and the approved slot username identify the same account', async t => {
  const fixture = await setup(t);
  env(t, 'AGENT_SESSION_TEST_AGY_EMAIL', 'hevroncandler434@gmail.com');
  const report = await runAcceptance(['--cli', 'agy', '--channel', 'tui', ...fixture.paths], fixture.config);
  const [row] = report.cases;
  assert.equal(row.steps.openIdentity.accountSource, 'native-session');
  assert.equal(row.steps.openIdentity.account, 'match');
  assert.equal(row.steps.verifyIdentity.account, 'match');
});

test('an AGY native account mismatch stops resume and the remaining AGY channel', async t => {
  const fixture = await setup(t);
  env(t, 'AGENT_SESSION_TEST_AGY_EMAIL', 'different-account@gmail.com');
  const report = await runAcceptance(['--cli', 'agy', ...fixture.paths], fixture.config);
  const [tui, headless] = report.cases;
  assert.equal(tui.status, 'blocked');
  assert.equal(tui.reason, 'agy-account-mismatch');
  assert.equal(tui.steps.resume, undefined);
  assert.equal(tui.steps.recoveryClose.closed, true);
  assert.equal(headless.status, 'blocked');
  assert.equal(headless.reason, 'agy-account-mismatch');
  assert.deepEqual(headless.steps, {});
});

test('OpenCode v2 selects its model in the full TUI through inline config', () => {
  const options = { cli: 'opencode', binary: '/fixture/opencode', model: 'aihubmix/deepseek-v4.1-flash' };
  const { argv } = tuiSpec(options, '/fixture/state', ['--standalone']);
  assert.ok(argv.includes('OPENCODE_CONFIG_CONTENT={"model":"aihubmix/deepseek-v4.1-flash"}'));
  assert.deepEqual(argv.slice(argv.indexOf(options.binary) + 1), ['--standalone']);
});

test('Kimi accepts the native session ID prefix and forwards explicit workspace trust', t => {
  const id = 'session_186226fd-f8cf-4346-b6b5-f775630a89c9';
  assert.equal(nativeId('kimi', id), id);
  assert.equal(nativeId('codex', id), null);
  env(t, 'KIMI_CODE_TRUST_WORKSPACE', '1');
  const options = { cli: 'kimi', binary: '/fixture/kimi' };
  assert.ok(tuiSpec(options, '/fixture/state').argv.includes('KIMI_CODE_TRUST_WORKSPACE=1'));
});

test('Kimi waits for the native composer before sending the first prompt', async t => {
  const fixture = await setup(t);
  env(t, 'AGENT_SESSION_TEST_KIMI_BOOTING', '1');
  const report = await runAcceptance(['--cli', 'kimi', '--channel', 'tui', ...fixture.paths], fixture.config);
  assert.equal(report.ok, true, JSON.stringify(report.cases));
});

test('live model selection is explicit for Claude, OpenCode and Kimi', () => {
  const args = parseArgs(['--channel', 'headless', '--opencode-model', 'provider/deepseek-v4.1-flash',
    '--kimi-model', 'magpie/deepseek/deepseek-flash']);
  assert.equal(args.models.claude, 'haiku');
  assert.equal(args.models.opencode, 'provider/deepseek-v4.1-flash');
  assert.equal(args.models.kimi, 'magpie/deepseek/deepseek-flash');
  const defaults = parseArgs(['--channel', 'headless']).models;
  assert.equal(defaults.opencode, 'magpie/deepseek/deepseek-flash');
});

test('a TUI prompt echo cannot satisfy the acceptance turn or trigger graceful close', async t => {
  const fixture = await setup(t);
  env(t, 'AGENT_SESSION_TEST_ECHO', '1');
  fixture.config.manager.startupTimeout = 1600;
  const report = await runAcceptance(['--cli', 'codex', '--channel', 'tui', ...fixture.paths], fixture.config);
  const [row] = report.cases;
  assert.equal(row.reason, 'bootstrap-turn-unconfirmed');
  assert.equal(row.steps.gracefulClose, undefined);
  assert.equal(row.steps.recoveryClose.closed, true);
});

test('live acceptance gives native TUI shutdown time to finish before forcing it', async t => {
  const fixture = await setup(t);
  delete fixture.config.manager.closeTimeout;
  env(t, 'AGENT_SESSION_TEST_EXIT_DELAY', '7000');
  const report = await runAcceptance(['--cli', 'codex', '--channel', 'tui', ...fixture.paths], fixture.config);
  assert.equal(report.cases[0].steps.gracefulClose.forced, false);
  assert.deepEqual(report.cases[0].steps.processCheck.remainingPids, []);
});

test('a completed headless turn needs the acceptance reply', async t => {
  const fixture = await setup(t);
  env(t, 'AGENT_SESSION_TEST_WRONG_REPLY', '1');
  const report = await runAcceptance(['--cli', 'codex', '--channel', 'headless', ...fixture.paths], fixture.config);
  assert.equal(report.cases[0].reason, 'bootstrap-turn-unconfirmed');
  assert.equal(report.cases[0].failedStep, 'open');
});

test('account mismatch fails acceptance even when session ID and cwd match', async t => {
  const fixture = await setup(t);
  let reads = 0;
  const now = () => {
    if (++reads === 2) {
      writeFileSync(fixture.accounts, JSON.stringify({
        codex: { account: 'different-account', observedAt: new Date().toISOString() },
      }));
    }
    return Date.now();
  };
  const args = ['--cli', 'codex', '--channel', 'headless', ...fixture.paths];
  const report = await runAcceptance(args, { ...fixture.config, now });
  assert.equal(report.ok, false);
  assert.equal(report.cases[0].reason, 'account-mismatch');
  assert.equal(report.cases[0].steps.verifyIdentity.account, 'mismatch');
  assert.deepEqual(report.cases[0].steps.processCheck.remainingPids, []);
});

test('invariant [idempotency] concurrent resume permits one owner and repeat close returns its receipt', async t => {
  const fixture = await setup(t);
  let account = 'original';
  const manager = createSessionManager({ ...fixture.config.manager, stateDir: fixture.root, observeAccount: () => account });
  const first = await manager.open({ cli: 'codex', channel: 'headless', cwd: fixture.root });
  await assert.rejects(manager.resume(first), { code: 'session-already-open' });
  assert.equal(await manager.close(first), await manager.close(first));
  const results = await Promise.allSettled([manager.resume(first), manager.resume(first)]);
  assert.deepEqual(results.map(item => item.status).sort(), ['fulfilled', 'rejected']);
  const second = results.find(item => item.status === 'fulfilled').value;
  assert.equal(second.sessionId, first.sessionId);
  try {
    account = 'changed';
    const verified = await manager.verifyIdentity(second, { cwd: fixture.agyDataDir });
    assert.equal(verified.ok, false);
    assert.deepEqual(verified.differences, ['cwd', 'account']);
    const accountOnly = await manager.verifyIdentity(second);
    assert.equal(accountOnly.ok, true);
    assert.deepEqual(accountOnly.checks.account, { observed: 'changed', expected: 'original', status: 'mismatch' });
  } finally { await manager.close(second, { mode: 'force' }); }
});

test('invariant [retry] lost TUI start reply recovers and closes the owned terminal', async t => {
  const fixture = await setup(t);
  env(t, 'AGENT_SESSION_TEST_LOST', '1');
  const report = await runAcceptance(['--cli', 'codex', '--channel', 'tui', ...fixture.paths], fixture.config);
  assert.equal(report.cases[0].reason, 'hc-run-failed');
  const [pane] = JSON.parse(await readFile(join(fixture.root, 'panes.json'), 'utf8'));
  assert.equal(pane.state, 'finished');
  assert.equal(pane.finishCommand, 'kill');
  const ps = await command('/bin/ps', ['-p', String(pane.pid), '-o', 'stat=']);
  assert.ok(!ps.stdout.trim() || ps.stdout.trim().startsWith('Z'));
});

test('force fallback reaps a detached descendant after the fake OAR host disposes', async t => {
  const fixture = await setup(t);
  env(t, 'AGENT_SESSION_TEST_ORPHAN', '1');
  const manager = createSessionManager({ ...fixture.config.manager, stateDir: fixture.root });
  const opened = await manager.open({ cli: 'kimi', channel: 'headless', cwd: fixture.root });
  const pid = (await readFile(join(fixture.root, 'oar-pid'), 'utf8')).trim();
  assert.deepEqual(await manager.close(opened), { mode: 'graceful', forced: true, remainingPids: [], closed: true });
  const ps = await command('/bin/ps', ['-p', pid, '-o', 'stat=']);
  assert.ok(!ps.stdout.trim() || ps.stdout.trim().startsWith('Z'));
});
