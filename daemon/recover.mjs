import { statSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import { readArtifacts } from '../cli/artifacts.mjs';
import { projectIndex, projectSessions, socketPath } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { deliveryFailed, isBlockedReply, replyConclusion } from '../inbox/message.mjs';
import { storedWorkerTier } from '../lib/worker-tiers.mjs';
import { listGlobalProjects, readGlobalRegistry, resolveAccountDir } from './global-registry.mjs';
import { herdrProjects } from './herdr-layout.mjs';
import { readNotifications } from './notifications.mjs';
import { nativeResumeCapability } from './resume-capabilities.mjs';
import { daemonAbsent, request } from './rpc.mjs';
import { managedIdentity } from './socket-auth.mjs';

const roleOrder = { auditor: 0, leader: 1, worker: 2 };
const exists = path => statSync(path, { throwIfNoEntry: false });

function externalSuperCaller(env) {
  if (env.LOOM_EXTERNAL_SUPER === '1') return { role: 'super', external: true };
  if (env.HC_TERMINAL_ID) {
    try {
      const registered = readGlobalRegistry(env).super?.hcAddress;
      if (registered && registered === env.HC_TERMINAL_ID) return { role: 'super', external: true, hcAddress: registered };
    } catch { /* Fall through to forbidden. */ }
  }
}

export function requireExternalSuperCaller(env = process.env) {
  if (!managedIdentity(env) && externalSuperCaller(env)) return;
  throw new CommandError('forbidden', 'Terminal adoption requires an external Super shell.');
}

export function requireSuperCaller(env = process.env, project) {
  const addr = env.LOOM_ADDR;
  const capability = env.LOOM_CAPABILITY;
  if (addr || capability !== undefined) {
    if (typeof capability === 'string' && capability.startsWith('external-super.')) return { role: 'super', external: true };
    const scope = env.LOOM_PROJECT || project;
    if (addr && scope && isAbsolute(scope) && exists(scope)?.isDirectory()) {
      const row = projectSessions(scope).find(item => item.addr === addr && item.endedAt === null);
      if (row?.role === 'super') return { role: 'super', addr: row.addr, external: false };
    }
    throw new CommandError('forbidden', 'loom recover is Super-only');
  }
  const operator = externalSuperCaller(env);
  if (operator) return operator;
  throw new CommandError('forbidden', 'loom recover is Super-only; run from Super or set LOOM_EXTERNAL_SUPER=1');
}

function workerSettled(row, job, messages) {
  if (job?.closed) return true;
  if (row.endedAt == null || job?.exit) return false;
  const incoming = messages.filter(message => message.target?.addr === row.addr);
  const final = incoming.findLast(message => message.completion?.body && !message.completion.unconfirmed);
  if (!final) return false;
  const { tag } = replyConclusion(final.completion.body);
  if (isBlockedReply(final.completion.body) || tag === 'FAILED' || tag !== 'DONE') return false;
  return messages.some(message => message.received && !deliveryFailed(message) &&
    ((message.resultWorkers ?? []).includes(row.addr) || message.from?.addr === row.addr ||
      message.replyTo === final.id || (message.continuationMembers ?? []).includes(final.id)));
}

function lastActivity(row, journal, incoming) {
  let latest = row.startedAt ?? 0;
  for (const event of journal) {
    const at = event.at ?? event.receivedAt ?? 0;
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  for (const message of incoming) {
    for (const at of [message.createdAt, message.received?.at, message.completion?.at]) {
      if (Number.isFinite(at) && at > latest) latest = at;
    }
  }
  if (Number.isFinite(row.endedAt) && row.endedAt > latest) latest = row.endedAt;
  return latest || null;
}

function pendingCount(row, job, incoming, journal) {
  const hadTurns = journal.some(event => ['turn-start', 'turn-end', 'input-received'].includes(event.type) ||
    ['UserPromptSubmit', 'Stop', 'PreInvocation'].includes(event.hook_event_name));
  return incoming.filter(message => {
    if (message.received) return false;
    if (message.id === job?.firstId && hadTurns) return false;
    if (['queued', 'sending', 'stopping', 'stopped', 'target-ended'].includes(message.phase)) return true;
    return message.phase === 'refused' && message.issue === 'target-exited';
  }).length;
}

function exitReasonFor(row, job, daemonRunning) {
  if (!daemonRunning && row.endedAt === null) return 'daemon-offline';
  if (job?.exit?.reason) return job.exit.reason;
  if (job?.retention?.releasedAt != null) return `released (${job.retention.releasedBy ?? 'idle'})`;
  if (job?.stopping) return 'stopped';
  if (row.endedAt !== null) return 'exited';
  return 'offline';
}

export async function recoverProject(project, { env = process.env, checkDaemon, liveStatus, all = false } = {}) {
  const directory = resolve(project);
  if (!exists(directory)?.isDirectory()) {
    return { project: directory, missing: true, daemonRunning: false, sessions: [] };
  }
  let daemonRunning = false;
  let live = liveStatus;
  if (live !== undefined) {
    daemonRunning = true;
  } else if (checkDaemon) {
    const probed = await checkDaemon(directory);
    daemonRunning = Boolean(probed);
    live = typeof probed === 'object' && probed !== null ? probed : undefined;
  } else if (exists(socketPath(directory))?.isSocket()) {
    try {
      live = await request(directory, 'status', {}, { timeout: 2_000 });
      daemonRunning = true;
    } catch (error) {
      if (!daemonAbsent(error)) throw error;
    }
  }

  const rows = projectSessions(directory);
  const rotations = projectIndex(directory).rotations();
  const artifacts = readArtifacts(directory);
  const messages = artifacts.messages();
  const notifications = readNotifications(directory);
  const incomingByAddr = Map.groupBy(messages, message => message.target?.addr);
  const liveStates = new Map((live?.sessions ?? []).map(item => [item.addr, item]));
  const isLive = row => {
    if (!daemonRunning || row.endedAt !== null) return false;
    const observed = liveStates.get(row.addr);
    if (!observed) return false;
    return !['exited', 'offline', 'closed'].includes(observed.state);
  };
  const replaced = new Set(rotations.filter(item => item.boundAt != null && item.failedAt == null).map(item => item.predecessor));
  const fullCompletions = notifications.filter(event => event.type === 'project-completed' && event.phase === undefined);

  const history = rows.map(row => ({ row, job: artifacts.job(row.addr) }));
  const seniors = Map.groupBy(history.filter(({ row }) => ['auditor', 'leader'].includes(row.role)),
    ({ row }) => JSON.stringify([row.project, row.role]));
  const latestSeniors = new Set([...seniors.values()].filter(list => !list.some(({ row }) => isLive(row)))
    .map(list => list.findLast(({ row, job }) => !replaced.has(row.addr) && !job?.handoverFailure)));

  const latestWorkerByTask = new Map();
  for (const entry of history.filter(({ row }) => row.role === 'worker')) {
    const { row } = entry;
    const key = JSON.stringify([row.project, row.task ?? row.addr]);
    const prior = latestWorkerByTask.get(key);
    if (!prior || (row.startedAt ?? 0) >= (prior.row.startedAt ?? 0)) latestWorkerByTask.set(key, entry);
  }
  const unsettledWorkers = new Set([...latestWorkerByTask.values()].filter(({ row, job }) => !workerSettled(row, job, messages)));
  const openCardParents = new Set([...unsettledWorkers].filter(({ row }) => row.task).map(({ row }) => row.parent));

  function needsRecovery(entry) {
    const { row, job } = entry;
    if (row.role === 'worker') return !job?.closed && (job?.exit || job?.error ||
      unsettledWorkers.has(entry) && (row.task || row.endedAt === null || !job?.stopping));
    if (replaced.has(row.addr) || job?.handoverFailure) return false;
    if (job?.exit || job?.error || openCardParents.has(row.addr)) return true;
    if (!latestSeniors.has(entry)) return false;
    const completedAfter = fullCompletions.some(event => event.project === row.project && event.at >= (row.startedAt ?? 0));
    return row.endedAt === null || !(job?.stopping || completedAfter);
  }

  const candidates = history.flatMap(entry => {
    const { row, job } = entry;
    if (isLive(row) && !job?.closed || !all && !Object.hasOwn(roleOrder, row.role)) return [];
    const include = all || needsRecovery(entry);
    const incoming = incomingByAddr.get(row.addr) ?? [];
    if (!include && !incoming.length) return [];
    const journal = artifacts.journal(row.addr);
    const pending = pendingCount(row, job, incoming, journal);
    return include || pending ? [{ row, job, incoming, journal, pending }] : [];
  });

  candidates.sort((a, b) => (roleOrder[a.row.role] ?? 9) - (roleOrder[b.row.role] ?? 9) ||
    (a.row.startedAt ?? 0) - (b.row.startedAt ?? 0) || a.row.addr.localeCompare(b.row.addr, 'en'));

  const sessions = candidates.map(({ row, job, incoming, journal, pending }) => ({
    addr: row.addr,
    role: row.role,
    backend: row.backend,
    cli: row.cli,
    model: row.model,
    effort: row.effort,
    sessionId: row.sessionId ?? null,
    lastActivityAt: lastActivity(row, journal, incoming),
    exitReason: exitReasonFor(row, job, daemonRunning),
    pendingDeliveries: pending,
    task: row.task ?? null,
    wave: row.wave ?? null,
    worktree: row.cwd ?? directory,
    ...(row.role === 'worker' && {
      workerTier: storedWorkerTier(job),
      hasHostGrant: Boolean(job?.hostGrant),
    }),
    accountDir: job?.accountDir ?? resolveAccountDir(row.cli, env),
    nativeResume: nativeResumeCapability({
      cli: row.cli, backend: row.backend, sessionId: row.sessionId,
      cliVersion: job?.cliVersion, project: directory, row, job, env,
    }),
  }));

  return { project: directory, daemonRunning, sessions, ...(all && { all }) };
}

export async function recoverAllProjects({ env = process.env, checkDaemon, all = false } = {}) {
  const registered = listGlobalProjects(env).map(item => item.dir);
  const layoutProjects = herdrProjects(env);
  const dirs = [...new Set([...registered, ...layoutProjects])].sort((a, b) => a.localeCompare(b, 'en'));
  const projects = [];
  for (const dir of dirs) {
    projects.push(await recoverProject(dir, { env, checkDaemon, all }));
  }
  const totalUnrecovered = projects.reduce((sum, item) => sum + item.sessions.length, 0);
  return { ok: true, projects, totalUnrecovered };
}

export function formatRecoverText(report) {
  const projects = report.projects ?? [report];
  if (!projects.length) return '无已登记项目。';
  const lines = [];
  for (const project of projects) {
    const status = project.missing ? 'missing' : project.daemonRunning ? 'loomd online' : 'loomd offline';
    lines.push(`${basename(project.project)} (${project.project}) · ${status} · ${project.all ? '历史会话' : '待恢复'} ${project.sessions.length}`);
    if (!project.sessions.length) {
      lines.push(project.all ? '  无历史会话' : '  无应在而不在的会话');
      continue;
    }
    for (const item of project.sessions) {
      const activity = item.lastActivityAt ? new Date(item.lastActivityAt).toISOString() : 'unknown';
      const resumeText = item.nativeResume.supported
        ? `可原生续接 (${item.nativeResume.resumeCommand})`
        : `不可原生续接 (${item.nativeResume.reason}; 新开: ${item.nativeResume.freshCommand})`;
      const card = item.task ? ` task=${item.task}${item.wave ? '/' + item.wave : ''}` : '';
      lines.push(`  [${item.role}] ${item.addr}${card} · ${item.cli}/${item.model ?? '?'} · sid=${item.sessionId ?? 'none'} · last=${activity} · reason=${item.exitReason} · pending=${item.pendingDeliveries} · cwd=${item.worktree} · ${resumeText}`);
    }
  }
  return lines.join('\n');
}
