import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRuntimeRegistry, defaultRuntimes, type ControlOutcome, type DeliverResult, type RawEvent, type RequestRecord, type Runtime } from '@botiverse/oar';
import { openHist, type HistWriter, type SessionKey } from '@loom/cube-hist';
import { createCubeDelivery, type DeliveryOptions } from '@loom/cube-delivery';
import { createCubeReminders, type RemindersOptions } from '@loom/cube-reminders';
import { createCubeState } from '@loom/cube-state';
import { openManagedTui, type ManagedTuiOptions } from '@loom/pty-holder';
import { createCodexHostedRuntime, type AppServerHost } from 'agent-codex-host';
import { createCubeMemory, type CubeMemoryOptions } from 'agent-memory/cube';
import { claudeProfile, createTuiRuntime, isTuiSession, type TuiResolver } from 'agent-tui-runtime';
import { agyProfile } from 'agent-tui-runtime-agy';

export { AppServerHost } from 'agent-codex-host';
export { isTuiSession };
export type { CubeMemoryOptions, HistoryBacklink, HistoryOpen, MemoryBinding } from 'agent-memory/cube';

export type CubeOptions = {
  codex?: AppServerHost;
  tui?: (session: Parameters<TuiResolver>[0]) => Omit<ManagedTuiOptions, 'cwd' | 'resume'>;
  history?: HistWriter | false;
  memory?: CubeMemoryOptions | false;
  delivery?: Omit<DeliveryOptions, 'history'>;
  reminders?: RemindersOptions | false;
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

type Delivery = ReturnType<typeof createCubeDelivery>;
type Reminders = ReturnType<typeof createCubeReminders>;

const recordRuntime = (runtime: Runtime, configuredHistory?: HistWriter, delivery?: Delivery, reminders?: Reminders): Runtime => ({
  ...runtime,
  withPlacement: placement => recordRuntime(runtime.withPlacement(placement), configuredHistory, delivery, reminders),
  async session(...args) {
    const history = configuredHistory ?? defaultHistory();
    const session = await runtime.session(...args);
    try {
      const key = { runtime: runtime.id, nativeId: session.id, ...(delivery && {
        openId: isTuiSession(session) ? session.openId : randomUUID(),
      }) };
      const cursor = reminders ? history.sessions().find(row => row.key.runtime === key.runtime &&
        row.key.nativeId === key.nativeId)?.lastCursor : undefined;
      const detach = await history.attach(session, key);
      let unbind: (() => void) | undefined;
      let stopMonitoring: (() => void) | undefined;
      try {
        if (delivery && key.openId) {
          const binding = { ...key, openId: key.openId };
          unbind = delivery.bind(binding, session);
          stopMonitoring = reminders?.bind(binding, cursor);
        }
      } catch (error) { unbind?.(); detach(); throw error; }
      const recorded = { ...session, async dispose() {
        stopMonitoring?.();
        unbind?.();
        try { await session.dispose(); } finally { detach(); }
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

type CubeRegistry = ReturnType<typeof createRuntimeRegistry> & {
  memory?: ReturnType<typeof createCubeMemory>; delivery?: Delivery;
  reminders?: Omit<Reminders, 'bind' | 'close' | 'onDeliveryEvent'>;
};

export function cubeRuntimes({ codex, tui, history, memory, delivery: deliveryOptions, reminders: remindersOptions }: CubeOptions = {}): CubeRegistry {
  if (deliveryOptions && history === false) throw new Error('Cube delivery requires history');
  if (remindersOptions && !deliveryOptions) throw new Error('Cube reminders require delivery');
  const sharedHistory = history || (deliveryOptions && defaultHistory());
  let reminders: Reminders | undefined;
  const delivery = deliveryOptions && sharedHistory ? createCubeDelivery({ ...deliveryOptions, history: sharedHistory,
    onEvent: remindersOptions ? event => {
      reminders?.onDeliveryEvent(event);
      return deliveryOptions.onEvent?.(event);
    } : deliveryOptions.onEvent }) : undefined;
  if (remindersOptions && sharedHistory && delivery) {
    const state = createCubeState(sharedHistory);
    const closeDelivery = delivery.close;
    try { reminders = createCubeReminders({ ...remindersOptions, state, history: sharedHistory, delivery }); }
    catch (error) { void Promise.allSettled([closeDelivery(), state.close()]); throw error; }
    const closeReminders = reminders.close;
    let closing: Promise<void> | undefined;
    delivery.close = () => closing ??= (async () => {
      try { closeReminders(); } finally { await Promise.all([closeDelivery(), state.close()]); }
    })();
  }
  const runtimes = [
    ...defaultRuntimes.list(),
    createCodexHostedRuntime(codex),
    createTuiRuntime(tui && (async (session) => {
      const host = await openManagedTui({ ...tui(session), ...session });
      return { host, profile: host.binding.profile === 'agy' ? agyProfile : claudeProfile };
    })),
  ];
  const registry: CubeRegistry =
    createRuntimeRegistry(history === false ? runtimes : runtimes.map(runtime => recordRuntime(runtime, sharedHistory, delivery, reminders)));
  if (delivery) registry.delivery = delivery;
  if (reminders) registry.reminders = reminders;
  if (memory) registry.memory = createCubeMemory(memory, () => history === false ? undefined : sharedHistory || defaultHistory());
  return registry;
}

export function upstreamVersions(): { oar: string; orca: string; syncedAt: string; packages: Record<string, string> } {
  return JSON.parse(readFileSync(new URL('../../../UPSTREAM.json', import.meta.url), 'utf8'));
}
