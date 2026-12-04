import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRuntimeRegistry, defaultRuntimes, type ControlOutcome, type DeliverResult, type RawEvent, type RequestRecord, type Runtime, type Session } from '@botiverse/oar';
import { openHist, type HistWriter, type SessionKey } from '@loom/cube-hist';
import { openManagedTui, type ManagedTuiOptions } from '@loom/pty-holder';
import { createCodexHostedRuntime, type AppServerHost } from 'agent-codex-host';
import { claudeProfile, createTuiRuntime, isTuiSession, type TuiResolver } from 'agent-tui-runtime';
import { agyProfile } from 'agent-tui-runtime-agy';

export { AppServerHost } from 'agent-codex-host';
export { openHist };
export { isTuiSession };

type SessionListener = (key: Required<SessionKey>, session: Session, cursor: number | undefined) => () => void;
type TuiLaunch = Omit<ManagedTuiOptions, 'cwd' | 'resume'> & { beforeObserve?: () => Promise<void> };

export type CubeOptions = {
  codex?: AppServerHost;
  codexEphemeral?: boolean;
  tui?: (session: Parameters<TuiResolver>[0]) => TuiLaunch;
  history?: HistWriter | false;
};
const defaultHistories = new Map<string, HistWriter>();
function defaultHistory() {
  const path = resolve(process.env.CUBE_HIST_PATH || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'cube', 'hist.sqlite'));
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return defaultHistories.get(path) ?? defaultHistories.set(path, openHist(path)).get(path)!;
}

type DeliveryReceipt = DeliverResult & { result: ControlOutcome };
const landedBy = { prompt: 'prompted', steer: 'steered', queue: 'queued' } as const;

function priorDelivery(history: HistWriter, key: SessionKey, inputId: string): DeliveryReceipt | undefined {
  const requests = new Map<string, RequestRecord>();
  let previous: DeliveryReceipt | 'observed' | undefined;
  for (const { source, body } of history.read({ key })) {
    const row = source === 'oar-record' ? body as RawEvent : undefined;
    if (row?.sessionId !== key.nativeId || row.agentPath.length) continue;
    if (row.kind === 'frame' && row.body.events.some(event => 'inputId' in event && event.inputId === inputId)) previous = 'observed';
    if (row.kind === 'request' && row.body.kind in landedBy && 'inputId' in row.body && row.body.inputId === inputId) requests.set(row.id, row);
    if (row.kind !== 'response') continue;
    const request = requests.get(row.requestId);
    if (!request || (row.body.kind !== 'accepted' && row.body.kind !== 'rejected')) continue;
    requests.delete(row.requestId);
    const result = { request, response: row, requestId: request.id, seq: request.seq };
    if (row.body.kind === 'accepted') return { inputId, landed: landedBy[request.body.kind as keyof typeof landedBy], result: { ...result, kind: 'accepted' } };
    const refusal = { code: row.body.code, reason: row.body.reason, ...(row.body.failure && { failure: row.body.failure }) };
    if (previous !== 'observed') previous = { landed: 'rejected', inputId, ...refusal, result: { ...result, kind: 'rejected', ...refusal } };
  }
  if (previous === 'observed' || requests.size) throw new Error('An earlier delivery was recorded without a confirmed result');
  return previous;
}

const recordRuntime = (runtime: Runtime, configuredHistory: CubeOptions['history'], listeners: Set<SessionListener>, ephemeral = false): Runtime => ({
  ...runtime,
  withPlacement: placement => recordRuntime(runtime.withPlacement(placement), configuredHistory, listeners, ephemeral),
  async session(...args) {
    const opened = await runtime.session(...args);
    const session = ephemeral ? { ...opened, capabilities: { ...opened.capabilities, queue: { durable: false } as const } } : opened;
    if (configuredHistory === false) return session;
    try {
      const history = configuredHistory ?? defaultHistory();
      const key = { runtime: runtime.id, nativeId: session.id };
      const observers = [...listeners];
      const binding = observers.length ? { ...key, openId: isTuiSession(session) ? session.openId : randomUUID() } : undefined;
      const cursor = binding ? history.sessions().find(row => row.key.runtime === key.runtime &&
        row.key.nativeId === key.nativeId)?.lastCursor : undefined;
      const detach = await history.attach(session, binding ?? key);
      const releases = new DisposableStack();
      try {
        for (const observe of observers) {
          if (binding && listeners.has(observe)) releases.defer(observe(binding, session, cursor));
        }
      } catch (error) { try { releases.dispose(); } finally { detach(); } throw error; }
      const recorded = { ...session, async dispose() {
        try { releases.dispose(); }
        finally { try { await session.dispose(); } finally { detach(); } }
      } };
      if (runtime.id === 'tui') return recorded;
      const pending = new Map<string, Promise<unknown>>();
      async function once<T>(id: string | undefined, send: () => Promise<T>, replay: (prior: DeliveryReceipt) => T) {
        if (id === undefined) return send();
        const task = Promise.resolve(pending.get(id)).catch(() => {})
          .then(() => priorDelivery(history, key, id)).then(prior => prior ? replay(prior) : send());
        pending.set(id, task);
        try { return await task; } finally { if (pending.get(id) === task) pending.delete(id); }
      }
      return { ...recorded,
        prompt: (text, options) => once(options?.inputId, () => session.prompt(text, options), prior => prior.result),
        deliver: (text, options) => once(options?.inputId, () => session.deliver(text, options), prior => prior),
      };
    } catch (error) {
      await session.dispose().catch(() => {});
      throw error;
    }
  },
});

export type CubeRegistry = ReturnType<typeof createRuntimeRegistry> & {
  onSession(history: HistWriter, listener: SessionListener): () => void;
  openHosted?(host: AppServerHost, threadId: string): Promise<Session>;
};

export function cubeRuntimes({ codex, codexEphemeral, tui, history }: CubeOptions = {}): CubeRegistry {
  const runtimes = [
    ...defaultRuntimes.list(),
    createCodexHostedRuntime(codex),
    createTuiRuntime(tui && (async (session) => {
      const { beforeObserve, ...launch } = tui(session);
      const host = await openManagedTui({ ...launch, ...session });
      try { await beforeObserve?.(); }
      catch (error) { await host.dispose(); throw error; }
      return { host, profile: host.binding.profile === 'agy' ? agyProfile : claudeProfile };
    })),
  ];
  const listeners = new Set<SessionListener>();
  const registry = createRuntimeRegistry(runtimes.map(runtime => {
    const ephemeral = codexEphemeral && runtime.id === 'codex';
    return history === false && !ephemeral ? runtime : recordRuntime(runtime, history, listeners, ephemeral);
  }));
  return Object.assign(registry, { async openHosted(host: AppServerHost, threadId: string) {
    const runtime = createCodexHostedRuntime(host);
    const recorded = history === false ? runtime : recordRuntime(runtime, history, listeners);
    return recorded.session(await runtime.installation(), { cwd: host.cwd, resume: threadId });
  }, onSession(writer: HistWriter, listener: SessionListener) {
    if (writer !== (history ?? defaultHistory())) throw new Error("Session observers require the registry's history writer");
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  } });
}

export function upstreamVersions(): { oar: string; orca: string; syncedAt: string; packages: Record<string, string> } {
  return JSON.parse(readFileSync(new URL('../../../UPSTREAM.json', import.meta.url), 'utf8'));
}
