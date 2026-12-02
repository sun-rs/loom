import { execFileSync } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import { nativeClaudeVersionsPattern } from '../daemon/claude-ccp.mjs';
import { resolveClaudeExecutable, resolveNativeExecutable } from '../daemon/executables.mjs';
import { cardHostToolAllowed } from '../daemon/host-grants.mjs';
import { recordWorkerExecutable } from '../daemon/worker-executables.mjs';
import { activityStorage } from './activity-paths.mjs';
import { literalShellArgv, shellExecutables } from './shell-executables.mjs';

const protectedInput = /(?:^|[^\w.-])(?:ccp|solars(?:_test)?|\.env(?:\.[\w-]+)?|auth\.json|\.?credentials\.json|oauth_creds\.json|antigravity-oauth-token|Keychains|\.ssh|\.aws)(?=$|[^\w.-])/i;
const providerCommand = /^(?:codex|claude|agy|opencode)$/i;
const networkCommand = /(?:^|[\s;&|()])(?:["'])?(?:[^\s;&|()"']*\/)?(?:curl|wget|ssh|scp|sftp|nc|ncat|telnet|osascript)(?:["'])?(?=\s|[;&|()]|$)/i;
const hcCommand = /(?:^|[\s;&|()])(?:["'])?(?:[^\s;&|()"']*\/)?(?:hc|herdr-core)(?:["'])?(?=\s|[;&|()]|$)|\bLOOM_(?:WORKER_)?HC_BIN\b/i;
const hcExecutable = /^(?:hc|herdr-core)$/i;

function invokesHc(candidate, binary) {
  if (candidate === binary || hcExecutable.test(basename(candidate))) return true;
  if (!binary || !isAbsolute(candidate)) return false;
  try { return resolveNativeExecutable(candidate) === binary; }
  catch { return false; }
}

function scopedHcRead(command, env) {
  const { LOOM_WORKER_HC_BIN: binary, LOOM_WORKER_HC_SPACE: space, LOOM_HOST_PROJECT: project } = env;
  const invocation = literalShellArgv(command);
  if (!invocation || invocation[0] !== binary || !isAbsolute(binary ?? '') || !isAbsolute(project ?? '') ||
      project !== env.LOOM_PROJECT || !space || !env.LOOM_HOST_CARD_GRANT && !Number.isFinite(Number(env.LOOM_HOST_EXPIRES))) return false;
  const [, verb, ...argv] = invocation;
  const args = argv.filter(arg => arg !== '--json' && (verb !== 'ls' || arg !== '--all'));
  try {
    if (resolveNativeExecutable(binary) !== binary) return false;
    if (verb === 'ls' || verb === 'events') {
      return args.length === 2 && args[0] === '--label' && args[1] === `herdr.space=${space}`;
    }
    if (verb !== 'get' && verb !== 'read') return false;
    const lines = verb === 'read' ? args.indexOf('--lines') : -1;
    if (lines >= 0) {
      if (!/^\d+$/.test(args[lines + 1] ?? '')) return false;
      args.splice(lines, 2);
    }
    const [terminal] = args;
    if (args.length !== 1 || !/^t[0-9a-z]+$/.test(terminal)) return false;
    const result = JSON.parse(execFileSync(binary, ['get', '--json', terminal], {
      encoding: 'utf8', env, timeout: 2000, maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    }));
    return result.address === terminal && result.labels?.['herdr.space'] === space;
  } catch { return false; }
}

export function hostToolDenial(name, input, env = process.env) {
  if (env.LOOM_HOST_GUARD !== '1') return;
  if (env.LOOM_HOST_CARD_GRANT ? !cardHostToolAllowed(env.LOOM_HOST_PROJECT, env.LOOM_HOST_CARD_GRANT, env.LOOM_HOST_ADDR) :
    Date.now() >= Number(env.LOOM_HOST_EXPIRES)) return 'The host grant expired';
  const data = typeof input === 'string' ? input : JSON.stringify(input ?? {});
  if (activityStorage().aliases.some(path => data.includes(path)) || /(?:^|[\s/"'])\.loom-activity(?:[/\s"']|$)/.test(data)) {
    return 'The host grant excludes private activity storage';
  }
  if (protectedInput.test(data)) return 'The host grant excludes credentials, protected trees and unrelated runtimes';
  if (/^(?:WebFetch|WebSearch|web_fetch|web_search|subagent|spawn_agent|mcp__)/i.test(name ?? '')) {
    return 'This host grant does not authorize external tools or delegation';
  }
  const command = typeof input === 'string' ? input : input?.command ?? input?.cmd ?? input?.CommandLine;
  if (typeof command === 'string' && networkCommand.test(command)) return 'Use the allowed provider transport for host egress';
  const candidates = shellExecutables(command);
  if ((typeof command === 'string' && hcCommand.test(command)) ||
      candidates.some(path => invokesHc(path, env.LOOM_WORKER_HC_BIN))) {
    if (!scopedHcRead(command, env)) return 'Use a canonical hc read scoped to this project or send through loomd';
    return;
  }
  const binaries = [];
  for (const candidate of candidates) {
    if (nativeClaudeVersionsPattern.test(candidate)) return 'Claude must be launched through the CCP entry';
    const cli = basename(candidate);
    if (!providerCommand.test(cli)) continue;
    if (!isAbsolute(candidate)) return 'Use a resolved absolute path for native CLIs';
    const normalizedCli = cli.toLowerCase();
    try {
      const path = normalizedCli === 'claude' ? resolveClaudeExecutable(candidate, { env }) : resolveNativeExecutable(candidate);
      if (path !== candidate) return normalizedCli === 'claude' ? 'Use the configured CCP Claude entry path' : 'Use the canonical native CLI path';
      binaries.push({ cli: normalizedCli, path });
    } catch { return normalizedCli === 'claude' ? 'Claude must be launched through the CCP entry' : 'This native CLI path is unavailable or protected'; }
  }
  for (const { cli, path } of binaries) {
    recordWorkerExecutable(env.LOOM_HOST_PROJECT, { addr: env.LOOM_HOST_ADDR, cli }, path, 'tool');
  }
}
