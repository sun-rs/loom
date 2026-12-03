import { connectUnixWebSocket, type UnixWebSocket } from './unix-websocket.ts';

export const CODEX_MODEL = 'gpt-6.2-sol';
export const CLIENT_ROLE = 'x-loom-codex-role';
export const INPUT_SOURCE = 'codex-hosted/inputSource';
export const TURN_BUSY = -32072;
export type JsonObject = Record<string, unknown>;
export type RpcId = number | string;

export function object(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {};
}

export function rpcMessage(text: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON-RPC message');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected a JSON-RPC object');
  }
  return object(value);
}

export function rpcId(value: unknown): value is RpcId {
  return typeof value === 'number' || typeof value === 'string';
}

export class RpcError extends Error {
  readonly code: unknown;

  constructor(method: string, code: unknown, message: string) {
    super(method + ' failed: ' + message);
    this.code = code;
  }
}

export class AppServerClient {
  private id = 0;
  private pending = new Map<number, (message: JsonObject | null) => void>();
  private observers = new Set<(message: JsonObject) => void>();

  private socket: UnixWebSocket;

  private constructor(socket: UnixWebSocket) {
    this.socket = socket;
    socket.onClose(() => {
      for (const settle of this.pending.values()) settle(null);
      this.observers.clear();
    });
    socket.read(text => {
      const message = rpcMessage(text);
      if (typeof message.method === 'string') {
        for (const observe of this.observers) observe(message);
      } else if (typeof message.id === 'number') {
        this.pending.get(message.id)?.(message);
      }
    });
  }

  static async connect(path: string, role?: 'host'): Promise<{ client: AppServerClient; version: string }> {
    const socket = await connectUnixWebSocket(path, role ? { [CLIENT_ROLE]: role } : {});
    const client = new AppServerClient(socket);
    try {
      const initialized = await client.request('initialize', {
        clientInfo: { name: 'loom-codex-host', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      }, 2000);
      const match = typeof initialized.userAgent === 'string'
        ? /\/(\d+\.\d+\.\d+\S*)/.exec(initialized.userAgent) : null;
      if (!match?.[1]) throw new Error('Codex initialize did not report a version');
      client.notify('initialized', {});
      return { client, version: match[1] };
    } catch (error) {
      client.close();
      throw error;
    }
  }

  request(method: string, params: JsonObject, timeoutMs = 10_000): Promise<JsonObject> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const finish = (message: JsonObject | null) => {
        this.pending.delete(id);
        clearTimeout(timer);
        if (!message) {
          reject(new Error(method + ' lost its app-server connection'));
        } else if (message.error !== undefined) {
          const { code, message: reason } = object(message.error);
          reject(new RpcError(method, code, typeof reason === 'string' ? reason : 'RPC refused'));
        } else {
          resolve(object(message.result));
        }
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(method + ' timed out'));
      }, timeoutMs);
      this.pending.set(id, finish);
      if (this.socket.alive) this.socket.send(JSON.stringify({ id, method, params }));
      else finish(null);
    });
  }

  observe(fn: (message: JsonObject) => void): () => void {
    this.observers.add(fn);
    return () => this.observers.delete(fn);
  }

  private notify(method: string, params: JsonObject): void {
    this.socket.send(JSON.stringify({ method, params }));
  }

  close(): void {
    this.socket.close();
  }
}
