import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';

const contains = (parent: string, child: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

function rejectHardLinks(directory: string) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) rejectHardLinks(path);
    else if (stat.isFile() && stat.nlink !== 1) throw new Error('Research artifacts contain a hard-linked file');
  }
}

const literal = (path: string) => `(literal ${JSON.stringify(path)})`;
const subpath = (path: string) => `(subpath ${JSON.stringify(path)})`;
const privateRoots = (home: string) => ['.ssh', '.gemini', '.antigravitycli', '.config', 'Library/Keychains', '.codex', '.claude', '.claude.json']
  .map(path => join(home, path));

export function codexRoleConfig(state: string, directories: readonly string[], files: readonly string[], denyRead: readonly string[] = [],
  disabledMcpServers: readonly string[] = [], storage: 'local' | 'isolated' = 'isolated') {
  if (disabledMcpServers.some(name => !/^[\w-]+$/.test(name))) throw new Error('Invalid disabled MCP server name');
  const profile = 'loom-' + randomUUID();
  const filesystem = Object.fromEntries([[':root', 'read'], ...[...directories, ...files].map(path => [path, 'write']),
    ...[...privateRoots(homedir()), ...denyRead].map(path => [path, 'deny'])]);
  const entries = Object.entries(filesystem).map(([path, access]) => `${JSON.stringify(path)}=${JSON.stringify(access)}`).join(', ');
  return { profile, args: ['-c', `default_permissions=${JSON.stringify(profile)}`, '-c',
    `permissions.${profile}={filesystem={${entries}}, network={enabled=false}}`,
    '-c', 'approval_policy="never"',
    ...(storage === 'isolated' ? ['-c', `sqlite_home=${JSON.stringify(state)}`, '-c', `log_dir=${JSON.stringify(state)}`] : []),
    '-c', 'history.persistence="none"', '-c', 'shell_environment_policy.inherit="none"',
    '-c', 'shell_environment_policy.include_only=["PATH","TMPDIR"]',
    '-c', `shell_environment_policy.set={ PATH=${JSON.stringify(`${dirname(process.execPath)}:/usr/bin:/bin`)}, TMPDIR=${JSON.stringify(state)} }`,
    '-c', 'project_doc_max_bytes=0', '--enable', 'skip_host_skill_discovery', '--enable', 'code_mode_host',
    '-c', 'daybreak=false', '-c', 'include_collaboration_mode_instructions=false',
    '-c', 'otel.exporter="none"', '-c', 'otel.log_user_prompt=false',
    ...disabledMcpServers.flatMap(name => ['-c', `mcp_servers.${name}.enabled=false`]),
    ...['hooks', 'plugins', 'apps', 'memories', 'memory_tool', 'multi_agent', 'multi_agent_v2', 'js_repl', 'code_mode',
      'browser_use', 'in_app_browser', 'computer_use', 'shell_snapshot', 'request_permissions', 'request_permissions_tool']
      .flatMap(feature => ['--disable', feature])] };
}

export function roleSandbox(writePaths: readonly string[], { home = homedir(), settings, port, files = [], denyRead = [] }:
  { home?: string; settings?: string; port?: number; files?: readonly string[]; denyRead?: readonly string[] } = {}) {
  if (process.platform !== 'darwin') throw new Error('Role startup requires the managed macOS sandbox');
  const privatePaths = [...privateRoots(home), ...denyRead].map(subpath);
  return `(version 1) (allow default)
    (deny file-write*) (allow file-write* ${[...writePaths.map(subpath), ...files.map(literal)].join(' ')})
    (deny file-read* file-write* file-ioctl (regex #"^/dev/(ttys[0-9]+|[pt]ty[p-z][0-9a-f])$"))
    (allow pseudo-tty)
    (allow file-read* file-write* file-ioctl (literal "/dev/ptmx") (literal "/dev/tty"))
    (allow file-read* file-write* (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))
    (allow file-ioctl (regex #"^/dev/ttys[0-9]+$"))
    (allow file-write-data (literal "/dev/null"))
    (deny file-read* ${privatePaths.join(' ')})
    ${settings ? `(allow file-read* ${literal(realpathSync(settings))})` : ''}
    (deny signal (target others))
    ${port ? `(deny network-outbound) (allow network-outbound (remote tcp "localhost:${port}"))` : ''}`;
}

export function researchSandbox(target: string, output: string, runtime: string, outputs?: readonly string[], home?: string) {
  if (process.platform !== 'darwin') throw new Error('Read-only research needs the managed macOS sandbox');
  const cwd = realpathSync(target), artifacts = realpathSync(output);
  const git = (...args: string[]) => execFileSync('/usr/bin/git', ['rev-parse', ...args], {
    cwd, env: {}, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5000,
  }).trimEnd();
  const metadata = realpathSync(git('--path-format=absolute', '--git-common-dir'));
  if (!statSync(artifacts).isDirectory() || realpathSync(git('--show-toplevel')) !== cwd ||
      [cwd, metadata].some(root => contains(root, artifacts) || contains(artifacts, root))) {
    throw new Error('Research artifacts must be a directory outside the target repository and its Git metadata');
  }
  const state = realpathSync(runtime);
  if ([cwd, metadata, artifacts].some(path => contains(path, state) || contains(state, path)))
    throw new Error('Research runtime must be outside the checkout and artifacts');
  rejectHardLinks(artifacts);
  const profile = roleSandbox(outputs ? [state] : [state, artifacts], { files: outputs, home });
  const env = { TMPDIR: state, CODEX_HOME: state, CODEX_SQLITE_HOME: state, KIMI_CODE_HOME: state,
    XDG_DATA_HOME: state, XDG_STATE_HOME: state, XDG_CACHE_HOME: state, XDG_CONFIG_HOME: state };
  const prefix = ['/usr/bin/sandbox-exec', '-p', profile, '/usr/bin/env',
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`)] as const;
  return { cwd, artifacts, prefix, env, state, files: outputs };
}

export function sandboxExecutable(sandbox: ReturnType<typeof researchSandbox>, command: string) {
  if (!isAbsolute(command)) throw new Error('Research runtime needs an absolute executable');
  const temporary = realpathSync(tmpdir());
  if (contains(sandbox.artifacts, temporary)) throw new Error('The managed launcher must be outside the research artifacts');
  const directory = mkdtempSync(join(temporary, 'loom-worker-'));
  const executable = join(directory, 'runtime');
  const close = () => rmSync(directory, { recursive: true, force: true });
  try {
    const args = [...sandbox.prefix, command].map(quote).join(' ');
    writeFileSync(executable, `#!/bin/sh\nexec ${args} "$@"\n`, { mode: 0o700 });
  } catch (error) { close(); throw error; }
  return { executable, close };
}
