import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { accountWarningPercent, readPolicy } from './policy.mjs';
import { minute, pendingExport, projectFixture } from '../lib/cell/test-support/scheduling.mjs';

const schedulingReader = pendingExport(import.meta.url, './policy.mjs', 'readAccountScheduling');
const profiles = [
  { cli: 'codex', accountRef: 'c-primary', configDir: '/fixture/c-primary', models: ['model-a', 'model-b'] },
  { cli: 'codex', accountRef: 'c-backup', configDir: '/fixture/c-backup', models: ['model-a'] },
  { cli: 'claude', accountRef: 'cl-primary', configDir: '/fixture/cl-primary', models: ['model-a'] },
];
const scheduling = { maxUsedPercent: 72, nearResetMs: 2 * minute };

function policyFixture(t) {
  const { project } = projectFixture(t);
  const path = join(project, '.project', 'policy.json');
  return { project, write: (accounts, accountScheduling) =>
    writeFileSync(path, JSON.stringify({ preferred: [], deny: [], accounts, accountScheduling })) };
}

test('multi-account policy parses separate configuration directories and keeps the warning threshold independent', async t => {
  const { project, write } = policyFixture(t);
  const accounts = { warningPercent: 93, profiles, scheduling };
  write(accounts, { enabled: true });
  assert.deepEqual(readPolicy(project).accounts, accounts);
  assert.deepEqual((await schedulingReader())(project), { enabled: true, profiles, ...scheduling });
  assert.equal(accountWarningPercent(project), 93);
});

test('legacy policy retains passive warnings and gets empty scheduling profiles with defaults', async t => {
  const { project, write } = policyFixture(t);
  write({ warningPercent: 91 });
  assert.deepEqual((await schedulingReader())(project), { enabled: false, profiles: [], maxUsedPercent: 85, nearResetMs: 5 * minute });
  assert.equal(accountWarningPercent(project), 91);
});

test('account scheduling stays disabled with profiles and thresholds unless explicitly enabled', async t => {
  const { project, write } = policyFixture(t);
  const read = await schedulingReader();
  for (const accountScheduling of [undefined, {}, { enabled: false }]) {
    write({ profiles, scheduling }, accountScheduling);
    assert.deepEqual(read(project), { enabled: false, profiles, ...scheduling });
  }
});

test('account scheduling rejects a non-boolean enabled value', t => {
  const { project, write } = policyFixture(t);
  write({ profiles }, { enabled: 'true' });
  assert.throws(() => readPolicy(project), { code: 'invalid-policy' });
});

for (const [label, invalidProfiles] of [
  ['duplicate account references', [profiles[0], { ...profiles[1], accountRef: profiles[0].accountRef }]],
  ['shared normalized directories', [profiles[0], { ...profiles[1], configDir: profiles[0].configDir + '/.' }]],
  ['relative configuration directories', [{ ...profiles[0], configDir: 'relative/profile' }]],
  ['invalid account references', [{ ...profiles[0], accountRef: 'synthetic-account@example.test' }]],
  ['unknown providers', [{ ...profiles[0], cli: 'unknown' }]],
  ['empty model lists', [{ ...profiles[0], models: [] }]],
  ['duplicate models', [{ ...profiles[0], models: ['model-a', 'model-a'] }]],
]) {
  test('account policy rejects ' + label + ' while accepting valid profiles', t => {
    const { project, write } = policyFixture(t);
    write({ profiles });
    assert.deepEqual(readPolicy(project).accounts.profiles, profiles);
    write({ profiles: invalidProfiles });
    assert.throws(() => readPolicy(project), { code: 'invalid-policy' });
  });
}

test('account policy validates scheduling thresholds and integral nonnegative time windows', t => {
  const { project, write } = policyFixture(t);
  write({ profiles, scheduling });
  assert.deepEqual(readPolicy(project).accounts.scheduling, scheduling);
  for (const invalid of [
    { maxUsedPercent: -1 }, { maxUsedPercent: 101 }, { maxUsedPercent: '85' },
    { nearResetMs: -1 }, { nearResetMs: 0.5 }, { nearResetMs: '60000' },
  ]) {
    write({ profiles, scheduling: { ...scheduling, ...invalid } });
    assert.throws(() => readPolicy(project), { code: 'invalid-policy' });
  }
});
