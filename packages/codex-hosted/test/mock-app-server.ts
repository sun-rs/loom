#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { CODEX_MODEL, object, rpcMessage, type JsonObject } from '../src/protocol.ts';
import { acceptUnixWebSocket, type UnixWebSocket } from '../src/unix-websocket.ts';

const args = process.argv.slice(2);
assert.deepEqual(args.slice(0, 2), ['app-server', '--listen']);
assert.ok(args[2]?.startsWith('unix://'));
assert.ok(args.includes('model="' + CODEX_MODEL + '"'));
const home = process.env.CODEX_HOME!;
mkdirSync(home, { recursive: true });
const storage = join(home, 'mock-rollouts.json');
interface Thread { id: string; name: string | null; model: string; modelProvider: string; durable: boolean; turn?: { id: string; status: string }; queue: JsonObject[] }
const threads = new Map<string, Thread>();
try {
  for (const thread of JSON.parse(readFileSync(storage, 'utf8')) as Thread[]) {
    threads.set(thread.id, { ...thread, turn: undefined });
  }
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const received: { method: string; params: JsonObject }[] = [];
const peers = new Map<UnixWebSocket, Set<string>>();
let held: (() => void) | undefined;
let hold = false;
let slowInitialize = false;

function save(): void {
  writeFileSync(storage, JSON.stringify([...threads.values()].filter(thread => thread.durable)));
}

function broadcast(method: string, threadId: string, details: JsonObject = {}): void {
  for (const [peer, subscriptions] of peers) {
    if (subscriptions.has(threadId)) peer.send(JSON.stringify({ method, params: { threadId, ...details } }));
  }
}

function echo(thread: Thread, params: JsonObject): void {
  const turnId = thread.turn!.id;
  const item = { id: randomUUID(), type: 'userMessage', content: params.input, clientId: params.clientUserMessageId };
  broadcast('item/started', thread.id, { turnId, item });
  broadcast('item/completed', thread.id, { turnId, item });
}

function start(thread: Thread, params: JsonObject, reply: (result: JsonObject) => void): void {
  if (thread.turn) {
    reply({ turn: thread.turn });
  } else {
    thread.turn = { id: randomUUID(), status: 'inProgress' };
    thread.durable = true;
    save();
    reply({ turn: thread.turn });
    broadcast('turn/started', thread.id, { turn: thread.turn });
  }
  echo(thread, params);
  if (process.env.MOCK_AUTO_COMPLETE === 'yes') complete(thread, 'completed');
}

function complete(thread: Thread, status: string): void {
  assert.ok(thread.turn);
  const turn = { ...thread.turn, status };
  thread.turn = undefined;
  if (status === 'completed') {
    broadcast('item/agentMessage/delta', thread.id, { turnId: turn.id, itemId: randomUUID(), delta: '42' });
  }
  broadcast('turn/completed', thread.id, { turn });
  if (status === 'completed' && thread.queue.length) start(thread, thread.queue.shift()!, () => {});
}

const server = createServer();
server.on('upgrade', (req, socket, head) => {
  const peer = acceptUnixWebSocket(req, socket, head);
  if (!peer) return;
  const subscriptions = new Set<string>();
  peers.set(peer, subscriptions);
  peer.onClose(() => peers.delete(peer));
  peer.read(text => {
    const message = rpcMessage(text);
    if (typeof message.method !== 'string') return;
    const method = message.method;
    const params = object(message.params);
    const reply = (result: JsonObject) => {
      if (message.id !== undefined) peer.send(JSON.stringify({ id: message.id, result }));
    };
    const error = (messageText: string) => peer.send(JSON.stringify({
      id: message.id, error: { code: -32600, message: messageText },
    }));
    if (!method.startsWith('test/')) received.push({ method, params });

    if (method === 'initialize') {
      if (slowInitialize) {
        slowInitialize = false;
        setTimeout(() => reply({ userAgent: 'mock/0.173.0 (test)' }), 2300);
      } else reply({ userAgent: 'mock/0.173.0 (test)' });
      return;
    }
    if (method === 'initialized') return;
    if (method === 'thread/start') {
      const thread = { id: randomUUID(), name: null, model: CODEX_MODEL, modelProvider: 'openai', durable: false, queue: [] };
      threads.set(thread.id, thread);
      subscriptions.add(thread.id);
      reply({ thread, model: thread.model, modelProvider: thread.modelProvider });
      return;
    }
    if (method === 'test/slow-initialize') {
      slowInitialize = true;
      reply({});
      return;
    }
    if (method === 'test/descendant') {
      const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{}); console.log("ready"); setInterval(()=>{},1000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
      child.stdout.once('data', () => reply({ pid: child.pid }));
      return;
    }
    if (method === 'test/foreign-thread') {
      const thread: Thread = {
        id: randomUUID(), name: 'Foreign thread fixture', model: CODEX_MODEL,
        modelProvider: 'fixture-provider', durable: true, queue: [],
      };
      threads.set(thread.id, thread);
      save();
      reply({ threadId: thread.id });
      return;
    }
    if (method === 'test/log') {
      reply({ received });
      return;
    }
    if (method === 'test/hold-start') {
      hold = true;
      reply({});
      return;
    }
    if (method === 'test/release-start') {
      held?.();
      held = undefined;
      reply({});
      return;
    }
    const thread = threads.get(String(params.threadId));
    if (!thread) {
      error('thread not found: ' + String(params.threadId));
      return;
    }
    switch (method) {
      case 'thread/name/set':
        thread.name = String(params.name);
        thread.durable ||= process.env.MOCK_NEEDS_SEED !== 'yes';
        save();
        reply({});
        break;
      case 'thread/read':
        reply({ thread: { ...thread, turns: thread.turn ? [thread.turn] : [], status: { type: thread.turn ? 'active' : 'idle' } } });
        break;
      case 'thread/unsubscribe':
        reply({ status: subscriptions.delete(thread.id) ? 'unsubscribed' : 'notSubscribed' });
        break;
      case 'thread/resume':
        if (!thread.durable) {
          error('no rollout found for thread id ' + thread.id);
          break;
        }
        subscriptions.add(thread.id);
        reply({ model: thread.model, modelProvider: thread.modelProvider, thread: { ...thread, status: { type: thread.turn ? 'active' : 'idle' } } });
        break;
      case 'turn/start':
        if (hold) {
          hold = false;
          held = () => start(thread, params, reply);
        } else start(thread, params, reply);
        break;
      case 'turn/steer':
        if (!thread.turn || params.expectedTurnId !== thread.turn.id) {
          error('no active turn to steer');
          break;
        }
        reply({ turnId: thread.turn.id });
        echo(thread, params);
        break;
      case 'test/queue':
        reply({ queue: thread.queue });
        break;
      case 'thread/queue/add':
        thread.queue.push({ ...params, id: randomUUID() });
        reply({ queuedSubmission: thread.queue.at(-1) });
        break;
      case 'thread/queue/update': {
        const item = thread.queue.find(item => item.id === params.queuedSubmissionId);
        if (!item) { error('no submission'); break; }
        item.input = params.input;
        reply({ queuedSubmission: item });
        break;
      }
      case 'turn/interrupt':
        if (params.turnId !== thread.turn?.id) {
          error('no active turn to interrupt');
          break;
        }
        reply({});
        complete(thread, 'interrupted');
        break;
      case 'test/finish':
        complete(thread, 'completed');
        reply({});
        break;
      case 'test/reroute':
        broadcast('model/rerouted', thread.id, { toModel: 'fixture-other-model' });
        break;
      default:
        error('unexpected mock method ' + method);
    }
  });
});
server.listen(args[2].slice('unix://'.length));
