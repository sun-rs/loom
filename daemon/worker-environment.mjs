import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { inDirectory, socketPath } from '../cli/project.mjs';
import { readProjectAccountsConfig } from '../cli/policy.mjs';
import { claudeSlotEnvironment, requireClaudeSlotDirectory } from '../lib/accounts/claude.mjs';
import { activeAccount, selectedClaudeAccount } from '../lib/accounts/profiles.mjs';
import { assertNotSharedCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { codexUserHomes } from '../lib/accounts/codex-vault/codex-home.mjs';
import { readText, writeState } from './io.mjs';
import { registerTestFixture } from './test-fixtures.mjs';
import { projectHcScope } from './herdr-layout.mjs';
import { activityStorage } from '../lib/activity-paths.mjs';
import { activitySeatbeltRules } from './activity-boundary.mjs';

const workerAddress = /^(?:oar|loom)-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const gitOverrides = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE'];

export const codexNoApproval = ['-c', 'approval_policy="never"'];
export const codexNoQuestions = ['-c', 'features.default_mode_request_user_input=false'];

export async function workerHcEnvironment(project) {
  const scope = await projectHcScope(project);
  return scope ? { LOOM_WORKER_HC_BIN: scope.binary, LOOM_WORKER_HC_SPACE: scope.space } : {};
}

function privateDirectory(path, fixture = false) {
  let created = false;
  try { mkdirSync(path, { mode: 0o700 }); created = true; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const node = lstatSync(path);
  if (!node.isDirectory() || node.uid !== process.getuid() || (node.mode & 0o077) || realpathSync(path) !== path) {
    throw new Error('Worker environment directory must be private');
  }
  if (fixture && created) registerTestFixture(path);
  return path;
}

export function workerTemporary(row) {
  if (row.role !== 'worker') return {};
  const id = workerAddress.exec(row.addr)?.[1];
  if (!id) throw new Error('Invalid worker address');
  // Keep the temp prefix short enough for a Unix-domain socket pathname.
  const parent = process.env.LOOM_WORKER_TMP;
  const root = privateDirectory(parent && inDirectory(parent, row.cwd) ?
    join(parent, `w-${id.replaceAll('-', '').slice(0, 24)}`) : join(realpathSync('/tmp'), `lw-${id}`), Boolean(process.env.LOOM_TEST_FIXTURE_ROOT));
  return { root, tmp: privateDirectory(join(root, 't')), parent };
}

export function workerEnvironment(row) {
  if (row.role !== 'worker') return {};
  const { root, tmp, parent } = workerTemporary(row);
  const workerHome = privateDirectory(join(root, 'h'));
  const gitConfig = join(workerHome, '.gitconfig');
  // Retain only the commit identity normally found through the launcher HOME.
  // A worktree's own config still takes precedence.
  if (!lstatSync(gitConfig, { throwIfNoEntry: false })) {
    const identity = ['user.name', 'user.email'].flatMap(key => {
      const value = git(row.cwd, 'config', '--global', '--get', key);
      return value ? [`\t${key.slice(5)} = ${quote(value)}`] : [];
    });
    try {
      writeFileSync(gitConfig, ['[user]', ...identity, ''].join('\n'), { flag: 'wx', mode: 0o600 });
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  // Zsh uses TMPPREFIX for heredocs, independently of TMPDIR.
  return { HOME: workerHome, TMPDIR: tmp, TMP: tmp, TEMP: tmp, LOOM_WORKER_TMP: parent ?? tmp,
    TMPPREFIX: join(tmp, 'zsh'), ZDOTDIR: workerHome,
    GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false',
    XDG_CONFIG_HOME: privateDirectory(join(workerHome, 'config')), XDG_CACHE_HOME: privateDirectory(join(workerHome, 'cache')),
    XDG_DATA_HOME: privateDirectory(join(workerHome, 'data')), XDG_STATE_HOME: privateDirectory(join(workerHome, 'state')),
    XDG_RUNTIME_DIR: tmp };
}

export function workerProviderEnvironment(row) {
  if (row.role !== 'worker') return {};
  if (row.cli === 'agy') return agyLoginEnvironment(row.accountDir);
  const nativeHome = {
    codex: ['CODEX_HOME', '.codex'],
    claude: ['CLAUDE_CONFIG_DIR', '.claude'],
  }[row.cli];
  return nativeHome ? { [nativeHome[0]]: process.env[nativeHome[0]] || join(homedir(), nativeHome[1]) } : {};
}


export function agyLoginEnvironment(accountDir) {
  if (typeof accountDir !== 'string' || !isAbsolute(accountDir) || /[\x00-\x1f\x7f]/.test(accountDir)) {
    throw new CommandError('invalid-account-directory', 'agy 账号目录必须是显式配置的绝对路径');
  }
  const dir = resolve(accountDir);
  const geminiHome = dirname(dir);
  // agy 1.5.20's TUI also checks HOME for credentials in the native layout.
  const home = basename(dir) === 'antigravity-cli' && basename(geminiHome) === '.gemini' ? dirname(geminiHome) : dir;
  return { ANTIGRAVITY_APP_DATA_DIR: dir, GEMINI_HOME: geminiHome, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', HOME: home };
}

export function requireAgyAccount(accounts) {
  const profile = activeAccount(accounts, 'agy');
  if (!profile?.authAccount) {
    throw new CommandError('invalid-account-directory',
      'agy requires an account directory and authAccount; set accounts.activeProfiles.agy when several profiles exist');
  }
  const { ANTIGRAVITY_APP_DATA_DIR: configDir } = agyLoginEnvironment(profile.configDir);
  return { ...profile, configDir };
}

export function configuredAgyAccount(project, ...boundDirs) {
  const profile = requireAgyAccount(readProjectAccountsConfig(project));
  for (const dir of boundDirs.filter(dir => dir != null)) {
    if (agyLoginEnvironment(dir).ANTIGRAVITY_APP_DATA_DIR !== profile.configDir) {
      throw new CommandError('invalid-account-directory', 'agy 会话账号目录与项目配置冲突');
    }
  }
  return profile;
}

export function configuredSessionAccount(project, cli) {
  if (cli === 'agy') return configuredAgyAccount(project);
  const accounts = readProjectAccountsConfig(project);
  const account = cli === 'claude' ? selectedClaudeAccount(accounts) : activeAccount(accounts, cli);
  if (cli === 'claude' && account) requireClaudeSlotDirectory(account.configDir);
  if (account && cli === 'codex') return { ...account, configDir: assertNotSharedCodexHome(account.configDir) };
  return account;
}

export function accountEnvironment(cli, account, claudeConfigDir = process.env.CLAUDE_CONFIG_DIR) {
  if (cli === 'agy') return agyLoginEnvironment(account?.configDir);
  if (cli === 'claude') return claudeSlotEnvironment(account?.configDir ?? claudeConfigDir);
  if (!account) return {};
  const configDir = account.configDir ?? (cli === 'codex' ? account.codexHome : undefined);
  if (!configDir) return {};
  if (cli === 'opencode') return {
    XDG_CONFIG_HOME: join(configDir, 'config'), XDG_DATA_HOME: join(configDir, 'data'),
    XDG_CACHE_HOME: join(configDir, 'cache'), XDG_STATE_HOME: join(configDir, 'state'),
  };
  if (cli === 'kimi') return { KIMI_CODE_HOME: configDir };
  return cli === 'codex' ? { CODEX_HOME: configDir } : {};
}

export function workerNativeLogin(row) {
  if (row.role !== 'worker' || process.platform !== 'darwin') return;
  // The macOS native login can depend on the original HOME and on whether a
  // config override was present. The actual session runs under Seatbelt.
  if (row.cli === 'claude') return {
    HOME: homedir(), ...claudeSlotEnvironment(row.account?.configDir ?? process.env.CLAUDE_CONFIG_DIR),
  };
  if (row.cli === 'agy') return agyLoginEnvironment(row.accountDir);
}

const shellWord = value => "'" + value.replaceAll("'", "'\\''") + "'";

function credentialPaths(project, row) {
  const env = process.env;
  const accounts = readProjectAccountsConfig(project);
  const homes = codexUserHomes(env);
  const vaults = [...homes.flatMap(home => [join(home, '.loom', 'accounts', 'codex'), join(home, '.local', 'state', 'loom', 'socket-auth')]),
    env.LOOM_CODEX_VAULT_DIR, ...(env.XDG_STATE_HOME ? [join(env.XDG_STATE_HOME, 'loom', 'socket-auth')] : [])];
  const codexHomes = [
    ...homes.flatMap(home => [join(home, '.loom', 'codex-home'), join(home, '.codex')]),
    env.LOOM_CODEX_HOME, env.CODEX_HOME, row.codexHome,
    ...(row.cli === 'codex' ? [row.accountDir] : []),
    accounts?.codexAutoSwitch?.codexHome,
    ...accounts.profiles.filter(profile => profile.cli === 'codex').map(profile => profile.configDir),
  ];
  const paths = new Map();
  for (const [directories, scope] of [[vaults, 'subpath'], [codexHomes, 'literal']]) {
    for (const directory of directories) {
      if (typeof directory !== 'string' || !isAbsolute(directory.trim())) continue;
      const path = resolve(directory.trim());
      // Resolve directory aliases without opening auth.json.
      let canonical = path;
      try { canonical = realpathSync(path); }
      catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      }
      for (const entry of [path, canonical]) {
        const target = scope === 'literal' ? join(entry, 'auth.json') : entry;
        if (!paths.has(target)) paths.set(target, scope);
      }
    }
  }
  return paths;
}

export function codexCredentialSeatbeltRules(project, row) {
  return [...credentialPaths(project, row)].map(([path, scope]) => `(deny file-read* (${scope} ${quote(path)}))`);
}

export function sandboxNativeWorker(project, row, login, isolated, command) {
  const agy = row.cli === 'agy';
  const configured = agy
    ? agyLoginEnvironment(login.ANTIGRAVITY_APP_DATA_DIR).ANTIGRAVITY_APP_DATA_DIR
    : login.CLAUDE_CONFIG_DIR ?? join(login.HOME, '.claude');
  if (![command, login.HOME, configured].every(isAbsolute)) throw new Error('Worker login paths must be absolute');
  let data = configured;
  try { data = realpathSync(configured); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (inDirectory(row.cwd, realpathSync(login.HOME)) || inDirectory(row.cwd, data) || inDirectory(data, row.cwd)) {
    throw new Error('Worker launch requires an absolute native executable and a worktree separate from login state');
  }
  const state = (agy ? ['brain', 'conversations', 'log'] : ['projects', 'sessions']).flatMap(name => {
    // Grant only native-generated state directories, without following aliases
    // into the login store or granting write access to its top level.
    const path = join(data, name);
    try { return realpathSync(path) === path && lstatSync(path).isDirectory() ? [path] : []; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return []; }
  });
  const writes = [row.cwd, isolated.HOME, isolated.TMPDIR, ...workerGitWritePaths(project, row.cwd), ...state];
  const agentapi = join(data, 'bin', 'agentapi');
  // agy rewrites this generated shell shim when it initializes its command tool.
  let helper;
  if (agy) {
    try {
      if (realpathSync(dirname(agentapi)) === dirname(agentapi)) {
        const file = lstatSync(agentapi, { throwIfNoEntry: false });
        if (!file || file.isFile()) helper = agentapi;
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const policy = ['(version 1)', '(allow default)', ...codexCredentialSeatbeltRules(project, row),
    '(deny file-write*)', '(allow file-write* (literal "/dev/null"))',
    '(allow file-write-data (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$"))',
    ...(helper ? [`(allow file-write* (literal ${quote(helper)}))`] : []),
    ...writes.map(path => `(allow file-write* (subpath ${quote(path)}))`),
    ...(row.integration ? [`(deny file-write* (subpath ${quote(join(project, '.project'))}) (subpath ${quote(join(row.cwd, '.project'))}))`] : []),
    ...activitySeatbeltRules(),
  ].join('\n');
  const launch = join(dirname(isolated.HOME), 'native');
  writeState(launch, `#!/bin/sh\nexec /usr/bin/sandbox-exec -p ${shellWord(policy)} ${shellWord(command)} "$@"\n`);
  chmodSync(launch, 0o700);
  return launch;
}

function git(cwd, ...args) {
  const env = { ...process.env };
  for (const key of gitOverrides) delete env[key];
  try {
    return execFileSync('/usr/bin/git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000 }).replace(/\r?\n$/, '');
  } catch (error) {
    if (error.status === 128 || error.status === 1) return;
    throw error;
  }
}

function ensureRefPath(common, path) {
  let current = common;
  for (const part of relative(common, dirname(path)).split(sep)) {
    current = join(current, part);
    try { mkdirSync(current); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!lstatSync(current).isDirectory()) throw new Error('Git ref parent is not a real directory');
  }
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error('Git ref path must be a regular file');
}

export function workerGitWritePaths(project, cwd) {
  const dir = git(cwd, 'rev-parse', '--absolute-git-dir');
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!dir || !common || dir === common || dirname(dir) !== join(common, 'worktrees') ||
      common !== git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir')) return [];
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  if (!inDirectory(project, top) || readText(join(dir, 'gitdir'), '').trimEnd() !== join(top, '.git')) return [];
  const objects = join(common, 'objects');
  for (const path of [dir, objects]) {
    if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) throw new Error('Git writable path must be a real directory');
  }
  const branch = git(cwd, 'symbolic-ref', '--quiet', 'HEAD');
  if (git(cwd, 'rev-parse', '--show-ref-format') === 'reftable') {
    if (!branch) return [dir, objects];
    throw new Error('A shared reftable cannot grant writes to one worker branch');
  }
  // Git versions that lock packed refs when removing per-worktree root refs
  // (such as AUTO_MERGE) need only the temporary lock during commit cleanup.
  const packedLock = join(common, 'packed-refs.lock');
  const lock = lstatSync(packedLock, { throwIfNoEntry: false });
  if (lock && (!lock.isFile() || lock.nlink !== 1)) {
    throw new Error('Git packed-refs lock path must be a regular file');
  }
  const paths = [dir, objects, packedLock];
  if (!branch) return paths;
  if (!branch.startsWith('refs/heads/') || git(cwd, 'check-ref-format', branch) === undefined) {
    throw new Error('Invalid worker branch ref');
  }
  const ref = join(common, branch);
  const reflog = join(common, 'logs', branch);
  for (const path of [ref, `${ref}.lock`, reflog]) {
    ensureRefPath(common, path);
    paths.push(path);
  }
  return paths;
}

const quote = value => JSON.stringify(value).replaceAll('\x7f', '\\u007f');

export function workerCodexArgs(project, row, env) {
  const name = `loom-worker-${workerAddress.exec(row.addr)[1]}`;
  const daemonSocket = socketPath(project);
  const writes = [row.cwd, env.HOME, env.TMPDIR, ...workerGitWritePaths(project, row.cwd)];
  const filesystem = { ':root': 'read', ...Object.fromEntries(writes.map(path => [path, 'write'])) };
  for (const entry of ['.git', '.agents', '.codex', '.aws']) filesystem[join(row.cwd, entry)] = 'read';
  // Keep the endpoint and runtime state read-only even when the worker runs at the project root.
  filesystem[dirname(daemonSocket)] = 'read';
  if (row.integration) filesystem[join(row.cwd, '.project')] = 'read';
  // These rules apply to Codex tools. The native client keeps its normal
  // provider home for authentication, separate from the shell environment.
  const home = homedir();
  const protectedPaths = [
    ...activityStorage().aliases, ...credentialPaths(project, row).keys(), join(home, '.codex', 'memories'),
    join(home, '.claude', '.credentials.json'), join(home, '.claude.json'),
    join(home, '.gemini', 'oauth_creds.json'), join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
    join(home, '.local', 'share', 'opencode', 'auth.json'), join(home, 'Library', 'Keychains'),
    join(home, '.ssh'), join(home, '.aws', 'credentials'), join(home, '.loom-next', 'provider-homes'),
    join(row.cwd, '.env'), join(row.cwd, '.codex', 'auth.json'), join(row.cwd, '.aws', 'credentials'),
  ];
  for (const path of protectedPaths) if (isAbsolute(path)) filesystem[path] = 'deny';
  const entries = Object.entries(filesystem).map(([key, value]) => `${quote(key)}=${quote(value)}`).join(',');
  const network = 'enabled=true,allow_local_binding=false,enable_socks5=false,allow_upstream_proxy=false,' +
    `proxy_url="http://127.0.0.1:0",unix_sockets={${quote(env.TMPDIR)}="allow",${quote(daemonSocket)}="allow"}`;
  return ['-c', `default_permissions=${quote(name)}`, '-c',
    `permissions.${name}={filesystem={${entries}},network={${network}}}`, '-c', 'features.network_proxy=true'];
}
