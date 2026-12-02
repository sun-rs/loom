import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createActivity } from '../index.mjs';

const projectId = 'accepted-project';
const session = { id: 'example-session', projectId, format: 'oar' };
const actor = { raw: true, role: 'auditor', subject: 'example-auditor' };
const allow = { authorizeRaw: () => true, auditRaw() {} };
const day = 24 * 60 * 60 * 1000;
const hash = data => createHash('sha256').update(data).digest('hex');
const inject = (hist, text = 'original', seq = 1, target = session) =>
  hist.ingest(target, { events: [{ kind: 'message_ended', streamId: 's', seq, eventId: String(seq), text }] });

function setup(t, options = {}) {
  const scratch = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'hist2-accept-')));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const storeRoot = join(scratch, 'project-history');
  const open = (opts = {}) => createActivity({ projectId, storeRoot, ...options, ...opts });
  return { open, scratch, storeRoot };
}

function payload(root) {
  const files = fs.readdirSync(root, { recursive: true }).filter(name => /^snapshot-/.test(basename(name)));
  assert.equal(files.length, 1);
  return join(root, files[0]);
}

function mockFs(t, method, replacement) {
  const original = fs[method];
  const mock = t.mock.method(fs, method, (...args) => replacement(original, ...args));
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test('store root must be injected for persistence', () => {
  const hist = createActivity({ projectId, openSource() {} });
  assert.throws(() => inject(hist), { code: 'store-required' });
  assert.throws(() => createActivity({ projectId, storeRoot: 'relative' }), { code: 'invalid-options' });
});

for (const mask of [0o077, 0o022]) {
  test('invariant [persistence] real store modes under umask ' + mask.toString(8).padStart(3, '0'), t => {
    const { open, storeRoot } = setup(t);
    const original = process.umask(mask);
    try {
      const hist = open();
      inject(hist);
      for (const name of ['', ...fs.readdirSync(storeRoot, { recursive: true })]) {
        const stat = fs.lstatSync(join(storeRoot, name));
        assert.equal(stat.mode & 0o7777, stat.isDirectory() ? 0o700 : 0o600, name);
        assert.equal(stat.uid, process.getuid(), name);
      }
    } finally { process.umask(original); }
  });
}

test('store rejects a symlink root and a symlink ancestor without writing to the target', t => {
  const { open, scratch, storeRoot } = setup(t);
  const outside = join(scratch, 'outside');
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.symlinkSync(outside, storeRoot);
  for (const root of [storeRoot, join(storeRoot, 'new'), storeRoot + '/../alternate']) {
    assert.throws(() => inject(open({ storeRoot: root })), { code: 'store-root-unsafe' });
  }
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('store rejects a root owned by a different uid', t => {
  const { open, storeRoot } = setup(t);
  fs.mkdirSync(storeRoot, { mode: 0o700 });
  mockFs(t, 'lstatSync', (original, path, ...args) => {
    const stat = original(path, ...args);
    if (path === storeRoot) stat.uid = process.getuid() + 1;
    return stat;
  });
  assert.throws(() => inject(open()), { code: 'store-root-unsafe' });
});

test('store rejects a wider root without repairing its mode', t => {
  const { open, storeRoot } = setup(t);
  fs.mkdirSync(storeRoot);
  fs.chmodSync(storeRoot, 0o750);
  assert.throws(() => inject(open()), { code: 'store-root-unsafe' });
  assert.equal(fs.lstatSync(storeRoot).mode & 0o777, 0o750);
  assert.deepEqual(fs.readdirSync(storeRoot), []);
});

test('invariant [persistence] atomic snapshot rename precedes the visible revision', t => {
  const { open, storeRoot } = setup(t);
  const hist = open();
  inject(hist);
  let observed = 0;
  mockFs(t, 'renameSync', (original, from, to) => {
    if (!basename(to).startsWith('snapshot-')) return original(from, to);
    assert.match(basename(from), /^\.stage-/);
    assert.equal(dirname(from), dirname(to));
    assert.equal(open().overview(session).lastLoomSeq, 1);
    const [checksum, body] = fs.readFileSync(from, 'utf8').split('\n');
    assert.equal(hash(body), checksum);
    original(from, to);
    assert.equal(open().overview(session).lastLoomSeq, 1);
    observed++;
  });
  inject(hist, 'next', 2);
  assert.equal(observed, 1);
  assert.equal(open().overview(session).lastLoomSeq, 2);
  assert.ok(fs.lstatSync(payload(storeRoot)).isFile());
});

test('invariant [persistence] damaged committed snapshot is preserved and never reset', t => {
  const { open, storeRoot } = setup(t);
  inject(open());
  const file = payload(storeRoot);
  fs.writeFileSync(file, 'corrupt committed snapshot\n');
  const previous = fs.readdirSync(storeRoot, { recursive: true }).sort();
  for (const operation of [hist => hist.overview(session), hist => inject(hist, 'next', 2),
    hist => hist.prune(session, { dryRun: false })]) {
    assert.throws(() => operation(open()), { code: 'store-corrupt' });
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'corrupt committed snapshot\n');
  assert.deepEqual(fs.readdirSync(storeRoot, { recursive: true }).sort(), previous);
});

for (const [operation, fault] of [['writeFileSync', 'ENOSPC'], ['renameSync', 'EIO'], ['linkSync', 'ENOSPC']]) {
  test('invariant [retry] ' + fault + ' at ' + operation + ' preserves the previous snapshot and cursor', t => {
    const { open, storeRoot } = setup(t);
    const hist = open();
    inject(hist);
    const file = payload(storeRoot);
    const original = fs.readFileSync(file);
    let fail = true;
    mockFs(t, operation, (real, ...args) => {
      if (fail && (operation === 'writeFileSync' || String(args[0]).startsWith(storeRoot + '/'))) {
        fail = false;
        if (operation === 'writeFileSync') real(args[0], 'partial');
        throw Object.assign(new Error('synthetic disk fault'), { code: fault });
      }
      return real(...args);
    });
    assert.throws(() => inject(hist, 'second', 2), { code: 'store-unavailable' });
    assert.deepEqual(fs.readFileSync(file), original);
    assert.equal(payload(storeRoot), file);
    assert.equal(open().detail(session, 1).content, 'original');
    assert.equal(open().overview(session).lastLoomSeq, 1);
    assert.equal(inject(hist, 'second', 2).lastLoomSeq, 2);
    assert.equal(open().detail(session, 2).content, 'second');
  });
}

test('invariant [persistence] configured store cap rejects a batch and retains the last revision', t => {
  const { open, storeRoot } = setup(t, { maxStoreBytes: 4096 });
  const hist = open();
  inject(hist);
  const previous = fs.readFileSync(payload(storeRoot));
  assert.throws(() => inject(hist, '字'.repeat(2048), 2), { code: 'store-full' });
  assert.deepEqual(fs.readFileSync(payload(storeRoot)), previous);
  assert.equal(open().overview(session).lastLoomSeq, 1);
});

test('invariant [persistence] buffer cap emits a truncated record without leaking fragments', t => {
  const { open } = setup(t, { maxBufferedBytes: 16 });
  const hist = open();
  hist.ingest(session, { events: [
    { kind: 'text_delta', streamId: 's', inputId: 'p', messageId: 'm', seq: 1, delta: '片'.repeat(8) },
    { kind: 'message_ended', streamId: 's', inputId: 'p', messageId: 'm', seq: 2 },
  ] });
  assert.equal(open().detail(session, 1).content, '');
  assert.equal(open().detail(session, 1).truncated, true);
  assert.equal(open().timeline(session).items[0].contentOmitted, true);
});

for (const [name, role] of [['worker', 'worker'], ['unknown role', 'extra'], ['missing role', undefined]]) {
  test('invariant [egress] raw denies ' + name + ' independently of authorizer', t => {
    const { open } = setup(t);
    const denied = () => assert.fail('unrecognized role reached authorizer');
    const hist = open({ ...allow, authorizeRaw: denied });
    assert.throws(() => hist.overview(session, { ...actor, role }), { code: 'raw-forbidden' });
  });
}

test('invariant [egress] raw requires an explicit synchronous authorization and authenticated subject', t => {
  const { open } = setup(t);
  for (const authorizeRaw of [undefined, () => false, () => 1, () => ({}), async () => true, () => { throw Error(); }]) {
    const hist = open({ authorizeRaw, auditRaw() {} });
    assert.throws(() => hist.detail(session, 1, actor), { code: 'raw-forbidden' });
  }
  assert.throws(() => open(allow).overview(session, { ...actor, subject: undefined }), { code: 'raw-forbidden' });
});

test('invariant [egress] raw audit missing, throwing or asynchronous fails closed at every level', t => {
  const { open } = setup(t);
  inject(open());
  for (const auditRaw of [undefined, () => { throw Error('sink failed'); }, () => false, async () => { throw Error(); }]) {
    const hist = open({ ...allow, auditRaw });
    for (const read of [() => hist.overview(session, actor), () => hist.timeline(session, actor),
      () => hist.query(session, actor), () => hist.detail(session, 1, actor)]) {
      assert.throws(read, { code: 'raw-audit-unavailable' });
    }
    assert.equal(hist.detail(session, 1).content, 'original');
  }
});

test('invariant [egress] each raw response audits actor, session, scope, time, bytes and truncation without text', t => {
  const entry = [];
  const auth = [];
  const secret = ['sk-', 'generatedFixtureMarker'].join('');
  const target = { ...session, id: secret };
  const { open } = setup(t, { now: () => 42, authorizeRaw: value => { auth.push(value); return true; },
    auditRaw: value => { entry.push(value); } });
  const hist = open();
  hist.ingest(target, { events: [{ kind: 'message_ended', streamId: 's', seq: 1, eventId: 'r', text: secret.repeat(80) }] });
  const outputs = [hist.overview(target, actor), hist.timeline(target, { ...actor, grep: secret }),
    hist.query(target, { ...actor, range: { from: 0, to: 2 } }),
    hist.detail(target, 1, { ...actor, field: 'content', maxBytes: 650 })];
  assert.ok(outputs[3].content.includes(secret));
  assert.equal(outputs[3].truncated, true);
  assert.equal(entry.length, outputs.length);
  assert.equal(auth.length, outputs.length);
  for (const [i, event] of entry.entries()) {
    assert.equal(event.at, 42);
    assert.equal(event.actor.role, actor.role);
    assert.equal(event.actor.subject, hash(JSON.stringify(actor.subject)));
    assert.equal(event.sessionKey, hash(JSON.stringify(['session', event.projectKey, target.id])));
    assert.equal(event.bytes, Buffer.byteLength(JSON.stringify(outputs[i])));
    assert.equal(event.truncated, outputs[i].truncated);
    assert.ok(!JSON.stringify(event).includes(secret));
  }
  assert.deepEqual(entry.map(event => event.operation), ['overview', 'timeline', 'timeline', 'detail']);
  assert.equal(entry[1].scope.hasGrep, true);
  assert.deepEqual(entry[2].scope.range, { from: 0, to: 2 });
  assert.equal(entry[3].scope.loomSeq, 1);
  assert.equal(entry[3].scope.field, 'content');
  assert.equal(entry[3].scope.lineOffset, 0);
  assert.equal(entry[3].scope.nextColumnOffset, outputs[3].nextColumnOffset);
  assert.equal(auth[3].sessionId, target.id);
});

test('invariant [egress] raw keeps project isolation and rejects cursors in both mode switches', t => {
  const { open } = setup(t);
  const hist = open(allow);
  inject(hist);
  inject(hist, 'second', 2);
  assert.throws(() => hist.detail({ ...session, projectId: 'foreign' }, 1, actor), { code: 'project-mismatch' });
  for (const raw of [true, false]) {
    const { nextCursor } = hist.timeline(session, { ...actor, raw, limit: 1 });
    assert.ok(nextCursor);
    assert.throws(() => hist.timeline(session, { ...actor, raw: !raw, cursor: nextCursor }), { code: 'cursor-expired' });
  }
});

test('invariant [egress] transient raw checks the caller before opening a source', () => {
  const hist = createActivity({ projectId, openSource() { assert.fail('unauthorized source opened'); } });
  assert.throws(() => hist.detail({ ...session, path: '/synthetic' }, 1, actor), { code: 'raw-forbidden' });
});

test('invariant [persistence] retention uses the default cutoff inclusively and preserves unrelated files', t => {
  let now = 0;
  const { open, storeRoot } = setup(t, { now: () => now });
  const hist = open();
  inject(hist, 'expires', 1);
  const unrelated = join(dirname(payload(storeRoot)), 'keep');
  fs.writeFileSync(unrelated, 'unrelated');
  now = 1;
  inject(hist, 'retained', 2);
  now = 30 * day - 1;
  assert.equal(hist.prune(session).removed, 0);
  now++;
  assert.equal(hist.prune(session).removed, 1);
  assert.equal(open().detail(session, 1).content, 'expires');
  assert.equal(hist.prune(session, { dryRun: false }).removed, 1);
  assert.throws(() => open().detail(session, 1), { code: 'record-unavailable' });
  assert.equal(open().detail(session, 2).content, 'retained');
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'unrelated');
  assert.equal(hist.prune(session, { dryRun: false }).removed, 0);
  assert.equal(JSON.parse(fs.readFileSync(payload(storeRoot), 'utf8').split('\n')[1]).records.length, 1);
});

test('invariant [persistence] retention refuses a symlink at an obsolete snapshot path', t => {
  const { open, scratch, storeRoot } = setup(t, { now: () => 0, retentionMs: 0 });
  const hist = open();
  inject(hist);
  const obsolete = payload(storeRoot);
  inject(hist, 'second', 2);
  const outside = join(scratch, 'outside');
  fs.writeFileSync(outside, 'untouched', { mode: 0o600 });
  fs.symlinkSync(outside, obsolete);
  assert.throws(() => hist.prune(session, { dryRun: false }), { code: 'store-corrupt' });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched');
  assert.equal(open().detail(session, 1).content, 'original');
  assert.ok(fs.lstatSync(obsolete).isSymbolicLink());
});

test('invariant [persistence] project close deletes only its module files and preserves other projects and outside paths', t => {
  const { open, scratch, storeRoot } = setup(t);
  const hist = open();
  inject(hist);
  hist.ingest({ ...session, id: '../second-session' }, { events: [{ kind: 'message_ended', seq: 1, text: 'second' }] });
  const first = payloadRoot => fs.readdirSync(payloadRoot).find(name => name.length === 64);
  const otherProject = 'other-project';
  const otherRoot = join(scratch, 'another-project');
  const otherSession = { ...session, projectId: otherProject };
  const other = open({ projectId: otherProject, storeRoot: otherRoot });
  other.ingest(otherSession, { events: [{ kind: 'message_ended', seq: 1, text: 'other project' }] });
  const outside = join(scratch, 'outside');
  const unrelated = join(storeRoot, first(storeRoot), 'keep');
  fs.writeFileSync(outside, 'outside');
  fs.writeFileSync(unrelated, 'unrelated');
  assert.throws(() => hist.deleteProject('../outside'), { code: 'project-mismatch' });
  assert.throws(() => hist.deleteProject(otherProject), { code: 'project-mismatch' });
  assert.throws(() => open({ projectId: otherProject }).deleteProject(otherProject), { code: 'project-mismatch' });
  assert.deepEqual(hist.deleteProject(projectId), { deletedFiles: 5 });
  assert.deepEqual(fs.readdirSync(storeRoot, { recursive: true }).sort(), [first(storeRoot), join(first(storeRoot), 'keep')].sort());
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'unrelated');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside');
  assert.equal(other.detail(otherSession, 1).content, 'other project');
  assert.deepEqual(hist.deleteProject(projectId), { deletedFiles: 0 });
});

test('invariant [persistence] project close refuses linked storage entries before deleting data', t => {
  const { open, scratch, storeRoot } = setup(t);
  const hist = open();
  inject(hist);
  const file = payload(storeRoot);
  const outside = join(scratch, 'outside');
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.symlinkSync(outside, join(storeRoot, 'a'.repeat(64)));
  assert.throws(() => hist.deleteProject(projectId), { code: 'store-corrupt' });
  assert.ok(fs.existsSync(file));
  assert.deepEqual(fs.readdirSync(outside), []);
});

const shapes = [
  ['private key block', ['-----BEGIN', 'OPENSSH', 'PRIVATE KEY-----'].join(' ') + '\nfixture\n' +
    ['-----END', 'OPENSSH', 'PRIVATE KEY-----'].join(' ')],
  ['JWT', ['eyJabcdefghi', 'fixturePayload', 'fixtureSignature'].join('.')],
  ['JWT without a signature', ['eyJabcdefghi', 'fixturePayload', ''].join('.')],
  ['encrypted JWT', ['eyJabcdefghi', '', 'fixtureIV', 'fixturePayload', 'fixtureTag'].join('.')],
  ['Bearer', ['Bearer', 'generatedFixtureMarker'].join(' ')],
  ['Basic', ['Basic', Buffer.from('fixture:fixture').toString('base64')].join(' ')],
  ...['sk-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'xoxb-', 'xoxp-', 'xoxa-', 'xoxr-',
    'xoxs-', 'AIza', 'hf_', 'npm_', 'pypi-', 'kmi-', 'AKIA', 'ASIA']
    .map(prefix => [prefix, prefix + 'A'.repeat(16)]),
];

for (const [label, text] of shapes) {
  test('invariant [egress] default masks ' + label, t => {
    const { open } = setup(t);
    const hist = open();
    const target = { ...session, id: text };
    inject(hist, text, 1, target);
    assert.equal(hist.overview(target).session.id === '[REDACTED]', true, 'overview masks ' + label);
    assert.equal(hist.detail(target, 1).content === '[REDACTED]', true, 'detail masks ' + label);
    assert.equal(hist.timeline(target).items[0].preview === '[REDACTED]', true, 'timeline masks ' + label);
    assert.deepEqual(hist.timeline(target, { grep: text }).items, []);
  });
}

for (const [label, text] of [['email', ['fixture', 'example.invalid'].join('@')],
  ['ordinary assignment', 'KEY=ordinary'], ['ordinary argument', '--token-limit 127']]) {
  test('invariant [egress] default preserves ' + label, t => {
    const { open } = setup(t);
    const hist = open();
    inject(hist, text);
    assert.ok(hist.detail(session, 1).content === text);
    assert.ok(hist.timeline(session, { grep: text }).items[0].preview === text);
  });
}

test('invariant [persistence] masked legacy and verbatim records coexist in a version-one snapshot', t => {
  const { open, storeRoot } = setup(t);
  const hist = open(allow);
  inject(hist);
  const file = payload(storeRoot);
  const legacy = JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[1]);
  legacy.records[0].content = '[REDACTED]';
  const body = JSON.stringify(legacy);
  fs.writeFileSync(file, hash(body) + '\n' + body + '\n');
  const secret = ['sk-', 'generatedFixtureMarker'].join('');
  const reader = open(allow);
  inject(reader, secret, 2);
  assert.ok(reader.detail(session, 1, actor).content === '[REDACTED]');
  assert.ok(reader.detail(session, 2, actor).content === secret);
  assert.ok(reader.detail(session, 2).content === '[REDACTED]');
});
