import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { displayWidth, parseInvocation, renderOutput, renderSkillIndex } from '../src/index.mjs';
import { loomManifest as manifest } from './fixtures/legacy-manifest.mjs';

const before = JSON.parse(readFileSync(new URL('./fixtures/audit.json', import.meta.url), 'utf8'));
const todo = JSON.parse(before['json-todo'].stdout).todos[0];
const todoList = {
  title: 'Todos · 1',
  columns: ['ID', 'Owner', 'State', 'Subject'],
  rows: [[todo.id, todo.owner, todo.overdue ? 'overdue' : todo.stage, todo.text]],
};
const worker = { role: 'worker' };
const plain = { isTTY: false };
const invoke = (argv, view, result, terminal = plain) =>
  renderOutput(manifest, parseInvocation(manifest, argv, view), result, { stdout: terminal, stderr: terminal });

const settings = [
  ['TTY 40', { isTTY: true, columns: 40 }, 40],
  ['TTY 60', { isTTY: true, columns: 60 }, 60],
  ['TTY 80', { isTTY: true, columns: 80 }, 80],
  ['TTY 120', { isTTY: true, columns: 120 }, 120],
  ['pipe', { isTTY: false, columns: 40 }, 80],
  ['NO_COLOR', { isTTY: true, columns: 80, env: { NO_COLOR: '' } }, 80],
];
for (const [name, terminal, width] of settings) {
  test('audit replay at ' + name, t => {
    const help = invoke(['send', '--help-advanced'], worker, {}, terminal);
    const unknown = invoke(['card', 'chek'], worker, {}, terminal);
    const missing = invoke(['card', 'show'], worker, {}, terminal);
    const list = invoke(['status', '--section', 'todos'], worker, { human: todoList }, terminal);
    const jsonError = before['error-root-xxx-json'];
    const error = invoke(['xxx', '--json'], worker, { jsonDocument: jsonError.stdout }, terminal);
    const jsonTodo = before['json-todo'];
    const success = invoke(['todo', '--json'], worker, { human: todoList, jsonDocument: jsonTodo.stdout }, terminal);

    assert.deepEqual(error, { stdout: jsonError.stdout, stderr: '', exitCode: jsonError.exitCode });
    assert.deepEqual(success, { stdout: jsonTodo.stdout, stderr: '', exitCode: jsonTodo.exitCode });
    assert.deepEqual([unknown.stdout, unknown.exitCode, missing.stdout, missing.exitCode], ['', 2, '', 2]);
    for (const output of [help.stdout, unknown.stderr, missing.stderr, list.stdout]) {
      assert.ok(output.split('\n').every(line => displayWidth(line) <= width));
      if (!terminal.isTTY || terminal.env) assert.doesNotMatch(output, /\x1b\[/);
      else assert.match(output, /\x1b\[/);
    }
    t.assert.snapshot({ help: help.stdout, unknown: unknown.stderr, missing: missing.stderr, list: list.stdout, error, success });
  });
}

test('audit fix for unsectioned root and stacked advanced send help', () => {
  assert.doesNotMatch(before['tty-40-root'].stdout, /^Usage$/m);
  assert.match(invoke(['--help'], worker).stdout, /^Usage\n[\s\S]*^Commands\n[\s\S]*^Options\n[\s\S]*^Examples\n/m);
  assert.ok(before['variant-send-advanced'].stdout.split('\n').some(line => displayWidth(line) > 120));
  const output = invoke(['send', '--help-advanced'], worker).stdout;
  assert.match(output, /^Options\n[\s\S]*^Advanced options\n[\s\S]*--batch-size[\s\S]*^Examples\n/m);
});

test('audit width baseline and narrow list retain the real to-do subject', () => {
  for (const { stdout, baselineWidth } of Object.values(before).filter(item => item.baselineWidth)) {
    const { columns, max, over } = baselineWidth;
    const widths = stdout.split('\n').map(displayWidth);
    assert.equal(Math.max(...widths), max);
    assert.equal(widths.filter(width => width > columns).length, over);
  }
  const output = invoke(['status', '--section', 'todos'], worker, { human: todoList }, { width: 40 }).stdout;
  assert.match(output, /^ID: example-todo\nOwner: super\nState: overdue\nSubject: 示例待办/m);
  const subject = output.split('Subject: ')[1].trim().replace(/\s+/g, ' ');
  assert.equal(subject, todo.text);
  assert.match(before['tty-40-todos'].stdout, /示例待办/);
});

test('audit fix for misleading command and out-of-scope option corrections', () => {
  const old = JSON.parse(before['error-root-xxx'].stdout);
  assert.match(old.error.message, /Did you mean up/);
  const now = invoke(['xxx'], worker);
  assert.equal(now.stdout, '');
  assert.equal(now.exitCode, 2);
  assert.match(now.stderr, /Unknown command: xxx[\s\S]*See loom --help/);
  assert.doesNotMatch(now.stderr, /Did you mean|loom up/);
  assert.match(invoke(['stauts'], worker).stderr, /Did you mean loom status\?/);
  assert.match(JSON.parse(before['error-root-typo'].stdout).error.message, /Did you mean status/);
  assert.match(JSON.parse(before['error-root-subcommand'].stdout).error.message, /card check --help/);
  assert.doesNotMatch(invoke(['card', 'chek'], { role: 'leader' }).stderr, /Did you mean|card check/);
  assert.match(JSON.parse(before['error-status-json-option'].stdout).error.message, /Did you mean --json/);
  assert.match(invoke(['status', '--jsno'], worker).stderr, /Did you mean --json/);
  assert.doesNotMatch(invoke(['card', 'check', '--jsno'], worker).stderr, /Did you mean --json/);
  assert.match(JSON.parse(before['error-card-show-missing'].stdout).error.message, /card show --help/);
  assert.match(invoke(['card', 'show'], worker).stderr, /Missing <task>\.[\s\S]*loom card show EXAMPLE/);
  assert.match(JSON.parse(before['error-status-view-section'].stdout).error.message, /requires snapshot/);
  assert.match(invoke(['status', '--live', '--section', 'todos'], worker).stderr, /--live cannot be combined/);
  assert.match(JSON.parse(before['error-gate-pack-round'].stdout).error.message, /round N/);
  assert.match(invoke(['gate', 'pack', 'GATE', '--round', '-1'], { role: 'leader' }).stderr, /(--round|positive integer)/);
});

test('audit fix for implicit JSON and cross-stream alias warning', () => {
  assert.equal(JSON.parse(before['human-state'].stdout).state, 'working');
  const human = invoke(['state', 'EXAMPLE'], worker, { human: 'Card EXAMPLE · working', jsonDocument: before['human-state'].stdout });
  assert.equal(human.stdout, 'Card EXAMPLE · working\n');
  assert.equal(human.stderr, '');
  const legacy = before['json-tty-legacy-ls'];
  assert.match(legacy.stderr, /loom status/);
  const result = invoke(['ls', '--json'], worker, {
    jsonDocument: legacy.stdout, human: todoList, warnings: [legacy.stderr.trim()],
  }, { isTTY: true, columns: 80 });
  assert.deepEqual(result, { stdout: legacy.stdout, stderr: '', exitCode: legacy.exitCode });
  assert.match(invoke(['ls'], worker, { human: 'Status', warnings: [legacy.stderr.trim()] }).stderr, /loom status/);
});

test('audit fix for all-help spellings and empty unknown help topic', () => {
  assert.doesNotMatch(before['role-worker-all'].stdout, /Compatible spellings/);
  const standard = invoke(['--help'], worker).stdout;
  const expanded = invoke(['--help', '--all'], worker).stdout;
  assert.doesNotMatch(standard, /Compatibility/);
  assert.match(expanded, /Compatibility/);
  assert.doesNotMatch(expanded, /role spawn|card start|internal mem/);
  assert.equal(expanded, invoke(['--help-all'], worker).stdout);
  assert.equal(expanded, invoke(['help', '--all'], worker).stdout);
  assert.equal(before['variant-help-verb-nonexistent'].stdout.trim(), '');
  assert.match(invoke(['help', 'nonexistent'], worker).stderr, /Unknown command: nonexistent/);
});

test('audit skill topic yields role and topic headings without injection metadata', t => {
  assert.equal(before['skill-topic-card'].exitCode, 2);
  const invocation = parseInvocation(manifest, ['--skill', '--role', 'worker', '--topic', 'card']);
  assert.equal(invocation.kind, 'command');
  const index = renderSkillIndex(manifest, invocation.values);
  assert.match(index, /^# loom command index\n\n## worker\n\n### card/m);
  assert.match(index, /loom card check/);
  assert.doesNotMatch(index, /driver|\[loom:|<\/?(?:module|core)\b|loom card start|### worker-resume/i);
  t.assert.snapshot(index);
});
