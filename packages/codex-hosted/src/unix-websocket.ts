import { createConnection } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import { attachNodeWebSocketLifecycle, closeNodeWebSocket } from './orca/node-websocket-lifecycle.ts';
import { NDJSON_MAX_LINE_BYTES } from './orca/main-process-ndjson-framer.ts';

const options = {
  allowSynchronousEvents: false, perMessageDeflate: false, maxPayload: NDJSON_MAX_LINE_BYTES,
};
const server = new WebSocketServer({ ...options, noServer: true, clientTracking: false });

export class UnixWebSocket {
  private readonly ws: WebSocket;

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('error', () => {});
    ws.pause();
  }

  get alive(): boolean {
    return this.ws.readyState === this.ws.OPEN;
  }

  read(onText: (text: string) => void | Promise<unknown>): void {
    attachNodeWebSocketLifecycle(this.ws, onText);
  }

  onClose(callback: (code: number) => void): void {
    this.ws.once('close', callback);
  }

  send(text: string): Promise<boolean> {
    if (!this.alive) return Promise.resolve(false);
    return new Promise(resolve => this.ws.send(text, error => resolve(!error)));
  }

  close(code = 1000): void {
    closeNodeWebSocket(this.ws, code);
  }
}

export function acceptUnixWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer): UnixWebSocket | null {
  if (req.url !== '/rpc' && req.url !== '/') {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    return null;
  }
  let connection: UnixWebSocket | null = null;
  server.handleUpgrade(req, socket, head, ws => { connection = new UnixWebSocket(ws); });
  return connection;
}

export function connectUnixWebSocket(
  socketPath: string, headers: Record<string, string> = {}, timeoutMs = 3000,
): Promise<UnixWebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://localhost/rpc', {
      createConnection: () => createConnection(socketPath),
      ...options, headers, handshakeTimeout: timeoutMs,
    });
    socket.once('error', reject);
    socket.once('open', () => resolve(new UnixWebSocket(socket)));
  });
}
