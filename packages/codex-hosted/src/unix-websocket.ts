import { createHash, randomBytes } from 'node:crypto';
import { request, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const MAX_MESSAGE = 16 * 1024 * 1024;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key: string): string {
  return createHash('sha1').update(key + WS_GUID).digest('base64');
}

function isUpgrade(headers: IncomingMessage['headers']): boolean {
  return headers.upgrade?.toLowerCase() === 'websocket' &&
    headers.connection?.split(',').some(value => value.trim().toLowerCase() === 'upgrade') === true;
}

/** Local, text-only RFC 6455 transport. No extensions or compression are negotiated. */
export class UnixWebSocket {
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private length = 0;
  private closed = false;

  private socket: Duplex;
  private client: boolean;

  constructor(socket: Duplex, head: Buffer, client: boolean) {
    this.socket = socket;
    this.client = client;
    socket.pause();
    if (head.length) socket.unshift(head);
    socket.on('error', () => socket.destroy());
    socket.on('end', () => socket.destroy());
  }

  get alive(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  read(onText: (text: string) => void): void {
    this.socket.on('data', (data: Buffer) => {
      try {
        this.readFrames(data, onText);
      } catch {
        this.close(1002);
      }
    });
    this.socket.resume();
  }

  onClose(callback: () => void): void {
    this.socket.once('close', callback);
  }

  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  send(text: string): void {
    this.frame(1, Buffer.from(text));
  }

  close(code = 1000): void {
    if (!this.alive) return;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code);
    this.frame(8, payload);
    this.closed = true;
    // Destroy both halves when the close frame is flushed.
    this.socket.end(() => this.socket.destroy());
  }

  private frame(opcode: number, data: Buffer): void {
    if (!this.alive) return;
    if (data.length > MAX_MESSAGE || this.socket.writableLength > MAX_MESSAGE) {
      this.socket.destroy();
      return;
    }
    const indicator = data.length < 126 ? data.length : data.length <= 0xffff ? 126 : 127;
    const offset = indicator < 126 ? 2 : indicator === 126 ? 4 : 10;
    const maskLength = this.client ? 4 : 0;
    const frame = Buffer.allocUnsafe(offset + maskLength + data.length);
    frame[0] = 0x80 | opcode;
    frame[1] = indicator | (this.client ? 0x80 : 0);
    if (indicator === 126) frame.writeUInt16BE(data.length, 2);
    if (indicator === 127) frame.writeBigUInt64BE(BigInt(data.length), 2);
    if (this.client) {
      const mask = randomBytes(4);
      mask.copy(frame, offset);
      for (let index = 0; index < data.length; index++) {
        frame[offset + 4 + index] = data[index]! ^ mask[index % 4]!;
      }
    } else {
      data.copy(frame, offset);
    }
    this.socket.write(frame);
  }

  private readFrames(data: Buffer, onText: (text: string) => void): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, data]) : data;
    while (this.alive && this.buffer.length >= 2) {
      const first = this.buffer[0]!;
      const second = this.buffer[1]!;
      const final = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      const control = opcode >= 8;
      let size = second & 0x7f;
      const offset = size < 126 ? 2 : size === 126 ? 4 : 10;
      if (first & 0x70 || masked === this.client || (control && (!final || size > 125))) {
        throw new Error('Invalid WebSocket frame');
      }
      if (this.buffer.length < offset) return;
      if (size === 126) size = this.buffer.readUInt16BE(2);
      else if (size === 127) {
        const extended = this.buffer.readBigUInt64BE(2);
        if (extended > BigInt(MAX_MESSAGE)) throw new Error('WebSocket frame too large');
        size = Number(extended);
      }
      const bodyStart = offset + (masked ? 4 : 0);
      if (this.buffer.length < bodyStart + size) return;
      const payload = Buffer.from(this.buffer.subarray(bodyStart, bodyStart + size));
      if (masked) {
        for (let index = 0; index < payload.length; index++) {
          payload[index] = payload[index]! ^ this.buffer[offset + index % 4]!;
        }
      }
      this.buffer = this.buffer.subarray(bodyStart + size);
      if (opcode === 8) {
        if (payload.length === 1) throw new Error('Invalid WebSocket close');
        this.frame(8, payload);
        this.closed = true;
        this.socket.end(() => this.socket.destroy());
        return;
      }
      if (opcode === 9) this.frame(10, payload);
      if (opcode === 9 || opcode === 10) continue;
      if ((opcode !== 0 && opcode !== 1) || (opcode === 0) !== (this.fragments.length > 0)) {
        throw new Error('Expected a WebSocket text message');
      }
      this.length += size;
      if (this.length > MAX_MESSAGE) throw new Error('WebSocket message too large');
      this.fragments.push(payload);
      if (final) {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(this.fragments, this.length));
        this.fragments = [];
        this.length = 0;
        onText(text);
      }
    }
  }
}

export function acceptUnixWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer): UnixWebSocket | null {
  const key = req.headers['sec-websocket-key'];
  if (req.method !== 'GET' || (req.url !== '/rpc' && req.url !== '/') || !isUpgrade(req.headers) ||
      req.headers['sec-websocket-version'] !== '13' || typeof key !== 'string' ||
      !/^[a-zA-Z0-9+/]{22}==$/.test(key)) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Accept: ' + acceptKey(key), '', '',
  ].join('\r\n'));
  return new UnixWebSocket(socket, head, false);
}

export function connectUnixWebSocket(
  socketPath: string, headers: Record<string, string> = {}, timeoutMs = 3000,
): Promise<UnixWebSocket> {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64');
    const req = request({
      socketPath, path: '/rpc', agent: false,
      headers: {
        ...headers, Host: 'localhost', Upgrade: 'websocket', Connection: 'Upgrade',
        'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
      },
    });
    const timeout = setTimeout(() => req.destroy(new Error('Unix WebSocket handshake timed out')), timeoutMs);
    req.on('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    req.on('response', response => {
      response.destroy();
      req.destroy(new Error('Unix WebSocket upgrade rejected (HTTP ' + response.statusCode + ')'));
    });
    req.on('upgrade', (response, socket, head) => {
      clearTimeout(timeout);
      if (!isUpgrade(response.headers) || response.headers['sec-websocket-accept'] !== acceptKey(key) ||
          response.headers['sec-websocket-extensions'] !== undefined) {
        socket.destroy();
        reject(new Error('Invalid Unix WebSocket upgrade response'));
        return;
      }
      resolve(new UnixWebSocket(socket, head, true));
    });
    req.end();
  });
}
