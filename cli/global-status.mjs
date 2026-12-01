import { basename } from 'node:path';
import { listGlobalProjects } from '../daemon/global-registry.mjs';
import { unresolvedDecisions } from '../daemon/idle-alarm.mjs';
import { readNotifications } from '../daemon/notifications.mjs';
import { readReminderView } from '../daemon/reminder-service.mjs';
import { request, daemonAbsent } from '../daemon/rpc.mjs';
import { readProjectTodos } from '../daemon/todos.mjs';
import { globalAccountView } from './account-overview.mjs';
import { managedProject, projectIndex } from './project.mjs';
import { openTodos } from './status-health.mjs';

export async function globalStatus() {
  const known = listGlobalProjects();
  const at = Date.now();
  const projects = await Promise.all(known.map(async ({ dir }) => {
    let live;
    if (managedProject(dir)) {
      try { live = await request(dir, 'status', { summary: true }, { timeout: 2_000, capability: null }); }
      catch (error) { if (!daemonAbsent(error) && !['not-ready', 'uncertain', 'ECONNRESET'].includes(error.code)) throw error; }
    }
    const rows = live?.sessions ?? projectIndex(dir).query({ endedAt: null });
    const groups = Map.groupBy(rows.filter(row => row.role && row.endedAt == null),
      row => [row.role, live ? row.state ?? 'unknown' : 'offline'].join(' '));
    const roles = [...groups].map(([label, rows]) => rows.length === 1 ? label : `${label} ×${rows.length}`);
    const reminders = live?.todoCount == null ? readReminderView(dir) : undefined;
    const notifications = readNotifications(dir);
    const decisions = unresolvedDecisions(notifications).filter(row => row.project === dir);
    const pendingDecisions = live?.health?.projects?.find(item => item.project === dir)?.pendingCount ?? decisions.length;
    const todos = live?.todoCount ?? reminders?.count ?? openTodos(readProjectTodos(dir, at) ?? decisions).length;
    return { project: dir, name: basename(dir), online: Boolean(live), roles, todos, pendingDecisions };
  }));
  return { ok: true, scope: 'global', projects, ...globalAccountView(known) };
}

export function globalProjectOverview(projects) {
  return ['Loom · 全局概览', '', ...(projects.length ? projects.map(({ name, online, roles, todos, pendingDecisions }) =>
    `${name} · ${online ? '在线' : '离线'} · ${roles.join(', ') || '无角色'} · 待办 ${todos} · 待决 ${pendingDecisions}`) : ['暂无已知项目'])].join('\n');
}
