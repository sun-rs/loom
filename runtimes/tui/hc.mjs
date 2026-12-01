import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { tuiVersionLabels, verifiedTuiVersions, versionWarnings } from '../../adapters/tui-version.mjs';
import { claudeApiEnvKeys, claudeNetworkEnvKeys } from '../../adapters/claude/launch.mjs';

import { closeTerminal, launchTerminal } from '../../lib/agent-session/lib/lifecycle.mjs';

export const exec = promisify(execFile);

export async function startPane(command, cwd, argv, {
  name = `loom-tui-${randomUUID().replaceAll('-', '').slice(0, 20)}`, env = {}, unset = [], provider = argv[0],
  nativeCommand = argv[0], placementLabels = {},
} = {}) {
  if (provider === 'claude') {
    unset = unset.filter(key => !claudeNetworkEnvKeys.includes(key));
    env = Object.fromEntries(Object.entries(env).filter(([key]) => !claudeNetworkEnvKeys.includes(key)));
  }
  // A task's inherited HC_TERMINAL_ID would wrap submitted text in a sender tag.
  const call = async (verb, ...args) => {
    let stdout;
    try {
      ({ stdout } = await exec('/usr/bin/env', ['-u', 'HC_TERMINAL_ID', command, verb, '--json', ...args], {
        timeout: 5_000, maxBuffer: 4 * 1024 * 1024,
      }));
    } catch (error) {
      let kind;
      try { kind = JSON.parse(error.stderr).error.kind; } catch { /* No structured hc refusal. */ }
      if (kind === 'not_found' && verb === 'get') return null;
      throw Object.assign(new Error(`hc ${verb} failed (${kind ?? error.code ?? error.signal ?? 'transport error'})`), { kind });
    }
    return JSON.parse(stdout);
  };

  const launchEnv = Object.hasOwn(verifiedTuiVersions, provider) && process.env.PATH && !unset.includes('PATH')
    ? { PATH: process.env.PATH, ...env } : env;
  const processArgs = [
    ...unset.flatMap(key => ['-u', key]), ...Object.entries(launchEnv).filter(([, value]) => value != null)
      .map(([key, value]) => `${key}=${value}`),
  ];
  const omitted = new Set(provider === 'claude' ? [...unset, ...claudeApiEnvKeys] : unset);
  const probeEnv = Object.fromEntries([process.env, launchEnv].flatMap(source => Object.keys(source)
    .filter(key => !omitted.has(key) && source[key] != null).map(key => [key, source[key]])));
  const labels = { ...await tuiVersionLabels(provider, nativeCommand, { cwd, env: probeEnv }), ...placementLabels };
  const started = await launchTerminal(call, {
    argv: ['/usr/bin/env', ...processArgs, ...argv], cwd, name, labels, launchLabel: 'loom.launch',
  });

  const { address } = started;
  function checkOwner(state) {
    if (!state) return state;
    if (state.address !== address || state.name !== name || state.cwd && state.cwd !== (started.cwd ?? cwd) ||
        started.created_ms != null && state.created_ms !== started.created_ms ||
        state.state === 'live' && started.pid != null && state.pid !== started.pid) {
      throw Object.assign(new Error(`hc pane identity changed for ${address}`), { code: 'PANE_CHANGED' });
    }
    return state;
  }
  const status = async () => checkOwner(await call('get', address));
  return {
    address,
    status,
    warnings: versionWarnings(labels),
    async screen() {
      const frame = await call('read', '--lines', '0', address);
      if (typeof frame.text !== 'string') throw new Error('hc read did not return screen text');
      return frame;
    },
    kill: () => closeTerminal(call, status),
  };
}
