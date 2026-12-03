import type { ChildProcess } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { ModelGuard } from './guard.ts';
import {
  CONTROL_NONCE, generation, publishRecord,
  type HostConfig, type Owner,
} from './ownership.ts';
import { processInstance, processRecord, registeredGroupIsGone, type ProcessRecord } from './process-registration.ts';
import { posixProcessGroupHasLiveLeader } from './orca/process-tree-termination.ts';
import { AppServerClient } from './app-server-client.ts';
import { CLIENT_ROLE, type ClientRole, type HostHealth } from './protocol.ts';
import { isRerouted, rerouteLatch } from './rpc-policy.ts';
import { disabledFeatures, nativeModelFlags, REROUTE_MESSAGE } from './rpc-policy-data.ts';
import { acceptUnixWebSocket } from './unix-websocket.ts';
import { writeFileAtomically } from './orca/atomic-file-publication.ts';
import { CodexAppServerHandshakeExitUnprovenError } from './orca/codex-app-server-handshake-exit-proof.ts';
import { killCodexAppServerProcessTree, spawnCodexAppServerProcess } from './orca/codex-app-server-process-tree-kill.ts';
import { codexSharedServerKey } from './orca/codex-shared-server-key.ts';
import { CodexSharedServerPool } from './orca/codex-shared-server-pool.ts';
import {
  DaemonEndpointUnavailableError, getDaemonSocketBindPath, publishDaemonEndpoint,
  readDaemonEndpointOwnershipState, readDaemonSocketIdentity, unlinkOwnedDaemonSocket, type DaemonSocketIdentity,
} from './orca/daemon-endpoint-ownership.ts';
import { probeSocketConnect } from './orca/daemon-endpoint-probe.ts';

const BACKEND_ENTRY = fileURLToPath(new URL('./backend-entry.ts', import.meta.url));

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
  const identity = await processRecord(process.pid);
  if (!identity) throw new Error('Cannot identify the Codex supervisor process instance');
  const owner: Owner = { ...identity, configHash: codexSharedServerKey(config), launchNonce };
  if (!publishRecord(slot.owner, JSON.stringify(owner))) return;

  const markStopped = () => writeFileAtomically(slot.backendPid, '{"state":"stopped"}', { mode: 0o600 });
  markStopped();
  const latch = rerouteLatch(config.directory);
  let rerouted = isRerouted(latch);
  let state: HostHealth['state'] = rerouted ? 'failed' : 'starting';
  let error = rerouted ? REROUTE_MESSAGE : undefined;
  let version: string | undefined;
  let epoch = 0;
  let operation: Promise<void> | undefined;
  let stoppingWork: Promise<void> | undefined;
  let endpoint: DaemonSocketIdentity | null = null;
  let backend: Backend | undefined;
  const deliveries: ConstructorParameters<typeof ModelGuard>[1] = { deadlines: new Map(), pending: new Map() };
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
    const guard = new ModelGuard(raw, deliveries, () => {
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
      ...nativeModelFlags, '-c', 'sandbox_mode="' + config.sandbox + '"',
      ...[...new Set([...disabledFeatures, ...config.disabledFeatures])]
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
        if (!registration) {
          if (child.connected) child.disconnect();
        } else if (!await registeredGroupIsGone(registration)) {
          const record = registration;
          if (await processInstance(record, 'app-server') === 'unknown' || !await killCodexAppServerProcessTree(child, async () => {
            const verdict = await processInstance(record, 'app-server');
            return verdict === 'present' || verdict === 'gone' && !await posixProcessGroupHasLiveLeader(record.pid);
          })) return false;
        }
        await closed;
        markStopped();
        retired = true;
        unlinkOwnedDaemonSocket(raw, current.rawIdentity);
        return true;
      },
    };
    let registration: ProcessRecord | null = null;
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
    child.once('spawn', async () => {
      if (stopping()) { if (child.connected) child.disconnect(); return; }
      try {
        const observed = child.pid ? await processRecord(child.pid) : null;
        if (!child.connected || stopping()) return;
        registration = observed && { ...observed, entryPath: raw, launchNonce: basename(raw) };
        if (!registration) throw new Error('Backend instance identity is unknown');
        writeFileAtomically(slot.backendPid, JSON.stringify(registration), { mode: 0o600 });
        child.send('go', failure => { if (failure && child.connected) child.disconnect(); });
      } catch {
        if (child.connected) child.disconnect();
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
      unlinkOwnedDaemonSocket(slot.port, endpoint);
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
    const deadline = req.method === 'POST' && req.url?.match(/^\/delivery-deadline\/([0-9a-f-]{36})\/(\d{1,15})$/i);
    if (!ownsEndpoint() || req.headers[CONTROL_NONCE] !== launchNonce) {
      respond(res, { error: 'Hosted Codex endpoint ownership is unconfirmed' }, 409);
    } else if (deadline) {
      if (!deliveries.deadlines.has(deadline[1])) deliveries.deadlines.set(deadline[1], Number(deadline[2]));
      respond(res, status());
    } else if (req.method === 'GET' && req.url === '/health') {
      respond(res, status());
    } else if (req.method === 'GET' && req.url === '/probe') {
      respond(res, await healthProbe());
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
