import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packages = fileURLToPath(new URL('../packages', import.meta.url));
const cubePackage = /^(?:cube(?:-|$)|pty-|tui-|codex-hosted$)/;
const orchestrationDependencies = /\b(?:orch(?:-[\w-]+)?|cube-(?:delivery|memory|reminders)|agent-(?:memory|reminders)|createCube(?:Delivery|Memory|Reminders)|(?:Delivery|Reminders)Options|MemoryBinding|TaskCard)\b/;
const orchestrationVocabulary = /orchestration|mailbox|mail[-_]?notice|coordinator|dispatch[_-]?id|dispatch[_ -]?capabilit|orca[-_]dispatch\b|nested[-_]?worker|structworker_|worker(?:StartReadsComposerMarker|Dock)|\bdcap_/i;
const ptyProductVocabulary = [
  /ORCA_[A-Z0-9_]+/,
  /orca[-_ ]cli|claude[-_ ](?:agent[-_ ])?teams|\bAgentTeams(?:Shim|Team)/i,
  /\bbots\b|bot[-_ ](?:request|handoff|question|group|template|record)|\b(?:BotRequest|BotHandoff|BotQuestion|toBotId|botId\b|botName\b)/i,
  /\b(?:tool[-_ ]?relay[-_ ]?front|providerRelay(?:Keep|Acks|FlowControl)?|windowsProviderRelay|hostedProviderRequest|frontConnectionId)\b/i,
  /\b(?:orca|orch)[-_ ](?:worker|coordinator|federation|crew|dock|fleet|notifications?)\b|\b(?:federation|crew|dock|fleet)[_-]?(?:id|members?|membership|registry|session|mode|peer|registration)\b/i,
  /terminal-github-pr-link-detector|buildCommitPrompt|renderer_memory_highwater|global-settings-types|managed-data-account|withOrcaClaudeChatEntrypoint/i
];
const appPackageReference = /(?:@loom\/|file:\.\.[/\\]+|packages[/\\]+)app-[\w-]+|(?<![\w.-])app-(?:roles|cli|memory)(?![\w.-])/;
const orchAppReference = /(?:["'`]|\.\.[/\\]+)app-[\w-]+/;
const loomAssets = /\b(?:skills[/\\]+loom(?![\w-])|LOOM_ROLE\b|(?:role-skill|roleCore|assembleRoleCore|loom-manifest|loomManifest|agent-cli-render)(?![\w-]))/;
const cubeBoundary = [orchestrationDependencies, orchestrationVocabulary, appPackageReference, loomAssets];
const holderBoundary = [...cubeBoundary, ...ptyProductVocabulary];
const orchBoundary = [appPackageReference, orchAppReference, loomAssets];
const appVocabulary = /(?<![a-z0-9])(?:super|leader|auditor|skills?|rulings?|charters?|notify User)(?![a-z0-9])|\bLOOM_/i;
const generated = new Set(['node_modules', 'build', 'dist']);

function checkContent(path, patterns, extraCheck) {
  const content = readFileSync(path, 'utf8');
  const name = relative(packages, path);
  const match = patterns.map(pattern => pattern.exec(content) ?? pattern.exec(name)).find(Boolean) ?? extraCheck?.(content);
  assert.equal(match?.[0], undefined, name);
}

function checkPackages(packagePattern, patternsForPackage, extraCheck) {
  function checkTree(directory, patterns) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory() && !generated.has(item.name)) checkTree(path, patterns);
      // Check literal package/path references in source and all manifest fields.
      if (item.isFile() && /\.(?:[cm]?[jt]sx?|json|rs|sh)$/.test(item.name)) {
        checkContent(path, patterns, extraCheck);
      }
    }
  }
  for (const item of readdirSync(packages, { withFileTypes: true })) {
    if (item.isDirectory() && packagePattern.test(item.name)) {
      checkTree(join(packages, item.name), patternsForPackage(item.name));
    }
  }
}

test('Cube source and manifests respect orchestration, app, and PTY product boundaries', () => {
  checkPackages(cubePackage, name => name.startsWith('pty-holder') ? holderBoundary : cubeBoundary);
});

test('Orch source and manifests exclude app vocabulary and package references', () => {
  checkPackages(/^orch(?:-|$)/, () => orchBoundary, source => appVocabulary.exec(source
    // Allow the JavaScript constructor keyword and split camel-case identifiers.
    .replace(/^([ \t]+)super(?=\s*\()/gm, '$1')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')));
});

test('Holder service bundle respects orchestration, app, and PTY product boundaries', () => {
  checkContent(join(packages, 'pty-holder', 'dist', 'service.js'), holderBoundary);
});
