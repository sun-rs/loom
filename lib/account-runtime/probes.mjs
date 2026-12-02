import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { resolveCliExecutable, resolveClaudeExecutable, resolveNativeExecutable } from '../../daemon/executables.mjs';
import { claudeSlotEnvironment, requireClaudeSlotDirectory } from '../accounts/claude.mjs';
import { agyLoginEnvironment } from '../../daemon/worker-environment.mjs';
import { claudeNetworkEnvKeys } from '../../adapters/claude/launch.mjs';
import { RefreshFailure } from '../agent-accounts/daemon/account-refresh/process.mjs';
import { readCodexFrames, runCommand } from './process.mjs';

const envKeys = {
  deepseek: ['DEEPSEEK_API_KEY'],
  'kimi-open': ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  'kimi-code': ['KIMI_CODE_API_KEY'],
};
const endpoints = {
  deepseek: 'https://api.deepseek.com/user/balance',
  'kimi-open': 'https://api.moonshot.ai/v1/users/me/balance',
  'kimi-code': 'https://api.kimi.com/coding/v1/usages',
};
const envKey = (cli, env) => envKeys[cli].map(name => bearer(env[name])).find(Boolean);
const bearer = value => typeof value === 'string' && /^[\w.~+/-]+=*$/.test(value.trim()) ? value.trim() : null;
export const configuredApiKeyProviders = env => Object.keys(envKeys).filter(cli => envKey(cli, env));
const exec = promisify(execFile);

async function readKeychain(service, { signal }) {
  if (process.platform !== 'darwin') return null;
  const { stdout } = await exec('/usr/bin/security', ['find-generic-password', '-s', service, '-a', 'loom', '-w'],
    { env: { HOME: homedir() }, timeout: 5_000, maxBuffer: 8192, signal });
  return stdout;
}

const baseEnv = ['HOME', 'USER', 'PATH', 'TMPDIR', 'TMP', 'TEMP', 'TZ', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR'];

function probeEnv(cli, env, dir) {
  const keys = [...baseEnv, ...(cli === 'claude' ? claudeNetworkEnvKeys :
    cli === 'codex' ? ['CODEX_HOME'] : [])];
  const child = Object.fromEntries(keys.filter(key => typeof env[key] === 'string').map(key => [key, env[key]]));
  if (cli === 'agy') return { ...child, ...agyLoginEnvironment(dir), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  if (cli === 'codex' && dir) child.CODEX_HOME = dir;
  if (cli === 'claude') {
    const slot = claudeSlotEnvironment(dir ?? env.CLAUDE_CONFIG_DIR);
    Object.assign(child, Object.fromEntries(Object.entries(slot).filter(([, value]) => value !== null)),
      { DISABLE_AUTOUPDATER: '1', LC_ALL: 'C' });
  }
  if (cli === 'opencode' && dir) {
    for (const key of ['CONFIG', 'DATA', 'CACHE', 'STATE']) child['XDG_' + key + '_HOME'] = join(dir, key.toLowerCase());
  }
  return child;
}

export function probeAdapters(profiles, {
  env = process.env, executables, fetchImpl = globalThis.fetch, resolveApiKey = readKeychain, allowKeychain,
  runner, currentClaudeProfile,
} = {}) {
  const resolutions = {};
  for (const provider of ['codex', 'claude', 'agy', 'opencode']) {
    const selected = profiles.some(row => row.provider === provider);
    try {
      const entry = executables?.[provider];
      resolutions[provider] = !selected ? 'not-selected' :
        entry ? (provider === 'claude' ? resolveClaudeExecutable(entry, { env }) : resolveNativeExecutable(entry)) :
          resolveCliExecutable(provider, { env });
    } catch (error) {
      resolutions[provider] = error.code === 'ENOENT' ? 'not-found' :
        ['ccp-required', 'protected-executable'].includes(error.code) ? 'rejected' : 'invalid-cli-executable';
    }
  }
  const claudeDirectories = new Map();
  function assertClaudeProbeSlot(profile) {
    const { accountRef, configDir } = profile;
    let directory;
    try { directory = requireClaudeSlotDirectory(configDir); }
    catch { throw new RefreshFailure('error', 'invalid-account-directory'); }
    const prior = claudeDirectories.get(accountRef);
    const current = currentClaudeProfile ? currentClaudeProfile(accountRef) : profile;
    if (prior && prior !== directory || !current || current.configDir !== configDir ||
        current.expectedIdentity !== profile.expectedIdentity || current.expectedEmail !== profile.expectedEmail) {
      throw new RefreshFailure('error', 'account-mismatch');
    }
    claudeDirectories.set(accountRef, directory);
  }
  return {
    resolvedExecutables: resolutions,
    async runner(request) {
      const { provider, accountRef, signal, deadline, operation, args, requests } = request;
      const profile = profiles.find(row => row.provider === provider && row.accountRef === accountRef);
      const configDir = profile?.configDir;
      const registeredClaude = provider === 'claude' && profile?.registered;
      if (registeredClaude) assertClaudeProbeSlot(profile);
      let result;
      if (runner) {
        result = await runner(request);
      } else {
        const binary = resolutions[provider];
        if (!isAbsolute(binary)) throw new RefreshFailure('error', binary === 'not-found' ? 'cli-not-found' : 'invalid-cli-executable');
        if (provider === 'agy' && !isAbsolute(configDir ?? '') || provider === 'codex' && !configDir) {
          throw new RefreshFailure('not-signed-in', 'not-signed-in');
        }
        const options = { env: probeEnv(provider, env, configDir), deadline, signal };
        result = await (operation === 'app-server' ? readCodexFrames(binary, args, { ...options, expectedHome: configDir }, requests) :
          runCommand(binary, args, options));
      }
      // Preserve the usage reply for the module's billing guard. The subsequent
      // identity command checks the slot again before usage can be committed.
      if (registeredClaude && args[0] === 'auth') assertClaudeProbeSlot(profile);
      return result;
    },
    async transport({ provider, region, signal, method, redirect }) {
      let key = envKey(provider, env);
      if (!key && allowKeychain) {
        try { key = bearer(await resolveApiKey('loom-usage-' + provider, { signal })); }
        catch { /* A provider can be unconfigured. */ }
      }
      if (!key) throw new RefreshFailure('not-signed-in', 'no-credentials');
      const endpoint = region === 'cn' ? 'https://api.moonshot.cn/v1/users/me/balance' : endpoints[provider];
      const response = await fetchImpl(endpoint, { method, redirect, signal,
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' } });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return { status: response.status };
      }
      let body;
      try {
        body = JSON.parse(await response.text(), (_name, value) =>
          typeof value === 'string' && value.includes(key) || typeof value === 'number' && String(value) === key ? undefined : value);
      } catch {
        throw new RefreshFailure('error', 'invalid-response');
      }
      return { status: response.status, body,
        identity: { identity: createHash('sha256').update(JSON.stringify([provider, region, key])).digest('hex') } };
    },
  };
}
