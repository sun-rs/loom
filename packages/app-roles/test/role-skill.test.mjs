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
