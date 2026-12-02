import { supportedAliases } from '../cli/surface.mjs';
import { cliAliasUsage } from '../lib/cli-usage.mjs';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, openSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { runtimeDirectory } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { hostProtocol, hostProtocols } from './host-control.mjs';
import { activeRelease, activeReleaseFile, installManagedCli, publishHostRelease, releaseDigest, releaseRoot, upgradeFile, upgradeState } from './release.mjs';
import { nodeVersion, releaseNode, runningNode } from '../lib/node-runtime.mjs';
import { readText, writeState } from './io.mjs';
import { daemonAbsent, request } from './rpc.mjs';
import { hostUUID, readJSON } from './host-control.mjs';
import { inspectProcess, processTable } from './processes.mjs';
import { checkHolder } from '../holder/assets.mjs';
import { clientCapability, hasStoredSessionCapability, socketAuthVersion } from './socket-auth.mjs';
import { preparePeerAuth } from './peer-auth.mjs';
import { deliverCanaryAlert, finalizeCanaryRollback } from './release-canary.mjs';

const exec = promisify(execFile);
export const daemonProtocol = 1;
const storageVersions = [0, 1, 2];

export async function selfCheck(legacyNode) {
  const { roleCore, skillModuleNames, skillModules, skillRoles } = await import('../lib/role-skill.mjs');
  for (const role of skillRoles) roleCore(role);
  for (const module of skillModuleNames) skillModules([module]);
  const requirements = JSON.parse(readText(join(releaseRoot, 'package.json'))).dependencies;
  const packages = {};
  for (const [name, version] of Object.entries(requirements)) {
    const path = join(releaseRoot, 'node_modules', name, 'package.json');
    const installed = JSON.parse(readText(realpathSync(path)));
    if (installed.version !== version) throw new Error(`Expected ${name}@${version}, found ${installed.version}`);
    packages[name] = installed.version;
  }
  await import('node-pty');
  await import('@xterm/headless');
  const { controlProtocol } = await import('../tui/pty-control.mjs');
  const holder = await checkHolder(releaseRoot, { pipes: true });
  const compatibleDigest = releaseDigest(releaseRoot, { lint: false });
  // Older verifiers read releaseDigest and carry the extended digest through
  // to a successor without interpreting it.
  return { root: releaseRoot, digest: releaseDigest(releaseRoot, { legacy: true }),
    releaseDigest: legacyNode ? releaseDigest(releaseRoot, { managedSkills: false, lint: false }) : compatibleDigest,
    lintReleaseDigest: releaseDigest(releaseRoot),
    legacyPeerAuth: preparePeerAuth().available,
    daemonProtocol, socketAuthVersion, cliAliases: supportedAliases, hostProtocol, hostProtocols: [...hostProtocols, 3], ptyProtocol: controlProtocol, ptyProtocols: [0, 1, 2, 3],
    defaultTuiProtocol: 3, defaultCodexHostProtocol: 3, holderDigest: holder.digest, attachmentCheck: true, releaseCanary: true, storageVersions, packages,
    platform: process.platform, arch: process.arch, node: legacyNode?.version ?? process.versions.node,
    nodeRuntime: runningNode(), ...(legacyNode && { legacyNodeRuntime: legacyNode, fullReleaseDigest: compatibleDigest }) };
}

async function verifyRelease(root, recordedNode, env) {
  if (!isAbsolute(root ?? '')) throw new CommandError('invalid-arguments', 'Release path must be absolute');
  root = realpathSync(root);
  const digest = releaseDigest(root, { lint: false });
  const node = releaseNode(root, recordedNode);
  const version = nodeVersion(root);
  const { stdout } = await exec(node, [join(root, 'bin/loomd'), '--self-check'],
    { cwd: root, env, timeout: 45_000, maxBuffer: 1024 * 1024 });
  const build = JSON.parse(stdout);
  if (build.root !== root || (build.releaseDigest ?? build.digest) !== digest ||
      build.lintReleaseDigest !== undefined && build.lintReleaseDigest !== releaseDigest(root) ||
      build.digest !== releaseDigest(root, { legacy: true }) || build.daemonProtocol !== daemonProtocol ||
      build.platform !== process.platform || build.arch !== process.arch ||
      (version ? build.nodeRuntime?.version !== version || build.nodeRuntime?.path !== node :
        recordedNode?.version !== undefined && build.node !== recordedNode.version)) {
    throw new Error('Release self-check returned an incompatible build');
  }
  if (!build.hostProtocols?.includes(build.hostProtocol) || !build.ptyProtocols?.includes(build.ptyProtocol)) {
    throw new Error('Release cannot attach its own session protocol');
  }
  return { ...build, nodeRuntime: build.nodeRuntime ?? { path: node, version: build.node },
    legacyDigest: build.digest, digest, id: digest };
}

function storageVersion(project) {
  const db = new DatabaseSync(join(project, '.project', 'index.sqlite'), { readOnly: true });
  try {
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('Project index failed SQLite quick_check');
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally { db.close(); }
}

const handoffOwner = (project, id) => {
  if (!hostUUID.test(id)) throw new Error('Invalid upgrade identity');
  return join(runtimeDirectory(project), `upgrade-${id}.owner.json`);
};

export async function liveHandoff(project, id) {
  const owner = readJSON(handoffOwner(project, id));
  return Boolean(owner && await inspectProcess(owner) !== 'dead');
}

async function projectStatus(project) {
  try { return await request(project, 'daemon-status', {}, { timeout: 1250 }); }
  catch (error) { if (!daemonAbsent(error) && !['uncertain', 'ECONNRESET', 'EPIPE'].includes(error.code)) throw error; }
}

function launch(project, entry, args, env = process.env, node = process.execPath) {
  const log = openSync(join(runtimeDirectory(project), 'upgrade.log'),
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  let child;
  try {
    child = spawn(node, [entry, ...args], { detached: true, stdio: ['ignore', log, log], env, cwd: project });
  } finally { closeSync(log); }
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(child); });
  });
}

const recordedDigest = build => build?.lintReleaseDigest ?? build?.fullReleaseDigest ?? build?.digest;
const knownDigests = build => [build.lintReleaseDigest, build.digest, build.legacyDigest];

async function verifyUpgradeBuilds(args, current, active, env) {
  const { previous, currentDigest, rollbackNode } = active;
  const [verifiedCurrent, requested] = await Promise.all([
    verifyRelease(current.root, current.nodeRuntime, env),
    args.restart ? undefined : verifyRelease(args.rollback ? previous.root : args.target,
      args.rollback ? previous.nodeRuntime ?? rollbackNode : undefined, env),
  ]);
  const serving = { ...verifiedCurrent, id: current.id };
  const target = requested ?? serving;
  if (target.socketAuthVersion !== socketAuthVersion) throw new Error('Release does not support Loom socket capabilities');
  if (!args.restart && target.root === current.root) {
    throw new CommandError('invalid-arguments', 'Prepare the new build in a different release directory');
  }
  if (current.digest !== recordedDigest(verifiedCurrent) || currentDigest && !knownDigests(verifiedCurrent).includes(currentDigest)) {
    throw new Error('Active release changed since it was verified');
  }
  const previousDigest = recordedDigest(previous);
  if (args.rollback && previousDigest && !knownDigests(target).includes(previousDigest)) {
    throw new Error('Previous release changed since it was verified');
  }
  if (!verifiedCurrent.hostProtocols.includes(target.hostProtocol) || !target.hostProtocols.includes(verifiedCurrent.hostProtocol) ||
      !verifiedCurrent.ptyProtocols.includes(target.ptyProtocol) || !target.ptyProtocols.includes(verifiedCurrent.ptyProtocol)) {
    throw new Error('Releases cannot attach each other’s session protocols');
  }
  return { current: serving, target };
}

function upgradeReleaseState(project, args) {
  if (args.restart !== undefined && (args.restart !== true || args.rollback || args.target !== undefined)) {
    throw new CommandError('invalid-arguments', 'A restart uses the currently serving release');
  }
  if (args.noCanary !== undefined && (args.noCanary !== true || args.rollback || args.restart)) {
    throw new CommandError('invalid-arguments', 'Only a forward upgrade may skip the release canary');
  }
  const active = activeRelease(project);
  if (args.rollback && !active?.previous) throw new CommandError('not-ready', 'No previous compatible release');
  return { currentDigest: recordedDigest(active?.current),
    ...(args.rollback && { previous: active.previous, rollbackNode: active.current.legacyNodeRuntime }) };
}

async function preflightState(project, sessions) {
  const version = storageVersion(project);
  const roster = await sessions();
  return { version, sessions: roster, aliasUsage: cliAliasUsage(project),
    legacy: roster.filter(session => session.status === 'attached' && !hasStoredSessionCapability(project, session.addr))
      .map(session => session.addr) };
}

function upgradePlan(args, builds, { version, sessions, aliasUsage, legacy }) {
  const { target } = builds;
  if (!storageVersions.includes(version) || !target.storageVersions?.includes(version)) {
    throw new Error(`Both builds must support SQLite user_version ${version}`);
  }
  const blockers = [...blockersFor(sessions, target), ...aliasBlockers(aliasUsage, target)];
  if (!target.legacyPeerAuth) for (const session of sessions) {
    if (legacy.includes(session.addr)) {
      blockers.push({ ...session, reason: 'Target cannot authenticate this legacy session by its kernel peer' });
    }
  }
  return { ...builds, sessions, blockers, storageVersion: version, rollback: Boolean(args.rollback),
    ...(args.restart && { restart: true }), ...(args.noCanary && { noCanary: true }) };
}

export async function planUpgrade(project, args, current, sessions) {
  const builds = await verifyUpgradeBuilds(args, current, upgradeReleaseState(project, args));
  return upgradePlan(args, builds, await preflightState(project, sessions));
}

export async function upgradePreflight(project, args, current, sessions) {
  return { current, ...upgradeReleaseState(project, args), ...await preflightState(project, sessions) };
}

export async function checkWorkerUpgrade(project, args, snapshot) {
  // Candidate code runs under the caller's sandbox with no socket bearer in its environment.
  const env = { ...process.env };
  delete env.LOOM_CAPABILITY;
  delete env.LOOM_EXTERNAL_SUPER;
  const builds = await verifyUpgradeBuilds(args, snapshot.current, snapshot, env);
  return checkUpgradeAttachments(project, upgradePlan(args, builds, snapshot), env);
}

function aliasBlockers(usage, target) {
  if (!Array.isArray(target.cliAliases)) return []; // Pre-migration releases retain their original commands.
  const available = new Set(target.cliAliases);
  return Object.entries(usage).filter(([alias, count]) => count > 0 && !available.has(alias))
    .map(([alias, count]) => ({ alias, count, reason: 'Target release removes alias still in use: ' + alias }));
}

function blockersFor(sessions, target) {
  return sessions.filter(session => session.status !== 'attached' ||
    session.protocol != null && !(session.backend === 'headless' ? target.hostProtocols : target.ptyProtocols)?.includes(session.protocol));
}

export async function checkUpgradeAttachments(project, plan, env) {
  if (plan.blockers.length || !plan.target.attachmentCheck) {
    return { ...plan, attachmentCheck: plan.blockers.length ? 'blocked' : 'unsupported' };
  }
  try {
    const checkpoint = exec(plan.target.nodeRuntime?.path ?? process.execPath,
      [join(plan.target.root, 'bin/loomd'), '--project', project, '--check-attachments'],
      { cwd: project, env, timeout: 40_000, maxBuffer: 1024 * 1024 });
    checkpoint.child.stdin.on('error', () => {}); // The subprocess can exit before accepting input.
    checkpoint.child.stdin.end(JSON.stringify(plan.sessions));
    const { stdout } = await checkpoint;
    const blockers = attachmentFailures(plan.sessions, JSON.parse(stdout));
    return { ...plan, attachmentCheck: 'checked', blockers };
  } catch (error) {
    if (/spawnSync ps ETIMEDOUT/.test(error.stderr ?? error.message)) {
      return { ...plan, attachmentCheck: 'failed', blockers: [{ status: 'unavailable', retryable: true,
        reason: 'Candidate process enumeration timed out. Retry the upgrade check.' }] };
    }
    return { ...plan, attachmentCheck: 'failed', blockers: [{ status: 'unavailable',
      reason: error.killed ? 'Candidate attachment check timed out' : `Candidate attachment check failed: ${error.stderr?.trim() || error.message}` }] };
  }
}

export async function beginUpgrade(project, plan, id = randomUUID(), expectedUpgradeId) {
  if (!hostUUID.test(id)) throw new CommandError('invalid-arguments', 'Invalid upgrade ID');
  const retry = plan.restart ? 'Retry loom admin daemon restart.' : 'Retry loom upgrade.';
  plan = await checkUpgradeAttachments(project, {
    ...plan, blockers: [...blockersFor(plan.sessions, plan.target), ...aliasBlockers(cliAliasUsage(project), plan.target)],
  });
  if (plan.blockers.length) {
    if (plan.blockers.every(blocker => blocker.retryable)) {
      throw new CommandError('process-enumeration-retry', `Process enumeration temporarily unavailable. ${retry}`);
    }
    const detail = plan.restart ? plan.blockers[0].reason ?? 'Check session attachments and retry.' : 'Run loom upgrade --check for details.';
    throw new CommandError('not-ready', `Some sessions could not be verified. ${detail}`);
  }
  const prior = upgradeState(project);
  if (expectedUpgradeId !== undefined && (!plan.rollback || !hostUUID.test(expectedUpgradeId) ||
      activeRelease(project)?.upgradeId !== expectedUpgradeId ||
      !['committed', 'failed'].includes(prior?.phase) || prior.recoveryPending)) {
    throw new CommandError('state-conflict', 'The failed canary no longer owns the active release');
  }
  if (prior?.id === id || prior?.phase === 'switching' || prior?.recoveryPending && await liveHandoff(project, prior.id)) {
    throw new CommandError('not-ready', 'An upgrade is already switching');
  }
  const predecessor = (await processTable([process.pid])).get(process.pid);
  if (!predecessor) throw new Error('Previous loomd identity unavailable');
  const lastUpgradeAt = prior?.restart ? prior.lastUpgradeAt : prior?.phase === 'committed' ? prior.finishedAt : undefined;
  const state = { id, phase: 'switching', startedAt: Date.now(), predecessorPid: process.pid, predecessor, ...plan,
    ...(plan.restart && { lastUpgradeAt }), ...(expectedUpgradeId && { canaryUpgradeId: expectedUpgradeId }) };
  const path = upgradeFile(project);
  writeState(path, JSON.stringify(state));
  try {
    const helper = await launch(project, fileURLToPath(import.meta.url), [project, state.id]);
    const deadline = Date.now() + 5000;
    while (!await liveHandoff(project, state.id)) {
      if (helper.exitCode !== null || helper.signalCode || Date.now() >= deadline) {
        throw new Error('Upgrade launcher did not claim its handoff');
      }
      await delay(50);
    }
  } catch (error) {
    writeState(path, JSON.stringify({ ...state, phase: 'failed', error: error.message }));
    throw error;
  }
  return { upgradeId: state.id, phase: state.phase, sessions: plan.sessions, ...(plan.restart && { restart: true }) };
}

export async function validateHandoff(project, id, recovery) {
  const state = upgradeState(project);
  if (!id) {
    const active = activeRelease(project);
    if (active && active.current.root !== releaseRoot) throw new Error('Start loomd from the active project release');
    if (state?.phase === 'switching') {
      if (await liveHandoff(project, state.id)) throw new Error('An upgrade is switching the project release');
      const installed = active?.upgradeId === state.id && active.current.root === state.target.root;
      const completed = { ...state, phase: installed ? 'committed' : 'failed',
        finishedAt: Date.now(), error: installed ? undefined : 'Interrupted upgrade launcher. Resumed the active release.' };
      writeState(upgradeFile(project), JSON.stringify(completed));
      await publishHostRelease(project, completed).catch(error => console.error(`Host Loom launcher: ${error.message}`));
    }
    return;
  }
  if (state?.id !== id || state.phase !== 'switching' || (recovery ? state.current : state.target).root !== releaseRoot ||
      !await liveHandoff(project, id)) {
    throw new Error('Invalid loomd handoff identity');
  }
  const expectedDigest = state.target.lintReleaseDigest ?? state.target.fullReleaseDigest ?? state.target.releaseDigest ?? state.target.digest;
  if (!recovery && releaseDigest(releaseRoot, { lint: state.target.lintReleaseDigest !== undefined }) !== expectedDigest) {
    throw new Error('Target release changed since self-check');
  }
  const expected = (recovery ? state.current : state.target).nodeRuntime;
  if (expected && (expected.path !== process.execPath || expected.version !== process.versions.node ||
      expected.abi !== undefined && expected.abi !== process.versions.modules)) throw new Error('Handoff Node runtime changed since self-check');
  return state;
}

function attachmentFailures(expected, sessions) {
  const before = new Map(expected.map(session => [session.addr, session]));
  const observed = new Set(sessions.map(session => session.addr));
  const failures = expected.filter(session => !observed.has(session.addr)).map(session =>
    ({ ...session, status: 'unavailable', reason: 'Session missing from attachment check' }));
  for (const live of sessions) {
    if (live.status === 'ended') continue;
    const prior = before.get(live.addr);
    if (live.status !== 'attached' || prior && (live.backend !== prior.backend || live.protocol !== prior.protocol ||
        live.pid !== prior.pid || live.incarnation !== prior.incarnation || prior.sessionId && live.sessionId !== prior.sessionId ||
        live.streamId !== prior.streamId || prior.protocol === 3 && (live.pane !== prior.pane ||
          live.paneCreatedAt !== prior.paneCreatedAt || live.childPid !== prior.childPid))) {
      failures.push({ ...live, status: 'unavailable', reason: live.reason ?? 'identity changed' });
    }
  }
  return failures;
}

export function validateReattachment(plan, result) {
  const [failure] = attachmentFailures(plan.sessions, result.sessions);
  if (failure) throw new Error(`Session ${failure.addr} could not reattach: ${failure.reason}`);
}

async function handoff(project, id) {
  const state = upgradeState(project);
  if (state?.id !== id || state.phase !== 'switching') throw new Error('Upgrade record changed');
  const identity = (await processTable([process.pid])).get(process.pid);
  if (!identity) throw new Error('Upgrade launcher identity unavailable');
  writeState(handoffOwner(project, id), JSON.stringify(identity));
  const path = upgradeFile(project);
  const save = (phase, extra) => writeState(path, JSON.stringify({ ...state, phase, finishedAt: Date.now(), ...extra }));
  const previousPointer = activeRelease(project);
  async function waitFor(check, description) {
    const deadline = Date.now() + 45_000;
    do {
      const result = await check();
      if (result) return result;
      await delay(100);
    } while (Date.now() < deadline);
    throw new Error(description);
  }
  const exited = child => child.exitCode !== null || child.signalCode !== null;
  async function terminate(child) {
    if (!child || exited(child)) return;
    child.kill('SIGKILL');
    await waitFor(() => exited(child), 'Failed loomd did not exit');
  }
  async function start(build, mode) {
    const handoff = mode !== 'restart';
    const child = await launch(project, join(build.root, 'bin/loomd'),
      ['--project', project, ...(handoff ? ['--handoff', id] : []), ...(mode === 'recovery' ? ['--handoff-recovery'] : [])],
      { ...process.env, LOOM_RELEASE_ID: build.id }, build.nodeRuntime?.path);
    try {
      const daemon = await waitFor(async () => {
        if (exited(child)) throw new Error(`loomd exited during ${mode}`);
        const daemon = await projectStatus(project);
        if (daemon?.pid !== child.pid || daemon.release?.root !== build.root || !daemon.running) return;
        if (!handoff) return daemon;
        if (daemon.handoff !== id) throw new Error('loomd reported a different handoff');
        if (daemon.attachmentError) throw new Error(daemon.attachmentError);
        if (daemon.ready) return daemon;
      }, mode === 'handoff' ? 'Timed out waiting for loomd to verify session attachments' :
        'Timed out waiting for the previous loomd to serve');
      return { child, daemon };
    } catch (error) {
      await terminate(child);
      throw error;
    }
  }
  try {
    await waitFor(async () => {
      if (upgradeState(project)?.phase !== 'switching') throw new Error('Upgrade launcher no longer owns the handoff');
      if (state.predecessor) {
        return await inspectProcess(state.predecessor) === 'dead';
      }
      try { process.kill(state.predecessorPid, 0); }
      catch (error) { if (error.code === 'ESRCH') return true; if (error.code !== 'EPERM') throw error; }
    }, 'Previous loomd did not release the project');
  } catch (error) {
    if (upgradeState(project)?.phase === 'switching') save('failed', { error: error.message });
    return;
  }
  let candidate;
  try {
    candidate = await start(state.target, 'handoff');
    if (!state.restart) {
      writeState(activeReleaseFile(project), JSON.stringify({ current: state.target, previous: state.current, upgradeId: id,
        ...(state.canaryUpgradeId && { canaryUpgradeId: state.canaryUpgradeId }) }));
    }
    save('committed', { pid: candidate.daemon.pid, sessions: candidate.daemon.sessions });
  } catch (error) {
    await terminate(candidate?.child);
    if (activeRelease(project)?.upgradeId === id) writeState(activeReleaseFile(project), JSON.stringify(previousPointer));
    let recovery;
    try {
      recovery = await start(state.current, 'recovery');
      save('failed', { error: error.message, pid: recovery.daemon.pid, recovered: true });
    } catch (failure) {
      await terminate(recovery?.child);
      const extra = { error: error.message, recoveryError: failure.message };
      // Normal startup binds the control socket without waiting for the
      // attachment pass. It is also usable by a retained older release.
      save('failed', { ...extra, recoveryPending: true });
      try {
        const { daemon } = await start(state.current, 'restart');
        save('failed', { ...extra, pid: daemon.pid, recovered: true });
      } catch (restart) {
        save('failed', { ...extra, recoveryError: `${failure.message}; restart: ${restart.message}` });
      }
    }
  }
  const completed = upgradeState(project);
  if (!state.restart && completed?.id === id && completed.phase === 'committed') {
    try { finalizeCanaryRollback(project, completed); }
    catch (error) { console.error(`Release canary receipt: ${error.message}`); }
    await publishHostRelease(project, completed).catch(error => console.error(`Host Loom launcher: ${error.message}`));
    if (!nodeVersion(state.target.root)) {
      // Legacy rollback targets do not update their pre-existing launcher.
      installManagedCli(project, { node: state.target.nodeRuntime.path, root: state.target.root });
    }
    if (completed.canaryUpgradeId) {
      // The rollback target may predate canary alerts. Retry through its normal
      // todo endpoint while this rollback owns the active release.
      const owns = () => activeRelease(project)?.upgradeId === id;
      const call = (command, args) => request(project, command, args, { timeout: 2_000,
        capability: clientCapability(project, { ...process.env, LOOM_EXTERNAL_SUPER: '1' }) });
      for (let backoff = 1000; owns(); backoff = Math.min(backoff * 2, 30_000)) {
        try { await deliverCanaryAlert(project, completed.canaryUpgradeId, call, owns); break; }
        catch (error) { console.error(`Release canary ${completed.canaryUpgradeId} alert: ${error.message}`); }
        await delay(backoff);
      }
    }
  }
}

if (import.meta.main) handoff(...process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
