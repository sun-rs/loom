import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { authorizeSocketCommand } from './socket-auth.mjs';

const day = 86_400_000;

test('activity RPC independently rejects raw for worker, anonymous and unknown roles', () => {
  for (const actor of [{ addr: 'worker', role: 'worker' }, undefined, { addr: 'other', role: 'other' }]) {
    assert.throws(() => authorizeSocketCommand('activity-history', { raw: true }, actor), { code: 'raw-forbidden' });
  }
  assert.doesNotThrow(() => authorizeSocketCommand('activity-history', { raw: true }, { role: 'leader', addr: 'leader' }));
});

test('invariant [persistence] a slow OAR stream waits for finalization and a complete journal line', async t => {
  const { createProjectActivity } = await import('./activity-history.mjs');
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-activity-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const storeRoot = join(project, 'private');
  const source = join(project, 'oar.jsonl');
  const row = { addr: 'oar-example', role: 'worker', backend: 'headless', cli: 'codex', project };
  let time = Date.UTC(2026, 11, 1);
  const history = createProjectActivity(project, { storeRoot, now: () => time });
  const event = (seq, kind, text) => JSON.stringify({ streamId: 'stream', inputId: 'turn', messageId: 'answer', seq, kind, text });
  writeFileSync(source, event(1, 'text_delta', 'slow ') + '\n');
  assert.equal(history.ingest(row, source).added, 0);
  appendFileSync(source, event(2, 'text_delta', 'response') + '\n' + event(3, 'message_ended'));
  assert.equal(history.ingest(row, source).added, 0);
  appendFileSync(source, '\n');
  assert.equal(history.ingest(row, source).added, 1);
  assert.equal(history.ingest(row, source).added, 0);
  assert.equal(history.read(row, { view: 'detail', seq: 1 }).content, 'slow response');
  time += 30 * day;
  assert.equal(history.prune(row).removed, 1);
  assert.equal(history.read(row, { view: 'overview' }).recordCount, 0);
  assert.ok(existsSync(join(storeRoot, 'project')));
  history.close();
  assert.ok(!existsSync(join(storeRoot, 'project')));
  assert.throws(() => history.ingest(row, source), { code: 'history-closed' });
});
