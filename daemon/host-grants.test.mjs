import assert from 'node:assert/strict';
import { execFileSync, mkdtempSync, spawnSync } from '../fixtures/test-process.mjs';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hostGrants, hostWritePaths } from './host-grants.mjs';
import { hostWriteBoundary } from './host-worker.mjs';
import { nestedSeatbeltLimited } from './sandbox-test-capability.mjs';

function fixture(t) {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-host-grant-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, '.project', 'loomd'), { recursive: true });
  return project;
}

test('invariant [persistence] grant reservations, claims and expirations survive reloading state', t => {
  const project = fixture(t);
  let time = Date.now();
  const events = new Map();
  const open = () => hostGrants(project, { now: () => time, notify: (...incoming) => {
    for (const event of incoming) events.set(event.id, event);
  } });
  const row = { project, task: 'PROBE', wave: 'W', addr: 'first' };
  const second = { ...row, addr: 'second' };
  const third = { ...row, addr: 'third' };
  const grant = open().grant(project, { target: row.task, reason: 'Fixture', ttlMs: 2000, uses: 2, wave: false, write: [] }, 'super');
  assert.equal(open().prepare(row, false).id, grant.id);
  assert.equal(open().permitted(row, grant.id), false);
  open().reserve(row, false, grant.id);
  open().reserve(second, false, grant.id);
  assert.equal(open().permitted(row, grant.id), true);
  assert.equal(open().active(row, grant.id), false);
  assert.throws(() => open().reserve(third, false, grant.id), { code: 'host-grant-exhausted' });
  open().release(second, grant.id);
  assert.equal(open().permitted(second, grant.id), false);
  assert.equal(open().claim(row, false, grant.id).id, grant.id);
  assert.equal(open().claim(row, false, grant.id).id, grant.id);
  open().reserve(third, false, grant.id);
  open().claim(third, false, grant.id);
  assert.equal(open().active(row, grant.id), true);
  assert.equal(open().active(second, grant.id), false);
  time += 2001;
  open().sweep();
  assert.equal(open().active(row, grant.id), false);
  assert.throws(() => open().reserve(third, false, grant.id), { code: 'host-grant-expired' });
  assert.ok([...events.values()].some(event => event.type === 'host-tier-expired' && event.at === time));
  assert.equal([...events.values()].filter(event => event.type === 'host-tier-used').length, 2);
});

test('host write grants resolve through ancestors and reject aliases into protected paths', t => {
  const project = fixture(t);
  const alias = join(project, 'alias');
  mkdirSync(join(project, 'solars'));
  symlinkSync(join(project, 'solars'), alias);
  assert.deepEqual(hostWritePaths(project, [join(project, 'output', 'new')]), [join(project, 'output', 'new')]);
  assert.throws(() => hostWritePaths(project, [join(alias, 'new')]), { code: 'invalid-arguments' });
  assert.throws(() => hostWritePaths(project, ['/']), { code: 'invalid-arguments' });
});

test('host write grants cannot cover their own project daemon state', t => {
  const project = fixture(t);
  const other = fixture(t);
  const state = join(project, '.project', 'loomd');
  const alias = join(project, 'runtime-alias');
  symlinkSync(state, alias);
  const paths = [state, join(project, '.project'), project, join(state, 'host-grants.json'),
    join(state, 'agent-delivery', 'delivery.sqlite'), join(state, 'agent-reminders', 'reminders.sqlite'),
    join(alias, 'host-grants.json')];
  const grant = hostGrants(project, { notify: () => {} });
  for (const path of paths) {
    assert.throws(() => hostWritePaths(project, [path]), { code: 'invalid-arguments' }, path);
    for (const unconfined of [false, true]) {
      const spec = { target: 'PROBE', wave: false, reason: 'Fixture', uses: 1, write: [path], unconfined };
      assert.throws(() => grant.grant(project, spec, 'super'), { code: 'invalid-arguments' });
      const row = { cli: 'codex', cwd: project, hostGrant: spec };
      assert.throws(() => hostWriteBoundary(project, row, {}, process.execPath), { code: 'invalid-arguments' });
    }
  }
  const safe = [join(project, '.project', 'notes'), join(project, '.project', 'loomd-backup'), join(other, '.project', 'loomd')];
  assert.deepEqual(hostWritePaths(project, safe), safe);
});

test('host write grants protect credentials, CCP and Solars and allow ordinary state and system paths', t => {
  const project = fixture(t);
  const outside = fixture(t);
  const state = join(outside, 'other', 'solars');
  mkdirSync(join(state, 'existing'), { recursive: true });
  const alias = join(project, 'alias');
  symlinkSync(join(state, 'existing'), alias);
  const dangling = join(project, 'unresolved-alias');
  symlinkSync(join(state, 'absent'), dangling);
  const safe = join(outside, 'output');
  for (const path of [state, join(state, 'new-file'), join(alias, 'new-file'), `${alias}/../new-file`, `${dangling}/`,
    join(dangling, 'new-file'), join(outside, '.CLAUDE', 'token'), join(outside, 'Library', 'Keychains'),
    join(outside, 'ccp'), join(outside, 'solars'), join(outside, 'solars_test')]) {
    assert.throws(() => hostWritePaths(project, [path]), { code: 'invalid-arguments' }, path);
  }
  mkdirSync(safe);
  const safeAlias = join(project, 'safe-alias');
  symlinkSync(safe, safeAlias);
  const open = [join(outside, '.project', 'notes'), '/etc/loom-grant-fixture'];
  const resolved = [open[0], join(realpathSync('/etc'), 'loom-grant-fixture')];
  assert.deepEqual(hostWritePaths(project, [safe, safeAlias, ...open]), [safe, ...resolved]);
});

test('host write grants protect the checked-out main worktree and existing release directories', t => {
  const project = fixture(t);
  const repo = fixture(t);
  const home = fixture(t);
  const main = join(repo, 'checked out main');
  const releases = join(home, '.loom-cell', 'releases');
  const installed = join(releases, 'installed');
  mkdirSync(installed, { recursive: true });
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', repo, ...args], { stdio: 'ignore' });
  git('init', '-b', 'development');
  git('-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid', 'commit', '--allow-empty', '-m', 'fixture');
  git('worktree', 'add', '-b', 'main', main);
  const alias = join(project, 'alias');
  symlinkSync(installed, alias);
  const options = { source: repo, homes: [home] };
  for (const path of [main, join(main, 'src'), repo, installed, releases, join(alias, 'src')]) {
    assert.throws(() => hostWritePaths(project, [path], options), { code: 'invalid-arguments' }, path);
  }
  const safe = [join(repo, 'scratch'), join(releases, 'future')];
  assert.deepEqual(hostWritePaths(project, safe, options), safe);
});

test('card host grants survive time, repeated launches and reload until card closure', t => {
  const project = fixture(t);
  let time = Date.now();
  const events = new Map();
  const open = () => hostGrants(project, { now: () => time, notify: (...batch) => {
    for (const event of batch) events.set(event.id, event);
  } });
  const row = { project, task: 'CARD', wave: 'W', addr: 'worker' };
  const spec = { target: row.task, reason: 'Fixture', ttlMs: 1000, uses: 1, wave: false, write: [] };
  const grant = open().grant(project, { ...spec, selfSignedByRole: 'auditor' }, 'auditor');
  const file = join(project, '.project', 'loomd', 'host-grants.json');
  const legacy = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(legacy.grants[0], { expiresAt: time + spec.ttlMs, uses: spec.uses });
  writeFileSync(file, JSON.stringify(legacy));
  for (let i = 0; i < 6; i++) {
    time += 86_400_000;
    const worker = { ...row, addr: `worker-${i}` };
    open().sweep();
    assert.equal(open().prepare(worker, false).id, grant.id);
    open().reserve(worker, false, grant.id);
    open().claim(worker, false, grant.id);
    assert.equal(open().active(worker, grant.id), true);
    assert.equal(open().resume(worker, grant.id).expiresAt, undefined);
  }
  open().closeCards([{ row, at: time }]);
  assert.equal(open().active({ ...row, addr: 'worker-0' }, grant.id), false);
  assert.throws(() => open().prepare(row, false), { code: 'host-grant-expired' });
  assert.ok(events.get(`${grant.id}:expired`));
});

test('host write grants protect a credential directory even when its default location is a symlink', t => {
  const project = fixture(t);
  const home = fixture(t);
  const vault = fixture(t);
  symlinkSync(vault, join(home, '.codex'));
  assert.throws(() => hostWritePaths(project, [join(vault, 'token')], { homes: [home] }), { code: 'invalid-arguments' });
});

test('host write paths are rechecked when starting a Worker after the target changes', t => {
  const project = fixture(t);
  const outside = fixture(t);
  const write = hostWritePaths(project, [join(outside, 'output')]);
  const row = { cli: 'codex', cwd: project, hostGrant: { write } };
  mkdirSync(join(outside, 'solars'));
  symlinkSync(join(outside, 'solars'), write[0]);
  assert.throws(() => hostWriteBoundary(project, row, {}, process.execPath), { code: 'invalid-arguments' });
  rmSync(write[0]);
  symlinkSync(outside, write[0]);
  assert.throws(() => hostWriteBoundary(project, row, {}, process.execPath), { code: 'invalid-arguments' });
});

test('macOS Claude host boundary allows named paths and blocks ungranted writes',
  { skip: process.platform !== 'darwin' || nestedSeatbeltLimited }, t => {
  const project = fixture(t);
  const outside = fixture(t);
  const temporary = fixture(t);
  const granted = join(outside, 'output');
  mkdirSync(granted);
  const tmp = join(temporary, 't');
  mkdirSync(tmp);
  const notes = join(project, '.project', 'notes');
  mkdirSync(notes);
  const row = { cli: 'claude', addr: `oar-${randomUUID()}`, cwd: project, hostGrant: { write: [granted, notes] } };
  const launcher = hostWriteBoundary(project, row, { TMPDIR: tmp }, '/usr/bin/touch');
  assert.equal(spawnSync(launcher, [join(granted, 'granted')]).status, 0);
  assert.equal(spawnSync(launcher, [join(project, 'worktree')]).status, 0);
  assert.notEqual(spawnSync(launcher, [join(outside, 'ungranted')]).status, 0);
  assert.notEqual(spawnSync(launcher, [join(project, '.project', 'ungranted')]).status, 0);
  assert.equal(spawnSync(launcher, [join(notes, 'granted')]).status, 0);
  const otherState = join(granted, 'other', '.project');
  mkdirSync(otherState, { recursive: true });
  assert.equal(spawnSync(launcher, [join(otherState, 'granted')]).status, 0);
});

test('unconfined host grants bypass Loom Seatbelt for agy and claude while default grants keep it',
  { skip: process.platform !== 'darwin' || nestedSeatbeltLimited }, t => {
  const project = fixture(t);
  const temporary = fixture(t);
  for (const cli of ['agy', 'claude']) {
    const confinedTmp = join(temporary, `${cli}-confined`, 't');
    const unconfinedTmp = join(temporary, `${cli}-unconfined`, 't');
    mkdirSync(confinedTmp, { recursive: true });
    mkdirSync(unconfinedTmp, { recursive: true });
    const confinedRow = { cli, addr: `oar-${randomUUID()}`, cwd: project, hostGrant: { write: [] } };
    const unconfinedRow = { cli, addr: `oar-${randomUUID()}`, cwd: project, hostGrant: { write: [], unconfined: true } };
    const confinedLauncher = hostWriteBoundary(project, confinedRow, { TMPDIR: confinedTmp }, process.execPath);
    const unconfinedLauncher = hostWriteBoundary(project, unconfinedRow, { TMPDIR: unconfinedTmp }, process.execPath);
    assert.notEqual(confinedLauncher, process.execPath);
    assert.match(readFileSync(confinedLauncher, 'utf8'), /exec \/usr\/bin\/sandbox-exec -p /);
    assert.equal(unconfinedLauncher, process.execPath);
  }
  const codexTmp = join(temporary, 'codex-default', 't');
  mkdirSync(codexTmp, { recursive: true });
  const codexRow = { cli: 'codex', addr: `oar-${randomUUID()}`, cwd: project, hostGrant: { write: [] } };
  const codexLauncher = hostWriteBoundary(project, codexRow, { TMPDIR: codexTmp }, process.execPath);
  assert.match(readFileSync(codexLauncher, 'utf8'), /exec .*\/usr\/bin\/sandbox-exec.*deny file-read/s);
});

test('invariant [persistence] unconfined host grant persists unconfined flag and audit notices', t => {
  const project = fixture(t);
  let time = Date.now();
  const events = new Map();
  const open = () => hostGrants(project, { now: () => time, notify: (...incoming) => {
    for (const event of incoming) events.set(event.id, event);
  } });
  const row = { project, task: 'CELL-SRT', wave: 'W', addr: 'first' };
  const second = { ...row, addr: 'second' };
  const grant = open().grant(project, { target: row.task, reason: 'Nested srt test', ttlMs: 2000, uses: 1, wave: false, write: [], unconfined: true }, 'super');
  assert.equal(grant.unconfined, true);
  assert.equal(open().prepare(row, false).unconfined, true);
  open().reserve(row, false, grant.id);
  assert.equal(open().claim(row, false, grant.id).unconfined, true);
  assert.throws(() => open().reserve(second, false, grant.id), { code: 'host-grant-exhausted' });
  time += 2001;
  open().sweep();
  const notices = [...events.values()];
  for (const type of ['host-tier-grant', 'host-tier-used', 'host-tier-refused', 'host-tier-expired']) {
    const notice = notices.find(event => event.type === type);
    assert.ok(notice, `missing ${type}`);
    assert.equal(notice.unconfined, true);
    assert.match(notice.text, /unconfined/i);
  }
});
