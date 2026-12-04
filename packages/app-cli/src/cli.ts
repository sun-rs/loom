import { parseInvocation, renderOutput, renderSkillIndex } from './index.mjs';
import { skillSections } from './help.mjs';
import { loomManifest, type statusSections } from './loom-manifest.mjs';

const labels = { runs: '运行', tasks: '任务', dispatches: '派发', deliveries: '投递', todos: '待办', roles: '角色', roster: '名册' };
type Scope = { project?: string; run?: string };
type PageQuery = Scope & { offset?: string; limit?: string };
type Section = typeof statusSections[number];
type Row = { id: string; text: string; state?: string; owner?: string };
type Page = { items: readonly Row[]; nextOffset?: string };
type Count = { count: number; ids: readonly string[] };
type Awaitable<T> = T | Promise<T>;
export type ReadPorts = {
  status(query: Scope): Awaitable<Partial<Record<keyof typeof labels, Count>>>;
  statusSection(query: PageQuery & { section: Section; id?: string }): Awaitable<Page>;
  todoList(query: PageQuery & { all?: boolean; owner?: string; overdue?: boolean }): Awaitable<Page>;
  todoShow(query: Scope & { id: string }): Awaitable<Row | null>;
};
type Terminal = { width?: number; columns?: number; isTTY?: boolean; env?: NodeJS.ProcessEnv };
type Terminals = { stdout?: Terminal; stderr?: Terminal };
type View = { role?: string; all?: boolean };
type Options = PageQuery & View & { json?: boolean; view?: 'roster'; section?: Section; id?: string; owner?: string; overdue?: boolean; topic?: string };
type Output = { stdout: string | Buffer; stderr: string; exitCode: number };
type Stream = Terminal & { write(chunk: string | Buffer): unknown };

const jsonDocument = (value: unknown) => JSON.stringify(value) + '\n';
const row = ({ id, text, state, owner }: Row) => ({ id, text, state, owner });
const list = (items: readonly Row[], title: string) => ({
  title, columns: ['编号', '负责人', '状态', '事项'], empty: '暂无记录。',
  rows: items.map(({ id, text, state, owner }) => [id, owner, state, text]),
});

export async function runCli(argv: string[], ports?: ReadPorts, terminals: Terminals = {}, view: View = {}): Promise<Output> {
  const invocation = parseInvocation(loomManifest, argv, view);
  const emit = (human?: string | ReturnType<typeof list>, data?: unknown) => renderOutput(loomManifest, invocation,
    invocation.mode === 'json' ? { jsonDocument: jsonDocument(data) } : { human }, terminals);
  const fail = (code: string, message: string, exitCode: number) => renderOutput(loomManifest, invocation,
    { error: { message }, jsonDocument: jsonDocument({ error: { code, message } }), exitCode }, terminals);
  const page = ({ items, nextOffset }: Page, title: string) => emit(
    list(items, nextOffset ? `${title}（下一页 --offset ${nextOffset}）` : title), { items: items.map(row), nextOffset });

  if (invocation.kind === 'help') return emit();
  if (invocation.kind === 'error') return fail(invocation.error.code, invocation.error.message, invocation.exitCode);
  const { json, ...values }: Options = invocation.values;
  const route = invocation.entry.dispatch ?? invocation.entry.path.join(' ');
  if (route === 'skill') {
    const selection = { ...view, ...values };
    if (invocation.mode === 'human') {
      const stdout = renderSkillIndex(loomManifest, selection);
      return terminals.stdout?.isTTY || terminals.stdout?.width !== undefined ? emit(stdout) : { stdout, stderr: '', exitCode: 0 };
    }
    return emit(undefined, { sections: skillSections(loomManifest, selection).map(section => ({
      role: section.role, topics: section.topics.map(({ topic, commands }) => ({
        topic, commands: commands.map(({ path, summary }) => ({ id: path.join(' '), summary })),
      })),
    })) });
  }
  const { view: roster, section = roster, ...query } = values;
  if (route === 'status' && !section && (query.id || query.offset || query.limit))
    return fail('invalid-arguments', '分页和 ID 查询需要 --section 或 --view。', 2);
  if (!ports) return fail('unavailable', '读取端口未配置。', 1);
  try {
    switch (route) {
      case 'status': {
        if (section) return page(await ports.statusSection({ ...query, section }), '状态明细');
        const snapshot = await ports.status(query);
        const compact = Object.fromEntries((Object.keys(labels) as (keyof typeof labels)[]).flatMap(key => {
          const group = snapshot[key];
          if (!group) return [];
          const ids = group.ids.slice(0, 20);
          const omitted = group.count - ids.length;
          return [[key, { count: group.count, ids, ...(omitted > 0 && { omitted }) }]];
        }));
        const lines = Object.entries(labels).map(([key, label]) => `${label} ${compact[key]?.count ?? 0}`);
        return emit(['项目状态', ...lines].join('\n'), compact);
      }
      case 'todo list': return page(await ports.todoList(values), '待办');
      case 'todo show': {
        const item = await ports.todoShow({ ...values, id: invocation.params.id });
        return item ? emit(list([item], '待办'), row(item)) : fail('not-found', '待办不存在。', 1);
      }
      default: return fail('unavailable', '命令处理器未配置。', 1);
    }
  } catch {
    return fail('read-failed', '读取失败。', 1);
  }
}

export async function writeCli(argv: string[], ports?: ReadPorts, io: { stdout: Stream; stderr: Stream } = process, view?: View) {
  const terminal = (stream: Stream) => ({ isTTY: stream.isTTY, columns: stream.columns, width: stream.width, env: stream.env ?? process.env });
  const { stdout, stderr, exitCode } = await runCli(argv, ports, { stdout: terminal(io.stdout), stderr: terminal(io.stderr) }, view);
  if (stdout.length) io.stdout.write(stdout);
  if (stderr.length) io.stderr.write(stderr);
  return exitCode;
}
