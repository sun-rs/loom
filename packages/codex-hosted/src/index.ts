import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  defineRuntime, UnsupportedOptionError,
  type DeliverOptions, type DeliverResult, type ExecutableInstallation, type RawEvent, type Session,
  type SessionOptions,
} from '@botiverse/oar';
import { codexRuntime } from '@botiverse/oar/runtimes/codex';
import { AppServerHost, validateThreadId } from './host.ts';
import { BRIDGE_SOCKET_ENV, CODEX_MODEL, INPUT_SOURCE, TURN_BUSY, deliveryClock, object, type InputSource } from './protocol.ts';

export { AppServerHost, codexTuiArgs, type AppServerHostOptions, type HostedEndpoint, type HostedThread,
  type CreateThreadOptions } from './host.ts';
export { CODEX_MODEL, type HostHealth, type InputSource } from './protocol.ts';

const BRIDGE = fileURLToPath(new URL('./bridge.ts', import.meta.url));
const SESSION_OPTIONS = new Set(['cwd', 'resume', 'model', 'retainedBytes']);

async function deliver(session: Session, host: AppServerHost, input: string, options: DeliverOptions = {}): Promise<DeliverResult> {
  const outgoing = {
    ...options, inputId: options.inputId ?? randomUUID(),
    origin: options.origin ?? { kind: 'automation' as const, source: 'codex-hosted' },
  };
  const busy = (result: DeliverResult['result']) => result?.kind === 'rejected' &&
    object(object(result.response.body).native).code === TURN_BUSY;
  if (options.when === 'when_idle') {
    const deadline = deliveryClock() + 15_000;
    const timer = new AbortController();
    const timeout: DeliverResult = { landed: 'rejected', code: 'busy', reason: 'Timed out waiting for native Codex idle', inputId: outgoing.inputId };
    // The OAR prompt gate is immediate for a running session. Its when_idle helper has no cancellation.
    const attempt = async (): Promise<DeliverResult> => {
      await host.registerDeliveryDeadline(outgoing.inputId, deadline, timer.signal);
      while (!timer.signal.aborted && deliveryClock() < deadline) {
        if (session.status().value.kind !== 'running') {
          const result = await session.prompt(input, outgoing);
          if (result.kind === 'accepted') return { landed: 'prompted', inputId: outgoing.inputId, result };
          if (result.code !== 'busy' && !busy(result)) return { ...result, landed: 'rejected', inputId: outgoing.inputId, result };
        }
        await delay(200);
      }
      return timeout;
    };
    return Promise.race([delay(Math.max(0, deadline - deliveryClock()), timeout, { signal: timer.signal }), attempt()]).finally(() => timer.abort());
  }
  const result = await session.deliver(input, outgoing);
  if (!busy(result.result)) return result;

  if (options.when !== 'after_turn') {
    return { ...await session.steerOrQueue(input, outgoing), inputId: outgoing.inputId };
  }
  const queued = await session.queue(input, outgoing);
  return queued.kind === 'accepted'
    ? { landed: 'queued', result: queued, inputId: outgoing.inputId }
    : { landed: 'rejected', inputId: outgoing.inputId, code: queued.code, reason: queued.reason,
        ...(queued.failure === undefined ? {} : { failure: queued.failure }), result: queued };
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
      return {
        ...session, deliver: (input: string, opts?: DeliverOptions) => deliver(session, host, input, opts),
        // The OAR process tree contains just the adapter, so it cannot report shared resources.
        resources: async () => null,
      };
    },
  });
}

export const codexHosted = createCodexHostedRuntime();

export interface InputAttribution {
  source: InputSource;
  threadId: string;
  turnId: string;
  itemId: string;
  clientId: string;
}

/** Join to OAR's user_message by native thread, turn, item and input IDs. */
export function inputAttribution(record: RawEvent): InputAttribution | null {
  if (record.kind !== 'frame' || record.body.type !== INPUT_SOURCE) return null;
  const { source, threadId, turnId, itemId, clientId } = object(record.body.native);
  if ((source !== 'human' && source !== 'oar' && source !== 'host' && source !== 'unknown') ||
      typeof threadId !== 'string' || typeof turnId !== 'string' ||
      typeof itemId !== 'string' || typeof clientId !== 'string' || record.sessionId !== threadId) return null;
  return { source, threadId, turnId, itemId, clientId };
}
