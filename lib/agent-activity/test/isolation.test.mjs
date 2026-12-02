import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('invariant [egress] package is self-contained and the core only uses scoped local I/O', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  assert.equal(pkg.exports, './index.mjs');
  assert.deepEqual(pkg.dependencies ?? {}, {});
  const core = readdirSync(root).filter(name => name.endsWith('.mjs')).map(name => resolve(root, name));
  const tests = readdirSync(resolve(root, 'test')).filter(name => name.endsWith('.mjs'))
    .map(name => resolve(root, 'test', name));
  const builtins = new Set(['node:fs', 'node:crypto', 'node:test', 'node:assert/strict', 'node:path', 'node:url',
    'node:os', 'node:module', 'node:util']);
  const sideEffects = /\b(?:fetch|WebSocket|XMLHttpRequest|spawn|execFile)(?:Sync)?\s*\(|\bprocess\.(?:env|stdout|stderr|exit)\b/;
  for (const source of [...core, ...tests]) {
    const code = readFileSync(source, 'utf8');
    assert.doesNotMatch(code, /\b(?:import|require)\s*\(/);
    assert.doesNotMatch(code, /\b(?:loom_new|\.worktrees)\//);
    if (core.includes(source)) {
      assert.doesNotMatch(code, sideEffects);
      if (source !== resolve(root, 'store.mjs')) {
        assert.doesNotMatch(code, /\b(?:appendFile|writeFile|mkdir|unlink|rename|link|symlink|rmdir|rm|copyFile|truncate|ftruncate|chmod|fchmod|chown|fchown)(?:Sync)?\s*\(|\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b/);
      }
    }
    for (const [, dependency] of code.matchAll(/^(?:import\s+(?:[^'"]+\sfrom\s+)?|export\s+[^'"]+?\sfrom\s+)['"]([^'"]+)['"]/gm)) {
      if (builtins.has(dependency)) continue;
      const path = relative(root, resolve(dirname(source), dependency));
      assert.ok(dependency.startsWith('.') && !isAbsolute(path) && !path.startsWith('..'), dependency);
    }
  }
});

test('invariant [egress] recorded fixture text is free of credential shapes and email addresses', () => {
  const forms = /eyJ[\w-]+\.[\w-]+\.[\w-]+|\bsk-[\w-]{8,}|\bBearer\s+[A-Za-z0-9._+/=-]{6,}|[\w.%+-]+@[\w.-]+\.[a-z]{2,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|AIza)[\w-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/i;
  const directory = resolve(root, 'test', 'fixtures');
  const names = readdirSync(directory);
  assert.equal(names.length, 7);
  for (const name of names) assert.ok(!forms.test(readFileSync(resolve(directory, name), 'utf8')), name);
});
