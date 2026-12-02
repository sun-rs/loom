import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { drill } from './drill-rotation-live.mjs';

test('live drill waits for verified profiles and cleans up the fake project on failure', async () => {
  const project = '/private/tmp/lr-fixture/p';
  const stages = [];
  const old = { addr: 'oar-' + 'a'.repeat(36), sessionId: 'old-native', cli: 'codex',
    cwd: project, model: 'gpt-6.2-sol', effort: 'low', endedAt: null };
  const next = { ...old, addr: 'oar-' + 'b'.repeat(36), sessionId: 'new-native' };
  let running = false;
  let rows = [];
  await assert.rejects(drill(['codex'], {
    create: async () => project,
    async call(directory, args) {
      assert.equal(directory, project);
      stages.push(args.slice(0, 3).join(' '));
      switch (args.slice(0, 2).join(' ')) {
        case 'admin daemon':
          running = args[2] === 'start' || args[2] === 'status' && running;
          return { running };
        case 'role spawn': rows.push(old); return { session: old };
        case 'role show': return { addr: args[2] === 'auditor' ? next.addr : old.addr,
          state: rows.includes(next) ? 'exited' : 'idle', deliveries: [{ deliveryStatus: 'delivered' }] };
        case 'role rotate':
          assert.deepEqual(args, ['role', 'rotate', 'auditor', '--project', project]);
          rows = [next];
          return { rotation: { action: 'rotated', addr: next.addr } };
        case 'status --section': return { roles: rows };
        case 'role stop': rows = []; return {};
        default: assert.fail(args.join(' '));
      }
    },
    readSession: async () => ({ ...next, model: 'wrong-model' }),
    sessions: async () => rows,
    observe: async () => [{ pid: 501 }],
    async exited(identities) {
      assert.equal(running, false);
      assert.equal(rows.length, 0);
      assert.ok(identities.length);
    },
    async remove(path) { assert.equal(path, project); stages.push('removed'); },
    report() {},
  }), { code: 'successor-identity-mismatch' });
  assert.deepEqual(stages.slice(-4), ['admin daemon status', 'role stop ' + next.addr, 'admin daemon stop', 'removed']);
});

test('live drill uses only the registered active AGY account before opening a project', async t => {
  const configDir = await realpath(await mkdtemp(join(tmpdir(), 'rotation-account-')));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const table = join(configDir, 'accounts.json');
  const accountsEnv = { LOOM_ACCOUNTS_FILE: table };
  await assert.rejects(drill(['agy'], { accountsEnv, create: assert.fail }), { code: 'agy-account-evidence-required' });
  const ref = 'agy-hevroncandler434';
  const profile = { cli: 'agy', accountRef: ref, configDir, models: ['gemini-4-neon'], authAccount: 'hevroncandler434' };
  const save = activeProfiles => writeFile(table, JSON.stringify({ accounts: { activeProfiles, profiles: [profile] } }), { mode: 0o600 });
  await save({});
  await assert.rejects(drill(['agy'], { accountsEnv, create: assert.fail }), { code: 'agy-account-evidence-required' });
  await save({ agy: ref });
  const opened = new Error('project would open');
  await assert.rejects(drill(['agy'], { accountsEnv, async create(dir) { assert.equal(dir, configDir); throw opened; } }), opened);
});
