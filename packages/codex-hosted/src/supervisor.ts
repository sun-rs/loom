import type { ChildProcess } from 'node:child_process';
import { lstatSync, unlinkSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { ModelGuard, type ClientRole } from './guard.ts';
import {
  CONTROL_NONCE, REROUTE_MESSAGE, generation, processInstance, processRecord, publishRecord,
  type HostConfig, type Owner,
} from './ownership.ts';
import { AppServerClient, CLIENT_ROLE, CODEX_MODEL } from './protocol.ts';
import { acceptUnixWebSocket } from './unix-websocket.ts';
import { writeFileAtomically } from './orca/atomic-file-publication.ts';
import { CodexAppServerHandshakeExitUnprovenError } from './orca/codex-app-server-handshake-exit-proof.ts';
import { killCodexAppServerProcessTree, spawnCodexAppServerProcess } from './orca/codex-app-server-process-tree-kill.ts';
import { codexSharedServerKey } from './orca/codex-shared-server-key.ts';
import { CodexSharedServerPool } from './orca/codex-shared-server-pool.ts';
import {
  DaemonEndpointUnavailableError, getDaemonSocketBindPath, publishDaemonEndpoint,
  readDaemonEndpointOwnershipState, readDaemonSocketIdentity, type DaemonSocketIdentity,
} from './orca/daemon-endpoint-ownership.ts';
import { probeSocketConnect } from './orca/daemon-endpoint-probe.ts';
import { posixProcessGroupQuiet } from './orca/process-tree-termination.ts';

const BACKEND_ENTRY = fileURLToPath(new URL('./backend-entry.ts', import.meta.url));

export interface HostHealth {
  state: 'starting' | 'ready' | 'uncertain' | 'failed' | 'stopping';
  pid: number;
  backendPid?: number;
  version?: string;
  error?: string;
  exitEpoch?: number;
  modelReroute: boolean;
  rejected: ReturnType<ModelGuard['rejections']>;
}

interface Backend {
  child: ChildProcess;
  guard: ModelGuard;
  raw: string;
  epoch: number;
  exited: boolean;
  rawIdentity: DaemonSocketIdentity | null;
  spec: { key: string };
  readonly draining: boolean;
  stop(): Promise<boolean>;
}

function respond(response: ServerResponse, data: unknown, statusCode = 200): void {
  response.writeHead(statusCode, { 'content-type': 'application/json', connection: 'close' });
  response.end(JSON.stringify(data));
}

async function supervise(config: HostConfig, sequence: number, launchNonce: string): Promise<void> {
  process.umask(0o077);
  const slot = generation(config.directory, sequence);
  const identity = processRecord(process.pid);
  if (!identity) throw new Error('Cannot identify the Codex supervisor process instance');
  const owner: Owner = { ...identity, entryPath: launchNonce, configHash: codexSharedServerKey(config), launchNonce };
  if (!publishRecord(slot.owner, JSON.stringify(owner))) return;

  const markStopped = () => writeFileAtomically(slot.backendPid, '{"state":"stopped"}', { mode: 0o600 });
  markStopped();
  const latch = join(config.directory, 'model-reroute');
  let rerouted = false;
  try { lstatSync(latch); rerouted = true; } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
  }
  let state: HostHealth['state'] = rerouted ? 'failed' : 'starting';
  let error = rerouted ? REROUTE_MESSAGE : undefined;
  let version: string | undefined;
  let epoch = 0;
  let operation: Promise<void> | undefined;
  let stoppingWork: Promise<void> | undefined;
  let endpoint: DaemonSocketIdentity | null = null;
  let backend: Backend | undefined;
  let probeWork: Promise<HostHealth> | undefined;
  const pool = new CodexSharedServerPool<Backend>();
  const stopping = () => state === 'stopping';

  const status = (): HostHealth => ({
    state, pid: process.pid, backendPid: backend?.child.pid, version, error,
    exitEpoch: state === 'failed' && backend?.exited ? backend.epoch : undefined,
    modelReroute: rerouted, rejected: backend?.guard.rejections() ?? [],
  });

  function launch(): Backend {
    const raw = getDaemonSocketBindPath(slot.upstream);
    const guard = new ModelGuard(raw, () => {
      if (rerouted) return;
      rerouted = true;
      state = 'failed';
      error = REROUTE_MESSAGE;
      guard.reset();
      try {
        writeFileAtomically(latch, REROUTE_MESSAGE, { mode: 0o600 });
      } finally {
        if (backend) void pool.stop(backend);
      }
    });
    const args = [
      'app-server', '--listen', 'unix://' + raw,
      '-c', 'model="' + CODEX_MODEL + '"', '-c', 'model_provider="openai"',
      '-c', 'review_model="' + CODEX_MODEL + '"', '-c', 'experimental_realtime_ws_model="' + CODEX_MODEL + '"',
      '-c', 'approval_policy="never"', '-c', 'sandbox_mode="' + config.sandbox + '"',
      ...[...new Set(['multi_agent', 'multi_agent_v2', 'step_model_switching', 'memory_tool', ...config.disabledFeatures])]
        .flatMap(feature => ['--disable', feature]),
    ];
    if (config.effort) args.push('-c', 'model_reasoning_effort="' + config.effort + '"');
    if (config.disableWebSearch) args.push('-c', 'web_search="disabled"');

    writeFileAtomically(slot.backendPid, '{"state":"launching"}', { mode: 0o600 });
    const child = spawnCodexAppServerProcess(process.execPath, [BACKEND_ENTRY, config.command, ...args], {
      cwd: config.cwd, env: { ...process.env, CODEX_HOME: config.codexHome },
      detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let retired = false;
    const current = {
      child, guard, raw, epoch: ++epoch, exited: false, rawIdentity: null as DaemonSocketIdentity | null,
      spec: { key: owner.configHash },
      get draining() { return current.exited || stopping() || rerouted; },
      async stop(): Promise<boolean> {
        if (retired) return true;
        const record = child.pid ? processRecord(child.pid) : null;
        if (registration && record && processInstance(registration) === 'gone' &&
            !await posixProcessGroupQuiet(record.pid)) return false;
        if (!await killCodexAppServerProcessTree(child)) return false;
        await closed;
        markStopped();
        retired = true;
        if (readDaemonEndpointOwnershipState(raw, current.rawIdentity) === 'owned') {
          try { unlinkSync(raw); } catch (failure) {
            if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
          }
        }
        return true;
      },
    };
    let registration: ReturnType<typeof processRecord> = null;
    const closed = new Promise<void>(resolve => {
      child.once('error', () => { if (child.connected) child.disconnect(); });
      child.once('close', (code, signal) => {
        current.exited = true;
        guard.reset();
        if (backend === current && !stopping()) {
          state = 'failed';
          if (!rerouted) error = 'App-server exited (' + (signal ?? code) + ')';
        }
        resolve();
      });
    });
    child.once('spawn', () => {
      if (stopping()) { child.disconnect(); return; }
      try {
        const observed = child.pid ? processRecord(child.pid) : null;
        registration = observed && { ...observed, entryPath: raw };
        if (!registration) throw new Error('Backend instance identity is unknown');
        writeFileAtomically(slot.backendPid, JSON.stringify(registration), { mode: 0o600 });
        child.send('go', failure => { if (failure && child.connected) child.disconnect(); });
      } catch {
        child.disconnect();
      }
    });
    return pool.track(current);
  }

  async function probe(current: NonNullable<typeof backend>): Promise<string> {
    const bound = readDaemonSocketIdentity(current.raw);
    if (!bound || current.rawIdentity &&
        readDaemonEndpointOwnershipState(current.raw, current.rawIdentity) !== 'owned') {
      throw new Error('The Codex backend socket identity is unconfirmed');
    }
    const { client, version: observed } = await AppServerClient.connect(current.raw);
    client.close();
    if (readDaemonEndpointOwnershipState(current.raw, bound) !== 'owned') {
      throw new Error('The Codex backend socket identity changed during initialize');
    }
    current.rawIdentity ??= bound;
    return observed;
  }

  async function replace(): Promise<void> {
    state = 'starting';
    version = undefined;
    error = undefined;
    if (backend) {
      backend.guard.reset();
      if (!await pool.stop(backend)) {
        throw new CodexAppServerHandshakeExitUnprovenError({ close: () => pool.stop(backend!) }, error);
      }
    }
    if (stopping() || rerouted) return;
    if (!pool.canStart(owner.configHash)) throw new Error('The prior Codex backend still owns its launch key');
    const current = backend = launch();
    const deadline = Date.now() + config.startupMs;
    while (!stopping() && !current.exited && Date.now() < deadline) {
      try {
        const observed = await probe(current);
        if (!stopping() && !current.exited && !rerouted) {
          version = observed;
          state = 'ready';
        }
        return;
      } catch {
        await delay(50);
      }
    }
    if (!stopping() && !current.exited && !rerouted) {
      state = 'uncertain';
      error = 'App-server initialize is unconfirmed after its startup deadline';
    }
  }

  function restart(expected?: number): Promise<void> {
    if (stopping() || rerouted) return Promise.resolve();
    if (operation) return operation;
    if (expected !== undefined && (backend?.epoch !== expected || !backend.exited)) return Promise.resolve();
    operation = replace().catch(failure => {
      if (!stopping()) {
        state = 'failed';
        error = failure instanceof CodexAppServerHandshakeExitUnprovenError ? failure.message : 'Hosted Codex could not restart';
      }
    }).finally(() => { operation = undefined; });
    return operation;
  }

  function stop(): Promise<void> {
    state = 'stopping';
    backend?.guard.reset();
    stoppingWork ??= (async () => {
      if (backend && !await pool.stop(backend)) throw new Error('App-server process group exit is unconfirmed');
      await operation;
      endpoint = null;
      server.close();
    })().catch(failure => {
      stoppingWork = undefined;
      throw failure;
    });
    return stoppingWork;
  }

  function healthProbe(): Promise<HostHealth> {
    const current = backend;
    if (!current || (state !== 'ready' && state !== 'uncertain')) return Promise.resolve(status());
    probeWork ??= probe(current).then(observed => {
      if (backend === current && state === 'uncertain') {
        state = 'ready';
        version = observed;
        error = undefined;
      }
      return status();
    }, () => backend === current && (state === 'ready' || state === 'uncertain')
      ? { ...status(), state: 'uncertain' as const, error: 'App-server initialize health probe is unconfirmed' }
      : status()).finally(() => { probeWork = undefined; });
    return probeWork;
  }

  const ownsEndpoint = () => readDaemonEndpointOwnershipState(slot.port, endpoint) === 'owned';
  const server = createServer(async (req, res) => {
    if (!ownsEndpoint() || req.headers[CONTROL_NONCE] !== launchNonce) {
      respond(res, { error: 'Hosted Codex endpoint ownership is unconfirmed' }, 409);
    } else if (req.method === 'GET' && req.url === '/health') {
      respond(res, status());
    } else if (req.method === 'GET' && req.url === '/probe') {
      respond(res, await healthProbe());
    } else if (req.method === 'GET' && req.url?.startsWith('/idle/')) {
      const threadId = req.url.slice('/idle/'.length);
      if (state !== 'ready' || !backend) respond(res, { error: 'Hosted Codex backend is unavailable' }, 503);
      else respond(res, { idle: await backend.guard.waitForIdle(threadId, 1000) });
    } else if (req.method === 'POST' && req.url === '/restart') {
      await restart();
      respond(res, status());
    } else if (req.method === 'POST' && req.url?.startsWith('/recover/')) {
      const expected = Number(req.url.slice('/recover/'.length));
      if (Number.isSafeInteger(expected) && expected > 0) await restart(expected);
      respond(res, status());
    } else if (req.method === 'POST' && req.url === '/stop') {
      try {
        await stop();
        respond(res, status());
      } catch {
        respond(res, { error: 'App-server process group exit is unconfirmed' }, 503);
      }
    } else {
      respond(res, { error: 'Unknown hosted Codex control route' }, 404);
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const current = pool.liveServer(owner.configHash);
    if (state !== 'ready' || !current || !ownsEndpoint() ||
        readDaemonEndpointOwnershipState(current.raw, current.rawIdentity) !== 'owned') {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    const requested = req.headers[CLIENT_ROLE];
    const role: ClientRole = requested === 'oar' || requested === 'host' ? requested : 'tui';
    const client = acceptUnixWebSocket(req, socket, head);
    if (client) void current.guard.attach(client, role);
  });
  const shutdown = () => { void stop().catch(() => { process.exitCode = 1; }); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  const bound = getDaemonSocketBindPath(slot.port);
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(bound, resolve));
  server.on('error', shutdown);
  try {
    const published = await publishDaemonEndpoint(bound, slot.port, probeSocketConnect);
    if (published.status !== 'published') throw new DaemonEndpointUnavailableError(published.status);
    endpoint = published.identity;
    if (!endpoint) throw new Error('Hosted Codex requires a Unix socket');
    owner.endpoint = { dev: String(endpoint.dev), ino: String(endpoint.ino) };
    writeFileAtomically(slot.owner, JSON.stringify(owner), { mode: 0o600 });
    await restart();
  } catch (failure) {
    await stop();
    throw failure;
  }
}

const config = JSON.parse(process.argv[2] ?? 'null') as HostConfig | null;
const sequence = Number(process.argv[3]);
const nonce = process.argv[4];
if (!config || !Number.isSafeInteger(sequence) || sequence < 1 || !nonce) process.exitCode = 2;
else await supervise(config, sequence, nonce);
