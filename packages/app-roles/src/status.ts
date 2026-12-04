import { dispatchSessionAddress } from '@loom/orch';
import { businessIncident } from './incident-policy.ts';
import type { AppOrchestrator, RoleBinding } from './orchestrator.ts';
import type { createUsageMeter } from './usage.ts';

type Scope = { project?: string; run?: string };
type Page = Scope & { id?: string; offset?: string; limit?: string };
type OA = NonNullable<AppOrchestrator['oa']>;
const group = (items: readonly { id: string }[], count = items.length) => ({ count, ids: items.map(({ id }) => id) });
const ownerLabel = (owner: ReturnType<OA['add']>['owner']) => typeof owner === 'string' ? owner : `${owner.runtime}/${owner.nativeId}`;
const todoRow = ({ id, owner, subject, status, dueAt }: ReturnType<OA['add']>) =>
  ({ id, owner: ownerLabel(owner), text: subject, state: status, dueAt });

export function projectStatus(project: string, app: Pick<AppOrchestrator, 'oa' | 'core'>, authority: string,
  roles: () => RoleBinding[], usage: ReturnType<typeof createUsageMeter>['read']) {
  const { oa, core } = app;
  const scoped = ({ project: name, run }: Scope) => {
    if (name !== undefined && name !== project || run !== undefined && !core?.getRun(run)) throw new RangeError('项目或运行不匹配。');
    return roles().filter(role => run === undefined || role.runId === undefined || role.runId === run);
  };
  const selected = ({ offset = '0', limit = '8' }: Page) => ({ offset: Number(offset), limit: Math.min(100, Number(limit)) });
  const next = ({ offset, limit }: ReturnType<typeof selected>, count: number) =>
    limit > 0 && offset + limit < count ? String(offset + limit) : undefined;
  const isDecision = (item: Readonly<ReturnType<OA['add']>>) =>
    item.owner === authority && item.type === 'decision' && item.status === 'open';
  const todoPage = (page: ReturnType<typeof selected>, list?: ReturnType<OA['list']>) =>
    ({ items: list?.items.map(({ id }) => todoRow(oa!.show(id)!)) ?? [], nextOffset: next(page, list?.count ?? 0) });
  const todoShow = (query: Scope & { id: string }) => {
    scoped(query);
    const item = oa?.show(query.id);
    return item ? todoRow(item) : null;
  };
  const todoList = (query: Page & { all?: boolean; owner?: string; overdue?: boolean }) => {
    const roster = scoped(query), page = selected(query);
    const owner = query.owner === undefined || query.owner === authority ? query.owner :
      roster.filter(binding => binding.role === query.owner).map(binding => dispatchSessionAddress(binding.key));
    return todoPage(page, oa?.list({ ...page, all: query.all, owner, overdue: query.overdue }));
  };
  const usageWarnings = (query: Scope) => usage(query).turns.flatMap(({ role, turn, warning }) => warning ? [
    `${role}/${turn.slice(0, 36)} ${({ 'first-dispatch': '首派前', review: '卡验收', incident: '事故' })[warning.purpose]} ${warning.requests}/${warning.limit} 次`,
  ] : []);
  const status = (query: Scope = {}) => {
    const roster = scoped(query), todos = oa?.list({ limit: 20 }), decisions = oa?.list({ filter: isDecision, limit: 20 });
    const runs = query.run ? [{ id: query.run }] : core?.listRuns().runs ?? [], tasks = core?.listTasks({ runId: query.run }) ?? [];
    const dispatches = tasks.flatMap(({ id }) => core?.getDispatchContext(id) ?? []);
    return { runs: group(runs), tasks: group(tasks), dispatches: group(dispatches), roles: group(roster), roster: group(roster),
      todos: group(todos?.items ?? [], todos?.count),
      decisions: group(decisions?.items ?? [], decisions?.count), incidents: group(oa?.incidents?.list().filter(item => item.state !== 'resolved') ?? []) };
  };
  const statusSection = (query: Page & { section: string }) => {
    const roster = scoped(query), page = selected(query);
    if (query.section === 'todos' || query.section === 'decisions') {
      const decisions = query.section === 'decisions';
      if (!query.id) return decisions ? todoPage(page, oa?.list({ ...page, filter: isDecision })) : todoList(query);
      const item = oa?.show(query.id);
      return { items: item && (!decisions || isDecision(item)) ? [todoRow(item)] : [] };
    }
    const items = query.section === 'incidents' ? (oa?.incidents?.list() ?? []).filter(item => query.id || item.state !== 'resolved').map(item => ({
      id: item.id, state: item.state, owner: businessIncident(oa!, item) || typeof item.owner === 'string'
        ? ownerLabel(item.notices[item.tier].recipient) : 'Super / user',
      text: `${item.notices[item.tier].id} · ${item.kind} · ${item.evidence.subject ?? item.subject}`,
    })) : query.section === 'usage' ? usage(query).byVendor.map(({ vendor, role, turns, requests, responsesPerTurn, rawTokens, uncachedInput, output, equivalentUsd }) => ({
      id: `${vendor}/${role}`, text: `轮次 ${turns} · 响应 ${requests ?? '未知'} · 每轮 ${responsesPerTurn?.toFixed(2) ?? '未知'} · 净输入 ${uncachedInput ?? '未知'} · 输出 ${output ?? '未知'} · 等价 USD ${equivalentUsd?.toFixed(6) ?? '未知'} · 含缓存诊断 ${rawTokens ?? '未知'}`,
    })) : ['roles', 'roster'].includes(query.section) ? roster.map(item => ({ id: item.id, owner: item.role, text: ownerLabel(item.key) })) : [];
    return query.id ? { items: items.filter(item => item.id === query.id) } :
      { items: items.slice(page.offset, page.offset + page.limit), nextOffset: next(page, items.length) };
  };
  return { status, statusSection, todoList, todoShow, usageWarnings };
}
