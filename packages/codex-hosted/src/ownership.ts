import { accessSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { request } from 'node:http';
import { createHash } from 'node:crypto';

export interface HostConfig {
  directory: string;
  codexHome: string;
  cwd: string;
  command: string;
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  disabledFeatures: readonly string[];
  disableWebSearch: boolean;
  startupMs: number;
}

export interface Generation {
  owner: string;
  port: string;
  upstream: string;
  backendPid: string;
}

export interface Owner {
  pid: number;
  configHash: string;
}

export function configHash(config: HostConfig): string {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

export function generation(directory: string, sequence: number): Generation {
  const base = join(directory, sequence.toString());
  const paths = { owner: base + '.owner', port: base + '.sock', upstream: base + '.raw', backendPid: base + '.pid' };
  if (Buffer.byteLength(paths.port) > 103) throw new Error('Choose a shorter Codex hosted socket directory');
  return paths;
}

export function currentGeneration(directory: string): number {
  let latest = 0;
  for (const name of readdirSync(directory)) {
    const match = /^(\d+)\.owner$/.exec(name);
    if (match) latest = Math.max(latest, Number(match[1]));
  }
  return latest;
}

export function privateDirectory(path: string): void {
  mkdirSync(path, { mode: 0o700, recursive: true });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error('The Codex host directory must belong to this user and have mode 0700');
  }
}

export function absolutePath(path: string): string {
  if (!isAbsolute(path) || /[\0\r\n]/.test(path)) throw new Error('Expected an absolute native path');
  return resolve(path);
}

export function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(canonicalPath(dirname(path)), basename(path));
  }
}

export function executable(command: string, path: string | undefined): string {
  const choices = isAbsolute(command) ? [command]
    : command.includes('/') ? [] : (path ?? '').split(':').filter(isAbsolute).map(dir => join(dir, command));
  for (const file of choices) {
    try {
      accessSync(file, constants.X_OK);
      return realpathSync(file);
    } catch {
      // Check the next PATH entry.
    }
  }
  throw new Error('Could not find the hosted Codex executable');
}

export function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function readOwner(slot: Generation): Owner {
  return JSON.parse(readFileSync(slot.owner, 'utf8')) as Owner;
}

export function hasLiveBackend(slot: Generation): boolean {
  try {
    return pidAlive(Number(readFileSync(slot.backendPid, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function control<T>(socketPath: string, path: string, method = 'GET', timeoutMs = 3500): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method, agent: false }, response => {
      response.setEncoding('utf8');
      let text = '';
      response.on('data', (chunk: string) => { text += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        try {
          const data = JSON.parse(text);
          if (response.statusCode !== 200) throw new Error(data.error ?? 'Hosted Codex control request failed');
          resolve(data as T);
        } catch (error) {
          reject(error);
        }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Hosted Codex control request timed out')), timeoutMs);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end();
  });
}
