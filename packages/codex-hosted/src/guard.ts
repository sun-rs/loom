import { randomUUID } from 'node:crypto';
import {
  CODEX_MODEL, INPUT_SOURCE, TURN_BUSY, TURN_QUEUED, TURN_UNCONFIRMED,
  object, rpcId, rpcMessage, type ClientRole, type InputSource, type JsonObject, type ModelRejection, type RpcId,
} from './protocol.ts';
import { approvedRoute, localReplies, permitted, pinModel } from './rpc-policy.ts';
import { connectUnixWebSocket, type UnixWebSocket } from './unix-websocket.ts';
import { CodexAppServerTimeoutError } from './orca/codex-app-server-request-error.ts';
import { codexTurnId } from './orca/codex-shared-server-frames.ts';
import { createDeferred } from './orca/browser-screencast-binary-control-test-harness.ts';
import { CodexSharedServerLease } from './orca/codex-shared-server-lease.ts';
import { CodexSharedServerRequests } from './orca/codex-shared-server-requests.ts';
import { CodexSharedServerKeep } from './orca/codex-shared-server-keep.ts';
import { CODEX_SHARED_SERVER_HUNG_MS } from './orca/codex-shared-server-hang-watch.ts';
import { readCodexSharedThread } from './orca/codex-shared-server-open-work.ts';
import { CodexSharedServerTurns } from './orca/codex-shared-server-turns.ts';

interface QueueReceipt {
  queueKey: string;
  createdBy: InputSource;
  lastModifiedBy: InputSource;
}

interface Pending {
  method: string;
  threadId?: string;
  revision?: number;
  start?: { resolve: () => void; reject: (error: Error) => void };
  timer?: ReturnType<typeof setTimeout>;
  editKey?: string;
  queuedStart?: boolean;
}

const INPUT_METHODS = new Set(['turn/start', 'turn/steer', 'thread/queue/add']);
const START_METHODS = new Set(['turn/start', 'thread/queue/start']);
const OPEN_METHODS = new Set(['thread/start', 'thread/resume']);
const MAX_RECEIPTS = 8192;

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_RECEIPTS) map.delete(map.keys().next().value!);
}

export class ModelGuard {
  private readonly backend: string;
  private readonly onReroute: () => void;
  private readonly turns = new CodexSharedServerTurns();
  private readonly peers = new Map<UnixWebSocket, CodexSharedServerLease>();
  private readonly keep = new CodexSharedServerKeep();
  private readonly unobserved = new Set<string>();
  private readonly active = new Map<string, JsonObject>();
  private readonly knownBusy = new Set<string>();
  private readonly revisions = new Map<string, number>();
  private readonly verifiedThreads = new Set<string>();
  private readonly named = new Set<string>();
  private readonly sources = new Map<string, InputSource>();
  private readonly queue = new Map<string, QueueReceipt>();
  private readonly queueIds = new Map<string, string>();
  private readonly editing = new Set<string>();
  private readonly attempts: ModelRejection[] = [];
  private closed = false;

  constructor(backend: string, onReroute: () => void) {
    this.backend = backend;
    this.onReroute = onReroute;
  }

  rejections() {
    return this.attempts.slice();
  }

  reset(): void {
    this.closed = true;
    for (const peer of this.peers.keys()) peer.close(1012);
    this.peers.clear();
    this.turns.endAll();
  }

  waitForIdle(threadId: string, ms: number): Promise<boolean> {
    return this.turns.waitUntil(() => this.closed || !this.busy(threadId), ms, threadId)
      .then(idle => idle && !this.closed);
  }

  private busy(threadId: string): boolean {
    return this.turns.anyStartPending([threadId]) || !!this.turns.runningOn(threadId) || this.knownBusy.has(threadId);
  }

  private bump(threadId: string): void {
    this.revisions.set(threadId, (this.revisions.get(threadId) ?? 0) + 1);
    this.turns.changed(threadId);
  }

  private unobserve(subscriptions: Set<string>, threadId: string): void {
    subscriptions.delete(threadId);
    if (![...this.peers.values()].some(lease => lease.threads.has(threadId))) {
      this.active.delete(threadId);
      this.unobserved.add(threadId);
    }
  }

  private snapshot(threadId: string, thread: JsonObject): void {
    const status = object(thread.status).type;
    if (status === 'idle' || status === 'notLoaded') {
      this.turns.noteIdle(threadId);
      this.active.delete(threadId);
      this.knownBusy.delete(threadId);
    } else if (status === 'active') this.knownBusy.add(threadId);
    this.turns.changed(threadId);
  }

  async attach(front: UnixWebSocket, role: ClientRole): Promise<void> {
    if (this.closed) { front.close(1012); return; }
    const origin: InputSource = role === 'tui' ? 'human' : role;
    const lease = new CodexSharedServerLease(() => {
      this.peers.delete(front);
      for (const threadId of lease.threads) this.unobserve(lease.threads, threadId);
    });
    const subscriptions = lease.threads;
    const unsubscribed = new Set<string>();
    this.peers.set(front, lease);
    front.onClose(() => lease.endQuietly());
    try {
      const upstream = await connectUnixWebSocket(this.backend);
      if (!front.alive || this.closed) { upstream.close(); return; }
      const pending = new Map<RpcId, Pending>();
      const reads = new Map<RpcId, (reply: JsonObject) => void>();
      const serverRequests = new CodexSharedServerRequests();
      const seen = new Map<string, string>();
      const send = (message: JsonObject) => front.send(JSON.stringify(message));
      const refuse = (id: unknown, code: number, message: string, data?: JsonObject) =>
        rpcId(id) ? send({ id, error: { code, message, data } }) : Promise.resolve(false);
      const settleUnconfirmed = (entry: Pending) => {
        clearTimeout(entry.timer);
        entry.start?.reject(new CodexAppServerTimeoutError('Native turn start is unconfirmed'));
        if (entry.editKey) {
          this.editing.delete(entry.editKey);
          const clientId = this.queueIds.get(entry.editKey);
          if (clientId && entry.threadId) {
            const receipt = this.queue.get(entry.threadId + '\0' + clientId);
            if (receipt) receipt.lastModifiedBy = 'unknown';
          }
        }
      };
      lease.outstanding.add(() => {
        for (const entry of pending.values()) {
          clearTimeout(entry.timer);
          if (!this.closed) settleUnconfirmed(entry);
          else entry.start?.resolve();
        }
        pending.clear();
        for (const read of reads.values()) read({});
        serverRequests.clear();
      });
      front.onClose(() => upstream.close());
      upstream.onClose(() => {
        lease.endQuietly();
        front.close(1012);
      });

      const metadata = this.keep.limited({
        async request(method, params, options) {
          const id = 'host-read-' + randomUUID();
          const { promise, resolve } = createDeferred<JsonObject>();
          const timer = setTimeout(() => resolve({}), options?.timeoutMs ?? 5000);
          reads.set(id, resolve);
          try {
            if (!await upstream.send(JSON.stringify({ id, method, params }))) return {};
            return (await promise).result;
          } finally {
            clearTimeout(timer);
            reads.delete(id);
          }
        },
      }, { live: () => front.alive && upstream.alive });
      const readThread = (threadId: string) => readCodexSharedThread(metadata, threadId).catch(() => ({} as JsonObject));

      front.read(async text => {
        const message = rpcMessage(text);
        const { id, method } = message;
        if (typeof method !== 'string') {
          if (rpcId(id) && serverRequests.answer(id)) await upstream.send(text);
          return;
        }
        const params = object(message.params);
        if ((message.params != null && params !== message.params) || !permitted(method, params, role)) {
          const model = typeof params.model === 'string' && /^[\w.-]{1,80}$/.test(params.model)
            ? params.model : undefined;
          this.attempts.push({ role, method: method.slice(0, 100), ...(model === undefined ? {} : { model }) });
          if (this.attempts.length > 40) this.attempts.shift();
          await refuse(id, -32602, 'Hosted Codex refused the method or model override');
          return;
        }
        if (method === 'initialized') { await upstream.send(text); return; }
        if (!rpcId(id) || pending.has(id)) { front.close(1002); return; }
        const local = localReplies.get(method);
        if (local) { await send({ id, result: local }); return; }
        const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
        if (method === 'thread/resume' && threadId && !this.named.has(threadId)) {
          const thread = await readThread(threadId);
          if (!approvedRoute(thread) || typeof thread.name !== 'string' || !thread.name.trim()) {
            await refuse(id, -32602, 'Hosted Codex requires a pre-named thread with an approved model and provider');
            return;
          }
          this.verifiedThreads.add(threadId);
          this.named.add(threadId);
        }
        if (threadId && (method === 'thread/name/set' || method === 'thread/settings/update') &&
            !this.verifiedThreads.has(threadId)) {
          await refuse(id, -32602, 'Hosted Codex has no approved model and provider for this thread');
          return;
        }

        let forwarded = method;
        if (threadId && START_METHODS.has(method) && this.unobserved.has(threadId) &&
            !this.turns.anyStartPending([threadId])) {
          const revision = this.revisions.get(threadId);
          const thread = await readThread(threadId);
          if (revision === this.revisions.get(threadId)) this.snapshot(threadId, thread);
        }
        if (threadId && (START_METHODS.has(method) || INPUT_METHODS.has(method) ||
            method.startsWith('thread/queue/') && method !== 'thread/queue/list')) {
          if (!this.named.has(threadId)) { await refuse(id, -32602, 'Hosted Codex requires a pre-named thread'); return; }
          if (START_METHODS.has(method) && this.busy(threadId)) {
            if (role !== 'tui' || method !== 'turn/start') {
              await refuse(id, TURN_BUSY, 'Hosted Codex already has a running or starting turn');
              return;
            }
            forwarded = 'thread/queue/add';
          }
        }
        if (threadId && INPUT_METHODS.has(forwarded)) {
          const inputId = typeof params.clientUserMessageId === 'string' ? params.clientUserMessageId : randomUUID();
          const key = threadId + '\0' + inputId;
          const prior = this.sources.get(key);
          if (prior && prior !== origin) {
            await refuse(id, -32602, 'The client user message ID already belongs to another source');
            return;
          }
          remember(this.sources, key, origin);
          params.clientUserMessageId = inputId;
        }
        const entry: Pending = { method: forwarded, threadId };
        if (threadId && START_METHODS.has(forwarded)) {
          const start = createDeferred<void>();
          entry.start = start;
          this.turns.trackStart(threadId, start.promise);
          this.bump(threadId);
        }
        if (threadId && (forwarded === 'thread/resume' || forwarded === 'thread/read')) {
          entry.revision = this.revisions.get(threadId);
        }
        if (threadId && forwarded === 'thread/queue/update' && typeof params.queuedSubmissionId === 'string') {
          entry.editKey = threadId + '\0' + params.queuedSubmissionId;
          if (this.editing.has(entry.editKey)) { await refuse(id, TURN_BUSY, 'Queue entry already has an edit in flight'); return; }
          this.editing.add(entry.editKey);
        }
        const timeout = entry.start || INPUT_METHODS.has(forwarded) || entry.editKey ? 30_000 : CODEX_SHARED_SERVER_HUNG_MS;
        entry.timer = setTimeout(() => {
          settleUnconfirmed(entry);
          void refuse(id, TURN_UNCONFIRMED, 'Native Codex did not confirm the operation. It may have been accepted.');
          front.close(1011);
        }, timeout);
        entry.queuedStart = method !== forwarded;
        pending.set(id, entry);
        const outgoing = entry.queuedStart ? { threadId, input: params.input, clientUserMessageId: params.clientUserMessageId } : params;
        pinModel(forwarded, outgoing);
        await upstream.send(JSON.stringify({ ...message, method: forwarded, params: outgoing }));
      });

      upstream.read(async text => {
        const message = rpcMessage(text);
        const params = object(message.params);
        const { method, id } = message;
        const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
        const settings = object(params.threadSettings);
        if (method === 'model/rerouted' && params.toModel !== CODEX_MODEL ||
            method === 'thread/settings/updated' && !approvedRoute(settings)) {
          this.onReroute();
          return;
        }
        if (typeof method === 'string') {
          if (rpcId(id) && !serverRequests.admit({ kind: 'request', request: { id, method, params } })) return;
          if (method === 'serverRequest/resolved') serverRequests.resolved(params);
          if (threadId && !await observe(method, threadId, params, message)) return;
          await send(message);
          return;
        }
        if (!rpcId(id)) return;
        const internal = reads.get(id);
        if (internal) { internal(message); return; }
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        clearTimeout(entry.timer);
        entry.start?.resolve();
        if (entry.editKey) this.editing.delete(entry.editKey);
        if (message.error !== undefined) { await send(message); return; }
        const result = object(message.result);
        const opened = object(result.thread).id;
        if (OPEN_METHODS.has(entry.method)) {
          if (!approvedRoute(result)) {
            this.onReroute();
            return;
          }
          if (typeof opened === 'string') {
            this.verifiedThreads.add(opened);
            subscriptions.add(opened);
            this.unobserved.delete(opened);
            unsubscribed.delete(opened);
          }
        }
        if (entry.threadId) {
          const threadId = entry.threadId;
          if (entry.method === 'thread/name/set') this.named.add(threadId);
          if (entry.method === 'thread/unsubscribe' &&
              ['unsubscribed', 'notSubscribed', 'notLoaded'].includes(String(result.status))) {
            this.unobserve(subscriptions, threadId);
            unsubscribed.add(threadId);
            seen.delete(threadId);
          }
          const turn = object(result.turn);
          if (entry.start && turn.status === 'inProgress' && typeof turn.id === 'string') {
            this.turns.noteStarted(threadId, turn.id);
          }
          if (entry.method === 'thread/queue/add' || entry.method === 'thread/queue/update') {
            this.recordQueue(threadId, object(result.queuedSubmission), origin, entry.method === 'thread/queue/update');
          }
          if (entry.queuedStart) {
            const active = object(object(this.active.get(threadId)?.params).turn);
            if (active.id === this.turns.runningOn(threadId) && typeof active.id === 'string') {
              await send({ id, result: { turn: active, queuedSubmission: result.queuedSubmission } });
            } else {
              await refuse(id, TURN_QUEUED, 'Input accepted by the native queue', { queued: true });
            }
            return;
          }
          if (entry.method === 'thread/resume' || entry.method === 'thread/read') {
            const thread = object(result.thread);
            const current = this.revisions.get(threadId);
            const state = object(thread.status).type;
            if (entry.revision === current && typeof state === 'string') this.snapshot(threadId, thread);
            if (entry.method === 'thread/resume' && (entry.revision !== current || state === undefined)) {
              // Don't hold the receive hop while waiting for the same hop to deliver the read reply.
              const revision = this.revisions.get(threadId);
              void readThread(threadId).then(fresh => {
                if (revision === this.revisions.get(threadId)) this.snapshot(threadId, fresh);
              });
            }
            const active = this.active.get(threadId);
            const activeId = codexTurnId(object(active?.params));
            if (entry.method === 'thread/resume' && role === 'oar' && state === 'active' &&
                active && activeId && seen.get(threadId) !== activeId) {
              await send(message);
              seen.set(threadId, activeId);
              await send(active);
              return;
            }
          }
        }
        await send(message);
      });

      const guard = this;
      async function observe(method: string, threadId: string, params: JsonObject, message: JsonObject): Promise<boolean> {
        if (unsubscribed.has(threadId)) return false;
        const turnId = codexTurnId(params);
        if (turnId && (method === 'turn/started' || method === 'turn/completed')) {
          const running = guard.turns.runningOn(threadId);
          guard.turns.observe(method, params);
          const now = guard.turns.runningOn(threadId);
          if (method === 'turn/started') {
            if (now !== turnId) return role !== 'oar';
            guard.active.set(threadId, message);
            guard.knownBusy.delete(threadId);
            if (seen.get(threadId) === turnId && role === 'oar') return false;
            seen.set(threadId, turnId);
          } else if (now === undefined) {
            guard.active.delete(threadId);
            guard.knownBusy.delete(threadId);
          }
          if (running !== now || method === 'turn/completed') guard.bump(threadId);
        }
        const item = object(params.item);
        if (method === 'item/started' && role === 'oar' && turnId && item.type === 'userMessage' &&
            typeof item.clientId === 'string' && typeof item.id === 'string') {
          const key = threadId + '\0' + item.clientId;
          const queue = guard.queue.get(key);
          const source = queue && guard.editing.has(queue.queueKey) ? 'unknown' :
            queue?.lastModifiedBy ?? guard.sources.get(key) ?? 'unknown';
          await send({ method: INPUT_SOURCE, params: { source, threadId, turnId, itemId: item.id,
            clientId: item.clientId, ...(queue ? { createdBy: queue.createdBy, lastModifiedBy: source } : {}) } });
        }
        return true;
      }
    } catch {
      front.close(1011);
    }
  }

  private recordQueue(threadId: string, item: JsonObject, origin: InputSource, edited: boolean): void {
    if (typeof item.id !== 'string' || typeof item.clientUserMessageId !== 'string') return;
    const key = threadId + '\0' + item.clientUserMessageId;
    const queueKey = threadId + '\0' + item.id;
    remember(this.queueIds, queueKey, item.clientUserMessageId);
    const createdBy = this.queue.get(key)?.createdBy ?? this.sources.get(key) ?? (edited ? 'unknown' : origin);
    remember(this.queue, key, { queueKey, createdBy, lastModifiedBy: origin });
  }
}
