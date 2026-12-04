import { AppServerClient } from './app-server-client.ts';
import { CODEX_MODEL, object, rpcId, rpcMessage, type ClientRole, type ModelRejection, type RpcId } from './protocol.ts';
import { approvedRoute, permitted, pinModel } from './rpc-policy.ts';
import { localReplies, modelThreadMethods, openThreadMethods } from './rpc-policy-data.ts';
import { connectUnixWebSocket, type UnixWebSocket } from './unix-websocket.ts';
import { codexOpenedThreadId } from './orca/codex-shared-server-frames.ts';
import { readCodexSharedThread } from './orca/codex-shared-server-open-work.ts';

export class ModelGuard {
  private readonly backend: string;
  private readonly onReroute: () => void;
  private readonly permissionProfile?: string;
  private readonly effort?: string;
  private readonly peers = new Set<UnixWebSocket>();
  private readonly verifiedThreads = new Set<string>();
  private readonly attempts: ModelRejection[] = [];
  private closed = false;

  constructor(backend: string, onReroute: () => void, permissionProfile?: string, effort?: string) {
    this.backend = backend;
    this.onReroute = onReroute;
    this.permissionProfile = permissionProfile;
    this.effort = effort;
  }

  rejections() {
    return this.attempts.slice();
  }

  reset(): void {
    this.closed = true;
    for (const peer of this.peers) peer.close(1012);
    this.peers.clear();
  }

  private async approvedThread(threadId: string): Promise<boolean> {
    const { client } = await AppServerClient.connect(this.backend);
    try {
      const thread = await readCodexSharedThread({
        request: (method, params, options) => client.request(method, object(params), options?.timeoutMs ?? undefined),
      }, threadId);
      return approvedRoute(thread) && typeof thread.name === 'string' && !!thread.name.trim();
    } finally {
      client.close();
    }
  }

  async attach(front: UnixWebSocket, role: ClientRole): Promise<void> {
    if (this.closed) { front.close(1012); return; }
    this.peers.add(front);
    front.onClose(() => this.peers.delete(front));
    try {
      const upstream = await connectUnixWebSocket(this.backend);
      if (!front.alive || this.closed) { upstream.close(); return; }
      front.onClose(() => upstream.close());
      upstream.onClose(() => front.close(1012));
      const opens = new Set<RpcId>();
      const send = (message: unknown) => front.send(JSON.stringify(message));
      front.read(async text => {
        const message = rpcMessage(text);
        const { id, method } = message;
        if (typeof method !== 'string') return upstream.send(text);
        const params = object(message.params);
        const threadId = typeof params.threadId === 'string' ? params.threadId : '';
        const verified = this.verifiedThreads.has(threadId);
        const resumeEffort = verified && role === 'tui' && method === 'thread/resume' ? this.effort : undefined;
        if ((message.params != null && params !== message.params) ||
            !permitted(method, params, role, resumeEffort) || modelThreadMethods.has(method) && !verified ||
            method === 'thread/resume' && !verified && (this.permissionProfile || !await this.approvedThread(threadId).catch(() => false)) ||
            this.permissionProfile && (params.sandboxPolicy != null || params.sandbox != null || method === 'thread/settings/update')) {
          const model = typeof params.model === 'string' && /^[\w.-]{1,80}$/.test(params.model) ? params.model : undefined;
          this.attempts.push({ role, method: method.slice(0, 100), ...(model === undefined ? {} : { model }) });
          if (this.attempts.length > 40) this.attempts.shift();
          if (rpcId(id)) await send({ id, error: { code: -32602, message: 'Hosted Codex requires an approved model and provider' } });
          return;
        }
        if (method === 'initialized') return upstream.send(text);
        if (!rpcId(id) || opens.has(id)) { front.close(1002); return; }
        const local = localReplies.get(method);
        if (local) return send({ id, result: local });
        if (!front.alive || this.closed) return;
        if (openThreadMethods.has(method)) {
          opens.add(id);
          if (this.permissionProfile) Object.assign(params, { permissions: this.permissionProfile, approvalPolicy: 'never' });
        }
        pinModel(method, params);
        return upstream.send(JSON.stringify({ ...message, params }));
      });

      upstream.read(text => {
        const { id, method, params: raw, result, error } = rpcMessage(text);
        const params = object(raw);
        if (method === 'model/rerouted' && params.toModel !== CODEX_MODEL ||
            method === 'thread/settings/updated' && !approvedRoute(object(params.threadSettings))) return this.onReroute();
        if (method === undefined && rpcId(id) && opens.delete(id) && error === undefined) {
          if (!approvedRoute(object(result))) return this.onReroute();
          if (this.permissionProfile && object(object(result).activePermissionProfile).id !== this.permissionProfile)
            return send({ id, error: { code: -32602, message: 'Hosted Codex did not confirm the role permissions' } });
          const threadId = codexOpenedThreadId(result);
          if (threadId) this.verifiedThreads.add(threadId);
        }
        return front.send(text);
      });
    } catch {
      front.close(1011);
    }
  }
}
