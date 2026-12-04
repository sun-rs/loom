import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli, writeCli, type ReadPorts } from '@loom/app-cli/cli';
import { displayWidth, parseInvocation } from '@loom/app-cli';
import { loomManifest } from '@loom/app-cli/loom-manifest';

const item = { id: '待办-1', text: '核对交付证据和中文终端输出', state: 'open', owner: 'leader' };
const ports: ReadPorts = {
  status: async () => ({ tasks: { count: 99, ids: ['卡-1'], text: '内部备注' } }),
  statusSection: async () => ({ items: [item], nextOffset: '2' }),
  todoList: async () => ({ items: [item] }),
  todoShow: async ({ id }) => id === item.id ? item : null,
};
const json = (value: unknown) => JSON.stringify(value) + '\n';

test('default snapshot observes R69 even with large backlogs and very narrow terminals', async () => {
  const ids = Array.from({ length: 1000 }, (_, i) => '卡-' + i);
  const status: ReadPorts['status'] = async query => {
    assert.deepEqual(query, { run: 'R1' });
    return { tasks: { count: ids.length, ids, text: item.text }, accounts: { count: 1, ids: ['private'] } };
  };
  for (const width of [1, 16, 40, 80]) {
    const result = await runCli(['status', '--run', 'R1'], { ...ports, status }, { stdout: { width, isTTY: true } });
    const output = String(result.stdout);
    assert.ok(output.endsWith('\n') && Buffer.byteLength(output) <= 1024);
    assert.ok(output.split('\n').every(line => displayWidth(line) <= width));
  }
  const result = await runCli(['status', '--run', 'R1', '--json'], { ...ports, status });
  assert.deepEqual(result, { stdout: json({ tasks: { count: 1000, ids: ids.slice(0, 20), omitted: 980 } }), stderr: '', exitCode: 0 });
});

test('section and roster alias pass explicit context and page selectors to the port', async () => {
  const statusSection: ReadPorts['statusSection'] = async query => {
    assert.deepEqual(query, { project: '../project', section: 'roster', id: '待办-1', limit: '1' });
    return { items: [{ ...item, private: true }], nextOffset: '2' };
  };
  const result = await runCli(['status', '--view', 'roster', '--project', '../project', '--id', item.id, '--limit', '1', '--json'],
    { ...ports, statusSection });
  assert.deepEqual(result, { stdout: json({ items: [item], nextOffset: '2' }), stderr: '', exitCode: 0 });
  assert.equal((await runCli(['status', '--limit', '1'], ports)).exitCode, 2);
});

test('UTF-8 budgets keep status counts, valid JSON, and an advancing detail page', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => `${i}${'中文😀"'.repeat(100)}`);
  const group = { count: ids.length, ids };
  const status = await runCli(['status', '--json'], { ...ports, status: () => ({ decisions: group, todos: group }) });
  assert.ok(Buffer.byteLength(status.stdout) > 1024 && Buffer.byteLength(status.stdout) <= 4096);
  for (const item of Object.values(JSON.parse(String(status.stdout))) as { count: number; ids: string[]; omitted: number }[]) {
    assert.equal(item.ids.length + item.omitted, ids.length);
    assert.ok(item.ids.every(id => ids.includes(id)));
  }
  const detail = { ...ports, todoList: () => ({ items: ids.map(id => ({ id, text: '说明🧪'.repeat(100) })) }) };
  const jsonPage = await runCli(['todo', '--offset', '5', '--json'], detail);
  const page = JSON.parse(String(jsonPage.stdout));
  assert.ok(Buffer.byteLength(jsonPage.stdout) <= 4096);
  assert.equal(page.nextOffset, String(5 + page.items.length));
  for (const width of [1, 19, 80]) {
    const { stdout } = await runCli(['todo'], detail, { stdout: { width, isTTY: true } });
    assert.ok(Buffer.byteLength(stdout) <= 1024 && String(stdout).endsWith('…\n'));
    assert.ok(String(stdout).split('\n').every(line => displayWidth(line) <= width));
  }
});

test('todo reads in Chinese on narrow TTYs and in non-TTY output', async () => {
  for (const argv of [['todo'], ['todo', 'list'], ['todo', 'show', item.id]]) {
    const narrow = await runCli(argv, ports, { stdout: { isTTY: true, columns: 18 } });
    assert.match(String(narrow.stdout), /事项/);
    assert.ok(String(narrow.stdout).split('\n').every(line => displayWidth(line) <= 18));
    const pipe = await runCli(argv, ports, { stdout: { isTTY: false, columns: 18 } });
    assert.match(String(pipe.stdout), new RegExp(item.text));
    assert.doesNotMatch(String(pipe.stdout), /\x1b\[/);
    assert.equal((await runCli([...argv, '--json'], ports)).stdout, json(argv[1] === 'show' ? item : { items: [item] }));
  }
});

test('help, typo suggestions, and skill describe only the active manifest without reading data', async () => {
  for (const entry of loomManifest.commands) {
    for (const { args } of entry.examples ?? []) {
      const argv = [...entry.path, ...args];
      assert.equal(parseInvocation(loomManifest, argv).kind, 'command', argv.join(' '));
    }
  }
  const help = await runCli(['help', '--help-advanced']);
  assert.match(String(help.stdout), /status[\s\S]*todo[\s\S]*skill/);
  assert.match(String((await runCli(['help', 'card'])).stdout), /start[\s\S]*check[\s\S]*handoff/);
  assert.doesNotMatch(String(help.stdout), /daemon|accounts|--live/);
  assert.match((await runCli(['stauts'])).stderr, /Did you mean loom status/);
  assert.equal((await runCli(['todo', 'add', 'example'])).exitCode, 2);
  assert.equal((await runCli(['skill', '--role', 'super'])).exitCode, 2);
  const argv = ['skill', '--role', 'worker', '--topic', 'status'];
  const human = await runCli(argv);
  assert.match(String(human.stdout), /^# loom command index\n\n## worker\n\n### status\n/m);
  const index = await runCli([...argv, '--json']);
  assert.equal(index.stdout, json({ sections: [{ role: 'worker', topics: [{ topic: 'status',
    commands: [{ id: 'status', summary: 'Summarize the current project or run, or show one section.' }],
  }] }] }));
});

test('stream output writes the JSON document once, with no stderr, and retains exit status', async () => {
  const out: (string | Buffer)[] = [], err: (string | Buffer)[] = [];
  const io = { stdout: { write: out.push.bind(out) }, stderr: { write: err.push.bind(err) } };
  const code = await writeCli(['todo', 'show', 'missing', '--json'], ports, io);
  assert.equal(code, 1);
  assert.deepEqual(out, [json({ error: { code: 'not-found', message: '待办不存在。' } })]);
  assert.deepEqual(err, []);
  const invalid = await runCli(['status', '--live', '--json']);
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stderr, '');
  assert.equal(JSON.parse(String(invalid.stdout)).error.code, 'invalid-arguments');
  const failure = await runCli(['todo', '--json'], { ...ports, todoList() { throw new Error('private details'); } });
  assert.deepEqual(failure, { stdout: json({ error: { code: 'read-failed', message: '读取失败。' } }), stderr: '', exitCode: 1 });
});
