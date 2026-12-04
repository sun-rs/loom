import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packages = fileURLToPath(new URL('../packages', import.meta.url));
const cubePackage = /^(?:cube(?:-|$)|pty-|tui-|codex-hosted$)/;
const orchestrationDependencies = /\b(?:orch(?:-[\w-]+)?|cube-(?:delivery|memory|reminders)|agent-(?:memory|reminders)|createCube(?:Delivery|Memory|Reminders)|(?:Delivery|Reminders)Options|MemoryBinding|TaskCard)\b/;
const orchestrationVocabulary = /orchestration|mailbox|mail[-_]?notice|coordinator|dispatch[_-]?id|dispatch[_ -]?capabilit|orca[-_]dispatch\b|nested[-_]?worker|structworker_|worker(?:StartReadsComposerMarker|Dock)|\bdcap_/i;
const appPackageReference = /(?:@loom\/|file:\.\.[/\\]+|packages[/\\]+)app-[\w-]+|(?<![\w.-])app-(?:roles|cli|memory)(?![\w.-])/;
const orchAppReference = /(?:["'`]|\.\.[/\\]+)app-[\w-]+/;
const loomAssets = /\b(?:skills[/\\]+loom(?![\w-])|LOOM_ROLE\b|(?:role-skill|roleCore|assembleRoleCore|loom-manifest|loomManifest|agent-cli-render)(?![\w-]))/;
const cubeBoundary = [orchestrationDependencies, orchestrationVocabulary, appPackageReference, loomAssets];
const appVocabulary = /(?<![a-z0-9])(?:super|leader|auditor|skills?|rulings?|charters?|notify User)(?![a-z0-9])|\bLOOM_/i;
const generated = new Set(['node_modules', 'build', 'dist']);

function checkContent(path, patterns, extraCheck) {
  const content = readFileSync(path, 'utf8');
  const match = patterns.map(pattern => pattern.exec(content)).find(Boolean) ?? extraCheck?.(content);
  assert.equal(match?.[0], undefined, relative(packages, path));
}

function checkPackages(packagePattern, patterns, extraCheck) {
  function checkTree(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory() && !generated.has(item.name)) checkTree(path);
      // Check literal package/path references in source and all manifest fields.
      if (item.isFile() && /\.(?:[cm]?[jt]sx?|json|rs|sh)$/.test(item.name)) {
        checkContent(path, patterns, extraCheck);
      }
    }
  }
  for (const item of readdirSync(packages, { withFileTypes: true })) {
    if (item.isDirectory() && packagePattern.test(item.name)) checkTree(join(packages, item.name));
  }
}

test('Cube source and manifests exclude orchestration dependencies and app assets', () => {
  checkPackages(cubePackage, cubeBoundary);
});

test('Orch source and manifests exclude app vocabulary and package references', () => {
  checkPackages(/^orch(?:-|$)/, [appPackageReference, orchAppReference, loomAssets], source => appVocabulary.exec(source
    // Allow the JavaScript constructor keyword and split camel-case identifiers.
    .replace(/^([ \t]+)super(?=\s*\()/gm, '$1')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')));
});

test('Holder service bundle excludes orchestration dependencies and app assets', () => {
  checkContent(join(packages, 'pty-holder', 'dist', 'service.js'), cubeBoundary);
});
