import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';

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

export function roleSandbox(writePaths: readonly string[], { home = homedir(), settings, port, files = [] }:
  { home?: string; settings?: string; port?: number; files?: readonly string[] } = {}) {
  if (process.platform !== 'darwin') throw new Error('Role startup requires the managed macOS sandbox');
  const privatePaths = ['.ssh', '.gemini', '.config', 'Library/Keychains', '.codex', '.claude'].map(path => subpath(join(home, path)));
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
  return { cwd, artifacts, prefix, env };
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
