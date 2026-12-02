import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActivity, openActivityFile } from '../index.mjs';
import { slow } from './hist2-fixtures/slow-stream.mjs';
import { whole, split } from './hist2-fixtures/half-line.mjs';

const projectId = 'hist-project';
const worker = { projectId, id: 'worker', format: 'oar', mode: 'worker', provider: 'kimi' };
const rawRead = { raw: true, role: 'auditor', subject: 'audit-fixture' };
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const nested = root => existsSync(root) ? readdirSync(root, { recursive: true }).map(name => join(root, name)) : [];
const snapshots = root => nested(root).filter(path => /\/snapshot-[^/]+$/.test(path));

function harness(t, options = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'hist2-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const storeRoot = join(scratch, 'store');
  const restart = () => createActivity({ projectId, storeRoot, openSource: openActivityFile,
    authorizeRaw: () => true, auditRaw() {}, ...options });
  return { scratch, storeRoot, restart, hist: restart() };
}

test('invariant [persistence] slow streamed deltas produce exactly one finalized record', t => {
  const { hist, restart, storeRoot } = harness(t);
  for (const event of slow.slice(0, -1)) {
    hist.ingest(worker, { events: [event] });
    assert.equal(hist.overview(worker).lastLoomSeq, 0);
    assert.deepEqual(snapshots(storeRoot), []);
  }
  assert.throws(() => hist.ingest(worker, { events: [{ schemaVersion: 9 }] }), { code: 'unsupported-version' });
  hist.ingest(worker, { events: [slow[1], slow.at(-1), { ...slow.at(-1), seq: 5 }] });
  assert.equal(hist.overview(worker).lastLoomSeq, 1);
  assert.equal(restart().detail(worker, 1).content, '缓慢完成');
  assert.deepEqual(hist.timeline(worker).items.map(row => row.loomSeq), [1]);
  hist.ingest(worker, { events: [{ ...slow.at(-1), seq: 6, text: 'confirmed revision' }] });
  assert.equal(restart().detail(worker, 1).content, 'confirmed revision');
  assert.equal(hist.overview(worker).lastLoomSeq, 1);
});

test('invariant [idempotency] native UTF-8 half-line does not advance the complete-line watermark', t => {
  const { hist, restart, scratch } = harness(t);
  const session = { projectId, id: 'native', format: 'codex', path: join(scratch, 'transcript') };
  writeFileSync(session.path, whole.subarray(0, split));
  assert.deepEqual(hist.ingest(session).cursor, { byteOffset: 0, line: 0 });
  appendFileSync(session.path, whole.subarray(split, -1));
  assert.equal(hist.ingest(session).lastLoomSeq, 0);
  appendFileSync(session.path, whole.subarray(-1));
  const result = hist.ingest(session);
  assert.deepEqual(result.cursor, { byteOffset: whole.length, line: 1 });
  assert.equal(result.lastLoomSeq, 1);
  assert.equal(restart().ingest(session).lastLoomSeq, 1);
  appendFileSync(session.path, whole);
  assert.equal(hist.ingest(session).lastLoomSeq, 1);
  const { source, content } = hist.detail(session, 1);
  assert.equal(source.byteOffset, 0);
  assert.equal(source.sha256, createHash('sha256').update(whole).digest('hex'));
  assert.equal(content, '完整😀');
});

const oar = (seq, kind, fields = {}) => ({ streamId: 'worker-a', inputId: 'prompt-a', seq, at: seq, kind, ...fields });

test('invariant [retry] OAR primary records merge delayed provider output and child events across restart', t => {
  let sidecars = [];
  const { hist, restart, storeRoot, scratch } = harness(t, { sidecars: { kimi: () => sidecars } });
  const marker = ['ghp_', 'FabricatedSidecarMarker'].join('');
  const output = 'native full output ' + marker;
  const child = { kind: 'subagent', eventId: 'child-event', callId: 'call-a', streamId: 'worker-a',
    agentPath: ['child'], content: 'child completed ' + marker, source: { file: 'child.jsonl', byteOffset: 30, line: 3 } };
  const session = { ...worker, path: join(scratch, 'oar.jsonl') };
  const rows = [
    oar(1, 'turn_active'),
    oar(2, 'tool_call_started', { callId: 'call-a', tool: 'Shell', input: { command: 'npm test' } }),
    oar(3, 'tool_call_ended', { callId: 'call-a', output: 'primary preview', exitCode: 1 }),
  ];
  writeFileSync(session.path, rows.map(JSON.stringify).join('\n') + '\n');
  hist.ingest(session);
  assert.equal(hist.detail(session, 1).content, 'primary preview');
  sidecars = [{ kind: 'output', callId: 'call-a', streamId: 'worker-a', content: output,
    source: { file: 'native.jsonl', byteOffset: 15, line: 2 } }, child, child];
  const next = restart();
  next.ingest(session);
  assert.ok(next.detail(session, 1).content === 'native full output [REDACTED]');
  assert.ok(next.detail(session, 1, rawRead).content === output);
  assert.equal(next.detail(session, 1).source.seq, 3);
  assert.equal(next.detail(session, 1).contentSource.file, 'native.jsonl');
  assert.ok(next.detail(session, 2).content === 'child completed [REDACTED]');
  assert.ok(next.detail(session, 2, rawRead).content === child.content);
  assert.equal(snapshots(storeRoot).some(path => readFileSync(path, 'utf8').includes('primary preview')), false);
  appendFileSync(session.path, JSON.stringify(oar(4, 'message_ended', { eventId: 'last', text: 'done' })) + '\n');
  const last = restart();
  last.ingest(session);
  assert.deepEqual(last.timeline(session).items.map(row => row.loomSeq), [1, 2, 3]);
});

test('invariant [persistence] private snapshots retain original text and recover a damaged tail', t => {
  let now = 100;
  const { hist, restart, storeRoot } = harness(t, { retentionMs: 10, now: () => now });
  const values = ['envMarkerUnique', 'headerMarkerUnique', 'flagMarkerUnique', ['eyJabcdef', 'abcdefghi', 'uvwxyz123'].join('.'),
    ['sk', 'fixtureMarkerUnique'].join('-'), 'bearerMarkerUnique', ['fixture', 'example.invalid'].join('@'), 'privateMarkerUnique'];
  const [env, header, flag, jwt, service, bearer, email, privateBody] = values;
  const pem = operation => ['-----' + operation, 'OPENSSH', 'PRIVATE KEY-----'].join(' ');
  const content = ['KEY=' + env, 'Authorization: ' + header, '--token ' + flag, jwt, service,
    'Bearer ' + bearer, email, pem('BEGIN'), privateBody, pem('END'), 'safe'].join('\n');
  hist.ingest(worker, { events: [oar(1, 'message_ended', { eventId: 'one', text: content })] });
  const [file] = snapshots(storeRoot);
  for (const path of [storeRoot, ...nested(storeRoot)]) {
    const stat = lstatSync(path);
    assert.equal(stat.mode & 0o777, stat.isDirectory() ? 0o700 : 0o600);
  }
  const snapshot = JSON.parse(readFileSync(file, 'utf8').split('\n')[1]);
  assert.ok(snapshot.records[0].content === content);
  const safe = hist.detail(worker, 1).content;
  assert.ok([env, header, flag, email, 'safe'].every(value => safe.includes(value)));
  assert.ok([jwt, service, bearer, privateBody].every(value => !safe.includes(value)));
  appendFileSync(file, '{"unfinished":');
  const staged = file.replace(/snapshot-[^/]+$/, '.stage-unpublished-test');
  writeFileSync(staged, '{', { mode: 0o600 });
  const next = restart();
  assert.equal(next.overview(worker).lastLoomSeq, 1);
  assert.ok(next.detail(worker, 1).content === safe);
  assert.ok(next.detail(worker, 1, rawRead).content === content);
  assert.equal(next.ingest(worker, { events: [] }).recovered, true);
  assert.equal(next.ingest(worker, { events: [] }).recovered, false);
  assert.throws(() => next.ingest({ ...worker, projectId: 'foreign' }, { events: [] }), { code: 'project-mismatch' });
  assert.throws(() => next.detail(worker, 1, { projectId: 'foreign', raw: true }), { code: 'project-mismatch' });
  assert.throws(() => next.timeline({ ...worker, projectId: 'foreign' }, { raw: true }), { code: 'project-mismatch' });
  assert.throws(() => createActivity({ projectId: 'foreign', storeRoot }).overview({ ...worker, projectId: 'foreign' }, { raw: true }),
    { code: 'project-mismatch' });
  now = 200;
  assert.equal(next.prune(worker).removed, 1);
  assert.equal(next.overview(worker).recordCount, 1);
  assert.equal(next.prune(worker, { dryRun: false }).removed, 1);
  assert.equal(next.overview(worker).recordCount, 0);
  next.ingest(worker, { events: [oar(1, 'message_ended', { eventId: 'one', text: content }),
    oar(2, 'message_ended', { eventId: 'two', text: 'new' })] });
  assert.equal(next.overview(worker).lastLoomSeq, 2);
  assert.deepEqual(next.timeline(worker).items.map(item => item.loomSeq), [2]);
});

test('L0 turn directory, L1 grep and tail, and L2 Unicode line windows stay within serialized budgets', t => {
  const { hist, restart } = harness(t);
  const lines = Array.from({ length: 500 }, (_, i) => i + ' ' + '𠮷😀'.repeat(20));
  const events = [oar(1, 'turn_active'), oar(2, 'tool_call_started', {
    callId: 'call', tool: 'Shell', input: { command: 'npm test' },
  }), oar(3, 'tool_call_ended', { callId: 'call', exitCode: 0, output: lines.join('\n') }),
  oar(4, 'turn_ended'), oar(5, 'message_ended', { eventId: 'a', text: 'NEEDLE' }),
  oar(6, 'message_ended', { eventId: 'b', text: 'needle again' })];
  hist.ingest(worker, { events });
  const overview = hist.overview(worker);
  assert.ok(bytes(overview) <= 2048);
  assert.equal(overview.lastLoomSeq, 3);
  assert.equal(overview.turns[0].commands, 1);
  assert.equal(overview.turns[0].durationMs, 3);
  const timeline = hist.timeline(worker, { maxBytes: 1100 });
  assert.ok(bytes(timeline) <= 1100);
  const [tool] = timeline.items;
  assert.equal(tool.outputStats.lines, 500);
  assert.ok([...tool.preview].length <= 200);
  assert.deepEqual(hist.timeline(worker, { tail: 1 }).items.map(row => row.loomSeq), [3]);
  assert.equal(hist.query(worker, { kind: 'timeline', grep: 'needle' }).items.length, 2);
  assert.equal(hist.query(worker, { kind: 'timeline', grep: 'needle', caseSensitive: true }).items.length, 1);
  const options = { kind: 'timeline', limit: 1, grep: 'needle' };
  const page = hist.query(worker, options);
  const more = { ...options, cursor: page.nextCursor };
  assert.deepEqual(restart().query(worker, more), hist.query(worker, more));
  assert.throws(() => hist.query(worker, { ...more, ...rawRead }), { code: 'cursor-expired' });
  assert.throws(() => hist.query({ ...worker, projectId: 'foreign' }, more), { code: 'project-mismatch' });
  const window = hist.detail(worker, 1, { lineOffset: 300, lineLimit: 2 });
  assert.equal(window.content, lines.slice(300, 302).join('\n'));
  assert.equal(window.nextLineOffset, 302);
  assert.equal(hist.detail(worker, 1, { tailLines: 2 }).content, lines.slice(-2).join('\n'));
  const capped = hist.detail(worker, 1, { lineOffset: 300, maxBytes: 800, ...rawRead });
  assert.ok(bytes(capped) <= 800);
  assert.ok(capped.truncated);
  hist.ingest(worker, { events: [oar(7, 'message_ended', { eventId: 'new', text: 'needle' })] });
  assert.throws(() => hist.query(worker, more), { code: 'cursor-expired' });
});

test('invariant [persistence] turn end and tool completion settle their own buffers after duplicate frames', t => {
  const { hist, restart } = harness(t);
  const shield = ['sk', 'streamedSyntheticMarker'].join('-');
  const frame = (seq, ...events) => ({ kind: 'frame', streamId: 'worker-a', seq, body: { events } });
  hist.ingest(worker, { events: [oar(1, 'turn_active'),
    frame(2, { kind: 'text_delta', inputId: 'prompt-a', messageId: 'reply', delta: shield.slice(0, 2) }),
    oar(3, 'tool_call_started', { callId: 'tool', tool: 'Shell', command: 'npm test' })] });
  assert.equal(hist.overview(worker).lastLoomSeq, 0);
  const delta = frame(4, { kind: 'text_delta', inputId: 'prompt-a', messageId: 'reply', delta: shield.slice(2) },
    { kind: 'tool_call_output_delta', callId: 'tool', delta: 'first\n' });
  hist.ingest(worker, { events: [delta, delta, oar(5, 'tool_call_output_delta', { callId: 'tool', delta: 'second' })] });
  hist.ingest(worker, { events: [oar(6, 'tool_call_ended', { callId: 'tool', exitCode: 0 }), oar(7, 'turn_ended')] });
  const next = restart();
  assert.equal(next.detail(worker, 1).content, 'first\nsecond');
  assert.ok(next.detail(worker, 2).content === '[REDACTED]');
  assert.ok(next.detail(worker, 2, rawRead).content === shield);
  assert.equal(next.overview(worker).turnCount, 1);
  assert.equal(next.ingest(worker, { events: [oar(7, 'turn_ended')] }).lastLoomSeq, 2);
});

test('invariant [retry] a competing commit cannot overwrite a published revision or skip a sequence', t => {
  let contender;
  let intervene = true;
  const { hist, restart } = harness(t, { sidecars: { kimi: () => {
    if (intervene) {
      intervene = false;
      contender.ingest(worker, { events: [oar(2, 'turn_active', { inputId: 'other-prompt' }),
        oar(3, 'message_ended', { inputId: 'other-prompt', eventId: 'other', text: 'published first' })] });
    }
    return [];
  } } });
  contender = restart();
  const events = [oar(1, 'turn_active'), oar(4, 'message_ended', { eventId: 'own', text: 'retried' })];
  assert.throws(() => hist.ingest(worker, { events }), { code: 'store-busy' });
  assert.equal(contender.detail(worker, 1).content, 'published first');
  assert.equal(hist.ingest(worker, { events }).lastLoomSeq, 2);
  assert.equal(hist.detail(worker, 2).content, 'retried');
  assert.deepEqual(hist.overview(worker).turns.map(row => [row.turn, row.firstLoomSeq]), [[1, 1], [2, 2]]);
});

test('invariant [retry] native replacement preserves earlier turns and OpenCode waits for a complete export', t => {
  const { hist, restart, scratch } = harness(t);
  const session = { projectId, id: 'rotated', format: 'codex', path: join(scratch, 'transcript') };
  const rows = n => [{ type: 'turn_context', payload: { turn_id: 'turn-' + n } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', id: 'msg-' + n, content: 'reply ' + n } }];
  writeFileSync(session.path, rows(1).map(JSON.stringify).join('\n') + '\n');
  hist.ingest(session);
  writeFileSync(session.path, rows(2).map(JSON.stringify).join('\n') + '\n');
  const next = restart();
  assert.equal(next.ingest(session).lastLoomSeq, 2);
  assert.equal(next.detail(session, 2).source.turn, 2);
  assert.equal(next.overview(session).turnCount, 2);
  const exported = { projectId, id: 'exported', format: 'opencode', path: join(scratch, 'export') };
  const snapshot = { info: {}, messages: [{ info: { id: 'prompt', role: 'user' },
    parts: [{ type: 'text', text: 'complete' }, { type: 'text', text: 'export' }] }] };
  writeFileSync(exported.path, JSON.stringify(snapshot, null, 2));
  assert.equal(hist.ingest(exported).lastLoomSeq, 0);
  appendFileSync(exported.path, '\n');
  assert.equal(hist.ingest(exported).lastLoomSeq, 1);
  assert.equal(hist.detail(exported, 1).content, 'complete\nexport');
});

test('L0 pages the turn directory and L2 divides an oversized line without skipping Unicode', t => {
  const { hist } = harness(t);
  const key = 'sk-' + 'f'.repeat(250);
  const long = key + ' 𠮷😀'.repeat(350);
  const events = Array.from({ length: 24 }, (_, i) => {
    const inputId = 'input-' + i;
    return [oar(i * 3 + 1, 'turn_active', { inputId }),
      oar(i * 3 + 2, 'message_ended', { inputId, eventId: 'reply', text: i === 0 ? long : 'reply' }),
      oar(i * 3 + 3, 'turn_ended', { inputId })];
  }).flat();
  hist.ingest(worker, { events });
  const first = hist.overview(worker);
  assert.equal(first.turnCount, 24);
  assert.ok(first.nextTurnOffset > 0 && bytes(first) <= 2048);
  assert.equal(hist.overview(worker, { turnOffset: first.nextTurnOffset }).turns[0].turn, first.nextTurnOffset + 1);
  const masked = hist.detail(worker, 1, { maxBytes: 800 });
  assert.ok(masked.content.startsWith('[REDACTED] 𠮷😀'));
  let columnOffset = 0;
  let reconstructed = '';
  do {
    const page = hist.detail(worker, 1, { maxBytes: 800, columnOffset, ...rawRead });
    assert.ok(bytes(page) <= 800);
    reconstructed += page.content;
    columnOffset = page.nextColumnOffset;
  } while (columnOffset !== null);
  assert.ok(reconstructed === long);
  assert.throws(() => hist.detail(worker, 1, { maxBytes: 1 }), { code: 'max-bytes-too-small' });
});
