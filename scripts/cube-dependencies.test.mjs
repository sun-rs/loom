import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packages = fileURLToPath(new URL('../packages', import.meta.url));
const cubePackage = /^(?:cube(?:-|$)|pty-|tui-|codex-hosted$)/;
const orchestration = /\b(?:orch(?:-[\w-]+)?|cube-(?:delivery|memory|reminders)|agent-(?:memory|reminders)|createCube(?:Delivery|Memory|Reminders)|(?:Delivery|Reminders)Options|MemoryBinding|TaskCard)\b/;
const generated = new Set(['node_modules', 'build', 'dist']);

test('Cube source and manifests have no orchestration dependencies', () => {
  function check(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory() && !generated.has(item.name)) check(path);
      if (item.isFile() && /(?:^package(?:-lock)?\.json$|\.(?:[cm]?[jt]sx?|rs|sh)$)/.test(item.name)) {
        assert.doesNotMatch(readFileSync(path, 'utf8'), orchestration, relative(packages, path));
      }
    }
  }
  for (const item of readdirSync(packages, { withFileTypes: true })) {
    if (item.isDirectory() && cubePackage.test(item.name)) check(join(packages, item.name));
  }
});
