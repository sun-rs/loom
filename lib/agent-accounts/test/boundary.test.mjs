import assert from 'node:assert/strict';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const source = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.mjs'));

test('invariant [egress] both production and tests import only local modules and required built-ins', () => {
  const productionBuiltins = new Set(['node:crypto', 'node:fs', 'node:fs/promises', 'node:path']);
  const testBuiltins = new Set([
    ...productionBuiltins, 'node:assert/strict', 'node:child_process', 'node:os', 'node:test', 'node:timers/promises', 'node:url',
  ]);
  for (const entry of source) {
    const file = resolve(entry.parentPath, entry.name);
    const text = readFileSync(file, 'utf8');
    const name = relative(root, file);
    const builtins = entry.name.endsWith('.test.mjs') ? testBuiltins : productionBuiltins;
    for (const [, specifier] of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^import\s+)['"]([^'"]+)['"]/gm)) {
      if (builtins.has(specifier)) continue;
      assert.ok(specifier.startsWith('.'), name + ' imports ' + specifier);
      const target = realpathSync(resolve(entry.parentPath, specifier));
      const relativeTarget = relative(root, target);
      assert.ok(relativeTarget && !relativeTarget.startsWith('..' + sep) && !isAbsolute(relativeTarget), name);
    }
  }
  const { exports, dependencies } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  assert.equal(exports, './index.mjs');
  assert.equal(dependencies, undefined);
});
