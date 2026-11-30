import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { readScheduleQueue as offlineScheduleQueue } from '../lib/cell/queue.mjs';

import { readArtifacts } from './artifacts.mjs';
import { auditorCallsPerTurnTarget, projectCost } from './cost.mjs';
import { request, daemonAbsent } from '../daemon/rpc.mjs';
import { activeOrgNotices, readOrg, workerCardFindings } from '../daemon/org.mjs';
import { summarizeAuditFindings } from '../daemon/audit-findings.mjs';
import { readNotifications } from '../daemon/notifications.mjs';
import { deliveryFailed, isBlockedReply } from '../inbox/message.mjs';
import { managedProject, projectIndex, projectSessions } from './project.mjs';
import { pendingWork, stalledDeliveries, stallText, suppressedReplies, suppressedReplyText } from '../inbox/engine.mjs';
import { isStartupBlocker } from '../tui/agent-status.mjs';
import { auditorWakeFiltered } from '../daemon/routing.mjs';
import { clip } from '../evidence/checks.mjs';
import { seniorToolSummary } from '../daemon/senior-tools.mjs';
import { readAccounts, redactAccountText } from '../daemon/accounts.mjs';
import { buildAccountsView } from '../lib/accounts/view.mjs';
import { readStandingHostGrants } from '../daemon/host-grants.mjs';
import { accountSummaryLines } from './accounts.mjs';
import { readLayout } from '../daemon/herdr-layout.mjs';
import { storedHostUnconfined, storedWorkerTier } from '../lib/worker-tiers.mjs';
import { rotatingRoles } from '../index/index.mjs';
import { rootEvents, sessionContext } from '../lib/session-context.mjs';
import { historyReader } from './history.mjs';
import { unresolvedDecisions } from '../daemon/idle-alarm.mjs';
import { readOfflineHealth } from '../daemon/project-health.mjs';
import { decisionSummary, openTodos, scopeSummary } from './status-health.mjs';
import { readAccountAliases, readPolicy, workerReuseLimits, workerWarmMs } from './policy.mjs';
import { retainedState, retentionStatus, reuseStatus, workerCardId, workerContext, workerDetails, workerMetrics } from '../daemon/worker-retention.mjs';

export { offlineScheduleQueue };

const statusWindowMs = 24 * 60 * 60_000;
const withinStatusWindow = (at, now) => Number.isFinite(at) && at >= now - statusWindowMs;

export async function sessionMemory(project) {
  if (managedProject(project)) {
    try { return (await request(project, 'session-memory')).memory; }
    catch (error) { if (!daemonAbsent(error)) throw error; }
  }
  return null;
}

export function memoryLabel({ rssKiB, unavailableSessions }) {
  return `${rssKiB == null ? 'unavailable' : (rssKiB / 1024).toFixed(1) + ' MiB RSS'}` +
    (unavailableSessions ? ` · ${unavailableSessions} unmeasured` : '');
}

export function auditorCallsPerTurnLabel(value, target = auditorCallsPerTurnTarget) {
  if (!Number.isFinite(value)) return `— (target ≤ ${target})`;
  return `${value.toFixed(1)} (target ≤ ${target})` + (value > target ? ' · over target' : '');
}

export const workerMetricsLabel = ({ gate, newSpawns, revives, coldRevives, coldRevivesMeasured, coldReviveTokens,
  reuses, crossCardReuses, workerHandoffs, firstReportMismatches, thresholdRetirements,
  averageRetirementContextPercent, leader, ttl, operator, closed, fixAfterReject }) =>
  [gate, `new ${newSpawns}`, `revived ${revives}`, `closed ${closed}`, `TTL offline ${ttl}`,
    reuses != null && `reused ${reuses}`, thresholdRetirements != null && `threshold retirements ${thresholdRetirements}`,
    crossCardReuses && `cross-card ${crossCardReuses}`, workerHandoffs && `handoffs ${workerHandoffs}`,
    firstReportMismatches && `first-report mismatches ${firstReportMismatches}`,
    averageRetirementContextPercent != null && `mean retirement context ${Math.round(averageRetirementContextPercent)}%`,
    leader && `Leader offline ${leader}`, operator && `operator offline ${operator}`,
    coldRevives && `cold ${coldRevivesMeasured ? coldReviveTokens + ' tokens' : 'usage unavailable'} (${coldRevivesMeasured}/${coldRevives} measured)`,
    fixAfterReject?.new.rounds + fixAfterReject?.revived.rounds > 0 &&
      `post-REJECT approved/decided · new ${fixAfterReject.new.approved}/${fixAfterReject.new.decided} · revived ${fixAfterReject.revived.approved}/${fixAfterReject.revived.decided}`]
    .filter(Boolean).join(' · ');

export function scheduleQueueLines(queue = []) {
  const pad = part => String(part).padStart(2, '0');
  return queue.map(({ task, reason, resetsAt, detail }) => {
    const date = new Date(Number.isFinite(resetsAt) ? resetsAt : NaN);
    const recovery = Number.isNaN(date.getTime()) ? '等待恢复' :
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return redactAccountText([task, reason, recovery, detail].filter(Boolean).join(' · '));
  });
}

export async function projectStatus(project, { all = false, rpc = request, now: clock = Date.now, timeZone } = {}) {
  const now = typeof clock === 'function' ? clock() : clock;
  const recent = at => withinStatusWindow(at, now);
  const visible = at => all || recent(at);
  let remote;
  if (managedProject(project)) {
    try { remote = await rpc(project, 'status', { all }); }
    catch (error) { if (!daemonAbsent(error)) throw error; }
  }
  const { sessions: live, exits, rotationPolicy, memory, workerMetrics: metrics, aliasUsage, todos, standingHostGrants } = remote ?? {};
  let releaseTimeoutCount = remote?.releaseTimeoutCount;
  const scheduleQueue = remote ? remote.scheduleQueue ?? [] : await offlineScheduleQueue(project);
  const rotations = projectIndex(project).rotations();
  const rows = projectSessions(project);
  const activeAddresses = new Set(rows.filter(row => row.endedAt == null).map(row => row.addr));
  const states = new Map((live ?? []).map(row => [row.addr, row]));
  const artifacts = readArtifacts(project);
  const jobs = new Map(rows.map(row => [row.addr, artifacts.job(row.addr)]));
  let policy = {};
  try { policy = readPolicy(project, { optional: true }); } catch {}
  const retentionFor = row => states.get(row.addr)?.retention ?? retentionStatus(jobs.get(row.addr), now, workerWarmMs(policy, row.cli));
  const lifecycle = row => {
    const retention = retentionFor(row);
    return states.get(row.addr)?.state ?? (retention ? retainedState(retention, false, row.endedAt != null) :
      row.endedAt != null ? 'exited' : 'offline');
  };
  const runtimeState = row => states.get(row.addr)?.runtimeState ?? lifecycle(row);
  const messages = artifacts.messages();
  const incoming = Map.groupBy(messages, message => message.target.addr);
  const org = readOrg(project);
  const details = row => {
    const observed = states.get(row.addr);
    if (observed?.retention) {
      const { contextPercent, contextAfterCompactionPercent, lastResultTag, compactions, reuse, retirementReason, handoff, firstReportCheck } = observed;
      return { contextPercent, contextAfterCompactionPercent, lastResultTag, compactions, reuse, retirementReason, handoff, firstReportCheck };
    }
    const context = jobs.get(row.addr)?.retention?.lastContext ?? workerContext(artifacts.journal(row.addr));
    const job = jobs.get(row.addr);
    const inputs = incoming.get(row.addr) ?? [];
    const cardId = workerCardId(inputs, job?.firstId);
    const findings = workerCardFindings(org, cardId);
    const incident = findings.findLast(finding => finding.kind === 'overreach' || finding.kind === 'fabrication');
    const draft = job?.workerHandoff;
    const handoff = draft?.ready || draft?.reason !== 'no-progress' && (draft?.cardId == null || draft.cardId === cardId) ?
      draft : undefined;
    return { ...(job?.firstReportCheck?.status === 'mismatch' ? { lastResultTag: 'BLOCKED' } :
      job?.retention?.resultUnconfirmedAt != null ? { lastResultTag: 'UNCONFIRMED' } : workerDetails(inputs)), ...context,
      ...(row.role === 'worker' && reuseStatus(job, row.endedAt != null, context, workerReuseLimits(policy), findings)),
      ...((handoff || incident && row.endedAt == null) && { handoff: handoff ?? { reason: incident.kind, ready: false } }),
      ...(job?.firstReportCheck && { firstReportCheck: job.firstReportCheck }) };
  };
  const notifications = readNotifications(project);
  const health = remote?.health ?? readOfflineHealth(project, now, notifications, policy.idleAlarm);
  const closedFindings = new Set(notifications.filter(event => event.type === 'audit-finding-closed' && !visible(event.at))
    .map(event => JSON.stringify([event.project, event.phase, event.finding])));
  const auditEvents = notifications.filter(event =>
    ['audit-finding', 'audit-finding-closed'].includes(event.type) &&
    !closedFindings.has(JSON.stringify([event.project, event.phase, event.finding])));
  const auditFindings = [...Map.groupBy(auditEvents, event => event.project)].flatMap(([name, events]) =>
    [...new Set(events.filter(event => event.type === 'audit-finding').map(event => event.phase))]
      .map(phase => ({ project: name, ...summarizeAuditFindings(events, phase) })));
  const relay = artifacts.relay();
  const pendingWaves = new Set(messages.filter(message => message.waveKey &&
    ['queued', 'sending', 'stopped', 'stopping'].includes(message.phase)).map(message => message.waveKey));
  const waves = Object.entries(relay.waves ?? {}).filter(([key, wave]) => !wave.closed || pendingWaves.has(key)).map(([key, wave]) => ({
    key, wave: wave.id, parent: wave.parent, members: wave.members, deliver: wave.deliver ?? 'barrier',
    state: wave.closed ? 'queued' : wave.deliver === 'stream' ? 'streaming' : wave.deadline == null ? 'dispatching' : 'pending',
  }));
  const ended = new Set(rows.filter(row => row.endedAt != null).map(row => row.addr));
  const { pendingContinuations } = pendingWork(messages, undefined, undefined, addr => ended.has(addr));
  const latest = [...new Map(rows.filter(row => row.role === 'worker')
    .map(row => [JSON.stringify([row.project, row.task]), row])).values()];
  const selected = new Set(waves.flatMap(wave => wave.members ?? []));
  const leaders = new Set(rows.filter(row => row.role === 'leader').map(row => row.addr));
  const byId = new Map(messages.map(message => [message.id, message]));
  const undelivered = new Set(messages.filter(message =>
    !message.received &&
    leaders.has(message.target.addr) && message.issue !== 'superseded').flatMap(message => [
    ...(message.resultWorkers ?? []),
    ...(message.continuationMembers ?? []).map(id => byId.get(id)?.target.addr),
    ...(message.replyTo ? [message.from?.addr ?? byId.get(message.replyTo)?.target.addr] : []),
    // Old relay records contain the worker address in the result heading.
    ...(message.waveBatch && !message.resultWorkers ? [...message.text.matchAll(/^\S+ ((?:loom|oar)-[0-9a-f-]+) (?:DONE|FAILED|BLOCKED|UNCONFIRMED)\b/gm)]
      .map(match => match[1]) : []),
  ]));
  const inFlight = row => activeAddresses.has(row.addr) || selected.has(row.task + '/' + row.addr);
  const cards = latest.filter(row => all || inFlight(row) || undelivered.has(row.addr)).map(row => {
    const turn = messages.findLast(message => message.target.addr === row.addr && message.completion?.body);
    const key = row.task + '/' + row.addr;
    const status = relay.progress?.[key]?.result?.outcome?.toLowerCase();
    const mismatch = jobs.get(row.addr)?.firstReportCheck?.status === 'mismatch';
    const state = undelivered.has(row.addr) ? 'result-undelivered' : mismatch ? 'blocked' : turn ? isBlockedReply(turn.completion.body) ? 'blocked' :
      /^\**FAILED\b/i.test(turn.completion.body.trimStart()) ? 'failed' : 'done' : status ?? lifecycle(row);
    return { task: row.task, addr: row.addr, wave: row.wave, state, lifecycle: lifecycle(row), runtimeState: runtimeState(row),
      ...(retentionFor(row) && { retention: retentionFor(row), ...details(row) }),
      active: inFlight(row) };
  });
  const blocked = [
    ...cards.filter(card => card.state === 'blocked' || card.runtimeState === 'stuck' || isStartupBlocker(card.runtimeState))
      .map(card => ({ task: card.task, addr: card.addr,
        ...(isStartupBlocker(card.runtimeState) && { reason: card.task + ' ' + card.runtimeState }) })),
    ...rows.filter(row => row.role !== 'worker' && (runtimeState(row) === 'stuck' || isStartupBlocker(runtimeState(row))))
      .map(row => ({ addr: row.addr, reason: row.role + ' ' + runtimeState(row) })),
    ...unresolvedDecisions(notifications)
      .map(event => ({ addr: event.addr, reason: event.text })),
  ];
  const workers = new Set(rows.filter(row => row.role === 'worker').map(row => row.addr));
  const seniorTools = seniorToolSummary(project, rows);
  const notices = [...activeOrgNotices(org).map(notice => ({ ...notice, audience: 'leader' })),
    ...notifications.flatMap(event =>
      event.type === 'auditor-budget-exceeded' ? [{ ...event, audience: 'super' }] :
        event.type === 'stuck' && workers.has(event.addr) ? [{ ...event, audience: 'leader' }] :
          ['red-escalation', 'senior-override-budget', 'senior-tool-output-share'].includes(event.type) ? [event] : []),
  ].filter(notice => visible(notice.at)).sort((a, b) => b.at - a.at);
  const digestReceived = new Set(messages.filter(message => message.received && !deliveryFailed(message))
    .flatMap(message => message.auditorDigestIds ?? []));
  const filtered = messages.filter(message => message.issue === auditorWakeFiltered &&
    (visible(message.refusedAt ?? message.createdAt) || message.from && activeAddresses.has(message.target.addr) &&
      !digestReceived.has(message.id))).map(message => ({
    id: message.id, target: message.target.addr, from: message.from?.addr, at: message.refusedAt ?? message.createdAt,
    ...(message.from && { digest: digestReceived.has(message.id) ? 'received' : 'next-wake' }),
  }));
  const git = spawnSync('git', ['--no-pager', 'log', '--first-parent', '--merges', '-5', '--format=%H%x09%ct%x09%s'],
    { cwd: project, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  const history = (git.stdout ?? '').trim().split('\n').filter(Boolean).map(line => {
    const [, sha, seconds, subject] = /^(\S+)\t(\d+)\t(.*)$/.exec(line) ?? [];
    return { sha, at: Number(seconds) * 1000, subject };
  });
  const verified = rows.flatMap(row => artifacts.cards(row.addr)).filter(({ data }) => data.git?.merge?.integrated)
    .sort((a, b) => b.data.endedAt - a.data.endedAt).map(({ data }) => ({
      sha: data.git.head, at: data.endedAt, subject: data.task, ref: data.git.merge.ref,
    }));
  const merges = [...new Map([...history, ...verified].filter(merge => merge.sha).map(merge => [merge.sha, merge])).values()]
    .filter(merge => visible(merge.at)).sort((a, b) => b.at - a.at).slice(0, 5);
  const reader = historyReader(project);
  const { byRole, rawTokens, missing, pyramid, memoryExtractor, memoryPilot, auditorCallsPerTurn, auditorCallsPerTurnTarget: target } =
    projectCost(project, rows, { includeAcceptance: false, now, reader });
  const rotationNotices = notifications.filter(event =>
    /^(leader|auditor)-handover-failed$/.test(event.type) && visible(event.at) ||
    /^(leader|auditor)-rotation-proposed$/.test(event.type) && (all || activeAddresses.has(event.addr))).reverse();
  const startOfDay = new Date(now).setHours(0, 0, 0, 0);
  const rotationDetails = rotations.filter(rotation => rotation.failedAt != null ? visible(rotation.failedAt) :
    rotation.verifiedAt == null || visible(rotation.verifiedAt)).map(rotation => ({ ...rotation,
    reason: artifacts.job(rotation.successor)?.rotationReason ??
      notifications.findLast(event => event.addr === rotation.predecessor && event.at <= rotation.startedAt &&
        event.type === `${rotation.role}-rotation-proposed`)?.reason ?? null,
  }));
  const rotationsToday = Object.fromEntries(rotatingRoles.map(role => [role, rotationDetails.filter(rotation =>
    rotation.role === role && rotation.boundAt >= startOfDay && rotation.boundAt <= now)]));
  const seniorSessions = rows.filter(row => rotatingRoles.includes(row.role) && (all || activeAddresses.has(row.addr))).map(row => {
    const { items, raw, transcriptBytes } = reader.sessionHistory(row);
    const events = rootEvents(row, artifacts.journal(row.addr));
    return { addr: row.addr, role: row.role, cli: row.cli, model: row.model, endedAt: row.endedAt,
      turns: items.length, runtimeMs: row.startedAt == null ? null : Math.max(0, (row.endedAt ?? now) - row.startedAt), transcriptBytes,
      context: sessionContext(row, { items, raw: raw.map(item => item.row) }, { events, statusline: artifacts.context(row.addr) }) };
  });
  const seniorByAddress = new Map(seniorSessions.map(metric => [metric.addr, metric]));
  const awaitingAck = new Set(rotations.filter(item => item.boundAt == null && item.failedAt == null)
    .map(item => item.successor));
  const rotating = new Set(rotations.filter(item => item.boundAt != null && item.verifiedAt == null && item.failedAt == null)
    .map(item => item.successor));
  const awaitingUser = rows.flatMap(row => {
    const prompt = states.get(row.addr)?.userPrompt;
    return prompt && row.endedAt === null ? [{ addr: row.addr, role: row.role, ...prompt }] : [];
  });
  const sessionHealth = rows.flatMap(row => {
    if (!all && !activeAddresses.has(row.addr)) return [];
    const health = states.get(row.addr)?.liveness ?? (!live && row.endedAt == null && jobs.get(row.addr)?.liveness?.health);
    return health ? [{ addr: row.addr, role: row.role, ...health,
      ...(health.status === 'waiting-poll' && { zeroProgressMs: health.zeroProgressMs ?? Math.max(0, now - health.since) }) }] : [];
  });
  const crashed = exits ?? rows.flatMap(row => {
    const exit = row.endedAt != null && jobs.get(row.addr)?.exit;
    return exit && !rotations.some(item => item.predecessor === row.addr && item.boundAt != null && item.failedAt == null) ?
      [{ addr: row.addr, role: row.role, ...exit }] : [];
  });
  const byAddress = new Map(rows.map(row => [row.addr, row]));
  const incidents = new Map(crashed.filter(exit => visible(exit.since)).map(exit => [exit.addr, exit]));
  for (const rotation of rotationDetails) {
    if (rotation.failedAt != null) {
      incidents.set(rotation.successor, { ...incidents.get(rotation.successor), addr: rotation.successor, role: rotation.role,
        status: 'handover-failed', since: rotation.failedAt, reason: rotation.failure });
    }
  }
  const deliveryAlerts = stalledDeliveries(messages).map(item =>
    ({ ...item, role: byAddress.get(item.target)?.role, since: item.stalledAt }));
  const rawAccounts = readAccounts(project, { now: clock });
  const accountsView = buildAccountsView(rawAccounts, {
    now: clock,
    timeZone,
    aliases: readAccountAliases(project, { includeProfiles: false }),
  });
  const { accounts, diagnostics = [], snapshotUnavailable } = accountsView;
  const grants = standingHostGrants ?? readStandingHostGrants(project, now);
  const gateKey = (project, gate) => JSON.stringify([project, gate]);
  const currentGates = new Set(rows.filter(row => row.role === 'worker' && (inFlight(row) || recent(row.endedAt)))
    .map(row => gateKey(row.project, jobs.get(row.addr)?.barrier ?? row.wave)));
  releaseTimeoutCount ??= rows.filter(row => row.role === 'worker' && row.endedAt == null &&
    jobs.get(row.addr)?.retention?.releaseTimeoutAt != null &&
    jobs.get(row.addr)?.retention?.releasedAt == null).length;
  return { ok: true, accounts, scheduleQueue, releaseTimeoutCount,
    health: all ? health : { ...health, roles: health.roles.filter(row => row.state !== 'exited'),
      alerts: health.alerts.filter(alert => visible(alert.at) || !ended.has(alert.addr)) },
    standingHostGrants: grants.filter(grant => grant.closedAt == null && grant.expiresAt > now || visible(grant.closedAt ?? grant.expiresAt)),
    ...(aliasUsage && Object.keys(aliasUsage).length && { aliasUsage }), ...(todos && { todos: all ? todos : openTodos(todos) }),
    ...(diagnostics.length && { accountDiagnostics: diagnostics }),
    ...(snapshotUnavailable && { accountSnapshotUnavailable: true }), running: Boolean(live), layout: readLayout(project), stalledDeliveries: deliveryAlerts, awaitingUser, sessionHealth, exits: [...incidents.values()],
    suppressedReplies: suppressedReplies(messages).filter(reply => visible(reply.at)).sort((a, b) => b.at - a.at),
    sessions: rows.filter(row => activeAddresses.has(row.addr) || all && retentionFor(row)).map(row => {
      const job = jobs.get(row.addr);
      const authMode = row.cli === 'claude' ? job?.authMode : undefined;
      const unconfined = states.get(row.addr)?.unconfined ?? storedHostUnconfined(job);
      return { role: row.role, addr: row.addr, cli: row.cli, task: row.task, state: lifecycle(row),
        ...(states.get(row.addr)?.rules && { rules: states.get(row.addr).rules }),
        ...(seniorByAddress.has(row.addr) && { metrics: seniorByAddress.get(row.addr),
          rotationsToday: rotationsToday[row.role].length }),
        ...(retentionFor(row) && { retention: retentionFor(row), runtimeState: runtimeState(row), ...details(row) }),
        ...(states.get(row.addr)?.rotationDue && { rotationDue: true }),
        ...(states.get(row.addr)?.compactions != null && { compactions: states.get(row.addr).compactions }),
        ...(row.role === 'worker' && { workerTier: states.get(row.addr)?.workerTier ?? storedWorkerTier(job),
          ...(unconfined && { unconfined: true }) }),
        ...(authMode && { authMode }),
        ...(states.get(row.addr)?.userPrompt && { userPrompt: states.get(row.addr).userPrompt }),
        ...(states.get(row.addr)?.lastProgressAt != null && { lastProgressAt: states.get(row.addr).lastProgressAt }),
        ...(states.get(row.addr)?.pathWarnings && { pathWarnings: states.get(row.addr).pathWarnings }),
        ...(states.get(row.addr)?.memoryIsolation && { memoryIsolation: states.get(row.addr).memoryIsolation }),
        ...(states.get(row.addr)?.hookGap && { hookGap: states.get(row.addr).hookGap }),
        ...(rotating.has(row.addr) && { awaitingVerifiedReport: true }),
        ...(awaitingAck.has(row.addr) && { awaitingHandoverAck: true }) };
    }),
    waves, pendingContinuations, cards: cards.filter(card => card.active || ['blocked', 'result-undelivered'].includes(card.state)),
    blocked, notices, auditFindings, merges, ...(rotationPolicy && { rotationPolicy: all ? rotationPolicy : rotationPolicy.map(scope => ({ ...scope,
      ...(scope.handovers && { handovers: scope.handovers.filter(item => item.waiting || recent(item.failed?.at ?? item.completedAt)) }),
      ...(scope.noteReviews && { noteReviews: scope.noteReviews.filter(item => !item.closed || recent(item.at)) }),
      ...(scope.passive && { passive: scope.passive.filter(item => recent(item.at)) }),
      ...(scope.probes && { probes: scope.probes.filter(item => recent(item.at)) }),
    })) }), rotations: rotationDetails, rotationsToday, seniorSessions, rotationNotices,
    seniorTools: seniorTools.filter(item => visible(item.at)), memoryExtractor, memoryPilot, routing: { filtered },
    memory: memory ?? null, workerMetrics: (metrics ?? workerMetrics(rows, addr => jobs.get(addr), artifacts.journal, messages))
      .filter(item => all || currentGates.has(gateKey(item.project, item.gate))),
    cost: { rawTokens, byRole: Object.fromEntries(Object.entries(byRole).map(([role, value]) => [role, value.rawTokens])),
      usageByRole: byRole, auditorCallsPerTurn, auditorCallsPerTurnTarget: target, pyramid, missingSessions: missing.length },
  };
}

const safe = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').slice(0, 180);
const brief = (value, bytes = 64) => value == null ? undefined : clip(safe(value), bytes);
const statusTextBudget = 1024;
const statusTextLineLimit = 20;
const statusTextDetails = 'Details in loom status --all';

function currentStalls(result, now) {
  const active = new Set(result.sessions.map(row => row.addr));
  return (result.stalledDeliveries ?? []).filter(row => withinStatusWindow(row.since, now) || active.has(row.target));
}

export function compactStatus(result, now = Date.now()) {
  const { ok, running, aliasUsage, health, cost } = result;
  const recent = at => withinStatusWindow(at, now);
  const incident = ({ addr, role, status, kind, since, reason, summary, retryAt }) =>
    ({ addr, role, status, kind, since, reason: brief(reason ?? summary), retryAt });
  const todos = (result.todos ?? []).map(({ id, owner, subject, text, stage, overdue }) =>
    ({ id, owner, text: brief(text ?? subject), stage, ...(overdue && { overdue }) }));
  const sessions = result.sessions.map(({ addr, role, cli, task, state, rules, authMode, workerTier,
    unconfined, awaitingHandoverAck, awaitingVerifiedReport, rotationDue, pathWarnings }) =>
    ({ addr, role, cli, task, state, rules, authMode, workerTier, unconfined, awaitingHandoverAck, awaitingVerifiedReport, rotationDue,
      ...(pathWarnings?.length && { pathWarnings: pathWarnings.map(({ reason }) => ({ reason: brief(reason) })) }) }));
  const stalledDeliveries = currentStalls(result, now)
    .map(({ id, target, since, reason, ageMs }) => ({ id, target, since, reason: brief(reason), ageMs }));
  const alerts = health.alerts.filter(row => recent(row.at))
    .map(({ id, kind, addr, at, text }) => ({ id, kind, addr, at, text: brief(text) }));
  const projects = health.projects.map(({ project, lastProgressAt, stalledMs, pendingCount, pendingDecisions = [], alertCount, reason }) =>
    ({ project, lastProgressAt, stalledMs, pendingCount, alertCount, reason,
      ...(pendingDecisions.length && { pendingDecisions: pendingDecisions.map(({ id, text }) => ({ id, text: brief(text) })) }) }));
  return { ok, running, todos, sessions, aliasUsage, health: { projects, ...(alerts.length && { alerts }) },
    ...(result.cards.length && { cards: result.cards.map(({ addr, task, wave, state }) => ({ addr, task, wave, state })) }),
    ...(stalledDeliveries.length && { stalledDeliveries }),
    ...(result.sessionHealth.length && { sessionHealth: result.sessionHealth.map(incident) }),
    ...(result.awaitingUser.length && { awaitingUser: result.awaitingUser.map(incident) }),
    exits: result.exits.map(incident),
    rotations: result.rotations.map(({ role, successor, startedAt, failedAt, verifiedAt, failure, reason }) =>
      ({ role, successor, startedAt, failedAt, verifiedAt, reason: brief(failure ?? reason) })),
    rotationNotices: result.rotationNotices.map(({ type, addr, at, text }) => ({ type, addr, at, text: brief(text) })),
    suppressedReplies: result.suppressedReplies,
    notices: result.notices.map(({ type, addr, task, at, reason, text }) =>
      ({ type, addr, task, at, text: brief(text ?? reason) })),
    counts: { accounts: result.accounts.length, waves: result.waves.length, continuations: result.pendingContinuations.length,
      blocked: result.blocked.length, filteredDeliveries: result.routing.filtered.length, releaseTimeouts: result.releaseTimeoutCount,
      standingHostGrants: result.standingHostGrants.length },
    cost: { rawTokens: cost.rawTokens, auditorCallsPerTurn: cost.auditorCallsPerTurn,
      auditorCallsPerTurnTarget: cost.auditorCallsPerTurnTarget },
  };
}

function compactAccountLines(data, { now, timeZone }) {
  const { accounts, snapshotUnavailable } = buildAccountsView(data, { now, timeZone });
  const rows = accounts.map(account => {
    const { cli, plan, planDisplay, displayName, tokenStatus, windows } = account;
    const window = windows[0];
    return redactAccountText([cli, plan && planDisplay, brief(displayName, 28),
      Number.isFinite(window?.usedPercent) && `${window.label} ${window.usedPercent}% used`,
      tokenStatus === 'access-token-expired' && 'token expired'].filter(Boolean).join(' '));
  });
  if (snapshotUnavailable) rows.push('snapshot unavailable');
  return rows;
}

export function printStatus(result, options = {}) {
  const { all = false, now, timeZone } = options;
  const write = typeof options === 'function' ? options : console.log;
  let bytes = Buffer.byteLength(statusTextDetails) + 1;
  let lines = 1;
  function print(line) {
    if (all) return write(line);
    const text = clip(line, 320);
    const size = Buffer.byteLength(text) + 1;
    if (lines >= statusTextLineLimit || bytes + size > statusTextBudget) return;
    bytes += size;
    lines++;
    write(text);
  }
  function section(label, rows, format, limit, always = false) {
    rows ??= [];
    if (!all && !always && !rows.length) return;
    const shown = rows.slice(0, limit).map(row => safe(format(row)));
    if (rows.length > limit) shown.push('… ' + (rows.length - limit) + ' more in ' + (all ? '--all --json' : '--all'));
    print(label + ' · ' + (shown.join('  |  ') || 'none'));
  }
  const stamp = value => Number.isFinite(value) ? new Date(value).toISOString() : 'unknown time';
  const incident = row => [row.role ?? 'unassigned', row.addr, row.status ?? row.kind, stamp(row.since),
    row.reason ?? row.summary, ...(row.retryAt != null ? [`retry ${stamp(row.retryAt)}`] : [])].join(' · ');
  const releasePaths = result.sessions.flatMap(row => (row.pathWarnings ?? []).map(warning => ({ ...row, ...warning })));
  const accountData = { accounts: result.accounts, diagnostics: result.accountDiagnostics, snapshotUnavailable: result.accountSnapshotUnavailable };
  const queue = () => {
    const lines = scheduleQueueLines(result.scheduleQueue);
    if (!lines.length) return;
    print('Schedule queue');
    for (const line of lines) print('  ' + line);
  };
  print('Loom · ' + safe(all ? result.project : basename(result.project)) + (result.running ? ' · online' : ' · offline'));
  if (result.sessions.some(row => row.rules)) section('Rules', result.sessions.filter(row => row.rules), ({ role, rules }) =>
    [role, rules.state, rules.ruleVersion, all && rules.rulingsVersion].filter(Boolean).join(' · '), 8);
  section('Roles', result.sessions, row => [row.role ?? 'unassigned', row.cli, row.state,
    row.awaitingHandoverAck ? 'awaiting handover acknowledgement' :
      row.awaitingVerifiedReport ? 'awaiting report' : row.task ?? (all || !row.role || row.role === 'worker' ? row.addr : undefined),
    row.rotationDue && (all ? 'rotate at card boundary' : 'rotation due')].filter(Boolean).join(' '), 6, true);
  if (!all) {
    const todos = result.todos ?? [];
    if (todos.length) print(`Open todos · ${todos.length} · ` + todos.slice(0, 10).map(row => brief(row.id, 24)).join(' '));
    const summary = row => [row.addr, row.status ?? row.kind, brief(row.reason ?? row.summary)].filter(Boolean).join(' ');
    const rotations = new Set(result.rotationNotices.map(row => row.addr));
    section('Exited', result.exits.filter(row => row.status !== 'handover-failed' || !rotations.has(row.addr)), summary, 6);
    for (const [role, label] of [['leader', 'Leader'], ['auditor', 'Auditor']]) {
      section(`${label} rotation`, result.rotationNotices.filter(row => row.type.startsWith(`${role}-`)),
        row => [row.addr, brief(row.text)].join(' '), 6);
    }
    section('Suppressed replies', result.suppressedReplies, row => `${row.id} (${row.reason})`, 6);
    section('Stalled deliveries', currentStalls(result, typeof now === 'function' ? now() : now ?? Date.now()),
      row => `${row.id} → ${row.target} (${row.reason})`, 4);
    section('Awaiting user', result.awaitingUser, summary, 4);
    section('Quota and authentication', result.sessionHealth.filter(row => ['quota-wait', 'auth-expired'].includes(row.status)), summary, 4);
    section('Session health', result.sessionHealth.filter(row => !['quota-wait', 'auth-expired'].includes(row.status)), summary, 4);
    section('Release paths', releasePaths, row => [row.role, row.addr, brief(row.reason)].filter(Boolean).join(' '), 4, true);
    section('Elevated workers', result.sessions.filter(row => row.workerTier && row.workerTier !== 'sandbox'), row =>
      [row.unconfined ? `${row.workerTier}/unconfined` : row.workerTier, row.task, row.state].filter(Boolean).join(' · '), 4);
    section('Standing host grants', result.standingHostGrants, row =>
      [row.id, `${row.remaining} remaining`, `expires ${stamp(row.expiresAt)}`, row.recentUses[0]?.target].filter(Boolean).join(' · '), 3);
    if (result.releaseTimeoutCount) {
      print(`Release timeouts · ${result.releaseTimeoutCount} 超时未释放`);
      section('Workers', result.sessions.filter(row => row.retention?.releaseTimedOut), row =>
        [row.task ?? row.addr, row.state, '超时未释放'].join(' · '), 4);
    }
    section('Blocked', result.blocked, row => brief(row.reason ?? row.task ?? row.addr), 2);
    section('Accounts', compactAccountLines(accountData, { now, timeZone }), row => row, 4);
    queue();
    const work = [[result.waves, 'waves'], [result.cards, 'cards'], [result.pendingContinuations, 'continuations']]
      .flatMap(([rows, name]) => rows?.length ? [`${rows.length} ${name}`] : []);
    if (work.length) print('Work · ' + work.join(' · '));
    section('Progress', result.health?.projects?.filter(scope => scope.pendingCount || scope.alertCount || scope.lastProgressAt != null),
      scope => scopeSummary(scope, true), 2);
    return write(statusTextDetails);
  }
  for (const scope of result.health?.projects ?? []) {
    print(safe([basename(scope.project), scopeSummary(scope)].join(' · ')));
    for (const decision of scope.pendingDecisions) print('  ' + safe(decisionSummary(decision)));
  }
  if (result.layout) {
    const { space, tabs } = result.layout;
    print('Herdr space · ' + safe(space.name) + ' · ' + safe(space.id));
    for (const tab of Object.values(tabs)) print('  ' + [tab.name, tab.id, tab.terminal ?? 'vacant', tab.hcName, tab.addr]
      .filter(Boolean).map(safe).join(' · '));
  }
  section('Stalled deliveries', result.stalledDeliveries, row =>
    [row.role ?? 'unassigned', stamp(row.since), stallText(row)].join(' · '), Infinity);
  section('Awaiting user', result.awaitingUser, incident, Infinity);
  print('Accounts · ' + accountSummaryLines(accountData, { now, timeZone,
    color: Boolean(process.stdout.isTTY && !Object.hasOwn(process.env, 'NO_COLOR')) }).join('  |  '));
  queue();
  section('Quota and authentication', result.sessionHealth.filter(row => ['quota-wait', 'auth-expired'].includes(row.status)), incident, Infinity);
  section('Silent hangs', result.sessionHealth.filter(row => row.status === 'silent-hang'), incident, Infinity);
  section('Exited', result.exits, incident, Infinity);
  section('Suppressed replies', result.suppressedReplies, suppressedReplyText, 6);
  section('Waiting polls', result.sessionHealth.filter(row => row.status === 'waiting-poll'), row =>
    `${incident(row)} · ${Math.floor(row.zeroProgressMs / 1000)}s zero progress`, Infinity);
  section('Release paths', releasePaths,
    row => [row.role, row.addr, row.reason, row.path].filter(Boolean).join(' · '), Infinity, true);
  for (const [role, label] of [['leader', 'Leader'], ['auditor', 'Auditor']]) {
    section(`${label} rotation`, result.rotationNotices.filter(row => row.type.startsWith(`${role}-`)),
      row => [row.addr, row.text].join(' · '), 6);
  }
  section('Senior context', result.sessions.filter(row => row.metrics).map(row => row.metrics), row => {
    const { context, role, turns, runtimeMs, transcriptBytes } = row;
    const percentage = value => Number.isFinite(value) ? `${value.toFixed(1)}%` : '—';
    return [role, `${percentage(context.percent)} of ${context.contextWindow ?? '—'} (${context.windowSource ?? 'unknown source'})`,
      `${context.compactions ?? '—'} compactions`, `${turns} turns`, `${runtimeMs == null ? '—' : Math.floor(runtimeMs / 1000)}s`,
      `${transcriptBytes ?? '—'} transcript bytes`,
      ...(context.afterCompaction.length ? [`after compact ${context.afterCompaction.map(sample => percentage(sample.percent)).join(', ')}`] : [])].join(' · ');
  }, Infinity);
  section('Senior rotations today', Object.entries(result.rotationsToday ?? {}), ([role, rotations]) =>
    `${role} ${rotations.length}${rotations.length ? ` (${rotations.map(item => item.reason ?? 'unrecorded').join(', ')})` : ''}`, Infinity);
  section('Senior tools', result.seniorTools, row => [row.type, row.role, row.count,
    ...(row.reasons?.slice(-2).toReversed().map(item => item.reason) ?? [])].join(' · '), 8);
  const elevated = result.sessions.filter(row => row.workerTier && row.workerTier !== 'sandbox');
  if (elevated.length) section('Elevated workers', elevated, row =>
    [row.unconfined ? `${row.workerTier}/unconfined` : row.workerTier, row.task, row.addr, row.state].join(' · '), Infinity);
  if (result.standingHostGrants?.length) section('Standing host grants', result.standingHostGrants, row => {
    const last = row.recentUses[0];
    return [row.id, `${row.remaining} remaining`, `expires ${stamp(row.expiresAt)}`,
      row.closedAt != null ? 'revoked' : row.renewalDue ? 'Super renewal due' : '', last && `latest ${stamp(last.at)} ${last.target}`]
      .filter(Boolean).join(' · ');
  }, 6);
  section('Workers', result.sessions.filter(row => row.retention), ({ task, addr, state, retention, contextPercent, lastResultTag,
    compactions, reuse, retirementReason, handoff, firstReportCheck }) =>
    [task ?? addr, state, retention.keep || retention.keepWarm ? 'kept warm' :
      retention.remainingMs != null ? `warm for ${Math.ceil(retention.remainingMs / 1000)}s` : undefined,
    retention.releaseTimedOut && '超时未释放',
    contextPercent == null ? 'context unknown' : `context ${Math.round(contextPercent)}%`, lastResultTag,
    `${compactions ?? 0} compactions`, reuse === 'same-card-only' ? `same card only (${retirementReason})` : reuse,
    firstReportCheck && `baseline ${firstReportCheck.status}`,
    handoff && `handoff ${handoff.reason}${handoff.path ? ' · ' + handoff.path : ''}`].filter(Boolean).join(' · '), 12);
  if (result.releaseTimeoutCount) print(`Release timeouts · ${result.releaseTimeoutCount} 超时未释放`);
  section('Worker metrics by gate', result.workerMetrics, workerMetricsLabel, 8);
  section('Hook gaps', result.sessions.filter(row => row.hookGap),
    row => [row.role, row.addr, 'hook-gap', row.hookGap.source].join(' '), Infinity);
  section('Native memory isolation', result.sessions.filter(row => row.memoryIsolation && row.memoryIsolation !== 'covered'),
    row => [row.role, row.cli, row.addr, row.memoryIsolation].join(' · '), Infinity);
  section('Waves and cards', [...result.waves, ...result.pendingContinuations, ...result.cards], row => row.members ?
    [row.wave, row.state, row.members.length + ' cards'].join(' ') : row.batch ?
      ['continuation', row.batch, row.pending.length + ' pending'].join(' ') : [row.task, row.wave, row.state].join(' '), 6);
  section('Blocked', result.blocked, row => row.reason ?? row.task ?? row.addr, 2);
  section('Drift and fact checks', result.notices, row =>
    [row.type, row.task ?? row.addr, row.misses?.map(miss => miss.value).join(', ') ??
      row.command ?? row.file ?? row.failureClass ?? row.reason ?? row.text].join(' '), 3);
  if (result.auditFindings?.length) section('Audit-only findings', result.auditFindings, row =>
    row.phase + ' · ' + Object.entries(row.byCategory).map(([category, counts]) =>
      `${category} ${counts.reviewOnly} (${counts.open} open)`).join(' · '), 6);
  if (result.routing.filtered.length) print(`Auditor routing · ${result.routing.filtered.length} filtered deliveries in --json`);
  section('Last merges', result.merges, row => [row.sha.slice(0, 12), row.subject].join(' '), 3);
  const extractor = result.memoryExtractor;
  if (extractor) print('Memory extractor · ' + extractor.calls + ' turn calls · ' + extractor.tokens + ' tokens · ' +
    extractor.stageCalls + ' stage calls · ' + extractor.stageTokens + ' stage tokens' +
    (extractor.stopReason ? ' · stopped at ' + extractor.stopReason : ''));
  if (extractor?.diagnostics) {
    const { emptyResults, filteredCandidates, queuedProposals, filterReasons, stageSkippedBatches } = extractor.diagnostics;
    const reasons = Object.entries(filterReasons).map(([reason, count]) => `${reason} ${count}`).join(', ');
    print(`  ${emptyResults} empty results · ${filteredCandidates} filtered candidates` +
      (reasons ? ` (${reasons})` : '') + ` · ${queuedProposals} queued proposals` +
      (stageSkippedBatches ? ` · ${stageSkippedBatches} skipped batches` : ''));
  }
  print('Cost · ' + result.cost.rawTokens.toLocaleString() + ' recorded tokens' +
    (result.cost.missingSessions ? ' · ' + result.cost.missingSessions + ' sessions with transcript gaps' : ''));
  section('Session memory', result.memory ?? [], row => `${basename(row.project)} · ${memoryLabel(row)}`, Infinity);
  for (const [role, usage] of Object.entries(result.cost.usageByRole)) {
    const share = result.cost.rawTokens ? (100 * usage.rawTokens / result.cost.rawTokens).toFixed(1) + '%' : '—';
    print(`  ${role} · ${usage.modelCalls} calls · ${usage.rawTokens} raw (${share}) · ${usage.freshInputTokens} fresh input · ${usage.outputTokens} output`);
  }
  const { state, inversions } = result.cost.pyramid;
  print('Auditor calls/turn · ' + auditorCallsPerTurnLabel(result.cost.auditorCallsPerTurn, result.cost.auditorCallsPerTurnTarget));
  print('Pyramid (1h) · ' + state + inversions.map(item => ` · ${item.higher} > ${item.lower} (${item.metric})`).join(''));
}
