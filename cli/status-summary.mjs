import { basename } from 'node:path';
import { clip } from '../evidence/checks.mjs';
import { defaultStallMs, receipt } from '../inbox/engine.mjs';
import { heldDelivery } from '../inbox/admin.mjs';
import { deliveryFailed } from '../inbox/message.mjs';
import { isStartupBlocker } from '../tui/agent-status.mjs';
import { duration } from './status-accounts.mjs';
import { displayTodo, openTodos } from './status-health.mjs';

export const statusSections = ['deliveries', 'todos', 'roles', 'accounts'];
export const statusSectionUsage = statusSections.join('|');
export const closedRoleState = state => ['closed', 'exited', 'ended', 'finished', 'released'].includes(state);

const roleOrder = ['super', 'leader', 'auditor', 'worker', 'unassigned'];
const roleName = role => roleOrder.includes(role) ? role : 'unassigned';
const idleWorker = row => row.role === 'worker' && ['idle', 'idle-warm', 'ready'].includes(row.runtimeState ?? row.state);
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
  'held-deliveries': 'held deliveries',
  'stalled-deliveries': 'stalled deliveries',
  'overdue-todos': 'overdue todos',
  'stale-rules': 'stale rules',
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
const issueKind = state => ({
  'auth-expired': 'auth-expired', 'quota-wait': 'quota-wait', 'stuck': 'stuck', 'silent-hang': 'stuck',
  'waiting-poll': 'stuck', 'blocked': 'blocked',
})[state];

function attentionGroups(result, sessions, todos, now) {
  const groups = new Map();
  function add(kind, id, since, object) {
    const group = groups.get(kind) ?? new Map();
    if (!group.has(id) || (since ?? Infinity) < (group.get(id).since ?? Infinity)) group.set(id, { id, since, object });
    groups.set(kind, group);
  }
  for (const delivery of result.deliveries ?? []) {
    const { status, id, role, task, reason, ageMs, createdAt } = delivery;
    const subject = task || roleName(role);
    if (status === 'upgrade-held') add('held-deliveries', id, createdAt, subject);
    else if (status === 'stalled' || reason === 'target-awaiting-user' || ageMs >= defaultStallMs)
      add('stalled-deliveries', id, createdAt, subject);
  }
  for (const todo of todos.filter(row => row.overdue))
    add('overdue-todos', displayTodo(todo).id, todo.createdAt ?? todo.at, roleName(todo.owner));
  const byAddress = new Map(sessions.map(row => [row.addr, row]));
  for (const row of sessions) {
    const subject = row.task || roleName(row.role);
    const at = row.lastProgressAt ?? row.startedAt;
    const runtime = row.runtimeState ?? row.state;
    if (row.rules?.state === 'stale') add('stale-rules', row.addr, row.rules.since ?? at, subject);
    if (row.userPrompt || isStartupBlocker(runtime)) add('awaiting-user', row.addr, row.userPrompt?.since ?? at, subject);
    const kind = issueKind(row.liveness?.status ?? runtime);
    if (kind) add(kind, row.addr, row.liveness?.since ?? at, subject);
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
    const count = kind === 'release-timeouts' ? Math.max(ordered.length, result.releaseTimeoutCount ?? 0) : ordered.length;
    return [{ kind, count, oldestAgeMs: elapsed(oldest.since, now), object: brief(oldest.object, 36),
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
    const windows = (active.length ? active : rows).flatMap(row => row.windows ?? []).filter(window => !window.stale)
      .map(window => ({ remainingPercent: window.remainingPercent ??
        (Number.isFinite(window.usedPercent) ? 100 - window.usedPercent : undefined), resetsAt: Date.parse(window.resetsAt) }))
      .filter(window => Number.isFinite(window.remainingPercent) || window.resetsAt > now);
    windows.sort((a, b) => (a.remainingPercent ?? Infinity) - (b.remainingPercent ?? Infinity) ||
      (a.resetsAt || Infinity) - (b.resetsAt || Infinity));
    const { remainingPercent, resetsAt } = windows[0] ?? {};
    return { cli: brief(cli, 24), ...(Number.isFinite(remainingPercent) && { remainingPercent: Math.round(remainingPercent) }),
      ...(Number.isFinite(resetsAt) && { resetsAt }) };
  });
}

function summarize(result, now) {
  const sessions = (result.sessions ?? []).filter(row => !closedRoleState(row.state) && !closedRoleState(row.runtimeState));
  const idleWorkers = sessions.filter(idleWorker);
  const roles = Map.groupBy(sessions.filter(row => !idleWorker(row)), row => roleName(row.role));
  const cards = new Map();
  for (const row of sessions.filter(runningWorker).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))) {
    if (!cards.has(row.task)) cards.set(row.task, { task: brief(row.task, 64), ageMs: elapsed(row.startedAt, now) });
  }
  const todos = openTodos(result.todos);
  const scope = result.health?.projects?.find(row => row.project === result.project);
  const progress = sessions.reduce((at, row) => Math.max(at, row.lastProgressAt ?? 0), 0);
  return { ok: true, project: result.project, projectId: result.projectId, running: result.running,
    release: brief(result.release, 48) || '—', lastProgressAt: scope?.lastProgressAt ?? (progress || null),
    attention: attentionGroups(result, sessions, todos, now), runningCards: cards.size, cards: [...cards.values()],
    roles: roleOrder.flatMap(role => roles.has(role) ? [{ role, count: roles.get(role).length }] : []),
    accounts: providerSummaries(result.accounts, now),
    hygiene: { orphanProcesses: result.orphanProcesses === undefined ? 0 : result.orphanProcesses, idleWorkers: idleWorkers.length, openTodos: todos.length },
  };
}

const jsonBytes = value => Buffer.byteLength(JSON.stringify(value)) + 1;
export function compactStatus(result, now = Date.now()) {
  const view = summarize(result, now);
  const output = { ...view, cards: [], accounts: [], attention: view.attention.map(({ ids, ...group }) =>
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
  for (const row of view.accounts) if (!append(output.accounts, row)) break;
  // Give each class its oldest ID before filling the remainder with more IDs from that class.
  for (const [i, group] of view.attention.entries()) {
    if (group.ids.length) append(output.attention[i].ids, group.ids[0]);
  }
  for (const row of view.cards.slice(0, 8)) if (!append(output.cards, row)) break;
  for (const [i, group] of view.attention.entries()) {
    const current = output.attention[i];
    for (const id of group.ids.slice(1)) if (!append(current.ids, id)) break;
    if (current.ids.length === group.ids.length) delete current.omitted;
    else current.omitted = group.ids.length - current.ids.length;
  }
  return output;
}

export function printStatusSummary(result, now, write) {
  const view = summarize(result, now);
  const { orphanProcesses, idleWorkers, openTodos: todoCount } = view.hygiene;
  const lines = [
    `Loom · ${brief(basename(view.project), 52)} · ${view.running ? 'online' : 'offline'} · release ${view.release} · last progress ${duration(elapsed(view.lastProgressAt, now))}`,
  ];
  if (view.cards.length) {
    const shown = view.cards.slice(0, 3).map(({ task, ageMs }) => `${brief(task, 24)} (${duration(ageMs)})`);
    if (view.runningCards > shown.length) shown.push(`+${view.runningCards - shown.length} more`);
    lines.push('Running cards · ' + shown.join(' · '));
  }
  lines.push('Roles · ' + (view.roles.map(row => `${row.role} ${row.count}`).join(' · ') || 'none'));
  if (view.accounts.length) lines.push('Accounts · ' + brief(view.accounts.map(({ cli, remainingPercent, resetsAt }) => {
    const values = [Number.isFinite(remainingPercent) && `${remainingPercent}% left`,
      Number.isFinite(resetsAt) && `reset ${duration(resetsAt - now)}`].filter(Boolean);
    return [cli, values.join(' ') || '—'].join(' ');
  }).join(' · '), 128));
  lines.push(`Hygiene · ${orphanProcesses ?? '—'} orphan processes · ${idleWorkers} idle workers · ${todoCount} open todos`,
    `Details · loom status --section ${statusSectionUsage} · todo show · card show · log`);

  if (view.attention.length) {
    const prefix = 'Needs attention · ';
    const separator = ' · ';
    const bytes = value => Buffer.byteLength(value);
    const budget = 1024 - bytes(lines.join('\n') + '\n' + prefix + '\n');
    const issues = view.attention.map(({ kind, count, oldestAgeMs, object }) => {
      const age = duration(oldestAgeMs).replace(/h(?=\d)/, 'h ');
      return { label: `${issueLabels[kind]} ${count} (${age}`, object };
    });
    const fixedBytes = bytes(issues.map(({ label }) => label + ' )').join(separator));
    const objectBytes = Math.floor((budget - fixedBytes) / issues.length);
    const effects = issues.map(({ label, object }) => {
      const subject = brief(object, objectBytes);
      return label + (subject ? ' ' + subject : '') + ')';
    });
    lines.splice(1, 0, prefix + clip(effects.join(separator), budget));
  }
  for (const line of lines) write(line);
}
