import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createAgentState } from '../lib/agent-state/index.mjs';
import { compactStatus, printStatusSummary } from '../cli/status-summary.mjs';
import { projectIndex } from '../cli/project.mjs';
import { readPolicy } from '../cli/policy.mjs';
import { projectStatus } from '../cli/status.mjs';
import { agentStateDirectory, agentStatus } from './agent-status.mjs';
import { agyAuthEvidence, expectedAgyAccount } from './agy-auth.mjs';
import { agentPrompt } from './notifications.mjs';

function fixture(t) {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-agent-state-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  return project;
}

test('default status volume and time are independent of 800 archived terminal rows', async t => {
  const project = fixture(t);
  const directory = agentStateDirectory(project);
  const now = Date.now();
  const agent = createAgentState({ directory, hc: false });
  projectIndex(project).register({ addr: 'live-role', role: 'leader', cli: 'codex', project, cwd: project, backend: 'headless', startedAt: now });
  const since = now - 16 * 60_000;
  agent.observeHost('live-role', 'codex', { state: 'working', eventAt: since });
  const queue = { id: 'live-role:working-queue', project, target: 't1', since, count: 2 };
  const sample = async () => {
    const start = performance.now();
    const state = await projectStatus(project, { view: 'summary', now });
    const result = { ...state, project, projectId: 'fixture', health: { ...state.health, workingQueues: [queue] } };
    const lines = [];
    printStatusSummary(result, now, line => lines.push(line));
    return { time: performance.now() - start, text: lines.join('\n') + '\n', json: JSON.stringify(compactStatus(result, now)) + '\n' };
  };
  const samples = () => Promise.all(Array.from({ length: 8 }, sample));
  await sample();
  const before = await samples();
  const rows = Array.from({ length: 800 }, (_, i) => JSON.stringify({
    address: `oar:historical-${i}`, state: 'done', closedAt: now - 86400_000, detail: 'x'.repeat(8_192),
  }));
  writeFileSync(join(directory, 'archive', '2026-11-29.jsonl'), rows.join('\n') + '\n');
  const db = new DatabaseSync(join(project, '.project', 'index.sqlite'));
  db.exec('BEGIN');
  const insert = db.prepare("INSERT INTO sessions (addr, backend, role, project, startedAt, endedAt) VALUES (?, 'headless', 'worker', ?, ?, ?)");
  for (let i = 0; i < rows.length; i++) insert.run(`historical-${i}`, project, now - 86400_001, now - 86400_000);
  db.exec('COMMIT');
  db.close();
  const after = await samples();
  const time = batch => batch.map(result => result.time).sort((a, b) => a - b)[3];
  assert.ok(time(after) <= time(before) * 2 + 10, `history changed median from ${time(before)} to ${time(after)} ms`);
  const { text, json } = after[0];
  t.diagnostic(`R69 with working-queue: human ${Buffer.byteLength(text)} B, JSON ${Buffer.byteLength(json)} B`);
  assert.ok(Buffer.byteLength(text) <= 1024 && Buffer.byteLength(json) <= 4096);
  assert.equal(text.match(/2 条投递排队：t1 working 已 16m/g)?.length, 1);
  assert.equal(JSON.parse(json).attention.find(item => item.kind === 'working-queue').count, 2);
  const lineCount = text.trimEnd().split('\n').length;
  assert.ok(lineCount >= 5 && lineCount <= 6, text);
  assert.equal(after[0].text, before[0].text);
  assert.equal(after[0].json, before[0].json);
});

test('verified HC identity is required and known provider gaps survive projection', () => {
  const row = { addr: 'loom-fixture', pane: 't1', cli: 'opencode', backend: 'tui' };
  const job = { paneBinding: { createdAt: 42, pid: 101 } };
  const observation = { loomAddr: row.addr, created: 42, pid: 101, state: 'idle', since: 44 };
  assert.equal(agentStatus(row, () => ({ ...observation, pid: 102 }), { job }).state, 'unreported');
  assert.equal(agentStatus(row, () => observation, { job: { ...job, retention: { releasedAt: 50 } } }).state, 'released');
  const projected = agentStatus(row, () => observation, { job, hcOnline: false });
  assert.deepEqual(projected, { state: 'idle', stateSince: 44, offline: true,
    limitation: 'idle cannot distinguish success from failure' });
  for (const [cli, limitation] of [['agy', /timer is pending, hc stays working with no turn increment or boundary.*data\.records.*merge into the same turn/],
    ['kimi', /subscription route unavailable/], ['dsh', /unsupported/]]) {
    assert.match(agentStatus({ ...row, cli }, () => undefined, { job }).limitation, limitation);
  }
  assert.deepEqual(agentPrompt({ state: 'needs-you', reason: 'auth', stateSince: 45 }), {
    kind: 'needs-you', since: 45, summary: 'auth',
  });
});

test('agy account verification observes fresh bound evidence, mismatch and unavailable proof', t => {
  const project = fixture(t);
  const configDir = join(project, 'agy-profile');
  const accountRef = 'profile-1';
  const profile = { cli: 'agy', accountRef, configDir, models: ['fixture'] };
  mkdirSync(join(project, '.project'));
  const writePolicy = profile => writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({ accounts: {
    agyAuthAccount: 'legacy@example.test', profiles: [profile],
  } }));
  writePolicy(profile);
  assert.throws(() => readPolicy(project), { code: 'invalid-policy', message: /accounts\.profiles\[0\]\.authAccount/ });
  writePolicy({ ...profile, authAccount: 'target@example.test' });
  assert.equal(expectedAgyAccount(project, {}), 'legacy@example.test');
  assert.equal(expectedAgyAccount(project, { account: { accountRef } }), 'target@example.test');
  assert.equal(expectedAgyAccount(project, { accountDir: configDir }), 'target@example.test');
  assert.equal(expectedAgyAccount(project, { account: { accountRef: 'retired' } }), undefined);
  assert.equal(expectedAgyAccount(project, { accountDir: join(project, 'retired') }), undefined);
  const file = join(project, 'startup.log');
  assert.equal(agyAuthEvidence(file, 'target@example.test'), 'unverified');
  writeFileSync(file, 'Authenticated successfully as target@example.test\n');
  assert.equal(agyAuthEvidence(file, 'target@example.test'), 'verified');
  writeFileSync(file, 'Authenticated successfully as target@example.test\nLogged in as conquer9799@example.test\n');
  assert.equal(agyAuthEvidence(file, 'target@example.test'), 'mismatch');
  assert.equal(agyAuthEvidence(file), 'unverified');
  assert.equal(agyAuthEvidence(undefined, 'target@example.test'), 'unverified');
  const login = name => 'I1201 12:17:42.123456     109 server_oauth.go:226] OAuth: authenticated successfully as ' + name;
  const startup = login('target@example.test') + '\n' + 'I1201 runtime diagnostic\n'.repeat(12_000);
  writeFileSync(file, startup);
  assert.equal(agyAuthEvidence(file, 'target'), 'verified');
  writeFileSync(file, startup + login('other@example.test') + '\n');
  assert.equal(agyAuthEvidence(file, 'target'), 'mismatch');
});
