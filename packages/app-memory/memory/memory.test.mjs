import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { estimateTokens } from '../lib/token-budget.mjs';
import { createHash } from 'node:crypto';
import { createProjectLibrary } from './project.mjs';

function fixture(t) {
  const project = mkdtempSync(join(tmpdir(), 'agent-memory-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const home = join(project, 'home');
  mkdirSync(home);
  const storageDir = join(project, 'legacy');
  const env = { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: project, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const library = createProjectLibrary({ storageDir, evidence: { root: project, hasObject(sha) {
    try { git('cat-file', '-e', sha); return true; } catch { return false; }
  } } });
  writeFileSync(join(project, 'evidence.txt'), 'evidence');
  const put = (id, fields = {}) => library.writeMemory({
    id, scope: 'project', owner: 'leader', source: 'evidence.txt', verified: '2025-01-01',
    title: 'Retry limits', keywords: 'quota', body: 'Retry once after confirmation.', ...fields,
  });
  return { project, put, git, library, storageDir, index: join(storageDir, 'INDEX.md') };
}

test('package file digest changes when a memory source file changes', t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-memory-package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'project.mjs');
  const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex');
  writeFileSync(file, '// before\n');
  const before = digest();
  writeFileSync(file, '// after\n');
  assert.notEqual(digest(), before);
});

test('writes bounded Markdown items and rebuilds a one-line-per-item index', t => {
  const { storageDir, library, put, index } = fixture(t);
  const path = '.project/memory/items/retry.md';
  put('retry');
  const note = readFileSync(join(storageDir, 'items/retry.md'), 'utf8');
  assert.match(note, /"owner":"leader".*?"source":"evidence.txt".*?"verified":"2025-01-01"/);
  assert.match(note, /# Retry limits\n\nRetry once/);
  assert.ok(estimateTokens(note) <= 200);
  assert.throws(() => put('retry', { body: '长'.repeat(201) }), /200 tokens/);
  assert.equal(readFileSync(join(storageDir, 'items/retry.md'), 'utf8'), note);
  const line = `- ${path} — Retry limits`;
  assert.equal(readFileSync(index, 'utf8'), line + '\n');
  writeFileSync(index, 'stale\n');
  assert.deepEqual(library.searchMemory('QUOTA'), [{ id: 'retry', title: 'Retry limits', path }]);
  assert.deepEqual(library.syncMemoryIndex(), [line]);
  assert.equal(readFileSync(index, 'utf8'), line + '\n');
});

test('checks paths and SHAs at write and filters failed, expired and replaced items', async t => {
  const { project, put, index, library, git } = fixture(t);
  git('init', '-q');
  const sha = git('hash-object', '-w', 'evidence.txt');
  assert.throws(() => put('missing', { source: 'missing' }), /could not be verified/);
  assert.throws(() => put('fake-sha', { source: '0'.repeat(40) }), /could not be verified/);
  assert.throws(() => put('missing-body', { body: 'See missing.txt' }), /could not be verified/);
  put('valid-sha', { source: sha, expires: new Date().toISOString().slice(0, 10) });
  put('expired', { source: sha, expires: '2025-01-01' });
  put('old', { source: sha, supersededBy: 'valid-sha' });
  put('lost-path');
  unlinkSync(join(project, 'evidence.txt'));
  assert.match(readFileSync(index, 'utf8'), /lost-path/);
  assert.deepEqual(library.searchMemory('Retry').map(item => item.id), ['valid-sha']);
  const prompt = await library.projectMemoryPrompt();
  assert.equal(readFileSync(index, 'utf8'), '- .project/memory/items/valid-sha.md — Retry limits\n');
  assert.match(prompt, /valid-sha/);
  assert.doesNotMatch(prompt, /expired|old\.md|lost-path/);
});

test('verifies an explicit extensionless project source and rejects external aliases', t => {
  const { project, put, library } = fixture(t);
  writeFileSync(join(project, 'original'), 'local source');
  put('extensionless', { source: 'original' });
  const outside = mkdtempSync(join(tmpdir(), 'loom-memory-external-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const source = join(outside, 'outside.txt');
  writeFileSync(source, 'outside source');
  symlinkSync(source, join(project, 'alias.txt'));
  assert.throws(() => put('external', { source: 'alias.txt' }), /could not be verified/);
  assert.throws(() => put('external-body', { body: 'See `./alias.txt`' }), /could not be verified/);
  assert.throws(() => put('absolute-body', { body: 'See `' + source + '`' }), /could not be verified/);
  assert.deepEqual(library.searchMemory('Retry').map(item => item.id), ['extensionless']);
});

test('memory search limits count and serialized tokens across title and keyword matches', t => {
  const { put, library } = fixture(t);
  for (let n = 0; n < 12; n++) {
    put(`fact-${n}`, { keywords: n < 6 ? 'short' : 'long',
      title: n < 6 ? `Fact ${n}` : '限'.repeat(115) + n, body: 'Confirmed.' });
  }
  assert.equal(library.searchMemory('short').length, 5);
  const long = JSON.stringify(library.searchMemory('限')) + '\n';
  assert.equal(JSON.parse(long).length, 3);
  assert.ok(estimateTokens(long) <= 500);
  assert.match(library.syncMemoryIndex().find(line => line.includes('Fact 0')), /fact-0\.md.*Fact 0/);
  assert.deepEqual(library.searchMemory('unused'), []);
});

test('the legacy project memory block is bounded and includes injected charter and ruling references', t => {
  const { put, library } = fixture(t);
  for (let n = 0; n < 6; n++) put(`fact-${n}`, { title: '记'.repeat(125) + n, keywords: undefined, body: 'Confirmed.' });
  const memory = library.projectMemoryPrompt({
    charterPath: '.project/charter.md', rulingsPath: '.project/rulings.md', redlines: 'Require approval',
  });
  assert.ok(estimateTokens(memory) <= 400);
  assert.match(memory, /charter\.md.*Require approval.*rulings\.md.*items\/fact-0\.md/s);
  assert.doesNotMatch(memory, /fact-5\.md/);
});
