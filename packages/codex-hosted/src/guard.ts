import { randomUUID } from 'node:crypto';
import {
  CODEX_MODEL, INPUT_SOURCE, TURN_BUSY, TURN_QUEUED, TURN_UNCONFIRMED,
  object, rpcId, rpcMessage, type ClientRole, type InputSource, type JsonObject, type ModelRejection, type RpcId,
} from './protocol.ts';
import { deliveryClock } from './protocol.ts';
import { approvedRoute, permitted, pinModel } from './rpc-policy.ts';
import { localReplies, queueAddFields } from './rpc-policy-data.ts';
import { connectUnixWebSocket, type UnixWebSocket } from './unix-websocket.ts';
import { CodexAppServerTimeoutError } from './orca/codex-app-server-request-error.ts';
import { codexOpenedThreadId, codexTurnId, field } from './orca/codex-shared-server-frames.ts';
import { createDeferred } from './orca/browser-screencast-binary-control-test-harness.ts';
import { CodexSharedServerLease } from './orca/codex-shared-server-lease.ts';
import { CodexSharedServerRequests } from './orca/codex-shared-server-requests.ts';
import { CodexSharedServerKeep } from './orca/codex-shared-server-keep.ts';
import { CODEX_SHARED_SERVER_HUNG_MS } from './orca/codex-shared-server-hang-watch.ts';
import { readCodexSharedThread } from './orca/codex-shared-server-open-work.ts';
import { CodexSharedServerTurns } from './orca/codex-shared-server-turns.ts';

interface Receipt {
  peer: symbol;
  source: InputSource;
}

interface Pending {
  method: string;
  threadId?: string;
  start?: ReturnType<typeof createDeferred<void>>;
  timer?: ReturnType<typeof setTimeout>;
  receipt?: Receipt;
  queuedStart?: boolean;
  clientInputKey?: string;
}

const INPUT_METHODS = new Set(['turn/start', 'turn/steer', 'thread/queue/add']);
const START_METHODS = new Set(['turn/start', 'thread/queue/start']);
const OPEN_METHODS = new Set(['thread/start', 'thread/resume']);
const MAX_RECEIPTS = 8192;

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  if (map.size > MAX_RECEIPTS) map.delete(map.keys().next().value!);
}

export class ModelGuard {
  private readonly backend: string;
  private readonly onReroute: () => void;
  private readonly turns = new CodexSharedServerTurns();
  private readonly peers = new Map<UnixWebSocket, Map<string, JsonObject>>();
  private readonly keep = new CodexSharedServerKeep();
  private readonly verifiedThreads = new Map<string, boolean>();
  private readonly deliveries;
  private readonly sources = new Map<string, Receipt>();
  private readonly attempts: ModelRejection[] = [];
  private closed = false;

  constructor(backend: string, deliveries: { deadlines: Map<string, number>; pending: Map<string, Pending> }, onReroute: () => void) {
    this.backend = backend;
    this.deliveries = deliveries;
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

  private activeFrame(threadId: string): JsonObject | undefined {
    const turnId = this.turns.runningOn(threadId);
    return [...this.peers.values()].map(cache => cache.get(threadId))
      .find(frame => frame && codexTurnId(frame.params) === turnId);
  }

  async attach(front: UnixWebSocket, role: ClientRole): Promise<void> {
    if (this.closed) { front.close(1012); return; }
    const lease = new CodexSharedServerLease(() => { this.peers.delete(front); });
    const seen = new Map<string, JsonObject>();
    const peer = Symbol(role);
    this.peers.set(front, seen);
    front.onClose(() => lease.endQuietly());
    try {
      const upstream = await connectUnixWebSocket(this.backend);
      if (!front.alive || this.closed) { upstream.close(); return; }
      const pending = new Map<RpcId, Pending>();
      const reads = new Map<RpcId, (reply: JsonObject) => void>();
      const serverRequests = new CodexSharedServerRequests();
      const send = (message: JsonObject) => front.send(JSON.stringify(message));
      const refuse = (id: unknown, code: number, message: string, data?: JsonObject) =>
        rpcId(id) ? send({ id, error: { code, message, data } }) : Promise.resolve(false);
      lease.outstanding.add(() => {
        for (const entry of pending.values()) {
          clearTimeout(entry.timer);
          if (this.closed) entry.start?.resolve();
          else entry.start?.reject(new CodexAppServerTimeoutError('Native turn start is unconfirmed'));
          if (entry.receipt) entry.receipt.source = 'unknown';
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
      const readThread = (threadId: string) => readCodexSharedThread(metadata, threadId).catch((): JsonObject => ({}));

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
        if (method === 'thread/resume' && threadId && !this.verifiedThreads.get(threadId)) {
          const thread = await readThread(threadId);
          if (!approvedRoute(thread) || typeof thread.name !== 'string' || !thread.name.trim()) {
            await refuse(id, -32602, 'Hosted Codex requires a pre-named thread with an approved model and provider');
            return;
          }
          this.verifiedThreads.set(threadId, true);
        }
        if (threadId && (method === 'thread/name/set' || method === 'thread/settings/update') &&
            !this.verifiedThreads.has(threadId)) {
          await refuse(id, -32602, 'Hosted Codex has no approved model and provider for this thread');
          return;
        }

        let forwarded = method;
        if (threadId && (START_METHODS.has(method) || INPUT_METHODS.has(method) ||
            method.startsWith('thread/queue/') && method !== 'thread/queue/list') &&
            !this.verifiedThreads.get(threadId)) {
          await refuse(id, -32602, 'Hosted Codex requires a pre-named thread');
          return;
        }
        const entry: Pending = { method, threadId };
        if (threadId && START_METHODS.has(method)) {
          const priorTurn = this.turns.runningOn(threadId);
          let nativeStatus: unknown;
          if (!this.turns.anyStartPending([threadId]) || this.turns.awaitingStatus(threadId)) {
            nativeStatus = field(await readThread(threadId), 'status', 'type');
            if (this.turns.runningOn(threadId) === priorTurn) this.turns.reconcile(threadId, nativeStatus);
          }
          const clientId = params.clientUserMessageId;
          if (typeof clientId === 'string') {
            if ((this.deliveries.deadlines.get(clientId) ?? Infinity) <= deliveryClock()) return void await refuse(id, -32075, 'expired_input');
            if (this.deliveries.pending.has(threadId + '\0input\0' + clientId)) return void await refuse(id, -32076, 'duplicate_pending');
          }
          if (this.turns.awaitingStatus(threadId) && nativeStatus !== 'active') {
            return void await refuse(id, TURN_UNCONFIRMED, 'Native thread/read could not confirm idle after an unanswered start');
          }
          if (nativeStatus === 'active' || this.turns.runningOn(threadId) || this.turns.anyStartPending([threadId])) {
            if (role !== 'tui' || method !== 'turn/start') {
              await refuse(id, TURN_BUSY, 'Hosted Codex already has a running or starting turn');
              return;
            }
            forwarded = 'thread/queue/add';
          }
        }
        if (!front.alive || !upstream.alive) return;
        entry.method = forwarded;
        if (threadId && INPUT_METHODS.has(forwarded)) {
          if (typeof params.clientUserMessageId !== 'string') params.clientUserMessageId = randomUUID();
          const key = threadId + '\0input\0' + params.clientUserMessageId;
          const previous = this.sources.get(key);
          entry.receipt = { peer, source: role === 'tui' ? 'human' : role };
          if (previous && previous.peer !== peer) previous.source = entry.receipt.source = 'unknown';
          remember(this.sources, key, entry.receipt);
          entry.clientInputKey = key;
          if (forwarded === 'turn/start') this.deliveries.pending.set(key, entry);
        }
        if (threadId && START_METHODS.has(forwarded)) {
          entry.start = createDeferred<void>();
          entry.receipt ??= this.sources.get(threadId + '\0queue\0' + params.queuedSubmissionId);
          this.turns.trackStart(threadId, entry.start.promise);
        }
        if (threadId && method === 'thread/queue/update') {
          const edited = this.sources.get(threadId + '\0queue\0' + params.queuedSubmissionId);
          if (edited && edited.peer !== peer) edited.source = 'unknown';
        }
        entry.timer = setTimeout(() => front.close(1011), entry.start ? 30_000 : CODEX_SHARED_SERVER_HUNG_MS);
        entry.queuedStart = method !== forwarded;
        pending.set(id, entry);
        const outgoing = entry.queuedStart
          ? Object.fromEntries(queueAddFields.filter(key => key in params).map(key => [key, params[key]]))
          : params;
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
        if (entry.clientInputKey && this.deliveries.pending.get(entry.clientInputKey) === entry) this.deliveries.pending.delete(entry.clientInputKey);
        if (message.error !== undefined) { await send(message); return; }
        const result = object(message.result);
        const opened = codexOpenedThreadId(result);
        if (OPEN_METHODS.has(entry.method)) {
          if (!approvedRoute(result)) {
            this.onReroute();
            return;
          }
          if (opened && !this.verifiedThreads.has(opened)) this.verifiedThreads.set(opened, false);
        }
        if (entry.threadId) {
          const threadId = entry.threadId;
          if (entry.method === 'thread/name/set') this.verifiedThreads.set(threadId, true);
          if (entry.method === 'thread/unsubscribe') seen.delete(threadId);
          const submissionId = field(result, 'queuedSubmission', 'id');
          if (entry.method === 'thread/queue/add' && entry.receipt && typeof submissionId === 'string') {
            remember(this.sources, threadId + '\0queue\0' + submissionId, entry.receipt);
          }
          const active = this.activeFrame(threadId);
          if (entry.queuedStart) {
            if (active) await send({ id, result: { ...result, turn: field(active, 'params', 'turn') } });
            else await refuse(id, TURN_QUEUED, 'Input accepted by the native queue', { queued: true });
            return;
          }
          if (entry.method === 'thread/resume' && role === 'oar' && active && !seen.has(threadId) &&
              field(result, 'thread', 'status', 'type') === 'active') {
            await send(message);
            seen.set(threadId, active);
            await send(active);
            return;
          }
        }
        await send(message);
      });

      const guard = this;
      async function observe(method: string, threadId: string, params: JsonObject, message: JsonObject): Promise<boolean> {
        const turnId = codexTurnId(params);
        guard.turns.observe(method, params);
        if (method === 'turn/completed') seen.delete(threadId);
        if (method === 'turn/started') {
          if (role === 'oar' && (guard.turns.runningOn(threadId) !== turnId ||
              codexTurnId(seen.get(threadId)?.params) === turnId)) return false;
          seen.set(threadId, message);
        }
        const item = object(params.item);
        if (method !== 'item/started' || !turnId || item.type !== 'userMessage' || typeof item.clientId !== 'string') return true;
        if (guard.turns.runningOn(threadId) === turnId) guard.deliveries.pending.delete(threadId + '\0input\0' + item.clientId);
        if (role === 'oar' && typeof item.id === 'string') {
          const source = guard.sources.get(threadId + '\0input\0' + item.clientId)?.source ?? 'unknown';
          await send({ method: INPUT_SOURCE, params: { source, threadId, turnId, itemId: item.id, clientId: item.clientId } });
        }
        return true;
      }
    } catch {
      front.close(1011);
    }
  }
}
