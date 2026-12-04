import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { researchSandbox } from '../../packages/app-roles/src/worker-sandbox.ts';
import { agyModel, workspace } from './config.mjs';
import { seniorLauncher } from './senior.mjs';

test('pilot project keeps the target checkout read-only for both DeepSeek roles and Worker', {
  skip: process.platform !== 'darwin',
}, t => {
  const root = realpathSync(mkdtempSync('/tmp/pilot-read-only-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'target'), runtime = join(root, 'runtime'), research = join(root, 'research');
  const tracked = join(target, 'tracked'), artifacts = join(research, 'evidence', 'card');
  const leaderCards = join(research, 'cards');
  for (const dir of [target, runtime, artifacts, leaderCards]) mkdirSync(dir, { recursive: true });
  execFileSync('/usr/bin/git', ['init', '-q', '--template=', '--initial-branch=fixture'], { cwd: target, env: {} });
  writeFileSync(tracked, 'original');
  const config = JSON.parse(readFileSync(new URL('./project.json', import.meta.url), 'utf8'));
  assert.match(agyModel, /\/deepseek\//);

  const probe = `set -eu
    test "$(/bin/cat "$1")" = original
    if (printf bad > "$1") 2>/dev/null; then exit 91; fi
    if (printf bad > "$2") 2>/dev/null; then exit 92; fi
    printf ok > "$3"
    printf ok > "$4"`;
  const args = (artifact, temporary) => ['-c', probe, 'fixture', tracked, join(target, '.git', 'config'), artifact, temporary];
  const senior = seniorLauncher(root, runtime, () => {}, AbortSignal.abort());
  const launcher = readFileSync(senior.options('leader', join(runtime, 'leader')).executable[0], 'utf8');
  const outputs = { leader: join(leaderCards, 'fixture.md'), auditor: join(research, 'AUDIT.md') };
  for (const [role, output] of Object.entries(outputs)) {
    assert.equal(config[role].permissionMode, 'dangerously-skip-permissions');
    const policy = launcher.split(`'${join(runtime, role)}') profile='`)[1]?.split("' ;;")[0];
    assert.ok(policy, role);
    const temporary = join(runtime, role + '-temp');
    execFileSync('/usr/bin/sandbox-exec', ['-p', policy.replaceAll(workspace, research), '/bin/sh', ...args(output, temporary)],
      { cwd: research, env: {} });
    assert.equal(readFileSync(output, 'utf8'), 'ok');
    assert.equal(readFileSync(temporary, 'utf8'), 'ok');
  }

  const [command, ...prefix] = researchSandbox(target, artifacts).prefix;
  const evidence = join(artifacts, 'worker-evidence'), temporary = join(artifacts, 'worker-temp');
  execFileSync(command, [...prefix, '/bin/sh', ...args(evidence, temporary)], { cwd: artifacts, env: {} });
  assert.equal(readFileSync(evidence, 'utf8'), 'ok');
  assert.equal(readFileSync(temporary, 'utf8'), 'ok');
  assert.equal(readFileSync(tracked, 'utf8'), 'original');
  assert.match(readFileSync(join(target, '.git', 'config'), 'utf8'), /\[core\]/);
});
