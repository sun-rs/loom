import { accessSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { request } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { getDaemonSocketBindPath, readDaemonEndpointOwnershipState } from './orca/daemon-endpoint-ownership.ts';
import { parseDaemonPidFile, type ParsedDaemonPid } from './orca/daemon-pid-file-parse.ts';
import { parseLinuxProcessState } from './orca/daemon-incarnation-evidence.ts';
import { getPsProcessIdentity } from './orca/daemon-process-identity-query.ts';
import { getProcessStartedAtMs, parseLinuxProcStartTicks } from './orca/daemon-process-start-time.ts';
import { posixProcessGroupHasLiveLeader, posixProcessGroupQuiet } from './orca/process-tree-termination.ts';
import { publishFileWithoutOverwrite } from './orca/atomic-file-publication.ts';
import { explicitLaunchEnvironmentKey } from './orca/codex-shared-server-key.ts';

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
  launchEnvKey: string;
}

export interface Generation {
  owner: string;
  port: string;
  upstream: string;
  backendPid: string;
}

export interface ProcessRecord {
  pid: number;
  entryPath?: string | null;
  launchNonce?: string | null;
  startedAtMs: number | null;
  linuxStartTicks: string | null;
  bootId: string | null;
}

export interface Owner extends ProcessRecord {
  launchNonce: string;
  configHash: string;
  endpoint?: { dev: string; ino: string };
}

export const REROUTE_MESSAGE = 'Codex reported a reroute outside the allowed model';
export const CONTROL_NONCE = 'x-codex-host-incarnation';

export function publishRecord(path: string, value: string | Buffer): boolean {
  const candidate = path + '.' + randomUUID();
  try {
    writeFileSync(candidate, value, { flag: 'wx', mode: 0o600, flush: true });
    return publishFileWithoutOverwrite(candidate, path);
  } finally {
    rmSync(candidate, { force: true });
  }
}

export function launchEnvKey(directory: string, env: NodeJS.ProcessEnv): string {
  const path = join(directory, 'launch.key');
  try {
    return explicitLaunchEnvironmentKey(env, readFileSync(path));
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
  }
  publishRecord(path, randomBytes(32));
  return explicitLaunchEnvironmentKey(env, readFileSync(path));
}

export function generation(directory: string, sequence: number): Generation {
  const base = join(directory, sequence.toString());
  const paths = { owner: base + '.owner', port: base + '.sock', upstream: base + '.raw', backendPid: base + '.pid' };
  if (Math.max(Buffer.byteLength(paths.port), Buffer.byteLength(getDaemonSocketBindPath(paths.port))) > 103) throw new Error('Choose a shorter Codex hosted socket directory');
  return paths;
}

export function currentGeneration(directory: string): number {
  let latest = 0;
  for (const name of readdirSync(directory)) {
    const match = /^(\d+)\.owner$/.exec(name);
    if (match && Number.isSafeInteger(Number(match[1]))) latest = Math.max(latest, Number(match[1]));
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

export function processRecord(pid: number): (ProcessRecord & { state?: string | null }) | null {
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = parseLinuxProcStartTicks(stat);
      const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      return Number.isSafeInteger(ticks) && bootId
        ? { pid, startedAtMs: null, linuxStartTicks: String(ticks), bootId, state: parseLinuxProcessState(stat) } : null;
    }
    const startedAtMs = getProcessStartedAtMs(pid);
    return startedAtMs === null ? null : { pid, startedAtMs, linuxStartTicks: null, bootId: null };
  } catch {
    return null;
  }
}

export function processInstance(record: ParsedDaemonPid | ProcessRecord): 'present' | 'gone' | 'unknown' {
  if (!pidAlive(record.pid)) return 'gone';
  const current = processRecord(record.pid);
  if (current?.state === 'Z') return 'gone';
  if (!current || (record.startedAtMs === null && (!record.linuxStartTicks || !record.bootId))) return 'unknown';
  if (current.startedAtMs !== record.startedAtMs || current.linuxStartTicks !== record.linuxStartTicks ||
      current.bootId !== record.bootId) return 'gone';
  if (process.platform === 'darwin' && record.launchNonce) {
    const argv = getPsProcessIdentity(record.pid)?.commandLine;
    if (!argv) return 'unknown';
    return argv.includes(record.launchNonce) ? 'present' : 'gone';
  }
  return 'present';
}

export function readOwner(slot: Generation): Owner {
  const text = readFileSync(slot.owner, 'utf8');
  const identity = parseDaemonPidFile(text);
  if (!identity) throw new Error('Hosted Codex owner identity is unknown and needs inspection');
  const owner = JSON.parse(text) as Owner;
  return { ...owner, ...identity, launchNonce: owner.launchNonce };
}

export function verifiedEndpoint(slot: Generation, owner: Owner): boolean {
  if (!owner.endpoint) return false;
  const identity = { dev: BigInt(owner.endpoint.dev), ino: BigInt(owner.endpoint.ino) };
  return readDaemonEndpointOwnershipState(slot.port, identity) === 'owned';
}

export async function backendIsGone(slot: Generation): Promise<boolean> {
  try {
    const text = readFileSync(slot.backendPid, 'utf8');
    if (text === '{"state":"stopped"}') return true;
    const record = parseDaemonPidFile(text);
    return !!record && await registeredGroupIsGone(record);
  } catch {
    return false;
  }
}

export async function registeredGroupIsGone(record: ProcessRecord): Promise<boolean> {
  if (processInstance(record) !== 'gone') return false;
  if (await posixProcessGroupQuiet(record.pid)) return true;
  // A different live leader proves that the old process group no longer owns this number.
  return await posixProcessGroupHasLiveLeader(record.pid) && processInstance(record) === 'gone';
}

export function control<T>(socketPath: string, path: string, method = 'GET', timeoutMs = 3500, nonce?: string, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method, agent: false, signal, headers: nonce ? { [CONTROL_NONCE]: nonce } : {} }, response => {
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
