import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  displayWidth, loadManifest, parseInvocation, renderHelp, renderList, renderOutput, renderSkillIndex,
  validateManifest, wrapText,
} from '../src/index.mjs';
import { loomManifest } from './fixtures/legacy-manifest.mjs';

const manifestSource = () => ({
  program: 'tool',
  roles: ['leader', 'worker'],
  commands: [
    { path: [], summary: 'Browse tools.', subcommandsOnly: true },
    { path: ['item'], summary: 'Manage items.', subcommandsOnly: true },
    {
      path: ['item', 'show'], summary: 'Read an item.', roles: ['worker'],
      params: [{ name: 'name', summary: 'Item name.', required: true }],
      options: [{ name: 'name', short: 'n', type: 'string', summary: 'Select a field.' },
        { name: 'details', type: 'boolean', summary: 'Show details.', advanced: true }],
      output: { human: 'list', json: 'item-v1' },
      aliases: [{ path: ['lookup'], rewrite: { rename: { '--field': '--name' } } }],
      examples: [{ args: ['example'] }], skillTopics: ['items'],
    },
    { path: ['item', 'stop'], summary: 'Stop an item.', effect: 'dangerous' },
    { path: ['item', 'secret'], summary: 'Internal operation.', discoverability: 'internal' },
  ],
});

test('manifest rejects duplicate paths, unknown fields, broken conditions, and alias cycles', () => {
  const duplicate = manifestSource();
  duplicate.commands.push(duplicate.commands[1]);
  assert.throws(() => validateManifest(duplicate), /Duplicate path/);
  const typo = manifestSource();
  typo.commands[2].options[0].typo = true;
  assert.throws(() => validateManifest(typo), /Unknown field "typo"/);
  const conflict = manifestSource();
  conflict.commands[2].conditions = [{ kind: 'exclusive', options: ['name', 'missing'] }];
  assert.throws(() => validateManifest(conflict), /Unknown condition reference "--missing"/);
  const cycle = manifestSource();
  cycle.commands[2].aliases = [{ path: ['one'], target: ['two'] }, { path: ['two'], target: ['one'] }];
  assert.throws(() => validateManifest(cycle), /Alias cycle/);
  const dangling = manifestSource();
  dangling.commands[2].aliases[0].target = ['nowhere'];
  assert.throws(() => validateManifest(dangling), /Unknown alias target/);
});

test('one manifest edit changes help, typo guidance and skill index together', () => {
  const source = manifestSource();
  const before = loadManifest(source);
  source.commands[2].examples[0].args[0] = 'updated item';
  const after = loadManifest(JSON.stringify(source));
  assert.ok(Object.isFrozen(after.commands[2].examples[0].args));
  for (const [m, expected] of [[before, /example/], [after, /'updated item'/]]) {
    const view = { role: 'worker' };
    const bad = parseInvocation(m, ['item', 'shwo'], view);
    for (const output of [renderHelp(m, ['item', 'show'], view), renderOutput(m, bad).stderr, renderSkillIndex(m, view)]) {
      assert.match(output, expected);
    }
  }
});

test('aliases rewrite options with values and preserve positionals after the terminator', () => {
  const source = manifestSource();
  source.commands[2].aliases.push({ path: ['find'], target: ['lookup'] });
  const manifest = loadManifest(source);
  const renamed = parseInvocation(manifest, ['find', '--field=subject', '--', '--json']);
  assert.equal(renamed.kind, 'command');
  assert.equal(renamed.values.name, 'subject');
  assert.equal(renamed.params.name, '--json');
  assert.equal(renamed.mode, 'human');
  assert.deepEqual(renamed.aliases, [['find'], ['lookup']]);
  const consumed = parseInvocation(manifest, ['lookup', 'test', '--field=--json']);
  assert.equal(consumed.mode, 'human');
  assert.equal(consumed.values.name, '--json');
  assert.equal(parseInvocation(loomManifest, ['tui', '--help']).kind, 'help');
});

test('visibility scopes presentation without authorizing or blocking dispatch', () => {
  const manifest = loadManifest(manifestSource());
  const worker = { role: 'worker' };
  assert.doesNotMatch(renderHelp(manifest, ['item', 'show'], worker), /Advanced options|Compatibility/);
  assert.match(renderHelp(manifest, ['item', 'show'], { ...worker, all: true }), /Advanced options[\s\S]*Compatibility/);
  assert.equal(parseInvocation(manifest, ['item', 'show', 'a'], { role: 'leader' }).kind, 'command');
  assert.equal(parseInvocation(manifest, ['item', 'show', '--help', '--all'], { role: 'leader' }).error.rule, 'hidden-help');
  assert.equal(parseInvocation(manifest, ['item', 'secret', '--help-all'], worker).error.rule, 'hidden-help');
  assert.equal(parseInvocation(manifest, ['item', 'secret', '--help'], { ...worker, includeInternal: true }).kind, 'help');
});

test('fuzzy guidance stays in the command group, excludes dangerous actions, and uses the local options', () => {
  const manifest = loadManifest(manifestSource());
  assert.equal(parseInvocation(manifest, ['item', 'stpo'], { all: true }).suggestion, undefined);
  assert.equal(parseInvocation(manifest, ['item', 'shwo'], { role: 'leader', all: true }).suggestion, undefined);
  assert.equal(parseInvocation(manifest, ['shwo'], { role: 'worker' }).suggestion, undefined);
  assert.equal(parseInvocation(manifest, ['item', 'show', 'x', '--naem']).optionSuggestion, '--name');
  assert.equal(parseInvocation(manifest, ['item', 'stop', '--naem']).optionSuggestion, undefined);
  assert.equal(parseInvocation(manifest, ['item', 'show', 'x', '--detials']).optionSuggestion, undefined);
  assert.equal(parseInvocation(manifest, ['item', 'show', 'x', '--detials'], { all: true }).optionSuggestion, '--details');
});

test('option conditions and error rules drive validation and help', () => {
  const typo = parseInvocation(loomManifest, ['status', '--live', '--jsno']);
  assert.equal(typo.optionSuggestion, undefined);
  const hidden = parseInvocation(loomManifest, ['status', '--live', '--json']);
  assert.equal(hidden.mode, 'json');
  assert.equal(hidden.kind, 'error');
  assert.equal(parseInvocation(loomManifest, ['status', '--live', '--project', '/example/project']).kind, 'command');
  assert.equal(parseInvocation(loomManifest, ['status', '--live', '--all', '--project', '/example/project']).kind, 'error');
  const tail = parseInvocation(loomManifest, ['card', 'show', 'T', '--tail', '2']);
  assert.deepEqual(tail.error, { code: 'invalid-arguments', message: '--tail requires --log.', rule: 'tail-needs-log' });
  assert.match(renderHelp(loomManifest, ['card', 'show']), /--tail requires --log\./);
  assert.equal(parseInvocation(loomManifest, ['admin', 'upgrade', '--status', '--rollback']).kind, 'error');
  assert.equal(parseInvocation(loomManifest, ['status', '--section', 'fake']).kind, 'error');
});

test('invariant [egress] explicit JSON writes only one existing document with the caller exit code', () => {
  const manifest = loadManifest(manifestSource());
  const invocation = parseInvocation(manifest, ['item', 'show', 'x', '--json']);
  const payload = Buffer.from(' \n{ "ok": true, "n": 9007199254740993, "text": "示例" }\r\n');
  const result = renderOutput(manifest, invocation, { jsonDocument: payload, warnings: ['legacy warning'], exitCode: 4 });
  assert.equal(result.stdout, payload);
  assert.equal(result.stderr, '');
  assert.equal(result.exitCode, 4);
  assert.throws(() => renderOutput(manifest, invocation, { jsonDocument: '{}\n{}\n' }), SyntaxError);
  assert.throws(() => renderOutput(manifest, invocation, { jsonDocument: { ok: true } }), TypeError);
  assert.throws(() => renderOutput(manifest, invocation, { jsonDocument: Buffer.from([0x22, 0xff, 0x22]) }), TypeError);
  assert.equal(parseInvocation(manifest, ['item', 'show', 'x', '--json=false']).mode, 'human');
  assert.equal(parseInvocation(manifest, ['item', 'show', '--', '--json']).mode, 'human');
});

test('layout wraps by word, measures CJK, and preserves whole emoji', () => {
  assert.deepEqual(wrapText('hello world 测试 👩🏽‍💻', 10), ['hello', 'world 测试', '👩🏽‍💻']);
  assert.deepEqual(wrapText('ab superlongword', 7), ['ab supe', 'rlongwo', 'rd']);
  assert.deepEqual(wrapText('👩🏽‍💻', 1), ['…']);
  const value = '\x1b[31m你好\x1b[0m 👩🏽‍💻 🇨🇳 1️⃣ e\u0301';
  assert.equal(displayWidth(value), 15);
  assert.deepEqual(wrapText(value, 4), ['你好', '👩🏽‍💻', '🇨🇳', '1️⃣ e\u0301']);
  assert.deepEqual(wrapText('👩‍👩‍👦‍👦', 1), ['…']);
  const path = '/example/very/long/' + '子'.repeat(18) + '/' + 'a'.repeat(100);
  for (const width of [1, 40, 60, 80, 120]) {
    const wrapped = wrapText(path, width);
    assert.equal(wrapped.join(''), width === 1 ? path.replaceAll('子', '…') : path);
    assert.ok(wrapped.every(line => displayWidth(line) <= width));
  }
  assert.throws(() => wrapText(path, 0), RangeError);
});

test('independent stdout and stderr terminal settings honor NO_COLOR and TERM=dumb', () => {
  const manifest = loadManifest(manifestSource());
  const help = parseInvocation(manifest, ['item', 'show', '--help']);
  const error = parseInvocation(manifest, ['item', 'show']);
  const tty = { isTTY: true, columns: 40 };
  assert.match(renderOutput(manifest, help, {}, { stdout: tty }).stdout, /\x1b\[/);
  for (const env of [{ NO_COLOR: '' }, { TERM: 'dumb' }]) {
    const terminals = { stdout: { ...tty, env }, stderr: { ...tty, env } };
    assert.doesNotMatch(renderOutput(manifest, help, {}, terminals).stdout, /\x1b\[/);
    assert.doesNotMatch(renderOutput(manifest, error, {}, terminals).stderr, /\x1b\[/);
  }
  const list = { title: 'Queue', columns: ['ID', 'Summary'], rows: [['example', '你好'.repeat(25)]] };
  assert.match(renderList(list, tty), /Summary:/);
  assert.doesNotMatch(renderList(list, { isTTY: false, columns: 40 }), /Summary:/);
  assert.ok(renderList(list, tty).split('\n').every(line => displayWidth(line) <= 40));
});

test('source and tests stay within the package and carry no host runtime path', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const self = fileURLToPath(import.meta.url);
  for (const dir of ['src', 'test']) {
    for (const name of readdirSync(resolve(root, dir), { recursive: true }).filter(name => /\.(?:mjs|ts)$/.test(name))) {
      const path = resolve(root, dir, name);
      const source = readFileSync(path, 'utf8');
      const staticImports = /^\s*(?:import|export)\b(?:[^'";]*?\bfrom\s+|\s*)['"]([^'"]+)['"]/gm;
      const dynamicImports = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
      const imports = [...source.matchAll(staticImports), ...source.matchAll(dynamicImports)];
      for (const [, specifier] of imports) {
        if (specifier.startsWith('node:')) continue;
        if (dir === 'test' && /^@loom\/app-cli(?:\/(?:cli|loom-manifest))?$/.test(specifier)) continue;
        assert.ok(specifier.startsWith('.') && !isAbsolute(specifier));
        assert.doesNotMatch(relative(root, resolve(path, '..', specifier)), /^\.\.(?:[\\/]|$)/);
      }
      if (path !== self) assert.doesNotMatch(source, /\/Users\/|\.worktrees\b|\bLOOM_BIN\b/);
    }
  }
});

test('each documented Loom example parses against the same declaration', () => {
  for (const entry of loomManifest.commands) {
    for (const { args } of entry.examples ?? []) {
      const argv = [...entry.path, ...args];
      const invocation = parseInvocation(loomManifest, argv);
      assert.equal(invocation.kind, 'command', argv.join(' ') + ' ' + (invocation.error?.message ?? ''));
    }
  }
});
