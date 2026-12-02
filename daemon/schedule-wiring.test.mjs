import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { projectFixture } from '../lib/cell/test-support/scheduling.mjs';

const secureStorageDir = 'CLAUDE_SECURESTORAGE_CONFIG_DIR';

function oarChildEnv(overrides) {
  const env = { ...process.env, ...overrides };
  for (const key of Object.keys(env)) if (env[key] === null) delete env[key];
  return env;
}

async function loadDaemon(root) {
  const oar = join(root, 'oar.mjs');
  const xterm = join(root, 'xterm.mjs');
  const tuiTransport = join(root, 'tui-transport.mjs');
  writeFileSync(oar, `
    export const antigravityRuntime = {}, claudeRuntime = {}, codexRuntime = {}, opencodeRuntime = {};
    export const appRequestKind = () => { throw new Error('Unexpected provider application request'); };
    export const createRuntimeRegistry = () => ({ require: () => ({
      installation: async ({ env }) => ({
        kind: 'available', command: env.OAR_CLAUDE_BIN ?? env.OAR_CODEX_BIN, version: '2.1.331', probeEnv: env,
      }),
      session: async (installation, options) => ({ ...options, probeEnv: installation.probeEnv }),
    }) });
  `);
  writeFileSync(xterm, 'export default { Terminal: class { constructor() { throw new Error("Unexpected TUI"); } } };');
  writeFileSync(tuiTransport, `
    export function absoluteCommand() { throw new Error('Unexpected TUI executable lookup'); }
    export async function openNativeTui({ name, env, unset }) {
      return { sessionId: 'fixture-tui', status: async () => ({ address: name, state: 'live',
        created_ms: Date.now(), status_ms: Date.now(), env, unset }) };
    }
  `);
  const codex = join(root, 'runtimes', 'codex');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(codex, 'failure.js'), 'export function codexFailure() { throw new Error("Unexpected classifier"); }');
  writeFileSync(join(codex, 'refusal.js'), 'export function codexControlRefusal() { throw new Error("Unexpected classifier"); }');
  const modules = { '@botiverse/oar': oar, '@xterm/headless': xterm };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '../runtimes/tui/transport.mjs' && context.parentURL === new URL('./tui.mjs', import.meta.url).href) {
        return { url: pathToFileURL(tuiTransport).href, shortCircuit: true };
      }
      return Object.hasOwn(modules, specifier)
        ? { url: pathToFileURL(modules[specifier]).href, shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });
  try {
    return { ...await import('./oar.mjs'), ...await import('./tui.mjs') };
  } finally {
    hooks.deregister();
  }
}

async function fixture(t) {
  const { project, root } = projectFixture(t);
  const home = join(root, 'home');
  const directory = join(root, 'isolated');
  const localBin = join(home, '.local', 'bin');
  const protectedBin = join(home, 'ccp', 'bin', 'claude-protected');
  mkdirSync(localBin, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'ccp', 'bin'), { recursive: true, mode: 0o700 });
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(protectedBin, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  symlinkSync(protectedBin, join(localBin, 'claude'));
  writeFileSync(join(project, '.project', 'policy.json'), '{"preferred":[],"deny":[]}');
  const original = { ...process.env };
  Object.assign(process.env, {
    HOME: home, LOOM_WORKER_TMP: root, TMPDIR: root, LOOM_DESKTOP_NOTIFY: '0', LOOM_HERDR_LAYOUT: '0',
    CLAUDE_CONFIG_DIR: home, [secureStorageDir]: home, LOOM_CLAUDE_BIN: join(localBin, 'claude'),
  });
  t.after(() => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, original);
  });
  const row = { addr: 'oar-' + randomUUID(), role: 'worker', cli: 'claude', cwd: project, model: 'model', effort: 'medium' };
  const account = { accountRef: 'isolated', configDir: directory };
  return { ...(await loadDaemon(root)), project, row, account, home };
}

test('bound Claude headless launch clears the inherited secure storage selector', async t => {
  const { openOar, project, row, account, home } = await fixture(t);
  const direct = await openOar(row, project, undefined, { account });
  const env = oarChildEnv(direct.env);
  assert.equal(env.CLAUDE_CONFIG_DIR, account.configDir);
  assert.ok(!Object.hasOwn(env, secureStorageDir));
  assert.ok(!Object.hasOwn(oarChildEnv(direct.probeEnv), secureStorageDir));
  assert.equal(process.env[secureStorageDir], home);
});

test('bound Claude TUI launch explicitly unsets the inherited secure storage selector', async t => {
  const { openTui, project, row, account, home } = await fixture(t);
  const { terminal } = await openTui({ account }, { ...row, role: 'leader', addr: 'loom-' + randomUUID() }, project);
  assert.equal(terminal.env.CLAUDE_CONFIG_DIR, account.configDir);
  assert.ok(terminal.unset.includes(secureStorageDir));
  assert.equal(process.env[secureStorageDir], home);
});
