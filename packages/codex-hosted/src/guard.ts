import { randomUUID } from 'node:crypto';
import {
  CODEX_MODEL, INPUT_SOURCE, TURN_BUSY, object, rpcId, rpcMessage, type JsonObject, type RpcId,
} from './protocol.ts';
import { connectUnixWebSocket, type UnixWebSocket } from './unix-websocket.ts';

export type ClientRole = 'host' | 'oar' | 'tui';
export type InputSource = 'host' | 'oar' | 'human';

interface Pending {
  method: string;
  threadId?: string;
  start?: symbol;
}

const INPUT_METHODS = new Set(['turn/start', 'turn/steer', 'thread/queue/add']);
const OPEN_METHODS = new Set(['thread/start', 'thread/resume', 'thread/fork']);
const MAX_RECEIPTS = 8192;
const MODEL_SETTINGS = /^(model(?:_provider|_providers)?|profile|profiles)(\.|$)/;

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  if (map.size > MAX_RECEIPTS) map.delete(map.keys().next().value!);
}

function optionalModel(value: unknown): boolean {
  return value === undefined || value === null || value === CODEX_MODEL;
}

function permitted(method: string, params: JsonObject, role: ClientRole): boolean {
  if (method === 'thread/fork' || method.startsWith('config/') && method !== 'config/read' &&
      method !== 'config/requirements/read') return false;
  if (method === 'thread/start' && (role !== 'host' || params.model !== CODEX_MODEL ||
      params.ephemeral === true)) return false;
  if (!optionalModel(params.model) || !optionalModel(object(object(params.collaborationMode).settings).model) ||
      (params.modelProvider != null && params.modelProvider !== 'openai') ||
      params.allowProviderModelFallback === true ||
      Object.keys(object(params.config)).some(key => MODEL_SETTINGS.test(key))) return false;
  return true;
}

export class ModelGuard {
  private peers = new Map<UnixWebSocket, Set<string>>();
  private active = new Map<string, JsonObject>();
  private busy = new Set<string>();
  private starts = new Map<string, Set<symbol>>();
  private completions = new Map<string, true>();
  private sources = new Map<string, InputSource>();
  private attempts: { role: ClientRole; method: string; model?: string }[] = [];

  private backend: string;
  private onReroute: () => void;

  constructor(backend: string, onReroute: () => void) {
    this.backend = backend;
    this.onReroute = onReroute;
  }

  rejections() {
    return this.attempts.slice();
  }

  reset(): void {
    for (const peer of this.peers.keys()) peer.close(1012);
    this.peers.clear();
    this.active.clear();
    this.busy.clear();
    this.starts.clear();
    this.completions.clear();
    this.sources.clear();
  }

  async attach(front: UnixWebSocket, role: ClientRole): Promise<void> {
    const subscriptions = new Set<string>();
    this.peers.set(front, subscriptions);
    front.onClose(() => {
      if (!this.peers.delete(front)) return;
      for (const threadId of subscriptions) {
        if (![...this.peers.values()].some(threads => threads.has(threadId))) this.active.delete(threadId);
      }
    });
    try {
      const upstream = await connectUnixWebSocket(this.backend);
      if (!front.alive) {
        upstream.close();
        return;
      }
      const pending = new Map<RpcId, Pending>();
      const seen = new Map<string, string>();
      front.onClose(() => upstream.close());
      upstream.onClose(() => {
        for (const entry of pending.values()) {
          if (entry.start && entry.threadId && this.starts.get(entry.threadId)?.has(entry.start)) {
            // A lost response leaves admission unknown until the next native observation.
            this.finishStart(entry.threadId, entry.start);
            this.busy.add(entry.threadId);
          }
        }
        front.close(1012);
      });
      const send = (message: JsonObject) => front.send(JSON.stringify(message));
      const refuse = (id: unknown, code: number, message: string) => {
        if (rpcId(id)) send({ id, error: { code, message } });
      };

      front.read(text => {
        const message = rpcMessage(text);
        const { id, method } = message;
        if (typeof method !== 'string') {
          upstream.send(text);
          return;
        }
        const params = object(message.params);
        if (!permitted(method, params, role)) {
          const model = typeof params.model === 'string' && /^[\w.-]{1,80}$/.test(params.model)
            ? params.model : undefined;
          this.attempts.push({ role, method: method.slice(0, 100), ...(model === undefined ? {} : { model }) });
          if (this.attempts.length > 40) this.attempts.shift();
          refuse(id, -32602, 'Hosted Codex refused the method or model override');
          return;
        }
        const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
        if (rpcId(id) && pending.has(id)) {
          front.close(1002);
          return;
        }
        let start: symbol | undefined;
        if (method === 'turn/start' && threadId) {
          const inFlight = this.starts.get(threadId);
          if (role === 'oar' && (inFlight?.size || this.busy.has(threadId))) {
            refuse(id, TURN_BUSY, 'Hosted Codex already has a running or starting turn');
            return;
          }
          start = Symbol();
        }
        if (threadId && INPUT_METHODS.has(method)) {
          const inputId = typeof params.clientUserMessageId === 'string' ? params.clientUserMessageId : randomUUID();
          const inputKey = threadId + '\0' + inputId;
          const origin: InputSource = role === 'tui' ? 'human' : role;
          const prior = this.sources.get(inputKey);
          if (prior && prior !== origin) {
            refuse(id, -32602, 'The client user message ID already belongs to another source');
            return;
          }
          remember(this.sources, inputKey, origin);
          params.clientUserMessageId = inputId;
        }
        if (method === 'thread/resume' || method === 'turn/start') params.model = CODEX_MODEL;
        if (method === 'thread/start' || method === 'thread/resume') params.modelProvider = 'openai';
        if (start && threadId && rpcId(id)) {
          const inFlight = this.starts.get(threadId) ?? new Set();
          inFlight.add(start);
          this.starts.set(threadId, inFlight);
        }
        if (rpcId(id)) pending.set(id, { method, threadId, start });
        upstream.send(JSON.stringify({ ...message, ...(message.params === undefined ? {} : { params }) }));
      });

      upstream.read(text => {
        const message = rpcMessage(text);
        const params = object(message.params);
        const { id, method } = message;
        const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
        const turn = object(params.turn);
        if (method === 'model/rerouted' && params.toModel !== CODEX_MODEL) {
          this.onReroute();
          return;
        }
        if (threadId) {
          if (method === 'turn/started' && typeof turn.id === 'string') {
            subscriptions.add(threadId);
            if (!this.completions.has(threadId + '\0' + turn.id)) {
              this.active.set(threadId, message);
              this.busy.add(threadId);
            }
            if (role === 'oar' && seen.get(threadId) === turn.id) return;
            seen.set(threadId, turn.id);
          }
          if (method === 'turn/completed' && typeof turn.id === 'string') {
            remember(this.completions, threadId + '\0' + turn.id, true);
            const active = this.active.get(threadId);
            if (!active || object(object(active.params).turn).id === turn.id) {
              this.active.delete(threadId);
              this.busy.delete(threadId);
            }
          }
          if (method === 'item/started' && role === 'oar') {
            const item = object(params.item);
            if (item.type === 'userMessage' && typeof item.clientId === 'string' &&
                typeof item.id === 'string' && typeof params.turnId === 'string') {
              const source = this.sources.get(threadId + '\0' + item.clientId);
              if (source) send({ method: INPUT_SOURCE, params: {
                source, threadId, turnId: params.turnId, itemId: item.id, clientId: item.clientId,
              } });
            }
          }
        }
        const entry = typeof method !== 'string' && rpcId(id) ? pending.get(id) : undefined;
        if (entry && rpcId(id)) {
          pending.delete(id);
          const result = object(message.result);
          if (entry.start && entry.threadId) {
            this.finishStart(entry.threadId, entry.start);
            const turn = object(result.turn);
            if (typeof turn.id === 'string' && turn.status === 'inProgress' &&
                !this.completions.has(entry.threadId + '\0' + turn.id)) this.busy.add(entry.threadId);
          }
          if (OPEN_METHODS.has(entry.method) && typeof result.model === 'string' &&
              result.model !== CODEX_MODEL) {
            refuse(id, -32602, 'Native thread did not confirm the hosted model');
            return;
          }
          if (OPEN_METHODS.has(entry.method) && message.error === undefined) {
            const opened = object(result.thread).id;
            if (typeof opened === 'string') subscriptions.add(opened);
          }
          if (entry.method === 'thread/resume' && entry.threadId && message.error === undefined) {
            const resumed = entry.threadId;
            const status = object(object(result.thread).status).type;
            if (status === 'idle' && !this.starts.has(resumed) && !this.active.has(resumed)) {
              this.busy.delete(resumed);
            }
            if (status === 'active') this.busy.add(resumed);
            const active = this.active.get(resumed);
            const activeId = object(object(active?.params).turn).id;
            if (role === 'oar' && active && typeof activeId === 'string' && seen.get(resumed) !== activeId) {
              // OAR attaches after this resume reply. Replay the observed native turn start.
              send(message);
              send(active);
              seen.set(resumed, activeId);
              return;
            }
          }
        }
        send(message);
      });
    } catch {
      front.close(1011);
    }
  }

  private finishStart(threadId: string, start: symbol): void {
    const inFlight = this.starts.get(threadId);
    inFlight?.delete(start);
    if (!inFlight?.size) this.starts.delete(threadId);
  }
}
