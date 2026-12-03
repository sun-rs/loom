import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { acceptUnixWebSocket, connectUnixWebSocket } from '../src/unix-websocket.ts';

test('audit 9: validates close status and UTF-8, then waits for peer acknowledgement', async t => {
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
  for (const [payload, code] of [
    [[3, 237], 1002], // 1005 is reserved on the wire.
    [[3, 232, 0xff], 1007], // The reason must be valid UTF-8.
  ] as const) {
    const malformed = await open();
    const close = once(malformed, 'data');
    malformed.write(Buffer.from([0x88, 0x80 + payload.length, 0, 0, 0, 0, ...payload]));
    const [response] = await close;
    assert.equal(response.readUInt16BE(2), code);
    malformed.destroy();
  }
  const normal = await open();
  const frame = once(normal, 'data');
  let ended = false;
  normal.on('end', () => { ended = true; });
  accepted!.close();
  await frame;
  await new Promise(resolve => setTimeout(resolve, 30));
  const endedBeforeAck = ended;
  const fin = once(normal, 'end');
  normal.write(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 3, 232]));
  await fin;
  assert.equal(delivered, 0);
  assert.equal(endedBeforeAck, false);
});


test('audit 9: a paused downstream eventually receives every message across two Unix WebSocket hops', { timeout: 10_000 }, async t => {
  const directory = await mkdtemp('/tmp/cxh-ws-');
  const first = join(directory, 'first');
  const second = join(directory, 'second');
  const payload = '资料'.repeat(150_000);
  const sink = createServer();
  const relay = createServer();
  const count = 24;
  let release!: () => void;
  const resume = new Promise<void>(resolve => { release = resolve; });
  let finish!: (items: string[]) => void;
  const received = new Promise<string[]>(resolve => { finish = resolve; });
  let closeCode: number | undefined;
  sink.on('upgrade', (request, socket, head) => {
    const peer = acceptUnixWebSocket(request, socket, head)!;
    const items: string[] = [];
    peer.read(async message => {
      await resume;
      assert.equal(message.slice(3), payload);
      items.push(message.slice(0, 3));
      if (items.length === count) finish(items);
    });
  });
  relay.on('upgrade', async (request, socket, head) => {
    const peer = acceptUnixWebSocket(request, socket, head)!;
    const downstream = await connectUnixWebSocket(second);
    peer.onClose(() => downstream.close());
    downstream.onClose(() => peer.close());
    downstream.read(text => peer.send(text));
    peer.read(text => downstream.send(text));
  });
  sink.listen(second);
  relay.listen(first);
  await Promise.all([once(sink, 'listening'), once(relay, 'listening')]);
  const sender = new WebSocket('ws+unix://' + first + ':/rpc');
  sender.on('close', code => { closeCode = code; });
  t.after(async () => {
    release();
    sender.terminate();
    sink.close();
    relay.close();
    await rm(directory, { recursive: true, force: true });
  });
  await once(sender, 'open');
  const ids = Array.from({ length: count }, (_, index) => index.toString().padStart(3, '0'));
  const send = (data: string | Buffer, fin = true) => new Promise<void>((resolve, reject) => {
    sender.send(data, { fin, binary: false }, error => error ? reject(error) : resolve());
  });
  const firstFrame = Buffer.from(ids[0] + payload);
  // Split the first UTF-8 character between continuation frames with a ping in between.
  const pong = once(sender, 'pong');
  const writing = (async () => {
    await send(firstFrame.subarray(0, 4), false);
    sender.ping('between fragments');
    await Promise.all([send(firstFrame.subarray(4)), ...ids.slice(1).map(id => send(id + payload))]);
  })();
  await delay(125);
  assert.equal(closeCode, undefined);
  assert.ok(sender.bufferedAmount > 0, 'backpressure propagated to the first sender');
  release();
  await writing;
  assert.equal(String((await pong)[0]), 'between fragments');
  assert.deepEqual(await received, ids);
});
