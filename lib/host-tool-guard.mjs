import { execFileSync } from 'node:child_process';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { inDirectory } from '../cli/project.mjs';
import { nativeClaudeVersionsPattern } from '../daemon/claude-ccp.mjs';
import { resolveClaudeExecutable, resolveNativeExecutable } from '../daemon/executables.mjs';
import { canonicalWritePath, cardHostToolAllowed } from '../daemon/host-grants.mjs';
import { recordWorkerExecutable } from '../daemon/worker-executables.mjs';
import { activityStorage } from './activity-paths.mjs';
import { literalShellArgv, shellExecutables, visitShellInvocations } from './shell-executables.mjs';

const readCommands = /^(?:cat|head|tail|wc|ls|stat|file|du|diff|cmp|grep|rg|readlink|realpath|test|\[|true|false|pwd|which|shasum|sha256sum|echo|printf)$/;
const copyCommands = /^(?:cp|install|ln|rsync)$/;
export const hostMetadataDenial = 'The host grant excludes writes to project metadata outside .project/notes';

function writesProjectMetadata(name, input, command, project, cwd, env) {
  const canonical = path => {
    try { return canonicalWritePath(path); }
    catch { return undefined; }
  };
  const metadata = join(project, '.project');
  const roots = [...new Set([metadata, canonical(metadata)].filter(Boolean))];
  const contains = (root, path) => inDirectory(root.toLowerCase(), path.toLowerCase());
  const pathFor = (base, path) => {
    const values = { LOOM_PROJECT: project, LOOM_HOST_PROJECT: project, PWD: base, HOME: env.HOME, TMPDIR: env.TMPDIR };
    const expanded = path.replace(/^~(?=\/|$)/, values.HOME ?? '~').replace(/\$(?:\{(\w+)\}|(\w+))/g,
      (raw, braces, bare) => values[braces ?? bare] ?? raw);
    return isAbsolute(expanded) ? expanded : `${base}/${expanded}`;
  };
  const requestedCwd = input?.workdir ?? input?.cwd;
  const base = pathFor(cwd, typeof requestedCwd === 'string' ? requestedCwd : '.');
  const blocked = (directory, target, tree = false) => {
    if (typeof target !== 'string' || !target) return false;
    const path = pathFor(directory, target);
    return [resolve(path), canonical(path)].some(candidate => candidate && roots.some(root =>
      contains(root, candidate) && !inDirectory(join(root, 'notes'), candidate) || tree && contains(candidate, root)));
  };
  if (/apply_patch/i.test(name ?? '')) {
    const patch = command ?? input?.patch;
    return typeof patch === 'string' && Array.from(patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm))
      .some(match => blocked(base, match[1]));
  }
  if (command === undefined && /write|edit|replace|patch|delete|remove|rename|move|create/i.test(name ?? '')) {
    return ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'AbsolutePath', 'source', 'destination']
      .some(field => blocked(base, input?.[field]));
  }
  const directories = new Map();
  function scopeDirectory(scope) {
    if (!scope) return base;
    if (!directories.has(scope)) directories.set(scope, pathFor(scopeDirectory(scope.parent), scope.directory ?? '.'));
    return directories.get(scope);
  }
  let denied = false;
  visitShellInvocations(command, ({ argv, redirects, scope, directory, shellOperands }) => {
    if (denied) return;
    const scopeCwd = scopeDirectory(scope);
    if (redirects.some(({ target, write }) => write && blocked(scopeCwd, target))) { denied = true; return; }
    const active = pathFor(scopeCwd, directory ?? '.');
    const [executable = '', ...args] = argv;
    const verb = basename(executable);
    if (verb === 'cd' || verb === 'pushd') directories.set(scope, pathFor(active, args[0] ?? env.HOME ?? '.'));
    else if (shellOperands) denied = shellOperands.some(arg => blocked(active, arg));
    else if (copyCommands.test(verb)) {
      const index = args.findIndex(arg => arg === '-t' || arg === '--target-directory');
      const directoryOption = args.find(arg => arg.startsWith('--target-directory='));
      const destination = directoryOption?.slice('--target-directory='.length) ?? (index < 0 ? args.at(-1) : args[index + 1]);
      denied = (verb === 'install' && args.includes('-d') ? args : [destination]).some(arg => blocked(active, arg));
    } else if (verb && !readCommands.test(verb) && !(verb === 'sed' && !args.some(arg => /^-i|^--in-place|^w\s/.test(arg)))) {
      const tree = /^(?:rm|rmdir|mv)$/.test(verb) || args.includes('-R');
      denied = blocked(active, '.') || args.some(arg =>
        !arg.startsWith('if=') && blocked(active, arg.replace(/^(?:--[\w-]+|of)=/, ''), tree));
    }
  });
  return denied;
}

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

export function hostToolDenial(name, input, env = process.env, cwd = process.cwd()) {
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
  const command = typeof input === 'string' || Array.isArray(input) ? input : input?.command ?? input?.cmd ?? input?.CommandLine;
  if (typeof command === 'string' && networkCommand.test(command)) return 'Use the allowed provider transport for host egress';
  if (isAbsolute(env.LOOM_HOST_PROJECT ?? '') && writesProjectMetadata(name, input, command, env.LOOM_HOST_PROJECT, cwd, env)) {
    return hostMetadataDenial;
  }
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
