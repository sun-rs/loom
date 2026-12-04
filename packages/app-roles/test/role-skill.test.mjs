import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { roleCore, skillModules, skillRoles } from '@loom/app-roles';

test('role source and skills match the SHA-256 baseline', () => {
  const manifest = readFileSync(new URL('../MANIFEST.sha256', import.meta.url), 'utf8');
  for (const line of manifest.trimEnd().split('\n')) {
    const [expected, path] = line.split('  ');
    const bytes = readFileSync(new URL('../' + path, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, path);
  }
});

test('the original entry loads every packaged role and a module', () => {
  for (const role of skillRoles) assert.match(roleCore(role), /^# Loom 共用规则\n/);
  assert.match(skillModules(['gate-judgment']).text, /^\[loom-skill:gate-judgment\]/);
});

test('the approved roles and contextual modules meet their packaged budgets', async () => {
  const { estimateTokens } = await import('../../app-memory/lib/token-budget.mjs');
  const { coreByteLimits, coreTokenLimits, maxCoreLines, maxModuleTokens, skillModuleNames } = await import('@loom/app-roles');
  for (const [role, baseline] of [['leader', 846], ['auditor', 839], ['worker', 842]]) {
    const text = roleCore(role);
    assert.equal(Buffer.byteLength(text), baseline);
    assert.ok(Buffer.byteLength(text) <= coreByteLimits[role]);
    assert.ok(estimateTokens(text) <= coreTokenLimits[role]);
    assert.equal(text.split('\n').length, maxCoreLines);
  }
  for (const name of skillModuleNames) assert.ok(estimateTokens(skillModules([name]).text) <= maxModuleTokens, name);
  const { names, deferred } = skillModules(['gate-judgment', 'needs-decision', 'post-compaction', 'gate-judgment']);
  assert.deepEqual(names, ['post-compaction', 'needs-decision']);
  assert.deepEqual(deferred, ['gate-judgment']);
});
