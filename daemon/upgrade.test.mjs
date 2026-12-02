import assert from 'node:assert/strict';
import { execFile, mkdtempSync, spawn } from '../fixtures/test-process.mjs';
import { anchorUpgradeProcesses } from '../fixtures/upgrade-spawn.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { platforms } from '../holder/assets.mjs';
import { includeReleaseEntry, installManagedCli, managedEnvironment, releaseDigest } from './release.mjs';
import { waitForUpgrade, upgradePendingExit } from '../cli/upgrade.mjs';
import { request } from './rpc.mjs';
import { clientCapability } from './socket-auth.mjs';
import { projectIndex } from '../cli/project.mjs';
import { preparePeerAuth } from './peer-auth.mjs';
import { processCommand, processTable } from './processes.mjs';
import { statusTui } from '../cli/status-tui.mjs';

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const supported = platforms.includes(`${process.platform}-${process.arch}`);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const cliTimeout = args => (args[0] === 'upgrade' && (args.includes('--to') || args.includes('--rollback')) ||
  args.slice(0, 3).join(' ') === 'admin daemon restart') ? 160_000 : 25_000;

async function retryPreflight(probe, pause = delay) {
  for (let attempt = 0;; attempt++) {
    const result = await probe();
    if (result.phase || result.pending) return result;
    const transient = result.error?.code === 'process-enumeration-retry' ||
      result.blockers?.length && result.blockers.every(blocker => blocker.retryable) ||
      result.error?.code === 'not-ready' && result.error.message.startsWith('Some sessions could not be verified.');
    if (!transient || attempt >= 3) return result;
    // All of these results are returned before a handoff has been started.
    await pause(250 * (attempt + 1));
  }
}

function copyRelease(destination, source = root) {
  for (const name of ['adapters', 'bin', 'cli', 'daemon', 'evidence', 'handover', 'holder', 'inbox', 'index', 'lib', 'lint',
    'memory', 'relay', 'runtimes', 'schema', 'tui', 'watch', 'package.json', 'package-lock.json']) {
    const entry = join(source, name);
    // Match the release builder when copying a checkout with the old implementation removed.
    if (name === 'lint' && !existsSync(entry)) continue;
    if (name === 'memory' && !existsSync(entry)) mkdirSync(join(destination, name), { recursive: true });
    else cpSync(entry, join(destination, name), { recursive: true, filter: path => includeReleaseEntry(basename(path)) });
  }
  const skill = join(source, 'skills', 'loom');
  if (existsSync(skill)) {
    cpSync(skill, join(destination, 'skills', 'loom'), { recursive: true });
    mkdirSync(join(destination, 'docs'), { recursive: true });
    cpSync(join(source, 'docs', 'HEADLESS.md'), join(destination, 'docs', 'HEADLESS.md'));
  }
  symlinkSync(join(root, 'node_modules'), join(destination, 'node_modules'));
}

test('release digest detects lint-only changes while preserving the earlier verifier digest', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ldigest-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyRelease(dir);
  const before = releaseDigest(dir);
  const compatible = releaseDigest(dir, { lint: false });
  writeFileSync(join(dir, 'lint', 'project.mjs'), 'export {};\n');
  assert.notEqual(releaseDigest(dir), before);
  assert.equal(releaseDigest(dir, { lint: false }), compatible);
});

test('release self-check lets a pre-pin daemon hand off to a pinned release with managed skills', { skip: !supported }, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lpin-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const candidate = join(dir, 'candidate');
  const legacyNode = join(dir, 'node');
  const project = join(dir, 'p');
  const runtime = join(project, '.project', 'loomd');
  mkdirSync(runtime, { recursive: true });
  copyRelease(candidate);
  copyFileSync(process.execPath, legacyNode);

  // The pre-pin verifier hashes the release sources and holder, with no managed skills.
  const roles = join(candidate, 'skills', 'loom', 'roles');
  renameSync(roles, join(dir, 'roles'));
  const legacyReleaseDigest = releaseDigest(candidate, { lint: false });
  renameSync(join(dir, 'roles'), roles);
  const fullReleaseDigest = releaseDigest(candidate);
  assert.notEqual(fullReleaseDigest, legacyReleaseDigest);

  const { stdout } = await exec(legacyNode, [join(candidate, 'bin', 'loomd'), '--self-check'], { cwd: candidate });
  const build = JSON.parse(stdout);
  assert.equal(build.node, process.versions.node);
  assert.equal(build.legacyNodeRuntime.path, legacyNode);
  assert.equal(build.nodeRuntime.path, process.execPath);
  assert.equal(build.digest, releaseDigest(candidate, { legacy: true }));
  assert.equal(build.releaseDigest, legacyReleaseDigest);
  assert.equal(build.fullReleaseDigest, releaseDigest(candidate, { lint: false }));
  assert.equal(build.lintReleaseDigest, fullReleaseDigest);

  const id = randomUUID();
  const target = { ...build, id: legacyReleaseDigest, digest: legacyReleaseDigest };
  const owner = (await processTable([process.pid])).get(process.pid);
  assert.ok(owner);
  writeFileSync(join(runtime, `upgrade-${id}.owner.json`), JSON.stringify(owner));
  writeFileSync(join(runtime, 'upgrade.json'), JSON.stringify({ id, phase: 'switching', target }));
  const { validateHandoff, planUpgrade } = await import(pathToFileURL(join(candidate, 'daemon', 'upgrade.mjs')));
  assert.deepEqual((await validateHandoff(project, id, false)).target, target);
  const lint = join(candidate, 'lint', 'project.mjs');
  const source = readFileSync(lint);
  writeFileSync(lint, 'export {};\n');
  await assert.rejects(validateHandoff(project, id, false), /Target release changed since self-check/);
  writeFileSync(lint, source);

  projectIndex(project).initialize();
  writeFileSync(join(runtime, 'release.json'), JSON.stringify({ current: target }));
  const plan = await planUpgrade(project, { target: root }, { ...target, digest: fullReleaseDigest }, async () => []);
  assert.equal(plan.current.digest, build.fullReleaseDigest);
  assert.equal(plan.current.lintReleaseDigest, fullReleaseDigest);

  writeFileSync(join(roles, 'common.md'), 'Changed after self-check');
  await assert.rejects(validateHandoff(project, id, false), /Target release changed since self-check/);
});

test('prompt smoke distinguishes a missing Claude entry from a wrapper with unrecognized output', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'l-smoke-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, '.local', 'bin', 'claude');
  const probe = () => exec(process.execPath, [join(root, 'bin', 'loom'), 'admin', 'doctor', '--prompts', '--project', dir], {
    env: { ...process.env, HOME: dir, LOOM_TEST_FIXTURE_ROOT: process.env.LOOM_TEST_FIXTURE_ROOT ?? dir,
      LOOM_CLAUDE_CCP_BIN: entry, LOOM_CLAUDE_BIN: entry,
      LOOM_CODEX_BIN: entry, LOOM_AGY_BIN: entry, LOOM_OPENCODE_BIN: entry + '-missing' },
  }).catch(error => { if (error.code === 1 && error.stdout) return error; throw error; });
  const claude = async () => JSON.parse((await probe()).stdout).providers.find(item => item.cli === 'claude');
  assert.deepEqual(await claude(), { cli: 'claude', status: 'unavailable', diagnostic: 'missing' });
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, '#!/bin/sh\n[ "$1" = --version ] || exit 42\nprintf "CCP wrapper\n"\n', { mode: 0o700 });
  const wrapper = await claude();
  assert.deepEqual([wrapper.status, wrapper.diagnostic, wrapper.binary], ['unavailable', 'version-unrecognized', entry]);
  assert.match(wrapper.reason, /wrapper/i);
});

test('upgrade observes a late commit and reports a distinct pending outcome at its deadline', async () => {
  const result = { upgradeId: 'this-upgrade', phase: 'switching' };
  let at = 0;
  const timing = { now: () => at, pause: async ms => { at += ms; }, waitMs: 300 };
  const state = () => ({ id: result.upgradeId, phase: at >= 300 ? 'committed' : 'switching' });
  assert.deepEqual(await waitForUpgrade(result, state, async () => {}, timing),
    { id: result.upgradeId, phase: 'committed', ok: true });
  at = 0;
  const pending = await waitForUpgrade(result, () => ({ ...state(), phase: 'switching' }), async () => {}, timing);
  assert.equal(pending.phase, 'switching');
  assert.equal(pending.pending, true);
  assert.match(pending.error, /upgrade --status/);
  assert.equal(upgradePendingExit, 4);
});

test('invariant [retry] upgrade fixtures retry preflight failures without repeating a started handoff', async () => {
  const pending = { phase: 'switching', pending: true };
  const results = [{ error: { code: 'process-enumeration-retry' } },
    { error: { code: 'not-ready', message: 'Some sessions could not be verified.' } }, pending];
  const pauses = [];
  assert.equal(await retryPreflight(() => results.shift(), ms => pauses.push(ms)), pending);
  assert.deepEqual(pauses, [250, 500]);
});

test('one managed CLI path follows the serving release and preserves flags across a switch', async t => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'lshim-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const first = join(project, 'first');
  const second = join(project, 'second');
  for (const [root, name] of [[first, 'first'], [second, 'second']]) {
    mkdirSync(join(root, 'cli'), { recursive: true });
    writeFileSync(join(root, 'cli', 'loom.mjs'), `export function main(args) {
      console.log(JSON.stringify({ name: ${JSON.stringify(name)}, args })); return 0;
    }`);
  }
  installManagedCli(project);
  const env = { ...process.env, ...managedEnvironment(project, 'fixture') };
  const args = ['send', 'leader', '--expect-red', '--kind', 'decision', 'a "quoted" message\nsecond line'];
  const invoke = async name => {
    const result = await exec(env.LOOM_BIN, args, { env, cwd: project });
    assert.deepEqual(JSON.parse(result.stdout), { name, args });
  };
  const pointer = join(project, '.project', 'loomd', 'release.json');
  const upgrade = join(project, '.project', 'loomd', 'upgrade.json');
  writeFileSync(pointer, JSON.stringify({ current: { root: first } }));
  await invoke('first');
  writeFileSync(upgrade, JSON.stringify({ id: 'switch', phase: 'switching', current: { root: first } }));
  writeFileSync(pointer, JSON.stringify({ upgradeId: 'switch', current: { root: second } }));
  await invoke('first');
  writeFileSync(upgrade, JSON.stringify({ id: 'switch', phase: 'committed' }));
  await invoke('second');
  writeFileSync(pointer, JSON.stringify({ current: { root } }));
  for (const [command, usage] of [['gate', /loom gate <command>/], ['escalate', /loom gate escalate <id>/]]) {
    assert.match((await exec(env.LOOM_BIN, [command, '--help'], { env, cwd: project })).stdout, usage);
  }
});

test('failed verification restores the old writer and a successful upgrade preserves both capabilities', { skip: !supported }, async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lu-')));
  const project = join(dir, 'project');
  const metadata = join(project, '.project');
  const runtime = join(metadata, 'loomd');
  const cell = join(dir, '.loom-cell');
  const releases = join(cell, 'releases');
  const firstRelease = join(releases, 'first');
  const candidate = join(releases, 'candidate');
  const active = join(cell, 'active');
  const cli = join(dir, '.local', 'bin', 'loom');
  const codex = join(dir, 'codex');
  const ps = join(dir, 'ps');
  const denyLookup = join(dir, 'deny-holder-lookup');
  const denied = join(dir, 'denied-holder-lookups');
  const scopedPs = process.env.LOOM_TEST_PS;
  const backendPs = scopedPs ?? processCommand();
  writeFileSync(ps, '#!' + process.execPath + '\n' + `
    import { spawnSync } from 'node:child_process';
    import { appendFileSync, existsSync, readFileSync } from 'node:fs';
    const [option, pids] = process.argv.slice(2);
    if (option === '-p' && existsSync(${JSON.stringify(denyLookup)}) &&
        pids.split(',').includes(readFileSync(${JSON.stringify(denyLookup)}, 'utf8'))) {
      appendFileSync(${JSON.stringify(denied)}, 'blocked lookup\\n');
      console.error('Fixture could not enumerate the existing holder');
      process.exit(1);
    }
    const args = process.argv.slice(2);
    // macOS may deny the sysctl for a list while permitting individual PID lookups.
    const lookups = option === '-p' && !${Boolean(scopedPs)} ? pids.split(',').map(pid => ['-p', pid, ...args.slice(2)]) : [args];
    let found = false;
    for (const lookup of lookups) {
      const result = spawnSync(${JSON.stringify(backendPs)}, lookup, { encoding: 'utf8' });
      if (result.error) throw result.error;
      if (result.stdout) { process.stdout.write(result.stdout); found = true; }
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.status !== 0 && result.status !== 1) process.exit(result.status ?? 2);
    }
    process.exit(found ? 0 : 1);
  `, { mode: 0o700 });
  copyRelease(firstRelease);
  copyRelease(candidate);
  symlinkSync(firstRelease, active);
  mkdirSync(join(dir, '.local', 'bin'), { recursive: true });
  symlinkSync(join(active, 'bin', 'loom'), cli);
  const anchor = scopedPs ? await anchorUpgradeProcesses(t, dir, project, firstRelease, candidate) : {};
  const env = { ...anchor, HOME: dir, TMPDIR: dir, CODEX_HOME: dir, XDG_STATE_HOME: join(dir, 'state'), PATH: process.env.PATH, LOOM_CODEX_BIN: codex,
    OAR_CODEX_BIN: codex, LOOM_CLAUDE_BIN: codex, LOOM_AGY_BIN: codex, LOOM_OPENCODE_BIN: codex,
    LOOM_DESKTOP_NOTIFY: '0', LOOM_TEST_PS: ps, LOOM_TEST_CODEX_PIPES: '1', LOOM_EXTERNAL_SUPER: '1',
    ...(process.env.LOOM_WORKER_TMP && { LOOM_WORKER_TMP: process.env.LOOM_WORKER_TMP }) };
  const run = async (...args) => {
    const mode = args[0] === 'upgrade' ? ['--json'] : [];
    const result = await exec(process.execPath, [cli, ...args, '--project', project, ...mode], { cwd: project, env, timeout: cliTimeout(args) })
      .catch(error => {
        if ([1, 4].includes(error.code) && error.stdout) return error;
        throw error;
      });
    return JSON.parse(result.stdout);
  };
  let foreground, foregroundExited;
  t.after(async () => {
    const status = await run('daemon', 'status').catch(() => null);
    if (status?.running && status.project === project) {
      const rows = await run('upgrade', '--status').catch(() => null);
      for (const session of rows?.sessions ?? []) await run('stop', session.addr).catch(() => {});
      await run('daemon', 'stop').catch(() => {});
    }
    if (foreground?.exitCode === null && foreground.signalCode === null) foreground.kill('SIGTERM');
    await foregroundExited;
    rmSync(dir, { recursive: true, force: true });
  });

  mkdirSync(runtime, { recursive: true });
  const initial = { current: { root: firstRelease, id: firstRelease, digest: releaseDigest(firstRelease) } };
  writeFileSync(join(runtime, 'release.json'), JSON.stringify(initial));
  writeFileSync(join(runtime, 'prompt-smoke.json'),
    JSON.stringify({ codex: { cli: 'codex', version: '0.171.0', binary: codex, status: 'passed' } }));
  writeFileSync(join(metadata, 'policy.json'), JSON.stringify({ deny: [], preferred: [], delivery: { coalesceMs: 0 } }));
  const fake = new URL('../tasks/PROTO-HARDEN-0/fixtures/native.mjs', import.meta.url);
  writeFileSync(codex, '#!' + process.execPath + '\nimport ' + JSON.stringify(fake.href) + ';\n', { mode: 0o700 });
  for (const transient of ['.test-aKYwiY', '.evidence-test-scratch', '.build-staging']) {
    assert.equal(includeReleaseEntry(transient), false);
  }
  const main = join(candidate, 'daemon', 'main.mjs');
  const candidateCode = readFileSync(main, 'utf8');
  const verify = '      validateReattachment(handoff, { sessions: attached });';
  assert(candidateCode.includes(verify));
  writeFileSync(main, candidateCode.replace(verify,
    `      await import('node:fs').then(fs => fs.writeFileSync(${JSON.stringify(denyLookup)}, String(attached[0].pid)));\n` +
    "      attached[0] = { ...attached[0], status: 'unavailable', reason: 'fixture attachment failure' };\n" + verify));

  async function until(readResult, condition) {
    const deadline = Date.now() + 25_000;
    let value;
    do {
      value = await readResult();
      if (condition(value)) return value;
      await delay(100);
    } while (Date.now() < deadline);
    const log = join(metadata, 'loomd.log');
    assert.fail(JSON.stringify(value) + (existsSync(log) ? '\n' + readFileSync(log, 'utf8').slice(-2400) : ''));
  }
  foreground = spawn(process.execPath, [cli, 'daemon', 'start', '--foreground', '--project', project],
    { cwd: project, env, stdio: 'ignore' });
  foregroundExited = once(foreground, 'exit');
  const previous = await until(() => run('daemon', 'status'), result => result.running);
  assert.equal(previous.running, true);
  const opened = await run('spawn', 'super', '--cwd', project, '--cli', 'codex', '--mode', 'headless',
    '--model', 'fixture', '--effort', 'high', 'Startup fixture prompt');
  assert.equal(opened.ok, true, JSON.stringify(opened.error));
  const { addr } = opened.session;
  const authDir = join(env.XDG_STATE_HOME, 'loom', 'socket-auth', createHash('sha256').update(project).digest('hex'));
  const external = clientCapability(project, env);
  const managed = readFileSync(join(authDir, addr), 'utf8').trim();
  const checkCapabilities = async () => {
    for (const capability of [external, managed]) {
      assert.equal((await request(project, 'notifications', { take: true }, { capability })).ok, true);
    }
    await assert.rejects(request(project, 'notifications', { take: true }, { capability: 'invalid' }), { code: 'forbidden' });
  };
  await checkCapabilities();
  const state = () => run('state', addr);
  const answered = id => until(state, result => result.deliveries?.some(d => d.id === id && d.deliveryStatus === 'answered'));
  await answered(opened.deliveryId);
  const generation = read(join(runtime, 'generation.json'));
  const candidateUpgrade = join(candidate, 'daemon', 'upgrade.mjs');
  const candidateUpgradeCode = readFileSync(candidateUpgrade, 'utf8');
  const marker = 'daemonProtocol, socketAuthVersion, cliAliases: supportedAliases, hostProtocol';
  assert.ok(candidateUpgradeCode.includes(marker));
  writeFileSync(candidateUpgrade, candidateUpgradeCode.replace(marker, marker.replace('socketAuthVersion, ', '')));
  const oldBuild = await run('upgrade', '--to', candidate, '--check');
  assert.match(oldBuild.error.message, /does not support Loom socket capabilities/);
  writeFileSync(candidateUpgrade, candidateUpgradeCode);
  const preflight = await retryPreflight(() => run('upgrade', '--to', candidate, '--check'));
  assert.equal(preflight.eligible, true, JSON.stringify(preflight));
  assert.equal(preflight.attachmentCheck, 'checked');
  assert.equal(preflight.promptSmoke.providers.find(item => item.cli === 'codex').cached, true);
  const original = preflight.sessions[0];
  assert.equal(original.protocol, 3);
  assert.deepEqual(read(join(runtime, 'generation.json')), generation);
  assert.equal((await run('daemon', 'status')).pid, previous.pid);
  assert.equal(readlinkSync(active), firstRelease);

  const failed = await retryPreflight(() => run('upgrade', '--to', candidate));
  assert.equal(failed.phase, 'failed', JSON.stringify(failed));
  assert.equal(failed.recovered, true);
  assert.equal(failed.error, `Session ${addr} could not reattach: fixture attachment failure`);
  assert.notEqual(failed.pid, previous.pid);
  const restored = await run('daemon', 'status');
  assert.equal(restored.pid, failed.pid);
  assert.equal(restored.release.root, firstRelease);
  assert.equal(readlinkSync(active), firstRelease);
  assert.deepEqual(read(join(runtime, 'release.json')), initial);
  assert.equal(read(join(runtime, 'upgrade.json')).error, failed.error);
  assert.equal(read(join(runtime, 'generation.json')).generation, generation.generation + 2);
  const live = await until(() => run('upgrade', '--status'),
    result => result.sessions?.some(session => session.addr === addr && session.status === 'attached'));
  assert.deepEqual(live.sessions[0], original);
  assert.match(readFileSync(denied, 'utf8'), /blocked lookup/);
  rmSync(denyLookup);
  const follow = randomUUID();
  assert.equal((await run('send', addr, '--json', '--id', follow, 'Delivered by the recovered daemon')).ok, true);
  await answered(follow);
  const native = readFileSync(join(project, 'native-deliveries.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(native.filter(e => e.text.startsWith(`[loom:${follow}]\n`)).length, 1);
  await checkCapabilities();

  writeFileSync(main, candidateCode);
  const committed = await retryPreflight(() => run('upgrade', '--to', candidate, '--no-canary'));
  assert.equal(committed.phase, 'committed', JSON.stringify(committed));
  assert.deepEqual(committed.canary, { status: 'skipped', reason: '--no-canary' });
  assert.equal(realpathSync(cli), join(candidate, 'bin', 'loom'));
  const published = await run('daemon', 'status');
  assert.notEqual(published.pid, failed.pid);
  assert.deepEqual(published.release.nodeRuntime, { path: process.execPath, version: process.versions.node, abi: process.versions.modules });
  const current = await run('upgrade', '--status');
  assert.deepEqual(current.sessions[0], original);
  await checkCapabilities();
  const after = randomUUID();
  assert.equal((await run('send', addr, '--json', '--id', after, 'Delivered after the successful hot upgrade')).ok, true);
  await answered(after);
  assert.equal((await run('doctor')).report.nodeRuntime.ok, true);

  const held = await run('send', addr, '--json', 'HOLD across daemon restart');
  const delivery = (id, status) => until(state, result => result.deliveries?.some(d => d.id === id && d.deliveryStatus === status));
  await delivery(held.id, 'delivered');
  const queued = await run('send', addr, '--json', 'Queued across daemon restart');
  assert.equal(queued.deliveryStatus, 'accepted');
  const pointer = readFileSync(join(runtime, 'release.json'), 'utf8');
  await assert.rejects(request(project, 'upgrade-apply', { restart: true }, { capability: 'invalid' }), { code: 'forbidden' });
  const restarted = await retryPreflight(() => run('admin', 'daemon', 'restart'));
  assert.equal(restarted.phase, 'committed', JSON.stringify(restarted));
  assert.notEqual(restarted.pid, published.pid);
  assert.deepEqual((await run('daemon', 'status')).release, published.release);
  assert.deepEqual(restarted.sessions, current.sessions);
  assert.equal(readFileSync(join(runtime, 'release.json'), 'utf8'), pointer);
  assert.equal(realpathSync(cli), join(candidate, 'bin', 'loom'));
  await answered(after);
  await delivery(queued.id, 'accepted');
  const released = await run('send', addr, '--json', '--mode', 'interrupt', 'Release the fixture turn');
  await answered(released.id);
  await answered(queued.id);
  const attempts = readFileSync(join(project, 'native-deliveries.jsonl'), 'utf8');
  for (const id of [after, held.id, queued.id, released.id]) assert.equal(attempts.split(`[loom:${id}]`).length, 2);
  await checkCapabilities();

  const rollback = await retryPreflight(() => run('upgrade', '--rollback'));
  assert.equal(rollback.phase, 'committed', JSON.stringify(rollback));
  assert.equal(realpathSync(cli), join(firstRelease, 'bin', 'loom'));
  assert.deepEqual((await run('upgrade', '--status')).sessions, current.sessions);
  await checkCapabilities();

  // The original caller is gone before commit. The target daemon still owns
  // the probe, and the rollback follows its original upgrade ID.
  const help = codex + '-help';
  copyFileSync(codex, help);
  writeFileSync(codex, '#!/bin/sh\ncase " $* " in *" --help "*|*" --version "*) exec ' +
    JSON.stringify(help) + ' "$@";; esac\nexit 71\n', { mode: 0o700 });
  const client = spawn(process.execPath, [cli, 'upgrade', '--to', candidate, '--project', project, '--json'],
    { cwd: project, env, stdio: 'ignore' });
  const clientExited = once(client, 'exit');
  const switching = await until(() => read(join(runtime, 'upgrade.json')), state =>
    state.id !== rollback.id && state.phase === 'switching');
  client.kill('SIGTERM');
  assert.deepEqual(await clientExited, [null, 'SIGTERM']);
  const observed = await until(() => run('upgrade', '--status'), state =>
    state.active?.root === firstRelease && state.canary?.rollback?.status === 'rolled-back' && state.canary.todoId);
  assert.equal(observed.canary.upgrade.id, switching.id);
  const { todo } = await run('todo', 'show', observed.canary.todoId, '--json');
  assert.equal(todo.owner, 'super');
  assert.equal(todo.kind, 'release-canary');
});

test('live legacy rights, Worker TTL and Status TUI survive an authenticated hot upgrade', { skip: !supported }, async t => {
  const peers = preparePeerAuth();
  if (!peers.available && process.platform === 'linux') return t.skip(peers.reason);
  assert.equal(peers.available, true, peers.reason);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lup-')));
  const project = join(dir, 'p');
  const runtime = join(project, '.project', 'loomd');
  const legacy = join(dir, 'legacy');
  const codex = join(dir, 'codex');
  const cli = join(root, 'bin', 'loom');
  const env = { HOME: dir, TMPDIR: dir, CODEX_HOME: join(dir, 'cx'), XDG_STATE_HOME: join(dir, 'state'), PATH: process.env.PATH,
    LOOM_CODEX_BIN: codex, OAR_CODEX_BIN: codex, LOOM_CLAUDE_BIN: codex, LOOM_AGY_BIN: codex, LOOM_OPENCODE_BIN: codex,
    LOOM_DESKTOP_NOTIFY: '0', LOOM_HERDR_LAYOUT: '0', LOOM_EXTERNAL_SUPER: '1',
    ...(process.env.LOOM_WORKER_TMP && { LOOM_WORKER_TMP: process.env.LOOM_WORKER_TMP }) };
  const run = async (args, overrides = {}) => {
    const result = await exec(process.execPath, [cli, ...args, '--project', project],
      { cwd: project, env: { ...env, ...overrides }, timeout: cliTimeout(args) }).catch(error => {
      if (error.stdout) return error;
      throw error;
    });
    return JSON.parse(result.stdout);
  };
  t.after(async () => {
    const status = await run(['daemon', 'status']).catch(() => null);
    if (status?.running) {
      for (const row of projectIndex(project).query({ endedAt: null })) await run(['stop', row.addr]).catch(() => {});
      await run(['daemon', 'stop']).catch(() => {});
    }
    rmSync(dir, { recursive: true, force: true });
  });

  mkdirSync(runtime, { recursive: true });
  mkdirSync(env.CODEX_HOME);
  await exec('/usr/bin/git', ['init', '-q'], { cwd: project, env });
  await exec('/usr/bin/git', ['-c', 'user.name=Loom Fixture', '-c', 'user.email=loom@invalid', 'commit', '--allow-empty', '-qm', 'Fixture candidate'],
    { cwd: project, env });
  // Keep enough time for the upgrade and peer-auth probes under parallel test load.
  const ttl = 45_000;
  writeFileSync(join(project, '.git/info/exclude'), '/.native/\n/runtime-pids.jsonl\n/native-deliveries.jsonl\n/*.operation*\n/*.result*\n');
  writeFileSync(join(project, '.project', 'policy.json'),
    JSON.stringify({ deny: [], preferred: [], delivery: { coalesceMs: 0 }, workers: { warmMs: { codex: ttl } } }));
  copyRelease(legacy, process.env.LOOM_TEST_LEGACY_RELEASE);
  if (!process.env.LOOM_TEST_LEGACY_RELEASE) {
    const oldMain = join(legacy, 'daemon', 'main.mjs');
    const code = readFileSync(oldMain, 'utf8');
    const support = 'controller, capabilities },';
    assert.ok(code.includes(support));
    // Reproduce the stored state and launch environment of a pre-capability
    // build, with an external operator available to drive the fixture.
    writeFileSync(oldMain, code.replace(support, 'controller },'));
  }
  writeFileSync(join(runtime, 'release.json'), JSON.stringify({ current: { root: legacy, id: legacy, digest: releaseDigest(legacy) } }));

  const native = new URL('../tasks/PROTO-HARDEN-0/fixtures/native.mjs', import.meta.url);
  writeFileSync(codex, '#!' + process.execPath + '\n' + `
    import { execFile } from 'node:child_process';
    import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
    const { LOOM_ADDR, LOOM_BIN, LOOM_CAPABILITY } = process.env;
    if (LOOM_ADDR && process.argv.includes('app-server')) {
      const inbox = LOOM_ADDR + '.operation';
      setInterval(() => {
        if (!existsSync(inbox)) return;
        const { args, overrides } = JSON.parse(readFileSync(inbox, 'utf8'));
        unlinkSync(inbox);
        execFile(overrides?.LOOM_BIN ?? LOOM_BIN, args, { env: { ...process.env, ...overrides } }, (error, stdout) => {
          const value = stdout ? JSON.parse(stdout) : { ok: false, launcher: error?.code };
          const path = LOOM_ADDR + '.result';
          writeFileSync(path + '.tmp', JSON.stringify({ pid: process.pid, issued: Boolean(LOOM_CAPABILITY), value }));
          renameSync(path + '.tmp', path);
        });
      }, 40).unref();
    }
    await import(${JSON.stringify(native.href)});
  `, { mode: 0o700 });

  const started = await run(['daemon', 'start']);
  assert.equal(started.release.root, legacy);
  const start = async (role, options = [], prompt = 'Fixture startup') => {
    const result = await run(['spawn', role, '--cwd', project, '--cli', 'codex', '--mode', 'headless',
      '--model', 'fixture', '--effort', 'high', ...options, prompt]);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.session.addr;
  };
  const leader = await start('leader');
  const auditor = await start('auditor');
  const worker = await start('worker', ['--parent', leader, '--task', 'fixture', '--wave', 'G1'], 'RETURN DONE fixture');
  async function nativeCall(addr, args, overrides) {
    const operation = join(project, addr + '.operation');
    const result = join(project, addr + '.result');
    rmSync(result, { force: true });
    writeFileSync(operation + '.tmp', JSON.stringify({ args, overrides }));
    renameSync(operation + '.tmp', operation);
    const deadline = Date.now() + 10_000;
    do {
      if (existsSync(result)) return read(result);
      await delay(80);
    } while (Date.now() < deadline);
    assert.fail(`The fixture did not answer the legacy session call ${args[0]}`);
  }
  const initial = new Map();
  for (const addr of [leader, auditor, worker]) {
    const probe = await nativeCall(addr, ['daemon', 'status']);
    assert.equal(probe.issued, false);
    assert.equal(probe.value.running, true);
    initial.set(addr, probe.pid);
  }
  async function until(probe, ready, timeout = 10_000) {
    const start = Date.now();
    do {
      const value = await probe();
      if (ready(value)) return value;
      await delay(60);
    } while (Date.now() - start < timeout);
    assert.fail('Timed out waiting for the live upgrade fixture');
  }
  const workerState = () => run(['state', worker]);
  const ready = await until(workerState, state => state.state === 'idle-warm' && state.retention?.remainingMs > 0);
  const input = new PassThrough();
  const output = new PassThrough();
  Object.assign(input, { isTTY: true, isRaw: false, setRawMode(value) { this.isRaw = value; } });
  Object.assign(output, { isTTY: true, columns: 100, rows: 32 });
  let rendered = '';
  output.on('data', bytes => { rendered += bytes; });
  let boardReads = 0;
  let disconnects = 0;
  let connectedRoles = [];
  const tui = statusTui({ project }, { input, output, interval: 50, env: { NO_COLOR: '' },
    async rpc(directory, command, args, options) {
      try {
        const board = await request(directory, command, args, options);
        connectedRoles = board.roles.map(row => row.addr);
        boardReads++;
        return board;
      } catch (error) {
        if (['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'not-ready'].includes(error.code)) disconnects++;
        throw error;
      }
    } });
  t.after(async () => { input.write('q'); await tui; });
  await until(() => boardReads, count => count >= 1);
  assert.match(rendered, /online/);
  assert.ok(connectedRoles.includes(leader));
  const before = await until(() => run(['upgrade', '--status']), result =>
    result.sessions?.length === 3 && result.sessions.every(session => session.status === 'attached'));
  const upgraded = await retryPreflight(() => run(['upgrade', '--to', root, '--no-canary']));
  assert.equal(upgraded.phase, 'committed', JSON.stringify(upgraded));
  assert.notEqual((await run(['daemon', 'status'])).pid, started.pid);
  assert.deepEqual((await run(['upgrade', '--status'])).sessions, before.sessions);
  const afterUpgrade = boardReads;
  await until(() => boardReads, count => count > afterUpgrade);
  assert.ok(connectedRoles.includes(leader));
  assert.ok(connectedRoles.includes(auditor));
  assert.ok(disconnects > 0, 'The same TUI must recover after observing the actual upgrade interruption');
  assert.match(rendered, /Waiting for loomd to reconnect/);
  const attached = await workerState();
  assert.equal(attached.retention.idleSince, ready.retention.idleSince);
  assert.ok(attached.retention.remainingMs < ready.retention.remainingMs);
  const operations = [
    [worker, ['worker-check']],
    [worker, ['send', leader, '--json', 'Worker proof']],
    [leader, ['gate', 'pack', 'G1']],
    [leader, ['escalate', 'G1', '--reason', 'protected-file', '--evidence', 'fixture evidence']],
    [auditor, ['notifications', '--needs-decision', 'Auditor proof', '--kind', 'decision']],
  ];
  for (const [addr, args] of operations) {
    const proof = await nativeCall(addr, args);
    assert.equal(proof.value.ok, true, JSON.stringify(proof.value));
    assert.deepEqual([proof.pid, proof.issued], [initial.get(addr), false]);
    assert.ok(read(join(runtime, 'sessions', addr + '.json')).legacyPeer?.birth);
  }
  const spoof = await run(['gate', 'pack', 'G1', '--reuse', '--json'], { LOOM_ADDR: leader, HC_TERMINAL_ID: leader });
  assert.equal(spoof.error.code, 'forbidden');
  const lesser = await nativeCall(worker, ['gate', 'pack', 'G1', '--reuse', '--json'], { LOOM_ADDR: leader });
  assert.equal(lesser.value.error.code, 'forbidden');
  const invalid = await nativeCall(leader, ['gate', 'pack', 'G1', '--reuse', '--json'], { LOOM_CAPABILITY: 'invalid' });
  assert.equal(invalid.value.error.code, 'forbidden');
  const pinned = await nativeCall(leader, ['gate', 'pack', 'G1', '--reuse'], { LOOM_BIN: join(legacy, 'bin', 'loom') });
  assert.equal(pinned.value.ok, true, JSON.stringify(pinned.value));
  assert.deepEqual([pinned.pid, pinned.issued], [initial.get(leader), false]);
  const offline = await until(workerState, state => state.state === 'offline', ttl + 5000);
  assert.ok(offline.retention.releasedAt >= ready.retention.idleSince + ttl);
  t.diagnostic(`native PIDs unchanged, Status TUI recovered (${disconnects} transient board failures), idleSince ${ready.retention.idleSince}, remaining ${ready.retention.remainingMs} → ${attached.retention.remainingMs} ms, expiry ${offline.retention.releasedAt}`);
  assert.deepEqual(projectIndex(project).rotations(), []);
});
