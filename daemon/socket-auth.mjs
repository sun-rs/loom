import { seniorActivityRole } from '../lib/activity-view.mjs';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { inDirectory, projectDirectory, projectReceipt } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { canGrantHost } from '../lib/worker-tiers.mjs';
import { writeState } from './io.mjs';
import { isMagpieAction, manualCodexAction } from '../lib/accounts/codex-manual.mjs';

export const socketAuthVersion = 1;
const externalSuper = Object.freeze({ role: 'super', external: true });
const superId = 'external-super';
const upgradeAuthorityId = 'upgrade-plan-authority';
const sessionId = /^(?:loom|oar)-[0-9a-f-]{36}$/;
const tokenPattern = /^(external-super|(?:loom|oar)-[0-9a-f-]{36})\.[0-9a-f]{64}$/;

function directory(project, env) {
  const state = env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  if (!isAbsolute(state)) throw new Error('Loom state directory must be absolute');
  return join(state, 'loom', 'socket-auth', createHash('sha256').update(project).digest('hex'));
}

function readCapability(path, id) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o600 || info.size > 128) {
      throw new Error('Loom capabilities require a user-owned regular file with mode 0600');
    }
    const value = readFileSync(fd, 'utf8').trimEnd();
    if (!value.startsWith(id + '.') || !/^[0-9a-f]{64}$/.test(value.slice(id.length + 1))) {
      throw new Error('Invalid Loom capability file');
    }
    return value;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export const managedIdentity = env => env.LOOM_CAPABILITY !== undefined || Boolean(env.LOOM_ADDR || env.LOOM_ROLE);

function sameProject(left, right, cwd) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  try { return projectDirectory(left, cwd) === projectDirectory(right, cwd); }
  catch { return false; }
}

export function requireClientProjectScope(project, env = process.env) {
  if (!managedIdentity(env)) return;
  const root = projectDirectory(project);
  if (!sameProject(env.LOOM_PROJECT, root) ||
      env.LOOM_PROJECT_ID !== undefined && env.LOOM_PROJECT_ID !== projectReceipt(root).projectId) {
    throw new CommandError('forbidden', 'Managed sessions can only manage their own project with its launch project ID.');
  }
}

export function clientCapability(project, env = process.env) {
  if (managedIdentity(env)) {
    if (sameProject(env.LOOM_PROJECT, project)) return env.LOOM_CAPABILITY;
    return;
  }
  if (env.LOOM_EXTERNAL_SUPER === '1') return readCapability(join(directory(project, env), superId), superId);
}

const upgradeSignature = (key, ...scope) => createHmac('sha256', key).update(JSON.stringify(scope)).digest('hex');
const matchesSignature = (given, expected) => typeof given === 'string' && /^[0-9a-f]{64}$/.test(given) &&
  timingSafeEqual(Buffer.from(given), Buffer.from(expected));

export function crossProjectUpgradeProof(project, env = process.env) {
  const { LOOM_PROJECT: source, LOOM_CAPABILITY: token } = env;
  const addr = tokenPattern.exec(token ?? '')?.[1];
  if (source === project || !isAbsolute(source ?? '') || !sessionId.test(addr)) return;
  const at = Date.now();
  return { source, addr, at, mac: upgradeSignature(token, 'upgrade-plan', source, project, at) };
}

function upgradeAuthorityKey(project) {
  return readCapability(join(directory(project, process.env), upgradeAuthorityId), upgradeAuthorityId);
}

const authoritySignature = (key, destination, proof, challenge) =>
  upgradeSignature(key, 'upgrade-plan-authority', destination, proof.source, proof.addr, proof.at, proof.mac, challenge);

export function signUpgradePlanAuthority(source, { destination, proof, challenge }, liveCaller, workerMayPlanUpgrade) {
  const { addr, at, mac } = proof ?? {};
  if (proof?.source !== source || typeof destination !== 'string' || !isAbsolute(destination) || destination === source ||
      typeof addr !== 'string' || !sessionId.test(addr) || !Number.isSafeInteger(at) || Math.abs(Date.now() - at) > 60_000 ||
      typeof challenge !== 'string' || !/^[0-9a-f-]{36}$/.test(challenge)) return;
  const token = readCapability(join(directory(source, process.env), addr), addr);
  if (!token || !matchesSignature(mac, upgradeSignature(token, 'upgrade-plan', source, destination, at)) ||
      !workerMayPlanUpgrade(liveCaller(addr))) return;
  const key = upgradeAuthorityKey(source);
  if (key) return authoritySignature(key, destination, proof, challenge);
}

export async function crossProjectUpgradeWorker(project, proof, authorizeAtSource) {
  const source = proof?.source;
  if (typeof source !== 'string' || source === project || !isAbsolute(source)) return;
  // Require a fresh attestation from the original daemon. Neither the Worker
  // bearer nor an authority that can be used for a write crosses the socket.
  const key = upgradeAuthorityKey(source);
  if (!key) return;
  const challenge = randomUUID();
  const approval = await authorizeAtSource(source, { destination: project, proof, challenge }).catch(() => undefined);
  if (matchesSignature(approval?.signature, authoritySignature(key, project, proof, challenge))) return { role: 'worker' };
}

export function hasStoredSessionCapability(project, addr, env = process.env) {
  return typeof addr === 'string' && sessionId.test(addr) && readCapability(join(directory(project, env), addr), addr) !== undefined;
}

export function socketCapabilities(project, env = process.env) {
  const dir = directory(project, env);
  // Check the real existing ancestor before creating anything. XDG state can
  // itself be a symlink, and the project can be a linked Git worktree.
  let ancestor = dir;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
  ancestor = realpathSync(ancestor);
  if (inDirectory(project, ancestor) || inDirectory(project, dir)) throw new Error('Loom capability state must be outside the project');
  for (let parent = ancestor;; parent = dirname(parent)) {
    if (lstatSync(join(parent, '.git'), { throwIfNoEntry: false })) throw new Error('Loom capability state must be outside Git worktrees');
    if (parent === dirname(parent)) break;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700) {
    throw new Error('Loom capability directory must be user-owned with mode 0700');
  }

  function ensure(id) {
    const path = join(dir, id);
    const saved = readCapability(path, id);
    if (saved) return { path, token: saved };
    const token = `${id}.${randomBytes(32).toString('hex')}`;
    writeState(path, token + '\n');
    return { path, token };
  }

  ensure(superId);
  ensure(upgradeAuthorityId);
  return {
    ensureSession: ensure,
    hasSession: addr => readCapability(join(dir, addr), addr) !== undefined,
    revokeSession: addr => rmSync(join(dir, addr), { force: true }),
    identify(token, liveSession) {
      const id = typeof token === 'string' && tokenPattern.exec(token)?.[1];
      if (!id) return;
      const actor = id === superId ? externalSuper : liveSession(id);
      if (!actor) return;
      const saved = readCapability(join(dir, id), id);
      if (saved && timingSafeEqual(Buffer.from(saved), Buffer.from(token))) return actor;
    },
  };
}

const readCommands = new Set(['hello', 'daemon-status', 'upgrade-status', 'board', 'status', 'ls', 'state', 'session-memory', 'gate-show', 'card-evidence', 'rule-status']);
const superCommands = new Set(['daemon-stop', 'upgrade', 'upgrade-apply', 'upgrade-holder', 'layout-up', 'layout-adopt',
  'switch', 'recover', 'project-resume', 'resume', 'pause', 'delivery-admin', 'accounts-switch-agy']);
const memoryCommands = new Set(['mem', 'memory-proposals', 'memory-review', 'memory-index', 'memory-show']);
export const projectManagementCommands = Object.freeze([
  ...[...superCommands].filter(command => command !== 'recover'), ...memoryCommands,
  'activity-history', 'cli-alias', 'gate-pass', 'gate-reject', 'worker-resume', 'accounts-refresh', 'grant',
  'spawn', 'gate-pack', 'handover', 'stop', 'escalate', 'todo', 'rotate', 'rotation-policy',
  'assign', 'keep', 'release', 'audit-findings', 'worker-check', 'worker-handoff', 'senior-override', 'notifications', 'send',
]);
const scopedCommands = new Set(projectManagementCommands);
export function managesProject(command, args) {
  if (command === 'todo') return !['list', 'show'].includes(args.action);
  if (command === 'notifications') return Boolean(args.take) ||
    [args.complete, args.decision, args.resolveDecision, args.gateComplete, args.auditEscalation, args.kind, args.phase]
      .some(value => value !== undefined);
  if (command === 'delivery-admin') return args.action !== 'check';
  // Recovery and the attested upgrade preflight only inspect the destination.
  return scopedCommands.has(command) || Boolean(manualCodexAction(command));
}
export const mayUseLegacyCaller = command => !['delivery-admin', 'accounts-switch-agy'].includes(command) && !manualCodexAction(command) && !memoryCommands.has(command) &&
  (!readCommands.has(command) || command === 'state');

export function authorizeSocketCommand(command, args, actor,
  { project, requestedProjectId, authenticatedProject, workerUpgradePlan = false } = {}) {
  if (project !== undefined && managesProject(command, args)) {
    const { projectId } = projectReceipt(project);
    if (args.project !== undefined && !sameProject(args.project, project, project) ||
        [requestedProjectId, args.projectId].some(id => id !== undefined && id !== projectId) ||
        actor && !actor.external && (authenticatedProject?.project !== project || authenticatedProject.projectId !== projectId)) {
      throw new CommandError('forbidden', 'Project management must use the target project’s socket and a capability for that project.');
    }
  }
  const role = actor?.role;
  let allowed;
  if (command === 'activity-history') {
    if (args.raw === true && !seniorActivityRole(role)) throw new CommandError('raw-forbidden', 'Raw history requires an authenticated senior role');
    if (role === 'worker') throw new CommandError('forbidden', `This Loom caller is not authorized for ${command}`);
    return;
  }
  if (readCommands.has(command)) return;
  if (command === 'cli-alias') {
    if (actor && !actor.external) return;
    throw new CommandError('forbidden', 'Only managed sessions report alias use');
  }
  if (command === 'gate-pass' || command === 'gate-reject') allowed = !actor?.external && ['auditor', 'super'].includes(role);
  else if (command === 'upgrade-plan') allowed = role === 'super' || role === 'worker' && workerUpgradePlan;
  else if (command === 'worker-resume') allowed = ['super', 'leader', 'auditor'].includes(role);
  else if (command === 'resume' && args.tier === 'host') allowed = role === 'super' || role === 'leader';
  else if (superCommands.has(command) || manualCodexAction(command)) allowed = role === 'super';
  else if (memoryCommands.has(command) && actor?.external) allowed = false;
  else if (command === 'mem') {
    allowed = ['leader', 'auditor', 'super'].includes(role) || role === 'worker' && args.action === 'show';
  } else if (command === 'memory-proposals' || command === 'memory-review') {
    allowed = role === 'auditor' || role === 'super';
  } else if (command === 'memory-index' || command === 'memory-show') allowed = role === 'super';
  else if (command === 'accounts-refresh') allowed = role === 'super' || role === 'worker';
  else if (command === 'grant') allowed = canGrantHost(args, role);
  else if (command === 'spawn') {
    allowed = ['super', 'leader', 'auditor', 'worker'].includes(args.role) && (role === 'super' ||
      args['resume-session'] === undefined && role === 'leader' &&
      (args.role === 'worker' && (args.parent === undefined || args.parent === actor.addr || args.parent === actor.pane || args.parent === 'leader') ||
        args.role === 'auditor' && typeof args['handover-from'] === 'string'));
  } else if (command === 'gate-pack' || command === 'handover' || command === 'stop') {
    allowed = role === 'leader' || role === 'super';
  } else if (command === 'escalate') allowed = role === 'leader';
  else if (command === 'todo') {
    allowed = ['list', 'show'].includes(args.action) || ['leader', 'auditor', 'super'].includes(role) ||
      role === 'worker' && ['add', 'done'].includes(args.action);
  } else if (['rotate', 'rotation-policy'].includes(command)) allowed = ['leader', 'auditor', 'super'].includes(role);
  else if (['assign', 'keep', 'release'].includes(command)) allowed = role === 'leader' || role === 'super';
  else if (command === 'audit-findings') {
    allowed = [args.id, args.category, args.evidence, args.regression].every(value => value === undefined) || role === 'auditor';
  } else if (command === 'worker-check') allowed = role === 'worker';
  else if (command === 'worker-handoff') {
    allowed = args.target === undefined ? role === 'worker' : ['leader', 'auditor', 'super'].includes(role);
  }
  else if (command === 'senior-override') allowed = role === 'leader' || role === 'auditor';
  else if (command === 'notifications') {
    allowed = (!args.take || role === 'super') && (args.resolveDecision === undefined || role === 'super') &&
      (args.auditEscalation === undefined || role === 'auditor') &&
      (args.gateComplete === undefined || ['leader', 'super'].includes(role)) &&
      ([args.complete, args.phase, args.decision, args.kind].every(value => value === undefined) ||
        ['leader', 'auditor', 'super'].includes(role));
  } else if (command === 'send') {
    allowed = (args.from === undefined || actor && typeof args.from === 'string' && (args.from === actor.addr || args.from === actor.pane ||
      args.from === 'super' && role === 'super')) &&
      (args.batch === undefined && args.batchSize === undefined || role === 'leader') &&
      (args.mode === 'queue' || ['leader', 'auditor', 'super'].includes(role));
  } else throw new CommandError('invalid-arguments', 'Unknown loomd request');
  if (!allowed) {
    const code = isMagpieAction(manualCodexAction(command)) ? 'permission-denied' : 'forbidden';
    throw new CommandError(code, `This Loom caller is not authorized for ${command}`);
  }
}
