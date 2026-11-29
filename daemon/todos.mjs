import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { runtimeDirectory } from '../cli/project.mjs';
import { readText, writeState } from './io.mjs';

const minute = 60_000;
const tablePath = project => join(runtimeDirectory(project), 'todos.json');
const defaults = {
  decision: [30, null, 120],
  delivery: [2, 10, 60],
  gate: [30, 120, 240],
  'card-step': [30, 120, 240],
  'host-run': [15, null, 60],
  'expect-reply': [30, 120, 240],
  'handover-verify': [10, null, 60],
};
export const retiredTodoNotices = new Set(['decision-reminder', 'project-idle-warning', 'project-idle-urgent', 'delivery-stalled']);

export function validTodoPolicy(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([kind, times]) =>
    Object.hasOwn(defaults, kind) && Array.isArray(times) && times.length === 3 &&
    times.every(time => time === null || Number.isSafeInteger(time) && time > 0) &&
    times.filter(time => time !== null).every((time, index, active) => index === 0 || time >= active[index - 1]));
}

// Design §6 bypasses owners waiting on a prompt or quota. Expired auth also
// needs an operator. Startup blockers and project pauses stop both clocks.
const blockedOwnerReasons = new Set(['awaiting-user', 'quota-wait', 'auth-expired']);
const escalationSupervisor = row => ['leader', 'auditor', 'worker'].includes(row.owner) ? 'super' : undefined;

function activePause(row) {
  const last = row.pausedFor.at(-1);
  return last?.until == null ? last?.reason : undefined;
}

function usesDirectClock(row) {
  return row.kind === 'delivery' || blockedOwnerReasons.has(activePause(row));
}

export function bypassesTodoOwner(row) {
  return blockedOwnerReasons.has(activePause(row)) || row.kind === 'delivery' && escalationSupervisor(row) !== undefined;
}

function slaClocks(row, at) {
  const end = Math.min(at, row.resolvedAt ?? at);
  let effectiveMs = end - row.stageEnteredAt;
  let directMs = effectiveMs;
  for (const pause of row.pausedFor) {
    const duration = Math.max(0, Math.min(end, pause.until ?? end) - Math.max(row.stageEnteredAt, pause.since));
    effectiveMs -= duration;
    if (!blockedOwnerReasons.has(pause.reason)) directMs -= duration;
  }
  return {
    waitingMs: Math.max(0, effectiveMs),
    escalationMs: Math.max(0, usesDirectClock(row) ? directMs : effectiveMs),
  };
}

function limits(row, policy) {
  return row.dueMs ? [row.dueMs, null, null] : (policy?.[row.kind] ?? defaults[row.kind] ?? [])
    .map(time => time === null ? null : time * minute);
}

function view(row, at, policy) {
  const { dueMs, ...fields } = row;
  const { waitingMs, escalationMs } = slaClocks(row, at);
  const [ownerDue, superDue, userDue] = limits(row, policy);
  const due = ownerDue ?? (usesDirectClock(row) ? superDue ?? userDue : null);
  return { ...fields, waitingMs, overdue: row.resolvedAt == null && due != null && escalationMs >= due };
}

function resolution(at, by, reason) {
  return { resolvedAt: at, resolvedBy: by, resolution: reason };
}

function ranked(left, right) {
  return Number(right.overdue) - Number(left.overdue) || right.escalations.length - left.escalations.length ||
    right.waitingMs - left.waitingMs || left.createdAt - right.createdAt || left.id.localeCompare(right.id);
}

export function readProjectTodos(project, at, policy) {
  const raw = readText(tablePath(project), null);
  return raw === null ? undefined : JSON.parse(raw).map(row => view(row, at, policy)).sort(ranked);
}

export function projectTodos(project, now) {
  const path = tablePath(project);
  const raw = readText(path, null);
  let initialized = raw !== null;
  let rows = new Map((raw === null ? [] : JSON.parse(raw)).map(row => [row.id, row]));
  function commit(next) {
    if (initialized && next.size === rows.size && [...next].every(([id, row]) => rows.get(id) === row)) return;
    writeState(path, JSON.stringify([...next.values()]) + '\n');
    rows = next;
    initialized = true;
  }

  function collect(candidates, next) {
    for (const { close, ...item } of candidates) {
      const old = next.get(item.id);
      if (old?.resolvedAt != null) continue;
      let row = old ?? { pausedFor: [], escalations: [], ...item, stageEnteredAt: item.stageEnteredAt ?? item.createdAt };
      if (old && (item.stage !== old.stage || item.progressAt > old.stageEnteredAt)) row = {
        ...row, stage: item.stage, text: item.text, stageEnteredAt: item.progressAt ?? now(), pausedFor: [], escalations: [],
      };
      if (old && row.text !== item.text && ['state-gate', 'first-report'].includes(item.stage)) row = { ...row, text: item.text };
      if (old && item.owner !== old.owner) row = { ...row, owner: item.owner,
        transfers: [...row.transfers ?? [], { from: old.owner, to: item.owner, at: now() }] };
      if (close) row = { ...row, ...resolution(close.at, close.by ?? 'loomd', close.reason) };
      next.set(item.id, row);
    }
  }

  return {
    fresh: raw === null,
    sync(candidates) {
      const next = new Map(rows);
      collect(candidates, next);
      commit(next);
    },
    finish(id, by, reason) {
      const row = rows.get(id);
      if (!row) return;
      if (row.resolvedAt == null) commit(new Map(rows).set(id, { ...row, ...resolution(now(), by, reason) }));
      return rows.get(id);
    },
    add(fields) {
      const row = { id: randomUUID(), project, stage: 'pending', pausedFor: [], escalations: [],
        ...fields, createdAt: now(), stageEnteredAt: now() };
      commit(new Map(rows).set(row.id, row));
      return row;
    },
    step(candidates, pauseFor, policy) {
      const at = now();
      const next = new Map(rows);
      collect(candidates, next);
      for (let [id, row] of next) {
        if (row.resolvedAt != null) continue;
        const reason = pauseFor(row);
        const last = row.pausedFor.at(-1);
        if (reason !== activePause(row)) {
          const pauses = last && last.until == null ? [...row.pausedFor.slice(0, -1), { ...last, until: at }] : row.pausedFor;
          row = { ...row, pausedFor: reason ? [...pauses, { reason, since: at }] : pauses };
        }
        const { escalationMs } = slaClocks(row, at);
        const [ownerDue, superDue, userDue] = limits(row, policy);
        const levels = [
          [bypassesTodoOwner(row) ? undefined : row.owner, ownerDue],
          [escalationSupervisor(row), superDue],
          [row.owner === 'user' ? undefined : 'user', userDue],
        ];
        const added = [];
        for (const [to, due] of levels) {
          if (to && due != null && escalationMs >= due && ![...row.escalations, ...added].some(event => event.to === to)) {
            added.push({ to, at });
          }
        }
        if (added.length) row = { ...row, escalations: [...row.escalations, ...added] };
        next.set(id, row);
      }
      commit(next);
    },
    list({ owner, overdue, all = true } = {}, policy, at = now()) {
      return [...rows.values()].filter(row => (all || row.resolvedAt == null) && (owner === undefined || row.owner === owner))
        .map(row => view(row, at, policy)).filter(row => !overdue || row.overdue).sort(ranked);
    },
  };
}
