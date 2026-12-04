import { parseInvocation, renderOutput, renderSkillIndex, type Terminal } from './index.mjs';
import { skillSections } from './help.mjs';
import { loomManifest, type statusSections } from './loom-manifest.mjs';
import { compactGroups, humanDocument, jsonDocument, jsonPage, outputBudget } from './budget.mjs';

const labels = { decisions: 'Decisions', incidents: '事故', runs: '运行', tasks: '任务', dispatches: '派发', deliveries: '投递', todos: '待办', roles: '角色', roster: '名册' };
type Scope = { project?: string; run?: string };
type PageQuery = Scope & { offset?: string; limit?: string };
type Section = typeof statusSections[number];
type Row = { id: string; text: string; state?: string; owner?: string; dueAt?: number };
type Page = { items: readonly Row[]; nextOffset?: string };
type Count = { count: number; ids: readonly string[] };
type Awaitable<T> = T | Promise<T>;
export type ReadPorts = {
  usageWarnings?(query: Scope): Awaitable<readonly string[]>;
  status(query: Scope): Awaitable<Partial<Record<keyof typeof labels, Count>>>;
  statusSection(query: PageQuery & { section: Section; id?: string }): Awaitable<Page>;
  todoList(query: PageQuery & { all?: boolean; owner?: string; overdue?: boolean }): Awaitable<Page>;
  todoShow(query: Scope & { id: string }): Awaitable<Row | null>;
};
type CardPort = (verb: string, input: Scope & { id?: string }) => Awaitable<{
  id: string; state: string; dispatchId?: string; dispatchStatus?: string; taskPath: string; checked: boolean; receipt?: string; handoff?: unknown;
}>;
type MailPort = (verb: 'send' | 'ask' | 'reply', input: Scope & { id: string; target: string; body: string; 'wait-ms'?: string }) => Awaitable<{
  id: string; status: string; wait?: { answer: string | null; notice?: string; timedOut: boolean; cancelled: boolean; deliveryStatus?: string };
}>;
type WritePorts = { card?: CardPort; mail?: MailPort };
type Ports = (ReadPorts & WritePorts) | (WritePorts & ({ card: CardPort } | { mail: MailPort }));
type Terminals = { stdout?: Terminal; stderr?: Terminal };
type View = { role?: string; all?: boolean };
type Options = PageQuery & View & { json?: boolean; view?: 'roster'; section?: Section; id?: string; owner?: string; overdue?: boolean; topic?: string };
type Output = { stdout: string | Buffer; stderr: string; exitCode: number };
type Stream = Terminal & { write(chunk: string | Buffer): unknown };

const row = ({ id, text, state, owner, dueAt }: Row) => ({ id, text, state, owner, dueAt });
const list = (items: readonly Row[], title: string) => ({
  title, columns: ['编号', '负责人', '状态', '事项'], empty: '暂无记录。',
  rows: items.map(({ id, text, state, owner }) => [id, owner, state, text]),
});

export async function runCli(argv: string[], ports?: Ports, terminals: Terminals = {}, view: View = {}): Promise<Output> {
  const invocation = parseInvocation(loomManifest, argv, view);
  const render = (result: Parameters<typeof renderOutput>[2]) =>
    outputBudget(renderOutput(loomManifest, invocation, result, terminals), invocation.mode);
  const emit = (human?: string | ReturnType<typeof list>, data?: unknown, warnings?: readonly string[]) => render(
    invocation.mode === 'json' ? { jsonDocument: jsonDocument(data) } : { human, warnings });
  const fail = (code: string, message: string, exitCode: number) => render(
    { error: { message }, jsonDocument: jsonDocument({ error: { code, message } }), exitCode });
  const page = ({ items, nextOffset }: Page, title: string, offset?: string, warnings?: readonly string[]) => emit(
    list(items, nextOffset ? `${title}（下一页 --offset ${nextOffset}）` : title),
    { ...jsonPage(items.map(row), nextOffset, Number(offset ?? 0)), ...(warnings?.length && { usageWarnings: warnings }) }, warnings);

  if (invocation.kind === 'help') return emit();
  if (invocation.kind === 'error') return fail(invocation.error.code, invocation.error.message, invocation.exitCode);
  // The active manifest validates each option and positional before dispatch.
  const { json, ...values } = invocation.values as Options;
  const route = invocation.entry.dispatch ?? invocation.entry.path.join(' ');
  if (route === 'skill') {
    const selection = { ...view, ...values };
    if (invocation.mode === 'human') {
      const stdout = renderSkillIndex(loomManifest, selection);
      return terminals.stdout?.isTTY || terminals.stdout?.width !== undefined ? emit(stdout) :
        { stdout: humanDocument(stdout), stderr: '', exitCode: 0 };
    }
    return emit(undefined, { sections: skillSections(loomManifest, selection).map(section => ({
      role: section.role, topics: section.topics.map(({ topic, commands }) => ({
        topic, commands: commands.map(({ path, summary }) => ({ id: path.join(' '), summary })),
      })),
    })) });
  }
  const { view: roster, section = roster, ...query } = values;
  if (route === 'send' || route === 'ask' || route === 'reply') {
    if (!ports?.mail) return fail('unavailable', '邮件命令处理器未配置。', 1);
    try {
      const result = await ports.mail(route, { ...invocation.values, ...invocation.params } as Parameters<MailPort>[1]);
      const { id, status, wait } = result;
      const detail = wait && (wait.answer ?? wait.notice ?? (wait.timedOut ? '等待答复超时。' : wait.cancelled ? '等待已结束。' : wait.deliveryStatus));
      return emit([`邮件 ${id} · ${status}`, detail].filter(Boolean).join('\n'), result);
    } catch (error) {
      return error instanceof Error && error.name === 'OrchestrationError' && 'code' in error && typeof error.code === 'string'
        ? fail(error.code, error.message, error.code === 'invalid-arguments' ? 2 : 1) : fail('mail-failed', '邮件命令执行失败。', 1);
    }
  }
  if (route.startsWith('card ')) {
    if (!ports?.card) return fail('unavailable', '卡命令处理器未配置。', 1);
    const verb = route.slice(5);
    try {
      const result = await ports.card(verb, { ...values, id: invocation.params.id as string | undefined });
      const { id, state, taskPath, dispatchId, checked, handoff, receipt } = result;
      if (verb === 'check' && !checked) return fail('needs-verification', '派发受理待核实。', 1);
      const status = ({ 'needs-verification': '待核实', open: result.dispatchStatus === 'failed' ? '派发失败' : '待派发',
        active: '在途', review: '待验收', closed: '已结案' } as Record<string, string>)[state] ?? state;
      return emit([`任务卡 ${id} · ${status}`, `卡面 ${taskPath}`, dispatchId && `派发 ${dispatchId}`, checked && '首检已通过',
        handoff && `交接 ${JSON.stringify(handoff)}`, receipt].filter(Boolean).join('\n'), result);
    } catch (error) {
      return fail('card-failed', error instanceof Error && error.name === 'CardCommandError' ? error.message : '卡命令执行失败，请查询当前卡和派发。', 1);
    }
  }
  if (route === 'status' && !section && (query.id || query.offset || query.limit))
    return fail('invalid-arguments', '分页和 ID 查询需要 --section 或 --view。', 2);
  if (!ports || !('status' in ports)) return fail('unavailable', '读取端口未配置。', 1);
  try {
    switch (route) {
      case 'status': {
        const warnings = !section || section === 'usage' ? await ports.usageWarnings?.(query) : undefined;
        if (section) return page(await ports.statusSection({ ...query, section }), section === 'decisions' ? 'Decisions' : '状态明细', query.offset, warnings);
        const snapshot = await ports.status(query);
        const keys = Object.keys(labels) as (keyof typeof labels)[];
        const compact = compactGroups(keys, snapshot);
        const lines = keys.map(key => `${labels[key]} ${compact[key]?.count ?? 0}` +
          (key === 'decisions' && compact.decisions?.ids.length ? ` · user · ${compact.decisions.ids.slice(0, 3).join(' ')}` : ''));
        return emit(['项目状态', ...lines].join('\n'), { ...compact, ...(warnings?.length && { usageWarnings: warnings }) }, warnings);
      }
      case 'todo list': return page(await ports.todoList(values), '待办', query.offset);
      case 'todo show': {
        const item = await ports.todoShow({ ...values, id: invocation.params.id as string });
        return item ? emit(list([item], '待办'), row(item)) : fail('not-found', '待办不存在。', 1);
      }
      default: return fail('unavailable', '命令处理器未配置。', 1);
    }
  } catch {
    return fail('read-failed', '读取失败。', 1);
  }
}

export async function writeCli(argv: string[], ports?: Parameters<typeof runCli>[1], io: { stdout: Stream; stderr: Stream } = process, view?: View) {
  const terminal = (stream: Stream) => ({ isTTY: stream.isTTY, columns: stream.columns, width: stream.width, env: stream.env ?? process.env });
  const { stdout, stderr, exitCode } = await runCli(argv, ports, { stdout: terminal(io.stdout), stderr: terminal(io.stderr) }, view);
  if (stdout.length) io.stdout.write(stdout);
  if (stderr.length) io.stderr.write(stderr);
  return exitCode;
}
