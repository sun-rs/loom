import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);

test('invariant [egress] only the default factory imports sibling packages; skill navigation is opt-in', async () => {
  const scope = ['index.mjs', ...await Promise.all(['lib', 'scripts', 'test'].map(async dir =>
    (await readdir(new URL(`${dir}/`, root))).filter(file => file.endsWith('.mjs')).map(file => `${dir}/${file}`)))].flat();
  for (const file of scope) {
    const source = await readFile(new URL(file, root), 'utf8');
    assert.doesNotMatch(source, /\/Users\/[^\s'"`]+|\/(?:\.worktrees|loom_new)\//);
    const dependencies = [...source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].map(x => x[1]);
    for (const dependency of dependencies) {
      const local = dependency.startsWith('.') && new URL(dependency, new URL(file, root)).href.startsWith(root.href);
      const assembly = file === 'lib/assembly.mjs' && /^\.\.\/\.\.\/agent-(session|state|reminders)\/index\.mjs$/.test(dependency);
      assert.ok(local || assembly || dependency.startsWith('node:'), `${file} → ${dependency}`);
    }
  }
  assert.deepEqual((await readdir(new URL('references/', root))).sort(), ['lifecycle.md']);
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  for (const field of ['dependencies', 'optionalDependencies', 'devDependencies']) {
    assert.ok(Object.values(manifest[field] ?? {}).every(spec => !spec.startsWith('file:')));
  }
  assert.ok(!(await readdir(root)).some(name => ['injection', 'startup', 'hooks', 'SKILL.md'].includes(name)));
});
