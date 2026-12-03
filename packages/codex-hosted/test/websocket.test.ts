import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { acceptUnixWebSocket } from '../src/unix-websocket.ts';

test('audit 9: rejects nonminimal length and waits for peer acknowledgement on close', async t => {
  const directory = await mkdtemp('/tmp/cxh-ws-');
  const path = join(directory, 'socket');
  let accepted: ReturnType<typeof acceptUnixWebSocket>;
  let delivered = 0;
  const server = createServer();
  server.on('upgrade', (request, socket, head) => {
    accepted = acceptUnixWebSocket(request, socket, head);
    accepted?.read(() => { delivered++; });
  });
  server.listen(path);
  await once(server, 'listening');
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  const open = async () => {
    const socket = connect(path);
    t.after(() => socket.destroy());
    socket.write('GET /rpc HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    await once(socket, 'data');
    return socket;
  };
  const malformed = await open();
  const close = once(malformed, 'data');
  malformed.write(Buffer.from([0x81, 0xfe, 0, 1, 0, 0, 0, 0, 65]));
  const [response] = await Promise.race([close, new Promise<Buffer[]>(resolve => setTimeout(() => resolve([Buffer.alloc(0)]), 400))]);
  malformed.destroy();
  const normal = await open();
  const frame = once(normal, 'data');
  let ended = false;
  normal.on('end', () => { ended = true; });
  accepted!.close();
  await frame;
  await new Promise(resolve => setTimeout(resolve, 30));
  const endedBeforeAck = ended;
  normal.write(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 3, 232]));
  normal.destroy();
  assert.equal(delivered, 0);
  assert.equal(response.readUInt16BE(2), 1002);
  assert.equal(endedBeforeAck, false);
});
