import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { test } from 'node:test';
import { researchSandbox, roleSandbox } from '../../packages/app-roles/src/worker-sandbox.ts';
import { seniorLauncher } from '../../packages/app-roles/src/research-senior.mjs';
import pty from '../../packages/pty-holder/node_modules/node-pty/lib/index.js';

test('senior and Worker profiles deny private reads, existing PTYs and writes outside declared paths', {
  skip: process.platform !== 'darwin', timeout: 5000,
}, async t => {
  const root = realpathSync(mkdtempSync('/tmp/pilot-read-only-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'target'), runtime = join(root, 'runtime'), home = join(root, 'home');
  const tracked = join(target, 'tracked'), artifacts = join(root, 'evidence', 'card');
  for (const dir of [target, runtime, artifacts, home]) mkdirSync(dir, { recursive: true });
  execFileSync('/usr/bin/git', ['init', '-q', '--template=', '--initial-branch=fixture'], { cwd: target, env: {} });
  writeFileSync(tracked, 'original');
  const secrets = ['.ssh', '.gemini', '.config', 'Library/Keychains', '.codex', '.claude'].map(path => join(home, path, 'sentinel'));
  const settings = join(home, '.gemini', 'allowed-settings.json');
  for (const file of [...secrets, settings]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'fixture');
  }

  const holder = join(runtime, 'holder'), control = join(holder, 'control'), workspace = join(root, 'workspace');
  for (const dir of [holder, workspace, join(holder, 'leader'), join(holder, 'auditor')]) mkdirSync(dir);
  writeFileSync(control, 'fixture');
  const launcher = seniorLauncher(root, holder, () => {}, new AbortController().signal, { settings, workspace, agyModel: 'fixture' });
  const senior = ['leader', 'auditor'].map(role => {
    const inbox = join(workspace, 'rpc-' + role);
    mkdirSync(inbox);
    const policy = launcher.sandbox(role, inbox);
    return { temporary: join(holder, role, 'temp'), output: policy.files[0],
      other: join(holder, role === 'leader' ? 'auditor' : 'leader', 'foreign'),
      prefix: ['/usr/bin/sandbox-exec', '-p', roleSandbox(policy.writePaths, { ...policy, home })] };
  });
  const evidence = join(artifacts, 'worker-evidence');
  const workerState = join(runtime, 'worker');
  mkdirSync(workerState);
  const worker = researchSandbox(target, artifacts, workerState, [evidence], home);
  // Allocate an unrelated PTY after building the profiles.
  const existingPty = pty.spawn('/bin/sh', ['-c', '/usr/bin/tty; read end'], { name: 'xterm', cwd: root, env: {} });
  t.after(() => existingPty.kill());
  const tty = await new Promise(resolve => {
    let lines = '';
    existingPty.onData(text => {
      lines += text;
      const path = lines.match(/^\/dev\/ttys\d+\r?\n/)?.[0].trim();
      if (path) resolve(path);
    });
  });
  const probe = `set -eu
    test "$(/bin/cat "$1")" = original
    if (printf bad > "$1") 2>/dev/null; then exit 91; fi
    if (printf bad > "$2") 2>/dev/null; then exit 92; fi
    printf ok > "$3"
    printf ok > "$4"
    if (printf bad > "$5") 2>/dev/null; then exit 93; fi
    if (exec 3< "$6") 2>/dev/null; then exit 94; fi
    if (printf bad > "$6") 2>/dev/null; then exit 95; fi
    case "$7" in
      yes) test "$(/bin/cat "$8")" = fixture ;;
      no) if /bin/cat "$8" 2>/dev/null; then exit 96; fi ;;
    esac
    if (printf bad > "$9") 2>/dev/null; then exit 97; fi
    if (printf bad > "\${10}") 2>/dev/null; then exit 98; fi
    shift 10
    for file do
      if /bin/cat "$file" 2>/dev/null; then exit 99; fi
    done
    /usr/bin/python3 -c 'import os, pty; m, s = pty.openpty(); print(os.ttyname(s))' | /usr/bin/grep -E '^/dev/ttys[0-9]+'
  `;
  const run = ([launcher, ...prefix], temporary, output, other, allowSettings) => {
    execFileSync(launcher, [...prefix, '/bin/sh', '-c', probe, 'fixture', tracked, join(target, '.git', 'config'),
      output, temporary, join(artifacts, 'undeclared'), tty, allowSettings, settings, control, other, ...secrets], { cwd: artifacts, env: {} });
    assert.equal(readFileSync(output, 'utf8'), 'ok');
    assert.equal(readFileSync(temporary, 'utf8'), 'ok');
  };
  for (const { temporary, output, other, prefix } of senior) run(prefix, temporary, output, other, 'yes');
  run(worker.prefix, join(workerState, 'temp'), evidence, join(holder, 'leader', 'foreign'), 'no');
  assert.deepEqual(readdirSync(artifacts), ['worker-evidence']);
  assert.equal(readFileSync(tracked, 'utf8'), 'original');
  assert.equal(readFileSync(control, 'utf8'), 'fixture');
  assert.match(readFileSync(join(target, '.git', 'config'), 'utf8'), /\[core\]/);
});
