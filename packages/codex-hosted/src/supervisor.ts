import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { ModelGuard, type ClientRole } from './guard.ts';
import { configHash, generation, type HostConfig } from './ownership.ts';
import { AppServerClient, CLIENT_ROLE, CODEX_MODEL } from './protocol.ts';
import { acceptUnixWebSocket } from './unix-websocket.ts';

export interface HostHealth {
  state: 'starting' | 'ready' | 'failed' | 'stopping';
  pid: number;
  backendPid?: number;
  version?: string;
  error?: string;
  modelReroute: boolean;
  rejected: ReturnType<ModelGuard['rejections']>;
}

interface Backend {
  child: ChildProcess;
  exited: Promise<void>;
  stopping?: Promise<void>;
}

function respond(response: ServerResponse, data: unknown, statusCode = 200): void {
  response.writeHead(statusCode, { 'content-type': 'application/json', connection: 'close' });
  response.end(JSON.stringify(data));
}

function removeSocket(path: string): void {
  try {
    if (lstatSync(path).isSocket()) unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function stopBackend(backend: Backend): Promise<void> {
  backend.stopping ??= terminate(backend);
  return backend.stopping;
}

async function terminate({ child, exited }: Backend): Promise<void> {
  const signal = (sig: NodeJS.Signals) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, sig);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM') child.kill(sig);
      else if (code !== 'ESRCH') throw error;
    }
  };
  signal('SIGTERM');
  const timer = setTimeout(() => signal('SIGKILL'), 2000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

async function supervise(config: HostConfig, sequence: number): Promise<void> {
  process.umask(0o077);
  const slot = generation(config.directory, sequence);
  const candidate = slot.owner + '.' + randomUUID();
  writeFileSync(candidate, JSON.stringify({ pid: process.pid, configHash: configHash(config) }), { flag: 'wx' });
  try {
    linkSync(candidate, slot.owner);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  } finally {
    unlinkSync(candidate);
  }

  let state: HostHealth['state'] = 'starting';
  let backend: Backend | undefined;
  let version: string | undefined;
  let error: string | undefined;
  let rerouted = false;
  let stopping = false;
  let operation: Promise<void> | undefined;
  let stoppingWork: Promise<void> | undefined;
  const guard = new ModelGuard(slot.upstream, () => {
    rerouted = true;
    state = 'failed';
    error = 'Codex reported a reroute outside the allowed model';
    guard.reset();
    if (backend) void stopBackend(backend).catch(() => {});
  });

  const status = (): HostHealth => ({
    state, pid: process.pid, backendPid: backend?.child.pid, version, error,
    modelReroute: rerouted, rejected: guard.rejections(),
  });

  async function probe(): Promise<string> {
    const { client, version } = await AppServerClient.connect(slot.upstream);
    client.close();
    return version;
  }

  function removePidFile(): void {
    try {
      unlinkSync(slot.backendPid);
    } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') {
        state = 'failed';
        error = 'Could not remove the prior Codex backend PID';
      }
    }
  }

  function launch(): Backend {
    removeSocket(slot.upstream);
    const args = [
      'app-server', '--listen', 'unix://' + slot.upstream,
      '-c', 'model="' + CODEX_MODEL + '"', '-c', 'model_provider="openai"',
      '-c', 'approval_policy="never"', '-c', 'sandbox_mode="' + config.sandbox + '"',
      ...config.disabledFeatures.flatMap(feature => ['--disable', feature]),
    ];
    if (config.effort) args.push('-c', 'model_reasoning_effort="' + config.effort + '"');
    if (config.disableWebSearch) args.push('-c', 'web_search="disabled"');
    const child = spawn(config.command, args, {
      cwd: config.cwd, env: { ...process.env, CODEX_HOME: config.codexHome },
      detached: true, stdio: 'ignore',
    });
    const exited = new Promise<void>(resolve => {
      child.once('error', () => {
        if (!stopping && backend?.child === child) {
          state = 'failed';
          error = 'Could not spawn the Codex app-server';
        }
      });
      child.once('close', (code, signal) => {
        if (backend?.child === child) removePidFile();
        if (backend?.child === child && !stopping) {
          if (!rerouted) error ??= 'App-server exited (' + (signal ?? code) + ')';
          state = 'failed';
          guard.reset();
        }
        resolve();
      });
    });
    if (child.pid !== undefined) writeFileSync(slot.backendPid, String(child.pid));
    return { child, exited };
  }

  async function replace(): Promise<void> {
    state = 'starting';
    version = undefined;
    error = undefined;
    guard.reset();
    if (backend) await stopBackend(backend);
    if (stopping) return;
    state = 'starting';
    error = undefined;
    const current = backend = launch();
    const deadline = Date.now() + config.startupMs;
    while (!stopping && state === 'starting' && Date.now() < deadline) {
      try {
        const observed = await probe();
        if (!stopping && state === 'starting') {
          version = observed;
          state = 'ready';
        }
        return;
      } catch {
        await delay(50);
      }
    }
    if (!stopping) {
      state = 'failed';
      error ??= 'App-server did not complete initialize before its startup deadline';
      await stopBackend(current);
    }
  }

  function restart(): Promise<void> {
    if (stopping || rerouted) return Promise.resolve();
    operation ??= replace().catch(() => {
      if (!stopping) {
        state = 'failed';
        error = 'Hosted Codex could not restart';
      }
    }).finally(() => { operation = undefined; });
    return operation;
  }

  function stop(): Promise<void> {
    stopping = true;
    state = 'stopping';
    guard.reset();
    stoppingWork ??= (async () => {
      // Interrupt a startup probe or in-flight restart before waiting for it.
      if (backend) await stopBackend(backend);
      await operation;
      removeSocket(slot.upstream);
      server.close();
    })();
    return stoppingWork;
  }

  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      respond(res, status());
    } else if (req.method === 'GET' && req.url === '/probe') {
      try {
        if (state === 'ready') await probe();
        respond(res, status());
      } catch {
        respond(res, { ...status(), state: 'failed', error: 'App-server initialize health probe failed' });
      }
    } else if (req.method === 'POST' && req.url === '/restart') {
      await restart();
      respond(res, status());
    } else if (req.method === 'POST' && req.url === '/stop') {
      try {
        await stop();
        respond(res, status());
      } catch (failure) {
        const detail = failure instanceof Error ? failure.message : 'unknown error';
        respond(res, { error: 'Could not recycle the hosted Codex backend: ' + detail }, 500);
      }
    } else {
      respond(res, { error: 'Unknown hosted Codex control route' }, 404);
    }
  });

  server.on('upgrade', (req, socket, head) => {
    if (state !== 'ready') {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    const requested = req.headers[CLIENT_ROLE];
    const role: ClientRole = requested === 'oar' || requested === 'host' ? requested : 'tui';
    const client = acceptUnixWebSocket(req, socket, head);
    if (client) void guard.attach(client, role);
  });
  server.on('error', () => { void stop().catch(() => { process.exitCode = 1; }); });
  process.once('SIGTERM', () => { void stop().catch(() => { process.exitCode = 1; }); });
  process.once('SIGINT', () => { void stop().catch(() => { process.exitCode = 1; }); });
  server.listen(slot.port, () => { void restart(); });
}

const config = JSON.parse(process.argv[2] ?? 'null') as HostConfig | null;
const sequence = Number(process.argv[3]);
if (!config || !Number.isSafeInteger(sequence) || sequence < 1) process.exitCode = 2;
else await supervise(config, sequence);
