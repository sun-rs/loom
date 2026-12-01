import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, shellQuote } from './system.mjs';
import { nativeResumeArgs } from './lifecycle.mjs';

export const CLIS = Object.freeze(['codex', 'claude', 'agy', 'opencode', 'kimi']);
export const CODEX_MODEL = 'gpt-6.2-sol';
export const CLAUDE = '/Users/sun/.local/bin/claude';
export const nativeClaudeVersionsPattern = /\/\.local\/share\/claude\/versions\/|\/claude\/versions\//i;
export const AGY_ACCOUNT = 'hevroncandler434';
export const DEFAULT_BINARIES = Object.freeze({
  hc: '/Users/sun/.local/bin/hc', herdr: '/Users/sun/.local/bin/herdr-app',
  codex: '/opt/homebrew/bin/codex', claude: CLAUDE, agy: '/Users/sun/.local/bin/agy',
  opencode: '/opt/homebrew/bin/opencode', kimi: '/opt/homebrew/bin/kimi',
});

export const runtimeName = Object.freeze({
  codex: 'codex', claude: 'claude', agy: 'antigravity', opencode: 'opencode', kimi: 'kimi',
});
export const quit = Object.freeze({ codex: '/exit', claude: '/exit', agy: '/quit', opencode: '/exit', kimi: '/exit' });
const probe = fileURLToPath(new URL('./native-evidence.mjs', import.meta.url));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const kimiSession = /^(?:session_)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function nativeId(cli, value) {
  const pattern = cli === 'opencode' ? /^ses_[A-Za-z0-9_-]{5,100}$/ : cli === 'kimi' ? kimiSession : uuid;
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

export function accountName(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._+@-]{0,127}$/i.test(value) ? value : null;
}

export function normalizedAgyAccount(account) {
  return typeof account === 'string' ? account.toLowerCase().replace(/@gmail\.com$/, '') : account;
}

export function bootstrapMarker(prompt) {
  return /^Reply with (AGENT-SESSION-ACCEPT-(?:[A-Z]+-)?OK) only\./.exec(prompt)?.[1];
}

export function modelFor(cli, model) {
  if (cli === 'codex') {
    if (model !== undefined && model !== CODEX_MODEL) throw fail('codex-model-forbidden', `Codex requires ${CODEX_MODEL}`);
    return CODEX_MODEL;
  }
  if (model != null && (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/() +@-]{0,127}$/.test(model))) {
    throw fail('invalid-model');
  }
  return model ?? (cli === 'agy' ? 'Gemini 4 Neon' : null);
}

export function effortFor(cli, effort) {
  if (effort == null) return null;
  if (typeof effort !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(effort)) throw fail('invalid-effort');
  if (cli === 'kimi') throw fail('effort-unsupported');
  return effort;
}

export function launchEnvironment(cli, binary, agyDataDir) {
  switch (cli) {
    case 'codex': return { OAR_CODEX_BIN: binary };
    case 'claude': return claudeEnvironment(CLAUDE);
    case 'agy': {
      const geminiHome = dirname(agyDataDir);
      const standardLayout = basename(agyDataDir) === 'antigravity-cli' && basename(geminiHome) === '.gemini';
      return {
        OAR_ANTIGRAVITY_BIN: binary, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
        ANTIGRAVITY_APP_DATA_DIR: agyDataDir, GEMINI_HOME: geminiHome,
        HOME: standardLayout ? dirname(geminiHome) : agyDataDir, AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      };
    }
    case 'opencode': return { OAR_OPENCODE_BIN: binary, OPENCODE_DISABLE_AUTOUPDATE: 'true' };
    case 'kimi': return {
      OAR_KIMI_BIN: binary,
      ...(process.env.KIMI_CODE_TRUST_WORKSPACE === '1' && { KIMI_CODE_TRUST_WORKSPACE: '1' }),
    };
  }
}

export function claudeEnvironment(entry) {
  return { OAR_CLAUDE_BIN: entry, CLAUDE_CODE_ENTRYPOINT: 'loom', CLAUDECODE: null, DISABLE_AUTOUPDATER: '1' };
}

export function codexStartHook(directory, identityOnly = false) {
  const command = [process.execPath, probe, identityOnly ? 'codex-id' : 'codex', join(directory, 'identity.json')].map(shellQuote).join(' ');
  const handler = { async: false, command, timeout: 3, type: 'command' };
  const hash = createHash('sha256').update(JSON.stringify({ event_name: 'session_start', hooks: [handler] })).digest('hex');
  return ['-c', `hooks.SessionStart=[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=3}]}]`,
    '-c', `hooks.state={"/<session-flags>/config.toml:session_start:0:0"={enabled=true,trusted_hash="sha256:${hash}"}}`];
}

export function tuiSpec(options, directory, openCodeEntry = []) {
  const { cli, binary, sessionId, cwd, model, effort, initialPrompt, agyDataDir } = options;
  const selected = cli === 'opencode' && model && effort ? `${model}#${effort}` : model;
  const modelArgs = selected ? ['--model', selected] : [];
  const environment = launchEnvironment(cli, binary, agyDataDir);
  const standaloneOpenCode = cli === 'opencode' && openCodeEntry.includes('--standalone');
  if (standaloneOpenCode && model) environment.OPENCODE_CONFIG_CONTENT = JSON.stringify({ model: selected });
  const env = Object.entries(environment).flatMap(([key, value]) => value === null ? ['-u', key] : []);
  const set = Object.entries(environment).filter(([, value]) => value !== null).map(([key, value]) => `${key}=${value}`);
  let args, plannedId;
  switch (cli) {
    case 'codex':
      args = ['--no-alt-screen', '--cd', cwd, '--ask-for-approval', 'never', '--sandbox', 'workspace-write',
        ...modelArgs, ...(effort ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : []),
        '-c', 'check_for_update_on_startup=false', '-c', 'features.memories=false',
        '-c', `projects={${JSON.stringify(cwd)}={trust_level="trusted"}}`, ...codexStartHook(directory),
        ...(sessionId ? nativeResumeArgs(cli, sessionId) : []), ...(initialPrompt ? ['--', initialPrompt] : [])];
      break;
    case 'claude':
      plannedId = sessionId ?? randomUUID();
      args = [...(sessionId ? nativeResumeArgs(cli, sessionId) : ['--session-id', plannedId]),
        '--prompt-suggestions', 'off', '--dangerously-skip-permissions',
        ...modelArgs, ...(effort ? ['--effort', effort] : []), ...(initialPrompt ? ['--', initialPrompt] : [])];
      break;
    case 'agy': {
      const statusLine = { type: 'command', command: [process.execPath, probe, 'agy', join(directory, 'identity.json')]
        .map(shellQuote).join(' ') };
      args = [...modelArgs, ...(effort ? ['--effort', effort] : []), '--mode', 'accept-edits', '--settings', JSON.stringify({ trustedWorkspaces: [cwd], statusLine }),
        ...(sessionId ? nativeResumeArgs(cli, sessionId) : []),
        ...(initialPrompt ? ['--prompt-interactive', initialPrompt] : [])];
      break;
    }
    case 'opencode':
      args = [...openCodeEntry, ...(standaloneOpenCode ? [] : modelArgs), ...(sessionId ? nativeResumeArgs(cli, sessionId) : []),
        ...(initialPrompt ? ['--prompt', initialPrompt] : [])];
      break;
    case 'kimi':
      args = [...modelArgs, ...(sessionId ? nativeResumeArgs(cli, sessionId) : [])];
      break;
  }
  return { argv: ['/usr/bin/env', ...env, ...set, binary, ...args], plannedId };
}

export function headlessOptions(options) {
  const { cli, binary, cwd, model, effort, sessionId, agyDataDir } = options;
  const env = { ...launchEnvironment(cli, binary, agyDataDir), HC_TERMINAL_ID: null };
  const launchArgs = cli === 'codex' ? [
    '-c', 'approval_policy="never"', '-c', 'sandbox_mode="workspace-write"',
    '-c', 'features.default_mode_request_user_input=false', '-c', 'features.memories=false',
    '-c', `projects={${JSON.stringify(cwd)}={trust_level="trusted"}}`,
  ] : cli === 'claude' ? ['--permission-prompts=none'] : cli === 'agy' ? ['--sandbox'] : [];
  const runtimeModel = cli === 'agy' && model === 'Gemini 4 Neon' ? 'gemini-4-neon' : model;
  return { cwd, ...(runtimeModel && { model: runtimeModel }), ...(effort && { effort }), env, launchArgs, ...(sessionId && { resume: sessionId }) };
}
