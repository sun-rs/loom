import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workerExecutableLog } from '../daemon/worker-executables.mjs';
import { hostToolDenial } from './host-tool-guard.mjs';

const guard = { LOOM_HOST_GUARD: '1', LOOM_HOST_EXPIRES: '9999999999999' };
const deny = command => hostToolDenial('exec_command', { command }, guard);
const absoluteRequired = 'Use a resolved absolute path for native CLIs';

test('host guard allows provider names and paths passed as arguments', () => {
  for (const command of [
    'LOOM_BIN="$LOOM_BIN" /opt/homebrew/bin/node /fixture/run-eval.mjs --cli codex --rounds 2',
    'node cli/loom.mjs accounts list --cli codex,agy,opencode',
    '/bin/realpath /fixture/bin/codex "$LOOM_BIN"',
    'printf "%s\n" "paragraph; codex && (agy)"',
    "printf %s '$(opencode run fixture)'",
    'printf %s codex | node run-eval.mjs --cli agy',
    'command -v codex',
    'node run-eval.mjs --cli codex # agy -p prompt',
    "node --input-type=module <<'JS'\nconst tools = 'codex; agy';\nconst quoted = '$(codex)';\nJS",
    'printf %s "$((codex + 1))"',
    ['/opt/homebrew/bin/node', 'run-eval.mjs', '--cli', 'codex'],
  ]) assert.equal(deny(command), undefined, JSON.stringify(command));
});

test('host guard requires absolute paths at each native executable position', () => {
  for (const command of [
    'codex exec fixture', 'agy -p fixture', 'opencode run fixture', 'claude -p fixture',
    'node run-eval.mjs --cli codex | agy -p fixture',
    'true && codex exec fixture', 'false || opencode run fixture', 'true; codex exec fixture',
    '(codex exec fixture)', '(true; (agy -p fixture))', 'true\nagy -p fixture',
    'env X=Y codex exec fixture', 'X="test value" /usr/bin/env -i X=Y command -- agy -p fixture',
    'exec -- codex exec fixture', 'command co"dex" exec fixture', 'co\\dex exec fixture',
    'command -p \'codex\' exec fixture', 'exec -a fixture codex exec fixture',
    '2>/dev/null codex exec fixture', 'if true; then agy -p fixture; fi',
    'printf %s "$(codex exec fixture)"', '/bin/sh -c "(codex exec fixture)"',
    'cat <<EOF\n$(codex exec fixture)\nEOF', 'cat <(codex exec fixture)',
    ['codex', 'exec', 'fixture'], ['/bin/sh', '-lc', 'true; codex exec fixture'],
  ]) assert.equal(deny(command), absoluteRequired, JSON.stringify(command));
});

test('host guard leaves expiration, protected input and egress checks in force', () => {
  assert.equal(hostToolDenial('exec_command', { command: 'true' }, { ...guard, LOOM_HOST_EXPIRES: '0' }), 'The host grant expired');
  assert.equal(deny('printf %s /fixture/.ssh'), 'The host grant excludes credentials, protected trees and unrelated runtimes');
  assert.equal(deny('cat ~/.loom-activity/project/store/snapshot'), 'The host grant excludes private activity storage');
  assert.equal(deny('curl https://example.invalid'), 'Use the allowed provider transport for host egress');
});

test('both host grants deny changes to project metadata and preserve reads and notes writes', t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'loom-guard-metadata-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const workdir = join(root, 'worktree');
  const metadata = join(project, '.project');
  const target = join(metadata, 'outside-probe.txt');
  const source = join(workdir, 'probe.txt');
  const notes = join(metadata, 'notes', 'probe.txt');
  const edit = ['/usr/bin/sed', '-i', ...(process.platform === 'darwin' ? [''] : []), 's/probe/sample/g'];
  for (const unconfined of [false, true]) {
    const env = { ...guard, LOOM_HOST_PROJECT: project, ...(unconfined && { LOOM_HOST_UNCONFINED: '1' }) };
    const shell = command => hostToolDenial('exec_command', { command, workdir }, env);
    for (const command of [
      `printf %s probe > '${target}'`, ['touch', target], `cd '${project}' && touch .project/outside-probe.txt`,
      'touch "$LOOM_PROJECT/.project/notes-backup/probe.txt"', `mv '${target}' '${workdir}/probe.txt'`,
      ['/usr/bin/sort', '-o', target, source], ['/usr/bin/sort', '-T', metadata, source], [...edit, target],
    ]) assert.match(shell(command) ?? '', /outside \.project\/notes/, JSON.stringify(command));
    assert.match(hostToolDenial('apply_patch', { patch: `*** Add File: ${target}\n+probe` }, env) ?? '', /outside \.project\/notes/);
    for (const command of [
      `cat '${target}'`, `cp '${target}' '${workdir}/probe.txt'`, `touch '${metadata}/notes/probe.txt'`,
      ['/usr/bin/sort', '-u', target], ['/usr/bin/sort', '-o', source, target],
      ['/usr/bin/sed', '-n', '1,2p', target], `sed -n '/^fixture$/p' '${target}'`, [...edit, notes],
      'printf %s probe > ./probe.txt', `touch '${root}/probe.txt'`,
    ]) assert.equal(shell(command), undefined, JSON.stringify(command));
  }
});

test('host guard denies sed when its program cannot be checked from the tool request', () => {
  const env = { ...guard, LOOM_HOST_PROJECT: '/fixture/project' };
  const command = ['/usr/bin/sed', '-f', '/fixture/worktree/transform.sed', '/fixture/worktree/input.txt'];
  assert.match(hostToolDenial('exec_command', { command }, env) ?? '', /outside \.project\/notes/);
});

test('host guard checks and records only the executed canonical provider path', t => {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-guard-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const addr = 'loom-00000000-0000-4000-8000-000000000001';
  const env = { ...guard, LOOM_HOST_PROJECT: project, LOOM_HOST_ADDR: addr };
  const executable = join(project, 'codex');
  const alias = join(project, 'agy');
  writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  symlinkSync(executable, alias);
  assert.equal(hostToolDenial('exec_command', { command: `env X=Y '${executable}' exec --cli '${alias}'` }, env), undefined);
  assert.equal(hostToolDenial('exec_command', { command: `'${alias}' -p fixture` }, env), 'Use the canonical native CLI path');
  const rows = readFileSync(workerExecutableLog(project, addr), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(({ cli, path, operation }) => [cli, path, operation]), [['codex', executable, 'tool']]);
});

test('invariant [egress] host Worker admits only canonical project-bound hc reads', t => {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-guard-hc-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const hc = join(project, 'herdr-core');
  writeFileSync(hc, `#!/bin/sh
[ "$1 $2" = "get --json" ] || exit 2
case "$3" in t1) space=s1 ;; t2) space=s2 ;; *) exit 2 ;; esac
printf '{"address":"%s","labels":{"herdr.space":"%s"}}\\n' "$3" "$space"
`, { mode: 0o700 });
  const alias = join(project, 'core-alias');
  symlinkSync(hc, alias);
  const env = { ...guard, LOOM_HOST_PROJECT: project, LOOM_PROJECT: project, LOOM_WORKER_HC_BIN: hc, LOOM_WORKER_HC_SPACE: 's1' };
  const ls = `${hc} ls --label herdr.space=s1`;
  const commands = [ls, `${hc} events --json --label herdr.space=s1`, `${hc} get t1`, [hc, 'read', 't1', '--lines', '12']];
  for (const command of commands) assert.equal(hostToolDenial('exec_command', { command }, env), undefined);
  assert.ok(hostToolDenial('exec_command', { command: `${hc} send t1 test` }, env));
  for (const command of [
    'hc get t1', `${alias} get t1`, `${hc} ls`, `${hc} ls --label herdr.space=s2`, `${hc} events --doc '*'`,
    `${hc} get t2`, `${hc} read remote/t1`, `${hc} get`, `${hc} read t1 --unexpected`,
    ...['send', 'interrupt', 'keys', 'run', 'label', 'file', 'attach'].map(verb => `${hc} ${verb} t1`),
    `${ls} && true`, `${ls} > output`, `echo $(${ls})`, `'/bin/sh' -c "${ls}"`,
    `${hc} r'e'ad t1`, `env HOME=/tmp ${ls}`, ['hc', 'send', 't1', 'test'],
  ]) assert.ok(hostToolDenial('exec_command', { command }, env), JSON.stringify(command));
  assert.ok(hostToolDenial('exec_command', { command: ls }, { ...env, LOOM_PROJECT: '/other-project' }));
  assert.equal(hostToolDenial('exec_command', { command: ls }, { ...env, LOOM_HOST_EXPIRES: '0' }), 'The host grant expired');
});
