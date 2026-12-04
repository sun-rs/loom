import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packages = fileURLToPath(new URL('../packages', import.meta.url));
const cubePackage = /^(?:cube(?:-|$)|pty-|tui-|codex-hosted$)/;
const orchestrationDependencies = /\b(?:orch(?:-[\w-]+)?|cube-(?:delivery|memory|reminders)|agent-(?:memory|reminders)|createCube(?:Delivery|Memory|Reminders)|(?:Delivery|Reminders)Options|MemoryBinding|TaskCard)\b/;
const orchestrationVocabulary = /orchestration|mailbox|mail[-_]?notice|coordinator|dispatch[_-]?id|dispatch[_ -]?capabilit|orca[-_]dispatch\b|nested[-_]?worker|structworker_|worker(?:StartReadsComposerMarker|Dock)|\bdcap_/i;
const generated = new Set(['node_modules', 'build', 'dist']);

function checkContent(path) {
  const content = readFileSync(path, 'utf8');
  const match = orchestrationDependencies.exec(content) ?? orchestrationVocabulary.exec(content);
  assert.equal(match?.[0], undefined, relative(packages, path));
}

test('Cube source and manifests have no orchestration dependencies or vocabulary', () => {
  function check(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory() && !generated.has(item.name)) check(path);
      if (item.isFile() && /\.(?:[cm]?[jt]sx?|json|rs|sh)$/.test(item.name)) {
        checkContent(path);
      }
    }
  }
  for (const item of readdirSync(packages, { withFileTypes: true })) {
    if (item.isDirectory() && cubePackage.test(item.name)) check(join(packages, item.name));
  }
});

test('Holder service bundle has no orchestration dependencies or vocabulary', () => {
  checkContent(join(packages, 'pty-holder', 'dist', 'service.js'));
});
