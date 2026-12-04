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
const generated = new Set(['node_modules', 'build', 'dist']);

function checkContent(path) {
  const content = readFileSync(path, 'utf8');
  const name = relative(packages, path);
  const rules = [orchestrationDependencies, orchestrationVocabulary];
  if (name.startsWith('pty-holder')) rules.push(...ptyProductVocabulary);
  const match = rules.map(rule => rule.exec(content) ?? rule.exec(name)).find(Boolean);
  assert.equal(match?.[0], undefined, name);
}

test('Cube source and manifests respect the orchestration and PTY product boundaries', () => {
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

test('Holder service bundle respects the orchestration and PTY product boundaries', () => {
  checkContent(join(packages, 'pty-holder', 'dist', 'service.js'));
});
