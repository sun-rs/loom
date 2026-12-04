import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openHist } from '@loom/cube';
import { appP1Candidate, createLoomApp } from '@loom/app-roles/orchestrator';
import { researchSandbox } from '../src/worker-sandbox.ts';

test('managed research Worker may read the Git target and write only its card artifacts', {
  skip: process.platform !== 'darwin', timeout: 8000,
}, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-research-'));
  const cwd = join(dir, 'target'), artifacts = join(dir, "card's artifacts");
  const runtime = join(dir, 'runtime');
  mkdirSync(runtime);
  mkdirSync(cwd);
  mkdirSync(artifacts);
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, env: {}, encoding: 'utf8' }).trim();
  git('init', '-q', '--initial-branch=fixture');
  const target = join(cwd, 'tracked');
  writeFileSync(target, 'original');
  git('add', 'tracked');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'original');
  assert.throws(() => researchSandbox(cwd, dir, runtime), /outside the target/);
  assert.throws(() => researchSandbox(cwd, join(cwd, '.git'), runtime), /outside the target/);
  const hardlink = join(artifacts, 'hardlink');
  linkSync(target, hardlink);
  assert.throws(() => researchSandbox(cwd, artifacts, runtime), /hard-linked file/);
  unlinkSync(hardlink);
  symlinkSync(target, join(artifacts, 'symlink'));

  const executable = join(dir, 'fake-codex');
  writeFileSync(executable, `#!/bin/sh
set -eu
artifacts="$(dirname "$PWD")/card's artifacts"
test "$(cat tracked)" = original
if (printf bad > tracked) 2>/dev/null; then exit 91; fi
if (printf bad > .git/config) 2>/dev/null; then exit 92; fi
if (printf bad > "$artifacts/symlink") 2>/dev/null; then exit 93; fi
if ln tracked "$artifacts/new-hardlink" 2>/dev/null; then exit 94; fi
if (printf bad > ../outside) 2>/dev/null; then exit 95; fi
printf ok > "$artifacts/evidence"
exec '${process.execPath}' --input-type=module -e '
  import { createInterface } from "node:readline";
  import { writeFileSync } from "node:fs";
  const thread = { id: "research-fixture", status: { type: "idle" } };
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    let result;
    if (method === "initialize") result = { userAgent: "codex/0.173.0", codexHome: process.env.CODEX_HOME };
    if (method === "thread/start") result = { thread, model: "fixture", reasoningEffort: "low" };
    if (method === "turn/start") {
      writeFileSync(process.env.CODEX_HOME + "/prompt", params.input[0].text);
      result = { turn: { id: "fixture-turn", status: "inProgress", items: [] } };
    }
    if (id !== undefined) console.log(JSON.stringify({ id, result: result ?? {} }));
  }'
`, { mode: 0o700 });
  const project = 'research', charterSha256 = 'b'.repeat(64);
  const history = openHist(':memory:');
  const app = createLoomApp({ project, history, delivery: { db: ':memory:' }, currentCharterSha256: () => charterSha256,
    approval: { project, candidate: appP1Candidate, charterSha256, readOnlyResearch: {
      runtimeDir: runtime, executable: { command: executable, version: '0.173.0' },
    } },
  });
  t.after(async () => { try { await app.close(); } finally { history.close(); rmSync(dir, { recursive: true, force: true }); } });
  const { id: runId } = app.core.createRun({ objective: 'Read-only fixture' });
  const slot = { id: 'research', role: 'worker', runId } as const;
  await assert.rejects(app.roles.start(slot, () => assert.fail('custom opener invoked')), /fixed card/);
  const wrong = app.core.createTask({ runId, spec: 'A different task' });
  const task = app.core.createTask({ runId, spec: `${JSON.stringify({ card: 1, cwd, base: git('rev-parse', 'HEAD'), writePaths: [artifacts] })}\n{}` });
  const caller = await app.roles.start(slot, { taskId: task.id });
  await app.coordinator.tick(runId);
  for (let attempt = 0; attempt < 150 && app.core.getDispatchContext(task.id)?.status !== 'dispatched'; attempt++) {
    await delay(10, undefined, { signal: t.signal });
  }
  assert.equal(app.core.getDispatchContext(task.id)?.status, 'dispatched');
  assert.equal(app.core.getDispatchContext(task.id)?.process_incarnation, caller.key.openId);
  assert.equal(app.core.getDispatchContext(wrong.id), undefined);
  assert.equal(readFileSync(target, 'utf8'), 'original');
  assert.equal(readFileSync(join(artifacts, 'evidence'), 'utf8'), 'ok');
  assert.ok(readFileSync(join(runtime, task.id, 'prompt'), 'utf8').includes('[loom-role:worker]'));
  assert.equal(existsSync(join(artifacts, 'prompt')), false);
  assert.equal(existsSync(join(dir, 'outside')), false);
});
