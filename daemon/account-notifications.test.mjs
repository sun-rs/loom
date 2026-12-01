import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function makeProject(policy = { preferred: [], deny: [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-notif-'));
  mkdirSync(join(dir, '.project', 'loomd'), { recursive: true });
  writeFileSync(join(dir, '.project', 'policy.json'), JSON.stringify(policy, null, 2), 'utf8');
  return dir;
}

test('policy accounts.warningPercent defaults to 85 and validates range 0..100', async () => {
  const projectDefault = makeProject();
  const projectCustom = makeProject({ preferred: [], deny: [], accounts: { warningPercent: 75 } });
  const projectInvalid = makeProject({ preferred: [], deny: [], accounts: { warningPercent: 120 } });
  try {
    const policyMod = await import('../cli/policy.mjs');
    assert.equal(typeof policyMod.accountWarningPercent, 'function', 'accountWarningPercent must be exported');
    assert.equal(policyMod.accountWarningPercent(projectDefault), 85);
    assert.equal(policyMod.accountWarningPercent(projectCustom), 75);
    assert.throws(() => policyMod.readPolicy(projectInvalid), /warningPercent|accounts/i);
  } finally {
    rmSync(projectDefault, { recursive: true, force: true });
    rmSync(projectCustom, { recursive: true, force: true });
    rmSync(projectInvalid, { recursive: true, force: true });
  }
});

test('passive structural rejection enters the project notification queue for Super', async t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { projectAccounts } = await import('../lib/account-runtime/index.mjs');
  const { projectNotifications } = await import('./notifications.mjs');
  const observedAt = '2026-11-26T14:59:00.000Z';
  const now = () => Date.parse(observedAt);
  const notifications = projectNotifications(project, now);
  const service = projectAccounts(project, { now, notifications, options: {}, report: text => assert.fail(text) });
  t.after(() => service.close());
  await service.collectors.observeAccountDiagnostics([{
    cli: 'agy', status: 'unsupported', reason: 'unsupported-version-shape',
    cliVersion: '999.0.0', source: 'agy-statusline', observedAt, accountRef: 'fixture-agy',
  }]);

  await service.flush();
  assert.equal(notifications.list(project).length, 1);

  const delivered = [];
  await notifications.push(batch => {
    delivered.push(...batch);
    return 'managed-super';
  });
  assert.equal(delivered.length, 1);
  const [event] = delivered;
  assert.equal(event.type, 'account-version-unsupported');
  assert.equal(event.reason, 'unsupported-version-shape');
  assert.equal(event.cli, 'agy');
  assert.equal(event.cliVersion, '999.0.0');
  assert.match(event.text, /结构不匹配/);
  assert.doesNotMatch(JSON.stringify(event), /fixture-agy/, 'Super notification must omit internal account identity');
  assert.equal(projectNotifications(project, now).list(project)[0].pushRoute, 'managed-super');
});
