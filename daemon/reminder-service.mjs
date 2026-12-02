import { join } from 'node:path';
import { projectSessions, runtimeDirectory } from '../cli/project.mjs';
import { createAgentReminders, readAgentReminders } from '../lib/agent-reminders/index.mjs';
import { readText, writeState } from './io.mjs';
import { readProjectTodos } from './todos.mjs';

const minute = 60_000;
const migrationStage = '历史待办 ';
const previousDeadlines = { decision: 30, delivery: 2, gate: 30, 'card-step': 30,
  'host-run': 15, 'expect-reply': 30, 'handover-verify': 10 };

const viewPath = project => join(runtimeDirectory(project), 'reminder-view.json');
const reminderDirectory = project => join(runtimeDirectory(project), 'agent-reminders');
const archivePath = project => join(runtimeDirectory(project), 'todos.json');

export function readReminderView(project) {
  return JSON.parse(readText(viewPath(project), 'null'));
}

function archiveMetadata({ kind, subject, stage, resolvedAt, resolvedBy, resolution }) {
  return { kind, subject, stage, ...(resolvedAt != null && { resolvedAt, resolvedBy, resolution }) };
}

function displayReminder(item, project, id, owner, at, archived) {
  const stageEnteredAt = item.stageStartedAt ?? item.dueAt;
  const resolvedAt = item.closedAt ?? archived?.resolvedAt;
  return {
    ...item, project, id, owner, kind: item.type, text: item.subject, stage: item.stage ?? item.type, stageEnteredAt,
    waitingMs: Math.max(0, (resolvedAt ?? at) - stageEnteredAt), overdue: resolvedAt == null && item.dueAt <= at,
    pausedFor: [], escalations: item.escalatedAt ? [{ at: item.escalatedAt, to: item.escalatedTo }] : [],
    ...(resolvedAt != null && { resolvedAt, resolution: item.reason }),
    ...archived,
  };
}

export function readOfflineTodos(project, at = Date.now()) {
  const governance = readProjectTodos(project, at)?.filter(row => row.project === project);
  const reminders = readAgentReminders(reminderDirectory(project));
  if (!reminders) return governance;
  const archived = new Map(JSON.parse(readText(archivePath(project), '[]')).filter(row => row.project === project)
    .map(row => [row.id, archiveMetadata(row)]));
  const owners = new Map(projectSessions(project).filter(row => row.role !== 'worker')
    .flatMap(row => [[row.addr, row.role], ['oar:' + row.addr, row.role], ...(row.pane ? [[row.pane, row.role]] : [])]));
  const rows = reminders.map(item => {
    const id = item.stage?.startsWith(migrationStage) ? item.stage.slice(migrationStage.length) : item.id;
    return displayReminder(item, project, id, owners.get(item.owner) ?? item.owner, at, archived.get(id));
  });
  const ids = new Set(rows.map(row => row.id));
  rows.sort((a, b) => (a.resolvedAt != null) - (b.resolvedAt != null) ||
    (a.resolvedAt != null ? b.resolvedAt - a.resolvedAt : a.dueAt - b.dueAt || a.createdAt - b.createdAt));
  return [...rows, ...(governance ?? []).filter(row => !ids.has(row.id))];
}

export function projectReminders(project, delivery, {
  resolveOwner, ownerName, ownerFor, isResultDelivery, notifySuper, report, config,
  obligation = () => undefined, settleMigrated = () => {},
}) {
  const archive = archivePath(project);
  const archivedRows = () => JSON.parse(readText(archive, '[]'));
  let instance;
  const legacy = new Map();
  const publicId = new Map();
  const previous = new Map();
  const originals = new Map();
  const rows = (page, filter) => {
    const result = [];
    for (let offset = 0; ; offset += 100) {
      const { items } = instance[page]({ limit: 100, offset });
      result.push(...items.filter(filter));
      if (items.length < 100) return result;
    }
  };
  const display = item => item && displayReminder(item, project, publicId.get(item.id) ?? item.id, ownerName(item.owner),
    Date.now(), previous.get(publicId.get(item.id)));
  const summarize = () => {
    const { count, overdue, items } = instance.list();
    return { count, overdue, items: items.map(item => ({ ...display(item), subject: item.subject, text: item.subject })) };
  };
  const checkpoint = () => writeState(viewPath(project), JSON.stringify(summarize()) + '\n');
  const lookup = id => instance.show(legacy.get(id) ?? id);

  function migrate(decisions) {
    for (const item of [...rows('list', () => true).map(row => instance.show(row.id)), ...rows('history', () => true)]) {
      if (!item.stage.startsWith(migrationStage)) continue;
      const id = item.stage.slice(migrationStage.length);
      legacy.set(id, item.id);
      publicId.set(item.id, id);
    }
    const settled = [];
    for (const row of archivedRows()) {
      if (row.project !== project) continue;
      originals.set(row.id, row);
      const existing = legacy.get(row.id);
      previous.set(row.id, archiveMetadata(row));
      const item = existing && instance.show(existing);
      const source = [row, obligation(row.id), decisions.get(row.id)].find(value => value?.resolvedAt != null);
      if (source || item?.closedAt != null) {
        const closed = item?.closedAt != null ? item :
          item && instance.done(item.id, source.resolution ?? '已结案');
        const fields = { resolvedAt: source?.resolvedAt ?? closed.closedAt, resolvedBy: source?.resolvedBy,
          resolution: source?.resolution ?? closed?.reason };
        previous.set(row.id, { ...archiveMetadata(row), ...fields });
        settled.push({ row, fields });
        continue;
      }
      if (existing) continue;
      const stageStartedAt = row.stageEnteredAt ?? row.createdAt;
      const dueAt = stageStartedAt + (row.dueMs ?? (previousDeadlines[row.kind] ?? 30) * minute);
      const migrated = instance.add({ owner: row.owner, type: 'migrated', stage: migrationStage + row.id,
        subject: `历史待办 · ${row.kind} · ${row.id}`, dueAt, stageStartedAt, dedupeKey: row.id });
      legacy.set(row.id, migrated.id);
      publicId.set(migrated.id, row.id);
    }
    if (settled.length) settleMigrated(settled);
  }

  function migratedGate(id) {
    const row = legacy.has(id) && previous.get(id);
    return id.startsWith('gate:') && row?.kind === 'gate' && row.stage === 'state-gate';
  }

  function submit(input) {
    const notices = [];
    let quotaNotice = false;
    const text = input.text.split('\n').map(line => {
      const match = /^([0-9a-f]{16}) (.*)$/.exec(line);
      const item = match && instance.show(match[1]);
      if (!item) return line;
      if (item.quota || item.type?.startsWith('monitor-')) notices.push(item.subject);
      quotaNotice ||= Boolean(item.quota);
      const age = Math.max(0, Math.floor((Date.now() - item.stageStartedAt) / minute));
      const label = item.type === 'migrated' ? '历史待办' : '待办';
      return `${item.id} · ${item.type} · ${age}m · ${label} · ${match[2]}`;
    }).join('\n');
    const target = resolveOwner(input.target, quotaNotice);
    if (target) return delivery.sendRaw({ ...input, target, text });
    if (input.target === 'super' && notifySuper && notices.length) {
      notifySuper({ id: input.id, at: Date.now(), text: notices.join(' · ') });
      return;
    }
    throw Object.assign(new Error('提醒对象尚未挂接'), { code: 'reminder-owner-offline' });
  }

  return {
    activate(decisions = new Map()) {
      if (instance) return;
      instance = createAgentReminders({
        directory: reminderDirectory(project), state: delivery.state, sender: 'loom',
        delivery: { send: submit, query: delivery.query }, ownerFor, isResultDelivery,
        escalation: { leader: 'super', auditor: 'super' },
        onEvent: () => { if (instance) checkpoint(); },
        onError: error => {
          if (error.code !== 'reminder-owner-offline') report('待办提醒 ' + (error.code ?? error.message));
        }, ...config,
      });
      try {
        migrate(decisions);
        checkpoint();
      } catch (error) {
        instance.close();
        instance = undefined;
        throw error;
      }
    },
    onDeliveryEvent: event => instance?.onDeliveryEvent(event),
    refreshStalls: () => instance?.refreshQuota(),
    refreshQuota: () => instance?.refreshQuota(),
    updateQuota(id, quota) {
      if (instance?.updateQuota(id, quota)) checkpoint();
    },
    add({ subject, owner, kind, dueMs, dedupeKey }) {
      const result = instance.add({ subject, owner, type: kind, delayMs: dueMs, dedupeKey });
      checkpoint();
      return display(result);
    },
    done(id, reason, by) {
      const result = instance.done(legacy.get(id) ?? id, reason);
      const row = originals.get(id);
      if (row && result && previous.get(id).resolvedAt == null) {
        const fields = { resolvedAt: result.closedAt, resolvedBy: by, resolution: result.reason };
        settleMigrated([{ row, fields }]);
        previous.set(id, { ...archiveMetadata(row), ...fields });
      }
      checkpoint();
      return display(result);
    },
    migratedGate,
    migratedGateClosure(id) {
      const row = previous.get(id);
      return row?.kind === 'gate' && row.stage === 'state-gate' && row.resolvedAt != null ?
        { at: row.resolvedAt, by: row.resolvedBy, reason: row.resolution } : undefined;
    },
    finishMigratedGate(id, by, reason, at) {
      const rows = archivedRows();
      const row = rows.find(item => item.id === id && item.project === project);
      if (!row || !migratedGate(id)) return;
      if (row.resolvedAt == null) {
        Object.assign(row, { resolvedAt: at, resolvedBy: by, resolution: reason });
        writeState(archive, JSON.stringify(rows) + '\n');
      }
      previous.set(id, archiveMetadata(row));
      const item = lookup(id);
      const result = item.closedAt == null ? instance.done(item.id, row.resolution) : item;
      checkpoint();
      return display(result);
    },
    show: id => display(lookup(id)),
    isMigrated: id => legacy.has(id),
    list({ owner, overdue, all } = {}) {
      const keep = row => !owner || ownerName(row.owner) === owner;
      const items = rows('list', keep).map(item => display(instance.show(item.id)));
      if (all) items.push(...rows('history', keep).map(display));
      return overdue ? items.filter(item => item.overdue) : items;
    },
    summarize,
    close() {
      instance?.close();
      instance = undefined;
    },
  };
}
