import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createAgentState } from '../agent-state/index.mjs';
import { compactStatus, printStatusSummary } from '../cli/status-summary.mjs';
import { projectIndex } from '../cli/project.mjs';
import { projectStatus } from '../cli/status.mjs';
import { agentStateDirectory, agentStatus } from './agent-status.mjs';
import { agyAuthEvidence } from './agy-auth.mjs';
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
  agent.observeHost('live-role', 'codex', { state: 'done', eventAt: now });
  const sample = async () => {
    const start = performance.now();
    const state = await projectStatus(project, { view: 'summary', now });
    const result = { ...state, project, projectId: 'fixture' };
    const lines = [];
    printStatusSummary(result, now, line => lines.push(line));
    return { time: performance.now() - start, text: lines.join('\n') + '\n', json: JSON.stringify(compactStatus(result, now)) };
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
  assert.ok(Buffer.byteLength(after[0].text) <= 1024 && Buffer.byteLength(after[0].json) <= 4096);
  assert.ok(after[0].text.trimEnd().split('\n').length >= 4 && after[0].text.trimEnd().split('\n').length <= 5);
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
  for (const [cli, limitation] of [['agy', /working may persist while an agy timer is pending/], ['kimi', /subscription route unavailable/], ['dsh', /unsupported/]]) {
    assert.match(agentStatus({ ...row, cli }, () => undefined, { job }).limitation, limitation);
  }
  assert.deepEqual(agentPrompt({ state: 'needs-you', reason: 'auth', stateSince: 45 }), {
    kind: 'needs-you', since: 45, summary: 'auth',
  });
});

test('agy account verification observes fresh bound evidence, mismatch and unavailable proof', t => {
  const project = fixture(t);
  const file = join(project, 'startup.log');
  assert.equal(agyAuthEvidence(file, 'target@example.test'), 'unverified');
  writeFileSync(file, 'Authenticated successfully as target@example.test\n');
  assert.equal(agyAuthEvidence(file, 'target@example.test'), 'verified');
  writeFileSync(file, 'Authenticated successfully as target@example.test\nLogged in as conquer9799@example.test\n');
  assert.equal(agyAuthEvidence(file, 'target@example.test'), 'mismatch');
  assert.equal(agyAuthEvidence(file), 'unverified');
  assert.equal(agyAuthEvidence(undefined, 'target@example.test'), 'unverified');
});
