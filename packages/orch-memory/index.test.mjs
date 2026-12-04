import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as entryPoint from '@loom/orch-memory';

const { createMemory } = entryPoint;
const project = 'fixture-project';
const at = Date.UTC(2026, 10, 26, 12);
const actor = (role, fields = {}) => ({
  role, project, sessionId: role + '-session', principal: role, cardId: null, ...fields,
});
const auditor = actor('auditor');
const leader = actor('leader');
const supervisor = actor('super');
const entry = (title, fields = {}) => ({
  title, layer: 'shared', kind: 'ruling', body: 'Verify the signed manifest first.',
  source: { path: 'proof.txt' }, checkedAt: new Date(at).toISOString(), ...fields,
});

function fixture(t, options) {
  const root = mkdtempSync(join(tmpdir(), 'agent-memory-api-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const storageDir = join(root, 'custom', 'data');
  const evidenceRoot = join(root, 'evidence');
  mkdirSync(evidenceRoot);
  writeFileSync(join(evidenceRoot, 'proof.txt'), 'Fixture evidence');
  const open = () => createMemory({ storageDir, project, now: () => at, evidence: { root: evidenceRoot }, ...options });
  return { root, storageDir, evidenceRoot, memory: open(), open };
}

function normalizedTurn(role, reply, id = 'fixture-turn') {
  const binding = actor(role);
  const row = { addr: binding.sessionId, role, project, sessionId: id, binding };
  const turn = { id, status: 'completed', reply, endedAt: at };
  return { rows: [row], readTurns: () => [{ turn }] };
}

test('invariant [persistence] the package entry uses caller storage and retains CAS receipts after reopening', async t => {
  assert.deepEqual(Object.keys(entryPoint), ['createMemory']);
  const { root, storageDir, memory, open } = fixture(t);
  assert.equal(existsSync(storageDir), false);
  const draft = entry('Release manifest', { keywords: ['verification'] });
  const first = await memory.write(auditor, { requestId: 'create', entry: draft });
  const { id } = first.item;
  assert.equal((await memory.get(auditor, id)).item.body, draft.body);
  assert.deepEqual((await memory.search(leader, 'verification')).rows.map(row => row.id), [id]);
  assert.deepEqual((await memory.list(auditor)).rows.map(row => row.id), [id]);
  assert.deepEqual((await memory.recall(leader, { mode: 'search', query: 'release' })).rows.map(row => row.id), [id]);
  assert.match((await memory.recall(leader, { mode: 'startup' })).prompt, /Release manifest/);
  assert.deepEqual((await memory.rebuild(auditor)).rows.map(row => row.id), [id]);
  assert.ok(readFileSync(join(storageDir, 'memory-v1.json'), 'utf8').includes(id));
  assert.equal(lstatSync(join(storageDir, 'memory-v1.json')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(root).sort(), ['custom', 'evidence']);

  const reopened = open();
  assert.deepEqual(await reopened.write(auditor, { requestId: 'create', entry: draft }), first);
  const revision = { ...draft, body: 'Check the signature and the release manifest.' };
  const updated = await reopened.update(auditor, id, { requestId: 'revise', expectedRevision: 1, entry: revision });
  assert.equal(updated.item.revision, 2);
  await assert.rejects(reopened.invalidate(auditor, id, { requestId: 'stale', expectedRevision: 1 }),
    { code: 'conflict', currentRevision: 2 });
  await reopened.invalidate(auditor, id, { requestId: 'delete', expectedRevision: 2 });
  assert.deepEqual(await reopened.get(leader, id), { item: null, seq: null });
  assert.deepEqual((await reopened.index(leader)).rows, []);
  assert.ok(!readFileSync(join(storageDir, 'memory-v1.json'), 'utf8').includes(revision.body));
});

test('injected access rules can deny reads and writes without expanding inherited roles', async t => {
  let freezeWrites = false;
  const operations = [];
  const { memory, storageDir } = fixture(t, { permissions: {
    canWrite(binding, request) {
      operations.push([binding.role, request.op]);
      return !freezeWrites;
    },
    canRead(binding, item) { return binding !== undefined && item.title !== 'Restricted entry'; },
  } });
  const visible = await memory.write(auditor, { requestId: 'public', entry: entry('Visible entry') });
  const hidden = await memory.write(auditor, { requestId: 'private', entry: entry('Restricted entry') });
  assert.deepEqual((await memory.index(auditor)).rows.map(row => row.id), [visible.item.id]);
  assert.equal((await memory.get(auditor, hidden.item.id)).item, null);
  assert.deepEqual((await memory.search(auditor, 'Restricted')).rows, []);
  await assert.rejects(memory.write(leader, { requestId: 'role-denied', entry: entry('Denied') }), { code: 'forbidden' });
  await assert.rejects(memory.search(actor('worker'), 'Visible'), { code: 'forbidden' });
  const before = readFileSync(join(storageDir, 'memory-v1.json'), 'utf8');
  freezeWrites = true;
  await assert.rejects(memory.write(auditor, { requestId: 'public', entry: entry('Visible entry') }), { code: 'forbidden' });
  await assert.rejects(memory.rebuild(auditor), { code: 'forbidden' });
  assert.deepEqual(operations.at(-1), ['auditor', 'rebuild']);
  assert.equal(readFileSync(join(storageDir, 'memory-v1.json'), 'utf8'), before);
});

test('persisted cross-project grants stay read-only and are revoked through the public entry', async t => {
  const { memory, open } = fixture(t);
  const { item } = await memory.write(auditor, { requestId: 'shared', entry: entry('Local rule') });
  const remote = actor('auditor', { project: 'receiving-project', principal: 'receiving-auditor' });
  assert.equal((await memory.get(remote, item.id)).item, null);
  const { grant } = await memory.write(supervisor, { op: 'grant', sourceProject: project, targetProject: remote.project,
    recipient: remote.principal, reason: 'Fixture audit', expiresAt: new Date(at + 60_000).toISOString() });
  const reopened = open();
  assert.equal((await reopened.get(remote, item.id)).item.id, item.id);
  await assert.rejects(reopened.update(remote, item.id, { requestId: 'denied', expectedRevision: 1,
    entry: entry('Foreign edit', { project }) }), { code: 'forbidden' });
  await reopened.write(supervisor, { op: 'revoke', id: grant.id });
  assert.equal((await reopened.get(remote, item.id)).item, null);
});

test('invariant [egress] defaults keep the extractor offline and still record verified explicit memory', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected fetch'));
  const { memory } = fixture(t);
  const input = normalizedTurn('leader', 'REMEMBER: Verify the publication signature.');
  const result = await memory.extract(input);
  await memory.extract(input);
  const rows = (await memory.search(leader, 'publication')).rows;
  assert.equal(rows.length, 1);
  assert.equal((await memory.get(leader, rows[0].id)).item.source.hist.turnId, 'fixture-turn');
  assert.equal(result.calls, 0);
  assert.equal(result.stageCalls, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('invariant [egress] injected classifier extends default redaction before extraction and before disk writes', async t => {
  const requests = [];
  const fixtureValue = ['test', 'marker', 'only'].join('_');
  const mockKey = ['sk', 'fixturevalue'.repeat(2)].join('-');
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected fetch'));
  const { memory, storageDir } = fixture(t, {
    sensitive(text) {
      const start = text.indexOf(fixtureValue);
      return { reliable: true, spans: start < 0 ? [] : [{ start, end: start + fixtureValue.length }] };
    },
    extractors: { turn(request) { requests.push(request); return { proposals: [], tokens: 11, inputTokens: 8 }; } },
  });
  const input = normalizedTurn('leader', 'Record the release practice. <private>hidden detail</private> ' +
    mockKey + ' ' + fixtureValue);
  const result = await memory.extract(input);
  assert.equal(result.calls, 1);
  assert.equal(result.tokens, 11);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input.reply.trim(), 'Record the release practice.  [REDACTED] [REDACTED]');
  const draft = entry('Sanitized entry', { body: 'Keep this. ' + mockKey + ' ' + fixtureValue });
  const { item } = await memory.write(auditor, { requestId: 'sanitized', entry: draft });
  assert.equal(item.body, 'Keep this. [REDACTED] [REDACTED]');
  for (const file of ['memory-v1.json', 'memory-extractor.json']) {
    const stored = readFileSync(join(storageDir, file), 'utf8');
    assert.ok(!stored.includes(mockKey) && !stored.includes(fixtureValue) && !stored.includes('hidden detail'));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('invalid arguments, absent classifiers and symlink aliases fail before committing', async t => {
  const { memory, storageDir, evidenceRoot, root } = fixture(t);
  assert.throws(() => createMemory({ storageDir: 'relative', project }), { code: 'invalid-arguments' });
  assert.throws(() => createMemory({ storageDir, project, extractors: { turn: 12 } }), { code: 'invalid-arguments' });
  await assert.rejects(memory.get(null, 'missing'), { code: 'forbidden' });
  await assert.rejects(memory.get(auditor, []), { code: 'invalid-arguments' });
  await assert.rejects(memory.search(auditor, {}), { code: 'invalid-arguments' });
  await assert.rejects(memory.write(auditor, { entry: [] }), { code: 'invalid-arguments' });
  await assert.rejects(memory.update(auditor, 'missing', { expectedRevision: 0 }), { code: 'invalid-arguments' });
  await assert.rejects(memory.recall(auditor, { mode: 'unknown' }), { code: 'invalid-arguments' });
  assert.throws(() => memory.extract({ events: 3 }), { code: 'invalid-arguments' });
  symlinkSync(evidenceRoot, join(root, 'alias'), 'dir');
  assert.throws(() => createMemory({ storageDir: join(root, 'alias'), project }), { code: 'invalid-storage' });
  const unclassified = createMemory({ storageDir, project, sensitive: null,
    extractors: { turn: () => assert.fail('Unexpected executor') } });
  await assert.rejects(unclassified.write(auditor, { requestId: 'no-policy', entry: entry('No classifier') }),
    { code: 'classifier-missing' });
  await assert.rejects(unclassified.extract(normalizedTurn('leader', 'This would be sent without classification.')),
    { code: 'classifier-missing' });
  assert.equal(existsSync(join(storageDir, 'memory-v1.json')), false);
});

test('all module source and test imports locate builtins or files inside the package', () => {
  const root = realpathSync(fileURLToPath(new URL('.', import.meta.url)));
  const foreignPath = [new RegExp('/' + ['loom', 'new'].join('_') + '/'), new RegExp('/\\.' + 'worktrees/')];
  const imports = /(?:^\s*(?:import|export)\s+(?:[^'"]*?\bfrom\s*)?|\b(?:import|require)\(\s*)['"]([^'"]+)['"]/gmu;
  function check(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.name === 'node_modules') continue;
      const path = join(directory, item.name);
      if (item.isDirectory()) check(path);
      if (!item.isFile() || !/\.[cm]?js$/u.test(item.name)) continue;
      const code = readFileSync(path, 'utf8');
      for (const pattern of foreignPath) assert.doesNotMatch(code, pattern, path);
      for (const [, specifier] of code.matchAll(imports)) {
        if (specifier.startsWith('node:') || specifier === '@loom/orch-memory') continue;
        assert.ok(specifier.startsWith('.'), `External specifier ${specifier} in ${path}`);
        assert.ok(realpathSync(resolve(dirname(path), specifier)).startsWith(root + sep),
          `Outside module import ${specifier} in ${path}`);
      }
    }
  }
  check(root);
});

test('invariant [persistence] project approval recovery reapplies a persisted file plan idempotently', async t => {
  const { memory, open, storageDir } = fixture(t);
  mkdirSync(storageDir, { recursive: true });
  const id = 'pending-approval';
  const path = '.project/memory/items/' + id + '.md';
  const meta = { id, author: 'auditor', owner: 'auditor', scope: 'project', verified: '2026-11-26',
    source: '.project/inbox/state.json' };
  const body = 'Keep a reproducible release record.';
  const text = `---\n${JSON.stringify(meta)}\n---\n# Release record\n\n${body}\n`;
  const snapshot = { turns: {}, boundaries: {}, days: {}, proposals: {
    [id]: { id, scope: 'project', status: 'pending', action: 'add', application: { files: [{ path, text }] } },
  } };
  writeFileSync(join(storageDir, 'memory-extractor.json'), JSON.stringify(snapshot));
  assert.deepEqual((await memory.search(auditor, 'Release record')).rows, []);
  const reopened = open();
  await reopened.extract({ config: null });
  const { rows } = await reopened.search(auditor, 'Release record');
  assert.equal(rows.length, 1);
  assert.equal((await reopened.get(auditor, rows[0].id)).item.body, body);
  const after = readFileSync(join(storageDir, 'memory-v1.json'), 'utf8');
  await open().extract({ config: null });
  assert.equal(readFileSync(join(storageDir, 'memory-v1.json'), 'utf8'), after);
  assert.equal(readFileSync(join(storageDir, 'legacy', 'items', id + '.md'), 'utf8'), text);
  assert.equal(JSON.parse(readFileSync(join(storageDir, 'memory-extractor.json'), 'utf8')).proposals[id].status, 'approved');
});
