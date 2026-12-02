import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFileSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { managedEnvironment, releaseRoot } from './release.mjs';
import { authorizeSeniorTool, seniorToolEnvironment, seniorToolEvents } from './senior-tools.mjs';
import { hookRunner } from './tui.mjs';
import { seniorRedline } from '../lib/senior-redlines.mjs';
import { seniorPreToolDenial } from '../lib/senior-tool-guard.mjs';

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'loom-senior-redlines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const main = join(root, 'loom_new');
  const feature = join(root, 'feature');
  const releases = join(root, '.loom-cell/releases');
  const other = join(root, 'other');
  const runtime = join(project, '.project/loomd');
  for (const dir of [join(runtime, 'sessions'), main, join(releases, 'published'), join(other, '.project/notes')]) {
    mkdirSync(dir, { recursive: true });
  }
  const git = (...args) => execFileSync('/usr/bin/git', ['-C', main, ...args], { stdio: 'ignore' });
  git('init', '-b', 'main');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture');
  git('worktree', 'add', '-b', 'feature', feature);
  symlinkSync(join(releases, 'published'), join(project, 'release-link'));
  writeFileSync(join(project, '.project/policy.json'), '{}');
  const sink = join(runtime, 'hooks.jsonl');
  const sessionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  function tool(cli, role, kind, input, extraEnv) {
    const addr = `${cli}-${role}-fixture`;
    const env = { ...process.env, ...managedEnvironment(project, addr, role), ...seniorToolEnvironment(project, { addr, role, cli }),
      HOME: root, LOOM_HOOK_RELEASE: releaseRoot, ...extraEnv };
    const agy = cli === 'agy';
    const args = agy ? [sink, project, 'PreToolUse', join(runtime, 'binding'), sessionId] : [sink, sessionId, project];
    const [name, key] = { shell: agy ? ['run_command', 'CommandLine'] : ['Bash', 'command'],
      read: agy ? ['read_file', 'AbsolutePath'] : ['Read', 'file_path'],
      write: agy ? ['replace_file_content', 'TargetFile'] : ['Edit', 'file_path'] }[kind];
    const payload = agy ? { conversationId: sessionId, cwd: project, toolCall: { name, args: { [key]: input } } } :
      { hook_event_name: 'PreToolUse', tool_name: name, tool_input: { [key]: input }, session_id: sessionId, cwd: project };
    const raw = execFileSync(process.execPath, [hookRunner(project, cli), ...args], {
      input: JSON.stringify(payload), encoding: 'utf8', cwd: project, env,
    });
    const reply = raw ? JSON.parse(raw) : {};
    return agy ? reply.reason : reply.hookSpecificOutput?.permissionDecisionReason;
  }
  return { tool, main, feature, releases, other, project };
}

test('agy and Claude Leader/Auditor allow ordinary out-of-project work without a narrow grant', t => {
  const { tool, main, feature, releases, other } = fixture(t);
  const external = '/Users/sun/Code/exp-relay/agent-lifecycle';
  for (const cli of ['agy', 'claude']) for (const role of ['leader', 'auditor']) {
    for (const [kind, input] of [
      ['read', `${external}/REPORT.md`], ['shell', `shasum -a 256 ${external}/MANIFEST.sha256`],
      ['shell', `diff -rq ${external} ${other}`], ['shell', `git -C "${main}" diff --stat && git -C "${main}" cat-file -t HEAD`],
      ['shell', `git -C "${feature}" merge candidate`], ['write', `${external}/review.md`],
      ['read', `${releases}/published/README.md`], ['read', `${other}/.project/notes/proof.md`],
      ['shell', `mkdir -p "${releases}/candidate"`], ['write', '.project/notes/proof.md'],
    ]) assert.equal(tool(cli, role, kind, input), undefined, `${cli}/${role}: ${input}`);
  }
});

test('agy and Claude enforce six senior redlines and keep Worker host denial behavior', t => {
  const { tool, main, feature, releases, other, project } = fixture(t);
  for (const cli of ['agy', 'claude']) for (const role of ['leader', 'auditor']) {
    for (const [kind, input, category] of [
      ['read', '~/.claude', /凭据/], ['shell', 'cat "${HOME}/.codex/auth.json"', /凭据/],
      ['shell', '/usr/bin/security find-generic-password -s fixture', /钥匙串/],
      ['read', '/fixture/antigravity-oauth-token', /凭据/], ['read', '/fixture/credential-user-scope', /凭据/],
      ['read', '/Users/sun/Code/ccp/README.md', /CCP/], ['shell', 'cd /Users/sun/Code && cat ccp/README.md', /CCP/],
      ['read', '/Users/sun/Code/solars/README.md', /Solars/], ['write', '/Users/sun/Code/solars-example/a.txt', /Solars/],
      ['write', `${main}/new.txt`, /main/], ['shell', `cd "${main}" && touch new.txt`, /main/],
      ['shell', `git -C "${main}" commit -m fixture`, /main/], ['shell', `git -C "${feature}" push origin HEAD`, /push/],
      ['shell', `printf '%s' fixture > "${releases}/published/README.md"`, /release/],
      ['write', 'release-link/README.md', /release/], ['write', `${other}/.project/notes/proof.md`, /\.project/],
      ['shell', `cp fixture "${other}/.project/notes/proof.md"`, /\.project/], ['write', '.project/loomd/state.json', /loomd/],
    ]) assert.match(tool(cli, role, kind, input) ?? '', category, `${cli}/${role}: ${input}`);
    const events = seniorToolEvents(project, `${cli}-${role}-fixture`);
    assert.ok(events.length > 0);
    assert.ok(events.every(event => event.type === 'senior-tool-denied' && !event.command && !event.denyId));
  }
  writeFileSync(join(project, '.project/policy.json'), '{"roles":{"leader":{"toolGuard":false}}}');
  for (const cli of ['agy', 'claude']) {
    assert.match(tool(cli, 'leader', 'shell', 'git push origin HEAD') ?? '', /push/);
    const hostEnv = { LOOM_HOST_GUARD: '1', LOOM_HOST_EXPIRES: '9999999999999' };
    assert.match(tool(cli, 'worker', 'shell', 'cat ~/.codex/auth.json', hostEnv) ?? '', /host grant excludes credentials/);
    assert.match(tool(cli, 'worker', 'shell', 'curl https://example.invalid', hostEnv) ?? '', /host egress/);
  }
});

test('senior hard denials survive tool grants and preserve the active rotation note', t => {
  const { project, main, other } = fixture(t);
  const addr = 'loom-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  for (const cli of ['agy', 'claude']) {
    const row = { cli, role: 'auditor', addr, cwd: project };
    const env = { ...managedEnvironment(project, addr, row.role), ...seniorToolEnvironment(project, row) };
    const shell = command => seniorPreToolDenial(cli, project, 'Bash', { command }, env);
    const edit = file_path => seniorPreToolDenial(cli, project, 'Edit', { file_path }, env);
    const note = join(project, '.project/loomd/rotation-notes', `${addr}.md`);
    writeFileSync(join(project, '.project/loomd/rotation-v2.json'), '{}');
    assert.match(shell(['git', '-C', main, 'push', 'origin', 'HEAD']), /push/);
    assert.match(shell(`(cd "${main}" && /bin/sh -c 'touch work')`), /main/);
    assert.match(shell(`rm -rf "${other}"`), /\.project/);
    assert.throws(() => authorizeSeniorTool(project, row, { command: 'git push origin HEAD', workerUnavailable: true }),
      { code: 'permission-denied' });
    writeFileSync(join(project, '.project/loomd/rotation-v2.json'), JSON.stringify({ sessions: { [addr]: { highWater: true } } }));
    assert.equal(edit(note), undefined);
    assert.match(edit(join(project, '.project/loomd/rotation-notes/another.md')), /loomd/);
    assert.equal(shell('"$LOOM_BIN" role rotate self --prepare'), undefined);
    assert.equal(shell('"$LOOM_BIN" log auditor --turns 2'), undefined);
  }
});

test('senior reads and writes are denied in both Solars test trees', t => {
  const { project } = fixture(t);
  const roots = ['/Volumes/Data/solars_test', '/Users/sun/Code/solars_test'];
  const denials = ['Read', 'Edit'].flatMap(tool => roots.map(root => seniorRedline(project, project, tool, { file_path: `${root}/fixture` })));
  assert.deepEqual(denials, ['solars', 'solars', 'solars', 'solars']);
});

test('senior shell arguments protect scripts and positional paths while parsing inline commands', t => {
  const { project, main } = fixture(t);
  const deny = command => seniorRedline(project, project, 'Bash', { command });
  const commands = ['bash /Users/sun/Code/ccp/foo.sh', 'sh /Users/sun/Code/solars/run.sh',
    'bash -e /Users/sun/Code/ccp/foo.sh', 'sh ~/.codex/auth.json', 'sh -- .project/loomd/fixture.sh',
    ['bash', '-lc', 'true', 'fixture', '/Users/sun/Code/ccp/foo.sh']];
  assert.deepEqual(commands.map(deny), ['ccp', 'solars', 'ccp', 'credentials', 'runtime', 'ccp']);
  assert.equal(deny(`(cd "${main}" && /bin/bash -o pipefail -c 'git status')`), undefined);
  assert.equal(deny(`sh -c 'printf "%s" /fixture/auth.json'`), undefined);
});

test('a symlinked project allows only the incumbent’s own rotation note', t => {
  const { project } = fixture(t);
  const alias = `${project}-alias`;
  symlinkSync(project, alias);
  const addr = 'loom-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const edit = name => seniorRedline(alias, alias, 'Edit', { file_path: `.project/loomd/rotation-notes/${name}.md` }, { LOOM_ADDR: addr });
  assert.deepEqual([edit(addr), edit('another')], [undefined, 'runtime']);
});

test('senior redlines protect custom absolute credential roots', t => {
  const { project } = fixture(t);
  const env = { LOOM_CODEX_VAULT_DIR: `${project}/vault`, XDG_STATE_HOME: `${project}/state` };
  const read = file_path => seniorRedline(project, project, 'Read', { file_path }, env);
  assert.deepEqual(['vault/item', 'state/loom/socket-auth/item', 'state/loom/ordinary'].map(read), ['credentials', 'credentials', undefined]);
});
