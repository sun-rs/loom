import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '@loom/app-cli/cli';
import { openHist } from '@loom/cube';
import { appP1Candidate, createLoomApp } from '@loom/app-roles/orchestrator';
import { createUsageMeter } from '../src/usage.ts';

// Pilot 3 Hist and Orch projection. Keep original cursors and IDs. Omitted
// contiguous Hist records contained no prompt, turn boundary, token sample or foreign thread frame.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/hosted-usage.json', import.meta.url)));
const project = 'hosted-usage-replay';
const charterSha256 = 'a'.repeat(64);

function replay(t, sessions = fixture.sessions) {
  const dir = mkdtempSync(join(tmpdir(), 'loom-hosted-usage-'));
  const db = join(dir, 'orch.sqlite');
  const store = openHist(':memory:');
  const history = { ...store, *read({ key }) {
    for (const session of sessions) {
      if (session.key.runtime !== key.runtime || session.key.nativeId !== key.nativeId) continue;
      for (const [seq, { cursor, at, requestId, inputId, turn, type, tokenUsage, usage, sessionId }] of session.rows.entries()) {
        const base = { seq, receivedAt: at, sessionId: sessionId ?? key.nativeId, agentPath: [], spanId: turn };
        const events = type === 'turn/started' ? [{ kind: 'turn_active' }] : type === 'turn/completed' ? [{ kind: 'turn_ended' }] :
          usage ? [{ kind: 'usage', usage }] : [];
        const body = requestId ? { ...base, id: requestId, kind: 'request', direction: 'toRuntime', body: { kind: 'prompt', inputId } } :
          { ...base, kind: 'frame', body: { type, native: { tokenUsage }, events } };
        yield { type: 'entry', source: 'oar-record', key: session.key, cursor, at: new Date(at).toISOString(), body };
      }
    }
  } };
  const app = createLoomApp({ project, history, delivery: { db }, currentCharterSha256: () => charterSha256,
    approval: { project, charterSha256, candidate: appP1Candidate } });
  t.after(async () => { try { await app.close(); } finally { store.close(); rmSync(dir, { recursive: true, force: true }); } });
  const meter = createUsageMeter(project, db, history, error => assert.fail(String(error)));
  for (const { rows, provider, ...binding } of sessions) meter.bind(binding, provider);
  meter.close();
  app.core.transaction(() => fixture.events.forEach(event => app.core.events.append(event)));
  return app;
}

test('Pilot 3 replays hosted usage, normalized Worker usage and the Leader 6/5 review warning', async t => {
  const app = replay(t);
  const { turns, byRole, byVendor } = app.usage();
  const leader = turns.filter(turn => turn.role === 'leader');
  assert.deepEqual(leader.map(turn => turn.requests), [9, 4, 12, 6, 3]);
  assert.deepEqual(leader.map(turn => turn.warning), [undefined, undefined, undefined,
    { purpose: 'review', requests: 6, limit: 5 }, undefined]);
  assert.deepEqual([leader[3].uncachedInput, leader[3].output, leader[3].source.tokenCursor], [5088, 1127, 1358]);
  for (const turn of turns) {
    assert.equal(turn.source.tokenSource, turn.role === 'worker' ? undefined : 'native-cumulative');
    assert.ok(turn.source.tokenCursor && turn.source.requestCursor);
    assert.equal(turn.coverageGap, false);
  }
  const stats = ({ role, requests, uncachedInput, output, equivalentUsd }) =>
    [role, requests, uncachedInput, output, equivalentUsd === null ? null : Number(equivalentUsd.toFixed(7))];
  const expected = [['worker', 20, 71087, 5615, 0.2248072], ['leader', 34, 75403, 7434, 0.2858308],
    ['auditor', 25, 27072, 3674, 0.1530792]];
  assert.deepEqual(byRole.map(stats), expected);
  assert.deepEqual(byVendor.map(row => row.vendor), ['OpenAI', 'OpenAI', 'OpenAI']);
  assert.deepEqual(byVendor.map(stats).sort(), [...expected].sort());
  const cli = await runCli(['status', '--section', 'usage', '--json'], app.readPorts);
  assert.equal(cli.exitCode, 0);
  assert.deepEqual(JSON.parse(cli.stdout).usageWarnings, [`leader/${leader[3].turn} 卡验收 6/5 次`]);
});

test('hosted cumulative accounting excludes a prior thread balance and repeated totals', t => {
  const session = fixture.sessions.find(session => session.role === 'leader');
  const rows = session.rows.flatMap(row => {
    if (!row.tokenUsage) return [row];
    const total = { ...row.tokenUsage.total, inputTokens: row.tokenUsage.total.inputTokens + 1000 };
    const sample = { ...row, tokenUsage: { ...row.tokenUsage, total } };
    return [sample, { ...sample, cursor: sample.cursor + 1 }];
  });
  const { turns } = replay(t, [{ ...session, rows }]).usage();
  assert.deepEqual(turns.map(turn => [turn.requests, turn.uncachedInput, turn.output, turn.coverageGap]),
    [[null, null, null, true], [4, 20371, 518, false]]);
});

test('hosted cumulative responses feed the 10-response dispatch and 5-response incident budgets', t => {
  const rotated = fixture.sessions.filter(session => session.role === 'leader')[1];
  const auditor = fixture.sessions.find(session => session.role === 'auditor');
  const app = replay(t, [{ ...rotated, runId: 'fresh-run' }, auditor]);
  const incidentInput = fixture.events.find(event => event.type === 'turn.started' && event.openId === auditor.key.openId);
  const { id: runId } = app.core.createRun({ objective: 'Replay hosted incident accounting' });
  const { id } = app.core.insertMessage({ runId, from: 'user', to: `run:${runId}`, type: 'escalation', subject: 'Fixture incident' });
  app.core.transaction(() => app.core.events.append({ ...incidentInput, eventId: 'fixture-incident-start', objectId: id }));
  assert.deepEqual(app.usage().turns.filter(turn => turn.warning).map(turn => turn.warning), [
    { purpose: 'first-dispatch', requests: 12, limit: 10 }, { purpose: 'review', requests: 6, limit: 5 },
    { purpose: 'incident', requests: 23, limit: 5 },
  ]);
});
