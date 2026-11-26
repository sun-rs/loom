import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { headlessEvent } = JSON.parse(
  readFileSync(new URL('../adapters/accounts/fixtures/claude-passive.json', import.meta.url), 'utf8'),
);
const loomEntry = fileURLToPath(new URL('../bin/loom', import.meta.url));

function stubUnusedRuntimes(project) {
  // Keep loomd's real session tracking. Only the provider launch, Codex
  // classifiers, and TUI dependency are unreachable with the injected session.
  const modules = {
    '@botiverse/oar': 'oar.mjs',
    '@xterm/headless': 'xterm.mjs',
  };
  const unexpected = 'throw new Error("Unexpected runtime call in Claude wiring test")';
  writeFileSync(join(project, 'oar.mjs'), `
    export const antigravityRuntime = {}, claudeRuntime = {}, codexRuntime = {}, opencodeRuntime = {};
    export const appRequestKind = () => { ${unexpected}; };
    export const createRuntimeRegistry = () => ({ require() { ${unexpected}; } });
  `);
  writeFileSync(join(project, 'xterm.mjs'), `export default { Terminal: class { constructor() { ${unexpected}; } } };`);
  const codex = join(project, 'runtimes', 'codex');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(project, 'package.json'), '{"type":"module"}');
  writeFileSync(join(codex, 'failure.js'), `export function codexFailure() { ${unexpected}; }`);
  writeFileSync(join(codex, 'refusal.js'), `export function codexControlRefusal() { ${unexpected}; }`);
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!Object.hasOwn(modules, specifier)) return nextResolve(specifier, context);
      return { url: pathToFileURL(join(project, modules[specifier])).href, shortCircuit: true };
    },
  });
}

test('loomd ingests a Claude headless event, persists it, and loom accounts reads it offline', async t => {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'loom-acct-wiring-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, '.project'));
  writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({ preferred: [], deny: [] }));
  const transcript = join(project, 'session.jsonl');
  writeFileSync(transcript, '');
  const path = join(project, '.project', 'loomd', 'accounts.json');

  const tools = join(project, 'bin');
  mkdirSync(tools);
  symlinkSync('/usr/bin/git', join(tools, 'git'));
  const env = {
    HOME: project,
    XDG_CONFIG_HOME: project,
    PATH: tools,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    LOOM_DESKTOP_NOTIFY: '0',
    LOOM_HERDR_LAYOUT: '0',
  };
  // This test file runs in its own Node test process. Isolate loomd's
  // in-process startup too, including native callers of getenv.
  const hooks = stubUnusedRuntimes(project);
  const priorEnv = { ...process.env };
  for (const key of Object.keys(priorEnv)) delete process.env[key];
  Object.assign(process.env, env);
  try {
    const { createSupervisor } = await import('./supervisor.mjs');
    const records = [];
    let onFrame;
    const daemon = createSupervisor(project, {
      report: () => {},
      externalNotification: async () => {},
      now: () => Date.parse(headlessEvent.timestamp),
      sessionOptions: {
        open: async row => {
          assert.equal(row.cli, 'claude');
          return {
            id: headlessEvent.session_id,
            nativeSessionFile: async () => transcript,
            status: () => ({ value: { kind: 'idle' } }),
            events: () => () => {},
            records: () => records,
            rawEvents(observer) {
              onFrame = observer;
              return () => { onFrame = undefined; };
            },
          };
        },
      },
    });
    await daemon.handle('spawn', {
      role: 'leader', cli: 'claude', mode: 'headless', model: 'model', effort: 'high',
      cwd: project, project, prompt: 'Observe recorded rate-limit data',
    });

    const readSnapshots = () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).snapshots : [];
    assert.deepEqual(readSnapshots(), [], 'no provider evidence has reached loomd yet');

    const frame = {
      kind: 'frame',
      sessionId: headlessEvent.session_id,
      agentPath: [],
      seq: 0,
      receivedAt: Date.parse(headlessEvent.timestamp),
      body: { type: headlessEvent.type, native: headlessEvent, events: [] },
    };
    records.push(frame);
    assert.equal(typeof onFrame, 'function', 'loomd must subscribe to raw Claude frames');
    await onFrame(frame);

    const snapshots = readSnapshots();
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].source, 'claude-headless');
    assert.equal(snapshots[0].used_percent, 87);
  } finally {
    hooks.deregister();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, priorEnv);
  }

  // No RPC server is started. The CLI must open the snapshot produced above.
  const accounts = (...args) => execFileSync(process.execPath, [loomEntry, 'accounts', '--project', project, ...args], {
    cwd: project, env: { ...env, PATH: '' }, encoding: 'utf8', timeout: 10_000,
  });
  const data = JSON.parse(accounts('--json'));
  assert.equal(data.accounts.length, 1);
  assert.equal(data.accounts[0].cli, 'claude');
  assert.equal(data.accounts[0].windows.length, 1);
  const [window] = data.accounts[0].windows;
  assert.equal(window.kind, '5h');
  assert.equal(window.usedPercent, 87);
  assert.equal(window.resetsAt, headlessEvent.rate_limit_info.resetsAt);
  assert.equal(window.observedAt, headlessEvent.timestamp);
  assert.equal(window.source, 'claude-headless');
  assert.match(accounts(), /claude[^\r\n]*87%/i);
});
