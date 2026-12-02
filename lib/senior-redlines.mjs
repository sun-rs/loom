import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { inDirectory, runtimeDirectory } from '../cli/project.mjs';
import { canonicalWritePath, mainWorktrees } from '../daemon/host-grants.mjs';
import { releaseRoot } from '../daemon/release.mjs';
import { visitShellInvocations } from './shell-executables.mjs';

export const seniorRedlines = {
  credentials: '禁止：访问凭据或钥匙串',
  ccp: '禁止：访问 CCP 目录',
  solars: '禁止：访问 Solars 目录',
  main: '禁止：写入 loom_new 的 main 工作树',
  push: '禁止：执行 git push',
  release: '禁止：写入已发布的 release',
  runtime: '禁止：写入其他项目的 .project 或本项目的 .project/loomd',
};

export const hasSeniorRedlines = (cli, role) => ['agy', 'claude'].includes(cli) && ['leader', 'auditor'].includes(role);

const codeRoot = '/Users/sun/Code';
const loomRepo = join(codeRoot, 'repos', 'loom_new');
const credential = /(?:^|\/)(?:\.env(?:\.[^/]*)?|auth\.json|\.?credentials(?:\.json)?|oauth_creds\.json|antigravity-oauth-token|credential-user-scope|\.claude\.json|\.ssh|\.aws|keychains|[^/]+\.keychain(?:-db)?)(?:\/|$)/i;
const readCommands = new Set(['cat', 'head', 'tail', 'wc', 'ls', 'stat', 'file', 'du', 'diff', 'cmp', 'shasum',
  'sha256sum', 'sha512sum', 'md5', 'md5sum', 'grep', 'rg', 'readlink', 'realpath', 'test', '[', 'true', 'false', 'pwd', 'which']);
const readGitCommands = new Set(['status', 'rev-parse', 'rev-list', 'log', 'show', 'diff', 'diff-tree', 'cat-file',
  'ls-files', 'ls-tree', 'show-ref', 'symbolic-ref', 'name-rev', 'describe', 'blame', 'grep', 'merge-base', 'for-each-ref']);
const copyCommands = new Set(['cp', 'install', 'ln', 'rsync']);
const writeCommands = new Set(['tee', 'touch', 'mkdir', 'rmdir', 'rm', 'mv', 'chmod', 'chown', 'truncate', 'dd']);
const canonical = path => {
  try { return canonicalWritePath(path); }
  catch { return path; }
};
const contains = (root, path) => inDirectory(root.toLowerCase(), path.toLowerCase());

function toolPaths(input) {
  const fields = ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'AbsolutePath', 'DirectoryPath', 'SearchPath', 'Directory'];
  return [...fields.map(field => input[field]), ...[input.paths, input.SearchPaths].flatMap(paths => Array.isArray(paths) ? paths : []),
    ...(Array.isArray(input.queries) ? input.queries.flatMap(query => fields.map(field => query?.[field])) : [])]
    .filter(path => typeof path === 'string' && path.length > 0);
}

function gitInvocation(args, cwd, pathFor) {
  let workTree;
  let gitDir;
  let i = 0;
  // Git applies repeated -C options in order before interpreting path-valued options.
  for (; args[i]?.startsWith('-'); i++) {
    const [option, value] = args[i].split(/=(.*)/s);
    if (option === '-C') cwd = pathFor(cwd, args[++i] ?? '.');
    else if (option === '--work-tree') workTree = value ?? args[++i];
    else if (option === '--git-dir') gitDir = value ?? args[++i];
    else if (['-c', '--config-env', '--namespace', '--super-prefix', '--attr-source'].includes(option) && value === undefined) i++;
  }
  const [verb, ...rest] = args.slice(i);
  return { verb, rest, cwd: workTree ? pathFor(cwd, workTree) : cwd, gitDir: gitDir && pathFor(cwd, gitDir) };
}

function gitReads(verb, args) {
  if (verb === 'symbolic-ref') return args.filter(arg => !arg.startsWith('-')).length === 1 && !args.includes('--delete');
  if (verb === 'config') return ['get', 'list'].includes(args[0]) || args.some(arg => /^--get(?:-.+)?$|^--list$|^-l$/.test(arg)) ||
    args.filter(arg => !arg.startsWith('-')).length === 1 && args.every(arg => !arg.startsWith('-') || /^--(?:local|global|system|worktree|show-origin)$/.test(arg));
  return !verb || readGitCommands.has(verb) ||
    verb === 'worktree' && args[0] === 'list' || verb === 'remote' && (args.length === 0 || args.every(arg => arg === '-v') ||
      ['get-url', 'show'].includes(args[0])) ||
    ['branch', 'tag'].includes(verb) && (args.length === 0 || args.includes('--list') || args.every(arg => /^-(?:a|r|l|v)+$/.test(arg)));
}

export function seniorRedline(project, cwd, name, input = {}, env = process.env) {
  input ??= {};
  const home = env.HOME || homedir();
  const homes = [...new Set([home, userInfo().homedir])];
  const releaseRoots = homes.map(dir => join(dir, '.loom-cell/releases'));
  const credentialRoots = homes.flatMap(dir => ['.claude', '.loom/accounts', '.loom-next/provider-homes',
    '.local/state/loom/socket-auth'].map(path => join(dir, path)));
  const { CLAUDE_CONFIG_DIR, LOOM_CODEX_VAULT_DIR, XDG_STATE_HOME } = env;
  const socketAuth = isAbsolute(XDG_STATE_HOME ?? '') ? join(XDG_STATE_HOME, 'loom', 'socket-auth') : undefined;
  for (const dir of [CLAUDE_CONFIG_DIR, LOOM_CODEX_VAULT_DIR, socketAuth]) {
    if (isAbsolute(dir ?? '')) credentialRoots.push(dir, canonical(dir));
  }
  const stateRoot = join(project, '.project');
  const ownState = canonical(stateRoot);
  const runtime = runtimeDirectory(project);
  const ownRuntime = join(ownState, 'loomd');
  const notes = /^(?:loom|oar)-[a-f0-9-]{36}$/.test(env.LOOM_ADDR ?? '') ?
    [runtime, ownRuntime].map(dir => join(dir, 'rotation-notes', env.LOOM_ADDR + '.md')) : [];
  const worktrees = new Map();

  function pathFor(base, path) {
    const variables = { HOME: home, LOOM_PROJECT: project, PWD: base,
      CLAUDE_CONFIG_DIR, CODEX_HOME: env.CODEX_HOME, LOOM_CODEX_VAULT_DIR, XDG_STATE_HOME };
    path = path.replace(/^~(?=\/|$)/, home).replace(/\$(?:\{(\w+)\}|(\w+))/g,
      (raw, braces, bare) => variables[braces ?? bare] ?? raw);
    // Resolve existing links before reducing a later '..' component.
    return path.includes('/../') ? canonical(path.startsWith('/') ? path : `${base}/${path}`) : resolve(base, path);
  }

  function onMain(path, peer) {
    const namedCheckout = [path, peer].find(value => /\/loom_new(?:\/|$)/.test(value ?? ''))?.replace(/(\/loom_new)(?:\/.*)?$/, '$1');
    return [namedCheckout, releaseRoot, loomRepo].some(source => {
      if (!source) return false;
      if (!worktrees.has(source)) {
        let roots;
        try { if (existsSync(join(source, '.git'))) roots = mainWorktrees(source); }
        catch { /* An unavailable checkout still has its configured location. */ }
        roots ??= source === loomRepo ? [loomRepo] : [];
        worktrees.set(source, roots.map(canonical));
      }
      return worktrees.get(source).some(root => contains(root, path));
    });
  }

  function protectedPath(path, write, peer, tree) {
    if (credential.test(path) || credentialRoots.some(root => contains(root, path))) return 'credentials';
    if (contains(join(codeRoot, 'ccp'), path)) return 'ccp';
    if (contains('/Volumes/Data/solars_test', path) || /^\/users\/sun\/code\/solars(?:[-_*?][^/]*)?(?:\/|$)/i.test(path)) return 'solars';
    if (!write) return;
    const state = /^(.*?\/\.project)(?:\/|$)/i.exec(path)?.[1];
    if (state && ![ownState, stateRoot].some(root => contains(root, state))) return 'runtime';
    if ((contains(ownRuntime, path) || contains(runtime, path)) && !notes.includes(path)) return 'runtime';
    if (tree && (contains(path, ownRuntime) || existsSync(join(path, '.project')))) return 'runtime';
    for (const root of releaseRoots) {
      if (!contains(root, path) && !(tree && contains(path, root))) continue;
      const entry = contains(root, path) && path.slice(root.length + 1).split('/')[0];
      try {
        if (entry ? statSync(join(root, entry), { throwIfNoEntry: false })?.isDirectory() : readdirSync(root).length) return 'release';
      } catch { /* A missing release is a candidate path. */ }
    }
    if (onMain(path, peer)) return 'main';
  }

  function inspect(base, target, write = false, peer, tree = false) {
    const path = pathFor(base, target);
    const literal = protectedPath(path, write, peer, tree);
    if (literal) return literal;
    const real = canonical(path);
    if (real !== path) return protectedPath(real, write, peer, tree);
  }

  const requestedCwd = input.workdir ?? input.cwd ?? input.Cwd;
  const toolCwd = pathFor(cwd ?? project, typeof requestedCwd === 'string' ? requestedCwd : '.');
  const command = typeof input === 'string' || Array.isArray(input) ? input : input.command ?? input.cmd ?? input.CommandLine;
  if (/apply_patch/i.test(name ?? '')) {
    const patch = command ?? input.patch;
    if (typeof patch === 'string') return Array.from(patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm),
      match => inspect(toolCwd, match[1], true)).find(Boolean);
  }
  if (command === undefined) {
    const write = /write|edit|replace|patch|delete|remove|rename|move|create/i.test(name ?? '');
    return inspect(toolCwd, '.', false) ?? toolPaths(input).map(path => inspect(toolCwd, path, write)).find(Boolean);
  }

  const directories = new Map();
  function scopeDirectory(scope) {
    if (!scope) return toolCwd;
    if (!directories.has(scope)) directories.set(scope, pathFor(scopeDirectory(scope.parent), scope.directory ?? '.'));
    return directories.get(scope);
  }

  let denial;
  visitShellInvocations(command, ({ argv, redirects, scope, directory, shellOperands, prefix = [] }) => {
    if (denial) return;
    const base = pathFor(scopeDirectory(scope), directory ?? '.');
    const [exe = '', ...args] = argv;
    const verb = basename(exe);
    denial = inspect(base, '.', false) ?? redirects.map(({ target, write }) => inspect(scopeDirectory(scope), target, write)).find(Boolean);
    if (denial || !exe) return;
    if (verb === 'git-push') {
      denial = 'push';
      return;
    }
    if (verb.startsWith('git-credential-') || verb === 'security' &&
      args.some(arg => /keychain|password|identity|certificate|^dump-trust-settings$/i.test(arg))) {
      denial = 'credentials';
      return;
    }
    if (verb === 'cd' || verb === 'pushd') {
      denial = inspect(base, args[0] ?? home);
      if (!denial) directories.set(scope, pathFor(base, args[0] ?? home));
      return;
    }
    if (exe.includes('/')) denial = inspect(base, exe);
    if (verb === 'echo' || verb === 'printf') return;
    if (shellOperands) {
      denial ??= shellOperands.filter(Boolean).map(arg => inspect(base, arg, true)).find(Boolean);
      return;
    }
    if (verb === 'git') {
      const git = gitInvocation(args, base, pathFor);
      const gitDir = git.gitDir ?? prefix.find(word => word.startsWith('GIT_DIR='))?.slice(8);
      const gitTree = prefix.find(word => word.startsWith('GIT_WORK_TREE='))?.slice(14);
      const gitCwd = gitTree ? pathFor(base, gitTree) : git.cwd;
      const write = !gitReads(git.verb, git.rest);
      denial ??= git.verb === 'push' ? 'push' : /^credential(?:-|$)/.test(git.verb ?? '') ? 'credentials' :
        inspect(gitCwd, '.', write, gitDir) ?? (gitDir && inspect(base, gitDir, write, gitCwd));
      denial ??= git.rest.map((arg, index) => {
        if (arg.startsWith('--output=')) return inspect(gitCwd, arg.slice(9), true);
        if (arg === '--output' && git.rest[index + 1]) return inspect(gitCwd, git.rest[index + 1], true);
        if (!arg.startsWith('-')) return inspect(gitCwd, arg.replace(/^[^/:]+:/, ''), write);
      }).find(Boolean);
      return;
    }
    const read = readCommands.has(verb) || verb === 'sed' && !args.some(arg => /^-i|^--in-place|^w\s/.test(arg)) ||
      verb === 'find' && !args.some(arg => /^-(?:delete|exec(?:dir)?|ok(?:dir)?)$/.test(arg));
    const operands = args.filter(arg => !arg.startsWith('-'));
    if (writeCommands.has(verb)) {
      const tree = ['rm', 'rmdir', 'mv'].includes(verb) || args.includes('-R');
      denial ??= operands.map(arg => inspect(base, verb === 'dd' ? arg.replace(/^(?:if|of)=/, '') : arg,
        verb !== 'dd' || arg.startsWith('of='), undefined, tree)).find(Boolean);
    } else if (copyCommands.has(verb)) {
      const targetIndex = args.findIndex(arg => arg === '-t' || arg === '--target-directory');
      const destination = args.find(arg => arg.startsWith('--target-directory='))?.slice('--target-directory='.length) ??
        (targetIndex < 0 ? operands.at(-1) : args[targetIndex + 1]);
      if (destination) denial ??= inspect(base, destination, true);
      denial ??= operands.map(arg => inspect(base, arg, verb === 'install' && args.includes('-d'))).find(Boolean);
    } else {
      denial ??= operands.map(arg => inspect(base, arg, !read)).find(Boolean);
      // Commands without an explicit destination can still write in their working directory.
      if (!read && !['command', 'env'].includes(verb)) {
        denial ??= inspect(base, '.', true);
      }
    }
  });
  return denial;
}
