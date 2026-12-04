import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  absolutePath, backendIsGone, canonicalPath, control, currentGeneration, executable, generation,
  launchEnvKey, privateDirectory, readOwner, verifiedEndpoint,
  type Generation, type HostConfig, type Owner,
} from './ownership.ts';
import { isRerouted, rerouteLatch } from './rpc-policy.ts';
import { REROUTE_MESSAGE } from './rpc-policy-data.ts';
import { processInstance } from './process-registration.ts';
import { AppServerClient } from './app-server-client.ts';
import { admitsNoMcp } from './mcp-admission.ts';
import { CODEX_MODEL, RpcError, object, type HostHealth } from './protocol.ts';
import { codexSharedServerKey } from './orca/codex-shared-server-key.ts';

type Owned = Generation & { identity: Owner };

const SUPERVISOR = fileURLToPath(new URL('./supervisor.ts', import.meta.url));

export interface AppServerHostOptions {
  scope: string;
  cwd: string;
  codexHome?: string;
  stateDir?: string;
  command?: string;
  env?: NodeJS.ProcessEnv;
  sandbox?: HostConfig['sandbox'];
  permissionProfile?: HostConfig['permissionProfile'];
  effort?: HostConfig['effort'];
  disabledFeatures?: readonly string[];
  disableWebSearch?: boolean;
  startupMs?: number;
}

export interface HostedEndpoint {
  socket: string;
  version: string;
}

export interface CreateThreadOptions {
  name: string;
}

export interface HostedThread {
  threadId: string;
  name: string;
  resumable: boolean;
}

export function validateThreadId(threadId: string): void {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(threadId)) {
    throw new Error('Expected a native Codex thread UUID');
  }
}

function usable(status: HostHealth): asserts status is HostHealth & { version: string } {
  if (status.state !== 'ready' || !status.version) {
    throw new Error(status.error ?? 'Hosted Codex is ' + status.state);
  }
}

/** A client of the supervisor keyed by host scope and Codex home. */
export class AppServerHost {
  readonly cwd: string;
  readonly codexHome: string;
  private readonly config: HostConfig;
  private readonly env: NodeJS.ProcessEnv;
  private ensuring?: Promise<HostedEndpoint>;
  private managedNonce?: string;

  constructor(options: AppServerHostOptions) {
    if (!process.getuid || !options.scope?.trim() || options.scope.includes('\0')) {
      throw new Error('A host scope and a Unix host are required');
    }
    this.env = { ...process.env, ...options.env };
    this.cwd = realpathSync(absolutePath(options.cwd));
    this.codexHome = canonicalPath(absolutePath(
      options.codexHome ?? (this.env.CODEX_HOME || join(homedir(), '.codex')),
    ));
    const root = absolutePath(options.stateDir ?? '/tmp/loom-codex-' + process.getuid());
    const key = createHash('sha256').update(JSON.stringify([options.scope, this.codexHome])).digest('hex').slice(0, 24);
    const directory = join(root, key);
    generation(directory, 1);
    privateDirectory(root);
    privateDirectory(directory);

    const disabledFeatures = [...new Set(options.disabledFeatures)].sort();
    const startupMs = options.startupMs ?? 12_000;
    if (!Number.isSafeInteger(startupMs) || startupMs < 100 ||
        disabledFeatures.some(feature => !/^[a-z][a-z0-9_]*$/.test(feature))) {
      throw new Error('Invalid hosted Codex startup options');
    }
    const { sandbox = 'workspace-write', effort } = options;
    if (!['read-only', 'workspace-write', 'danger-full-access'].includes(sandbox) ||
        (effort !== undefined && !['low', 'medium', 'high', 'xhigh'].includes(effort))) {
      throw new Error('Invalid hosted Codex sandbox or reasoning effort');
    }
    this.config = {
      directory, cwd: this.cwd, codexHome: this.codexHome,
      command: executable(options.command ?? 'codex', this.env.PATH),
      sandbox, effort, disabledFeatures, disableWebSearch: options.disableWebSearch ?? false, startupMs,
      ...(options.permissionProfile && { permissionProfile: { id: options.permissionProfile.id, args: [...options.permissionProfile.args] } }),
      launchEnvKey: launchEnvKey(directory, options.env ?? {}),
    };
  }

  ensure(): Promise<HostedEndpoint> {
    this.ensuring ??= this.ensureRunning().finally(() => { this.ensuring = undefined; });
    return this.ensuring;
  }

  async health(): Promise<HostHealth | null> {
    const owned = await this.owned(undefined, true);
    if (!owned) return null;
    return this.control(owned, '/probe');
  }

  async restart(): Promise<HostedEndpoint> {
    // Join this instance's in-flight start before restarting its backend.
    await this.ensuring?.catch(() => {});
    const owned = await this.owned();
    if (!owned) return this.ensure();
    await this.control(owned, '/restart', 'POST', this.config.startupMs + 7500);
    return this.ensure();
  }

  async recycle(): Promise<void> {
    await this.ensuring?.catch(() => {});
    const owned = await this.owned(undefined, true);
    if (!owned) return;
    await this.control(owned, '/stop', 'POST', this.config.startupMs + 7500);
    const deadline = Date.now() + 4000;
    while (await processInstance(owned.identity) !== 'gone' && Date.now() < deadline) await delay(25);
    if (await processInstance(owned.identity) !== 'gone') throw new Error('Hosted Codex supervisor did not exit after recycle');
  }

  async createThread(options: CreateThreadOptions): Promise<HostedThread> {
    const name = options.name.trim();
    if (!name || /[\0\r\n]/.test(name)) throw new Error('Expected a single-line Codex thread name');
    const endpoint = await this.ensure();
    const { client } = await AppServerClient.connect(endpoint.socket, 'host');
    try {
      const start = await client.request('thread/start', {
        cwd: this.cwd, model: CODEX_MODEL, approvalPolicy: 'never', ephemeral: false, experimentalRawEvents: true,
      });
      if (this.config.permissionProfile && (object(start.activePermissionProfile).id !== this.config.permissionProfile.id ||
          start.approvalPolicy !== 'never' || start.reasoningEffort !== this.config.effort)) throw new Error('Hosted Codex did not confirm the role policy');
      const threadId = object(start.thread).id;
      if (typeof threadId !== 'string') throw new Error('Codex thread/start did not return a thread ID');
      validateThreadId(threadId);
      if (this.config.permissionProfile) {
        const status = await client.request('mcpServerStatus/list', { threadId, limit: 100, detail: 'toolsAndAuthOnly' });
        if (!admitsNoMcp(status, this.config.permissionProfile.args)) throw new Error('Hosted Codex has external MCP servers');
      }
      await client.request('thread/name/set', { threadId, name });

      try {
        const resumed = await client.request('thread/resume', { threadId, cwd: this.cwd, excludeTurns: true });
        if (object(resumed.thread).name !== name) {
          throw new Error('Codex did not confirm the requested thread name for ' + threadId);
        }
        return { threadId, name, resumable: true };
      } catch (error) {
        if (error instanceof RpcError && /no rollout found/i.test(error.message)) {
          return { threadId, name, resumable: false };
        }
        throw error;
      }
    } finally {
      client.close();
    }
  }

  private async owned(sequence = currentGeneration(this.config.directory), managing = false): Promise<Owned | null> {
    if (!sequence) return null;
    const slot = generation(this.config.directory, sequence);
    const owner = readOwner(slot);
    const verdict = await processInstance(owner);
    if (verdict === 'unknown') throw new Error('Hosted Codex supervisor identity is unknown and needs inspection');
    if (verdict === 'gone') {
      if (!await backendIsGone(slot)) throw new Error('Hosted Codex prior backend exit is unconfirmed and needs inspection');
      return null;
    }
    if (!(managing && this.managedNonce === owner.launchNonce) && owner.configHash !== codexSharedServerKey(this.config)) {
      throw new Error('This scope and CODEX_HOME already have a host with different launch settings');
    }
    return { ...slot, identity: owner };
  }

  private async control(owned: Owned, path: string, method = 'GET', timeoutMs = 3500) {
    if (!verifiedEndpoint(owned, owned.identity)) throw new Error('Hosted Codex endpoint ownership is unconfirmed');
    const status = await control<HostHealth>(owned.port, path, method, timeoutMs, owned.identity.launchNonce);
    this.managedNonce = owned.identity.launchNonce;
    return status;
  }

  private async ensureRunning(): Promise<HostedEndpoint> {
    if (isRerouted(rerouteLatch(this.config.directory))) throw new Error(REROUTE_MESSAGE);
    const deadline = Date.now() + this.config.startupMs + 7500;
    let lastStatus: HostHealth | undefined;
    let attempted = false;
    let elected = 0;
    while (Date.now() < deadline) {
      const latest = currentGeneration(this.config.directory);
      const owned = await this.owned(latest);
      if (!owned) {
        const sequence = latest + 1;
        if (sequence !== elected) {
          const child = spawn(process.execPath, [SUPERVISOR, JSON.stringify(this.config), String(sequence), randomUUID()], {
            detached: true, env: this.env, stdio: 'ignore',
          });
          await once(child, 'spawn');
          child.unref();
          elected = sequence;
          attempted = true;
        }
      } else {
        let status: HostHealth | undefined;
        try {
          status = await this.control(owned, '/probe');
        } catch {
          // Another caller may have published ownership just before binding.
        }
        if (status) lastStatus = status;
        if (status?.state === 'ready') {
          usable(status);
          return { socket: owned.port, version: status.version };
        }
        if (status?.state === 'failed') {
          if (attempted || status.modelReroute || status.exitEpoch === undefined) usable(status);
          attempted = true;
          await this.control(owned, '/recover', 'POST', this.config.startupMs + 7500);
        }
      }
      await delay(40);
    }
    throw new Error(lastStatus?.error ?? 'Timed out waiting for the hosted Codex supervisor');
  }
}

export function codexTuiArgs(endpoint: Pick<HostedEndpoint, 'socket'>, threadId: string): string[] {
  validateThreadId(threadId);
  return ['resume', '--remote', 'unix://' + absolutePath(endpoint.socket), '-m', CODEX_MODEL, threadId];
}
