import { basename } from 'node:path';
import { clip } from '../lib/agent-memory/lib/check-evidence.mjs';
import { defaultStallMs, receipt } from '../inbox/engine.mjs';
import { heldDelivery } from '../inbox/admin.mjs';
import { deliveryFailed } from '../inbox/message.mjs';
import { isDialog, isStartupBlocker } from '../tui/agent-status.mjs';
import { duration } from './status-accounts.mjs';
import { displayTodo, openTodos } from './status-health.mjs';

export const statusSections = ['deliveries', 'todos', 'roles', 'accounts', 'roster'];
export const statusSectionUsage = statusSections.join('|');
export const closedRoleState = state => ['closed', 'exited', 'ended', 'finished', 'released'].includes(state);

const roleOrder = ['super', 'leader', 'auditor', 'worker', 'unassigned'];
const roleName = role => roleOrder.includes(role) ? role : 'unassigned';
const idleWorker = row => row.role === 'worker' && ['idle', 'done', 'idle-warm', 'ready'].includes(row.runtimeState ?? row.state);
const runningWorker = row => row.role === 'worker' && row.task &&
  ['starting', 'busy', 'running', 'working', 'sending', 'steering', 'interrupting'].includes(row.runtimeState ?? row.state);
const brief = (value, bytes) => clip(String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), bytes);
const elapsed = (since, now) => Number.isFinite(since) ? Math.max(0, now - since) : null;

export function statusDeliveries(messages, rows, now, all) {
  const targets = new Map(rows.map(row => [row.addr, row]));
  return messages.filter(message => all || !message.received && !deliveryFailed(message) &&
    (message.stalledAt != null || ['queued', 'sending', 'stopping', 'stopped', 'upgrade-held'].includes(message.phase)))
    .map(message => {
      const row = targets.get(message.target.addr);
      const info = receipt(message, now);
      return { ...info, status: heldDelivery(message) ? 'upgrade-held' : info.deliveryStatus, phase: message.phase,
        target: message.target.addr, role: row?.role ?? message.target.role, task: row?.endedAt == null ? row?.task : undefined,
        from: message.from?.addr, createdAt: message.createdAt };
    }).sort((a, b) => a.createdAt - b.createdAt);
}

const issueLabels = {
  'role-down': 'role down',
  'held-deliveries': 'held deliveries',
  'stalled-deliveries': 'stalled deliveries',
  'working-queue': '投递排队',
  'role-error': 'error',
  'overdue-todos': 'overdue todos',
  'stale-rules': 'stale rules',
  'needs-decision': 'needs decision',
  'overdue-decisions': 'overdue decisions',
  'awaiting-user': 'awaiting user',
  'auth-expired': 'auth expired',
  'quota-wait': 'quota waits',
  'blocked': 'blocked',
  'stuck': 'stuck',
  'release-timeouts': 'release timeouts',
  'release-paths': 'release paths',
  'project-stalled': 'project stalled',
  'ccp-guard': 'CCP guard',
};
const decisionKinds = new Set(['needs-decision', 'overdue-decisions', 'awaiting-user']);
const issueKind = state => ({
  'auth-expired': 'auth-expired', 'quota-wait': 'quota-wait', 'stuck': 'stuck', 'silent-hang': 'stuck',
  'waiting-poll': 'stuck', 'blocked': 'blocked', 'needs-you': 'awaiting-user',
})[state];

function attentionGroups(result, sessions, todos, scope, now) {
  const groups = new Map();
  function add(kind, id, since, object) {
    const group = groups.get(kind) ?? new Map();
    if (!group.has(id) || (since ?? Infinity) < (group.get(id).since ?? Infinity)) group.set(id, { id, since, object });
    groups.set(kind, group);
  }
  for (const { role, addr, since } of result.roleDown ?? []) add('role-down', addr, since, role);
  for (const delivery of result.deliveries ?? []) {
    const { status, id, role, task, reason, ageMs, createdAt } = delivery;
    const subject = task || roleName(role);
    if (status === 'upgrade-held') add('held-deliveries', id, createdAt, subject);
    else if (reason !== 'agent-state-working' &&
        (status === 'stalled' || reason === 'target-awaiting-user' ||
         reason !== 'awaiting-native-confirmation' && ageMs >= defaultStallMs)) {
      add('stalled-deliveries', id, createdAt, subject);
    }
  }
  for (const queue of result.health?.workingQueues ?? []) {
    if (queue.project !== result.project && queue.project !== result.projectId) continue;
    const group = groups.get('working-queue') ?? new Map();
    group.set(queue.id, { id: queue.id, since: queue.since, object: queue.target, count: queue.count });
    groups.set('working-queue', group);
  }
  const overdueDecisions = new Set((result.health?.alerts ?? []).filter(alert => alert.kind === 'decision-overdue' &&
    (alert.project == null || alert.project === result.project)).map(alert => alert.id));
  const decisions = new Map((scope?.pendingDecisions ?? []).map(({ id, since }) => [id,
    { since, owner: 'super', overdue: overdueDecisions.has(id) }]));
  for (const todo of todos) {
    if (todo.stage === 'upgrade-delivery' || todo.kind === 'monitor-error') continue;
    const { id } = displayTodo(todo);
    const since = todo.createdAt ?? todo.at;
    if (todo.kind === 'decision') {
      const prior = decisions.get(id);
      decisions.set(id, { since: since ?? prior?.since, owner: todo.owner ?? 'super', overdue: todo.overdue ?? prior?.overdue });
    } else if (todo.overdue) add('overdue-todos', id, since, roleName(todo.owner));
  }
  for (const [id, { since, owner, overdue }] of decisions)
    add(overdue ? 'overdue-decisions' : 'needs-decision', id, since, roleName(owner));
  const byAddress = new Map(sessions.map(row => [row.addr, row]));
  // Expanded snapshots keep liveness separate from their active sessions.
  const sessionHealth = new Map((result.sessionHealth ?? []).map(row => [row.addr, row]));
  for (const row of sessions) {
    const subject = row.task || roleName(row.role);
    const at = row.lastProgressAt ?? row.startedAt;
    const runtime = row.runtimeState ?? row.state;
    if (row.rules?.state === 'stale') add('stale-rules', row.addr, row.rules.since ?? at, subject);
    if (row.userPrompt || isDialog(runtime) || isStartupBlocker(runtime)) add('awaiting-user', row.addr, row.userPrompt?.since ?? at, subject);
    const liveness = row.liveness ?? sessionHealth.get(row.addr);
    const kind = runtime === 'error' && ['leader', 'auditor'].includes(row.role) ? 'role-error' :
      issueKind(row.stateSince != null || runtime === 'unreported' ? runtime : liveness?.status ?? runtime);
    if (kind === 'role-error') add(kind, row.addr, row.stateSince ?? at, roleName(row.role));
    else if (kind) add(kind, row.addr, liveness?.since ?? at, subject);
    if (row.pathWarnings?.length) add('release-paths', row.addr, at, subject);
    if (row.retention?.releaseTimedOut) add('release-timeouts', row.addr, row.retention.releaseTimeoutAt, subject);
    if (!runningWorker(row) && ['BLOCKED', 'FAILED'].includes(row.lastResultTag)) add('blocked', row.addr, at, subject);
  }
  for (const alert of result.health?.alerts ?? []) {
    if (alert.project != null && alert.project !== result.project) continue;
    const row = byAddress.get(alert.addr);
    const kind = alert.kind === 'ccp-guard' ? alert.kind :
      alert.kind === 'project-idle-warning' || alert.kind === 'project-idle-urgent' ? 'project-stalled' : row && issueKind(alert.kind);
    if (kind) add(kind, row?.addr ?? alert.id, alert.at, row?.task || (row ? roleName(row.role) : 'project'));
  }
  const grouped = Object.keys(issueLabels).flatMap(kind => {
    const records = groups.get(kind);
    if (!records?.size) return [];
    const ordered = [...records.values()].sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity));
    const oldest = ordered[0];
    const count = kind === 'release-timeouts' ? Math.max(ordered.length, result.releaseTimeoutCount ?? 0) :
      ordered.reduce((sum, row) => sum + (row.count ?? 1), 0);
    const object = kind === 'role-down' ? ordered.map(row => row.object).join('/') : oldest.object;
    return [{ kind, count, oldestAgeMs: elapsed(oldest.since, now), object: brief(object, 36),
      ids: ordered.map(row => row.id).filter(Boolean) }];
  });
  if (result.releaseTimeoutCount && !groups.has('release-timeouts')) grouped.push({
    kind: 'release-timeouts', count: result.releaseTimeoutCount, oldestAgeMs: null, object: 'worker', ids: [],
  });
  return grouped;
}

function providerSummaries(accounts, now) {
  return [...Map.groupBy(accounts ?? [], row => row.cli)].map(([cli, rows]) => {
    const active = rows.filter(row => row.active);
    const windows = (active.length ? active : rows).flatMap(row => row.windows ?? [])
      .map(window => ({ stale: window.stale === true, remainingPercent: window.remainingPercent ??
        (Number.isFinite(window.usedPercent) ? 100 - window.usedPercent : undefined), resetsAt: Date.parse(window.resetsAt) }))
      .filter(window => window.resetsAt > now || !window.stale && !Number.isFinite(window.resetsAt))
      .filter(window => Number.isFinite(window.remainingPercent) || window.resetsAt > now);
    windows.sort((a, b) => Number(a.stale) - Number(b.stale) ||
      (a.remainingPercent ?? Infinity) - (b.remainingPercent ?? Infinity) ||
      (a.resetsAt || Infinity) - (b.resetsAt || Infinity));
    const { remainingPercent, resetsAt, stale } = windows[0] ?? {};
    return { cli: brief(cli, 24), ...(Number.isFinite(remainingPercent) && { remainingPercent: Math.round(remainingPercent) }),
      ...(Number.isFinite(resetsAt) && { resetsAt }), ...(stale && { stale }) };
  });
}

function summarize(result, now) {
  const sessions = (result.sessions ?? []).filter(row => !closedRoleState(row.state) && !closedRoleState(row.runtimeState));
  const idleWorkers = sessions.filter(idleWorker);
  const roles = Map.groupBy(sessions.filter(row => !idleWorker(row)), row => roleName(row.role));
  const roleStates = sessions.filter(row => row.role !== 'worker' || !idleWorker(row)).map(row => ({
    role: roleName(row.role), cli: row.cli, ...(row.role === 'worker' && row.task && { task: brief(row.task, 48) }), state: row.runtimeState ?? row.state, stateSince: row.stateSince,
    reason: row.reason, offline: row.offline, agyAuth: row.agyAuth,
  }));
  const cards = new Map();
  for (const row of sessions.filter(runningWorker).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))) {
    if (!cards.has(row.task)) cards.set(row.task, { task: brief(row.task, 64), ageMs: elapsed(row.startedAt, now) });
  }
  const todos = openTodos(result.todos);
  const scope = result.health?.projects?.find(row => row.project === result.project);
  const progress = sessions.reduce((at, row) => Math.max(at, row.lastProgressAt ?? 0), 0);
  return { ok: true, project: result.project, projectId: result.projectId, running: result.running,
    release: brief(result.release, 48) || '—', lastProgressAt: scope?.lastProgressAt ?? (progress || null),
    attention: attentionGroups(result, sessions, todos, scope, now), runningCards: cards.size, cards: [...cards.values()],
    roles: roleOrder.flatMap(role => roles.has(role) ? [{ role, count: roles.get(role).length }] : []),
    roleStates, accounts: providerSummaries(result.accounts, now),
    hygiene: { orphanProcesses: result.orphanProcesses === undefined ? 0 : result.orphanProcesses, idleWorkers: idleWorkers.length,
      openTodos: result.todoCount ?? todos.length },
  };
}

const jsonBytes = value => Buffer.byteLength(JSON.stringify(value)) + 1;
export function compactStatus(result, now = Date.now()) {
  const view = summarize(result, now);
  const output = { ...view, cards: [], accounts: [], roleStates: [], attention: view.attention.map(({ ids, ...group }) =>
    ({ ...group, ids: [], ...(ids.length && { omitted: ids.length }) })) };
  // Keep totals and alert classes when a backlog exceeds the number of IDs that fit.
  if (jsonBytes(output) > 4096) {
    output.project = brief(output.project, 128);
    output.projectId = brief(output.projectId, 128);
  }
  function append(rows, row) {
    rows.push(row);
    if (jsonBytes(output) <= 4096) return true;
    rows.pop();
    return false;
  }
  for (const row of view.roleStates) if (!append(output.roleStates, row)) break;
  for (const row of view.accounts) if (!append(output.accounts, row)) break;
  // A vacancy has at most two IDs. Reserve both, then give other classes their oldest ID.
  for (const [i, group] of view.attention.entries()) {
    const first = group.kind === 'role-down' ? group.ids : group.ids.slice(0, 1);
    for (const id of first) if (!append(output.attention[i].ids, id)) break;
  }
  for (const row of view.cards.slice(0, 8)) if (!append(output.cards, row)) break;
  for (const [i, group] of view.attention.entries()) {
    const current = output.attention[i];
    for (const id of group.ids.slice(current.ids.length)) if (!append(current.ids, id)) break;
    if (current.ids.length === group.ids.length) delete current.omitted;
    else current.omitted = group.ids.length - current.ids.length;
  }
  return output;
}

export function printStatusSummary(result, now, write) {
  const view = summarize(result, now);
  const { orphanProcesses, idleWorkers, openTodos: todoCount } = view.hygiene;
  // Leave room for the incident and decision lines when many classes are active.
  const dense = view.attention.length > 8;
  const project = brief(basename(view.project), dense ? 28 : 52);
  const release = dense ? brief(view.release, 28) : view.release;
  const lines = [
    `Loom · ${project} · ${view.running ? 'online' : 'offline'} · release ${release} · last progress ${duration(elapsed(view.lastProgressAt, now))}`,
  ];
  if (view.cards.length) {
    const shown = view.cards.slice(0, dense ? 1 : 3).map(({ task, ageMs }) => `${brief(task, 24)} (${duration(ageMs)})`);
    if (view.runningCards > shown.length) shown.push(`+${view.runningCards - shown.length} more`);
    lines.push('Running cards · ' + shown.join(' · '));
  }
  const roleStatus = new Map([...Map.groupBy(view.roleStates, row => row.role)].map(([role, rows]) => [role,
    [...new Set(rows.map(row => [row.state, row.reason, row.agyAuth && 'account ' + row.agyAuth, row.offline && 'offline'].filter(Boolean).join('/')))].slice(0, 3).join(',')]));
  const roleLine = view.roles.map(row => `${row.role} ${row.count}${roleStatus.has(row.role) ? ' ' + roleStatus.get(row.role) : ''}`).join(' · ');
  lines.push('Roles · ' + brief(roleLine || 'none', 352));
  if (view.accounts.length) lines.push('Accounts · ' + brief(view.accounts.map(({ cli, remainingPercent, resetsAt, stale }) => {
    const values = [Number.isFinite(remainingPercent) && `${remainingPercent}% left`,
      stale && '(stale)', Number.isFinite(resetsAt) && `reset ${duration(resetsAt - now)}`].filter(Boolean);
    return [cli, values.join(' ') || '—'].join(' ');
  }).join(' · '), 160));
  lines.push(`Hygiene · ${orphanProcesses ?? '—'} orphan processes · ${idleWorkers} idle workers · ${todoCount} open todos`,
    `Details · loom status --section ${statusSectionUsage} · todo show · card show · log`);

  const bytes = value => Buffer.byteLength(value);
  function issueLine(prefix, groups, availableBytes) {
    const separator = dense ? ', ' : ' · ';
    const budget = availableBytes - bytes(prefix);
    const issues = groups.map(({ kind, count, oldestAgeMs, object, ids }) => {
      if (kind === 'working-queue') {
        const subject = ids.length > 1 ? `最久 ${object}` : object;
        return { label: `${count} 条投递排队：${subject} working 已 ${Math.floor(oldestAgeMs / 60_000)}m`, bare: true };
      }
      const age = duration(oldestAgeMs).replace(/h(?=\d)/, dense ? 'h' : 'h ');
      const label = `${issueLabels[kind]} ${count} (${age}`;
      return kind === 'role-down' ? { label: label + ' ' + object } : { label, object };
    });
    const fixedBytes = bytes(issues.map(({ label }) => label + ' )').join(separator));
    const objectBytes = Math.floor((budget - fixedBytes) / issues.length);
    const effects = issues.map(({ label, object, bare }) => {
      if (bare) return label;
      const subject = brief(object, objectBytes);
      return label + (subject ? ' ' + subject : '') + ')';
    });
    return prefix + clip(effects.join(separator), budget);
  }

  const decisions = view.attention.filter(row => decisionKinds.has(row.kind));
  const attention = view.attention.filter(row => !decisionKinds.has(row.kind));
  if (decisions.length) {
    const available = 1024 - bytes(lines.join('\n') + '\n') - (attention.length ? 81 : 1);
    lines.splice(1, 0, issueLine('Decisions · ', decisions, Math.min(220, available)));
  }
  if (attention.length) {
    const available = 1024 - bytes(lines.join('\n') + '\n') - 1;
    lines.splice(1, 0, issueLine('Needs attention · ', attention, available));
  }
  for (const line of lines) write(line);
}
