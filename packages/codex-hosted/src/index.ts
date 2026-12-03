import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createRuntimeRegistry, defaultRuntimes, defineRuntime, UnsupportedOptionError,
  type DeliverOptions, type DeliverResult, type ExecutableInstallation, type RawEvent, type Session,
  type SessionOptions,
} from '@botiverse/oar';
import { codexRuntime } from '@botiverse/oar/runtimes/codex';
import { BRIDGE_SOCKET_ENV } from './bridge.ts';
import { AppServerHost, validateThreadId } from './host.ts';
import { CODEX_MODEL, INPUT_SOURCE, TURN_BUSY, object } from './protocol.ts';
import type { InputSource } from './guard.ts';

export { AppServerHost, codexTuiArgs, type AppServerHostOptions, type HostedEndpoint, type HostedThread,
  type CreateThreadOptions } from './host.ts';
export { CODEX_MODEL } from './protocol.ts';
export type { HostHealth } from './supervisor.ts';

const BRIDGE = fileURLToPath(new URL('./bridge.ts', import.meta.url));
const SESSION_OPTIONS = new Set(['cwd', 'resume', 'model', 'retainedBytes']);

async function deliver(
  session: Session, host: AppServerHost, signal: AbortSignal, input: string, options: DeliverOptions = {},
): Promise<DeliverResult> {
  const outgoing = {
    ...options, inputId: options.inputId ?? randomUUID(),
    origin: options.origin ?? { kind: 'automation' as const, source: 'codex-hosted' },
  };
  for (;;) {
    const result = await session.deliver(input, outgoing);
    const body = result.result?.response.body;
    if (result.landed !== 'rejected' || body?.kind !== 'rejected' || object(body.native).code !== TURN_BUSY) return result;

    // A busy gate rejected before native submission. Only this outcome permits retry.
    if (options.when === 'when_idle') {
      try {
        while (!signal.aborted && !await host.waitForIdle(session.id, signal)) {}
        if (!signal.aborted) continue;
      } catch {
        if (!signal.aborted) return { ...result, reason: 'Hosted Codex could not confirm native idle state' };
      }
      return { landed: 'rejected', code: 'runtime_exited', reason: 'Hosted Codex session closed', inputId: outgoing.inputId };
    }
    if (options.when !== 'after_turn') {
      return { ...await session.steerOrQueue(input, outgoing), inputId: outgoing.inputId };
    }
    const queued = await session.queue(input, outgoing);
    return queued.kind === 'accepted'
      ? { landed: 'queued', result: queued, inputId: outgoing.inputId }
      : { landed: 'rejected', inputId: outgoing.inputId, code: queued.code, reason: queued.reason,
          ...(queued.failure === undefined ? {} : { failure: queued.failure }), result: queued };
  }
}

export function createCodexHostedRuntime(host?: AppServerHost) {
  return defineRuntime({
    id: 'codex-hosted',
    async installation(): Promise<ExecutableInstallation> {
      if (!host) throw new Error('codex-hosted requires an AppServerHost');
      return { kind: 'available', via: 'executable', command: BRIDGE, version: (await host.ensure()).version };
    },
    sessionCapabilities: () => ({ steer: true, images: true }),
    async session(installation, options: SessionOptions) {
      if (!host) throw new Error('codex-hosted requires an AppServerHost');
      for (const [name, value] of Object.entries(options)) {
        if (value !== undefined && !SESSION_OPTIONS.has(name)) {
          throw new UnsupportedOptionError(name as keyof SessionOptions, 'The shared app-server owns its settings');
        }
      }
      if (options.model !== undefined && options.model !== CODEX_MODEL) {
        throw new UnsupportedOptionError('model', 'The hosted model is ' + CODEX_MODEL);
      }
      if (!options.resume) {
        throw new UnsupportedOptionError('resume', 'Create and pre-name the thread with AppServerHost first');
      }
      validateThreadId(options.resume);
      if (realpathSync(options.cwd) !== host.cwd) {
        throw new UnsupportedOptionError('cwd', 'The session must use the app-server project directory');
      }
      if (installation.via !== 'executable' || installation.command !== BRIDGE) {
        throw new Error('Expected the codex-hosted bridge installation');
      }
      const endpoint = await host.ensure();
      const session = await codexRuntime.session({ ...installation, version: endpoint.version }, {
        ...options, cwd: host.cwd, model: CODEX_MODEL,
        env: { CODEX_HOME: host.codexHome, [BRIDGE_SOCKET_ENV]: endpoint.socket },
      });
      const lifetime = new AbortController();
      const unsubscribe = session.rawEvents(record => {
        if (record.kind === 'response' && record.body.kind === 'exited') lifetime.abort();
      });
      return {
        ...session,
        deliver: (input: string, opts?: DeliverOptions) => deliver(session, host, lifetime.signal, input, opts),
        async dispose() {
          lifetime.abort();
          unsubscribe();
          return session.dispose();
        },
        // The OAR process tree contains just the adapter, so it cannot report shared resources.
        resources: async () => null,
      };
    },
  });
}

export const codexHosted = createCodexHostedRuntime();

export function cubeRuntimes(host?: AppServerHost) {
  return createRuntimeRegistry([...defaultRuntimes.list(), host ? createCodexHostedRuntime(host) : codexHosted]);
}

export interface InputAttribution {
  source: InputSource;
  threadId: string;
  turnId: string;
  itemId: string;
  clientId: string;
  createdBy?: InputSource;
  lastModifiedBy?: InputSource;
}

/** Join to OAR's user_message by native thread, turn, item and input IDs. */
export function inputAttribution(record: RawEvent): InputAttribution | null {
  if (record.kind !== 'frame' || record.body.type !== INPUT_SOURCE) return null;
  const { source, threadId, turnId, itemId, clientId, createdBy, lastModifiedBy } = object(record.body.native);
  if (!isInputSource(source) ||
      typeof threadId !== 'string' || typeof turnId !== 'string' ||
      typeof itemId !== 'string' || typeof clientId !== 'string' || record.sessionId !== threadId) return null;
  return { source, threadId, turnId, itemId, clientId,
    ...(isInputSource(createdBy) ? { createdBy } : {}),
    ...(isInputSource(lastModifiedBy) ? { lastModifiedBy } : {}) };
}

function isInputSource(value: unknown): value is InputSource {
  return value === 'human' || value === 'oar' || value === 'host' || value === 'unknown';
}
