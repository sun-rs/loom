import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

export function researchSandbox(target: string, output: string) {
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
  rejectHardLinks(artifacts);
  const profile = `(version 1) (allow default) (deny file-write*) (allow file-write* (subpath ${JSON.stringify(artifacts)})) (allow file-write-data (literal "/dev/null"))`;
  const env = { TMPDIR: artifacts, CODEX_HOME: artifacts, KIMI_CODE_HOME: artifacts,
    XDG_DATA_HOME: artifacts, XDG_STATE_HOME: artifacts, XDG_CACHE_HOME: artifacts };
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
