import { join } from 'node:path';
import { runtimeDirectory } from '../cli/project.mjs';
import { readText, writeState } from './io.mjs';

const archivePath = project => join(runtimeDirectory(project), 'todos.json');
const tablePath = project => join(runtimeDirectory(project), 'obligations.json');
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

// Governance records carry resolution evidence. Agent-reminders owns deadlines,
// clocks and delivery.
function view(row, at) {
  return { ...row, waitingMs: Math.max(0, (row.resolvedAt ?? at) - row.stageEnteredAt), overdue: false };
}

function resolution(at, by, reason) {
  return { resolvedAt: at, resolvedBy: by, resolution: reason };
}

export function readProjectTodos(project, at) {
  const raw = readText(tablePath(project), null) ?? readText(archivePath(project), null);
  return raw === null ? undefined : JSON.parse(raw).map(row => view(row, at));
}

export function projectTodos(project, now) {
  const path = tablePath(project);
  const raw = readText(path, null);
  let initialized = raw !== null;
  const archived = raw === null ? JSON.parse(readText(archivePath(project), '[]')) : [];
  let rows = new Map((raw === null ? archived.filter(row => row.resolvedAt != null) : JSON.parse(raw))
    .map(row => [row.id, row]));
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
    get: id => rows.get(id),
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
    list({ owner, overdue, all = true } = {}) {
      return [...rows.values()].filter(row => !overdue && (all || row.resolvedAt == null) &&
        (owner === undefined || row.owner === owner)).map(row => view(row, now()));
    },
  };
}
