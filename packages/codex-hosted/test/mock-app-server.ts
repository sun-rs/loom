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
interface Turn { id: string; rootTurnId: string; status: string; items: JsonObject[]; itemsView: 'full'; error: null }
interface Thread {
  id: string;
  name: string | null;
  model: string;
  modelProvider: string;
  durable: boolean;
  turn?: Turn;
  history?: Turn[];
  queue: JsonObject[];
}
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
let withholdThreadRead = false;
let deferredThreadRead: unknown;
let replyToDeferredRead: (() => void) | undefined;
let readThenFail: { threadId: unknown; remaining: number } | undefined;
let slowInitialize = false;

function threadView(thread: Thread, includeTurns = false): JsonObject {
  return {
    id: thread.id, sessionId: thread.id, name: thread.name, model: thread.model,
    modelProvider: thread.modelProvider, status: thread.turn ? { type: 'active', activeFlags: [] } : { type: 'idle' },
    preview: '', ephemeral: false, historyMode: 'paginated', createdAt: 0, updatedAt: 0,
    cwd: process.cwd(), cliVersion: '0.173.0', source: 'appServer', canAcceptDirectInput: true,
    turns: includeTurns ? [...thread.history ?? [], ...thread.turn ? [thread.turn] : []] : [],
  };
}

function opened(thread: Thread, params: JsonObject): JsonObject {
  return {
    thread: threadView(thread, params.excludeTurns !== true), model: thread.model, modelProvider: thread.modelProvider,
    cwd: process.cwd(), approvalPolicy: 'never', approvalsReviewer: 'user',
    sandbox: { type: 'readOnly', networkAccess: false }, multiAgentMode: 'explicitRequestOnly',
    reasoningEffort: 'low', disabledPluginIds: [], runtimeWorkspaceRoots: [], instructionSources: [],
    initialTurnsPage: params.initialTurnsPage ? { data: thread.history ?? [], nextCursor: null, backwardsCursor: null } : null,
  };
}

const initialized = {
  userAgent: 'mock/0.173.0 (test)', codexHome: home, platformFamily: 'unix',
  platformOs: process.platform === 'darwin' ? 'macos' : 'linux',
};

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
  thread.turn!.items.push(item);
  broadcast('item/started', thread.id, { turnId, item });
  broadcast('item/completed', thread.id, { turnId, item });
}

function start(thread: Thread, params: JsonObject, reply: (result: JsonObject) => void): void {
  if (thread.turn) {
    reply({ turn: thread.turn });
  } else {
    const id = randomUUID();
    thread.turn = { id, rootTurnId: id, status: 'inProgress', items: [], itemsView: 'full', error: null };
    thread.durable = true;
    save();
    reply({ turn: thread.turn });
    broadcast('thread/status/changed', thread.id, { status: { type: 'active', activeFlags: [] } });
    broadcast('turn/started', thread.id, { turn: thread.turn });
  }
  echo(thread, params);
  if (process.env.MOCK_AUTO_COMPLETE === 'yes') complete(thread, 'completed');
  if (process.env.MOCK_AUTO_COMPLETE === 'delayed') {
    const id = thread.turn?.id;
    if (id) setTimeout(() => { if (thread.turn?.id === id) complete(thread, 'completed'); }, 1800);
  }
}

function complete(thread: Thread, status: string, notify = true): void {
  assert.ok(thread.turn);
  const turn = { ...thread.turn, status };
  thread.turn = undefined;
  if (status === 'completed') {
    const input = object((turn.items.at(-1)?.content as JsonObject[] | undefined)?.[0]).text;
    const simple = typeof input === 'string' ? /^(?:reply only |Reply with only the number )(\d+)\.?$/.exec(input) : null;
    const text = simple?.[1] ?? (input === 'What is 12 times 8? Reply with only the number.' ? '96' : '42');
    const item = { type: 'agentMessage', id: randomUUID(), text, phase: null, memoryCitation: null };
    turn.items.push(item);
    broadcast('item/started', thread.id, { turnId: turn.id, item: { ...item, text: '' } });
    broadcast('item/agentMessage/delta', thread.id, { turnId: turn.id, itemId: item.id, delta: item.text });
    broadcast('item/completed', thread.id, { turnId: turn.id, item });
  }
  (thread.history ??= []).push(turn);
  save();
  if (notify) {
    broadcast('turn/completed', thread.id, { turn });
    broadcast('thread/status/changed', thread.id, { status: { type: 'idle' } });
  }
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
        setTimeout(() => reply(initialized), 2300);
      } else reply(initialized);
      return;
    }
    if (method === 'initialized') return;
    if (method === 'account/bedrock/checkGovCloudRequirements') {
      reply({ isGovCloud: false, shouldWarn: false });
      return;
    }
    if (method === 'account/read') {
      reply({ account: null, userId: null, workspaceRouting: null, requiresOpenaiAuth: false });
      return;
    }
    if (method === 'model/list') {
      reply({ nextCursor: null, data: [{
        id: CODEX_MODEL, model: CODEX_MODEL, displayName: CODEX_MODEL, description: 'Mock model',
        supportedReasoningEfforts: [], defaultReasoningEffort: 'low', inputModalities: ['text'],
        hidden: false, supportsPersonality: false, additionalSpeedTiers: [], serviceTiers: [], isDefault: true,
      }] });
      return;
    }
    if (['hooks/list', 'skills/list', 'mcpServerStatus/list', 'experimentalFeature/list', 'collaborationMode/list'].includes(method)) {
      reply({ data: [], nextCursor: null });
      return;
    }
    if (method === 'config/read') {
      reply({ config: { model: CODEX_MODEL, model_provider: 'openai' }, origins: {}, layers: null });
      return;
    }
    if (method === 'config/requirements/read' || method === 'configRequirements/read') { reply({ requirements: null }); return; }
    if (method === 'thread/start') {
      const thread = { id: randomUUID(), name: null, model: CODEX_MODEL, modelProvider: 'openai', durable: false, queue: [] };
      threads.set(thread.id, thread);
      subscriptions.add(thread.id);
      reply(opened(thread, params));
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
    if (method === 'test/defer-read') {
      deferredThreadRead = params.threadId;
      reply({});
      return;
    }
    if (method === 'test/read-held') {
      reply({ held: replyToDeferredRead !== undefined });
      return;
    }
    if (method === 'test/release-read') {
      replyToDeferredRead?.();
      replyToDeferredRead = undefined;
      reply({});
      return;
    }
    if (method === 'test/read-then-fail') {
      readThenFail = { threadId: params.threadId, remaining: 1 };
      reply({});
      return;
    }
    if (method === 'test/withhold-thread-read') {
      withholdThreadRead = true;
      reply({});
      return;
    }
    if (method === 'test/discard-start') {
      held = undefined;
      reply({});
      return;
    }
    if (method === 'test/withhold-process-identity') {
      process.title = 'fixture-withheld';
      reply({ pid: process.pid });
      return;
    }
    if (method === 'test/release-start') {
      held?.();
      held = undefined;
      reply({});
      return;
    }
    if (method === 'thread/list') { reply({ data: [...threads.values()].map(thread => threadView(thread)),
      nextCursor: null, backwardsCursor: null }); return; }
    if (method === 'thread/loaded/list') { reply({ data: [...threads.keys()], nextCursor: null }); return; }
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
      case 'thread/goal/get':
        reply({ goal: null });
        break;
      case 'thread/read':
        if (deferredThreadRead === thread.id) {
          deferredThreadRead = undefined;
          replyToDeferredRead = () => reply({ thread: threadView(thread), readState: null });
          break;
        }
        if (readThenFail && readThenFail.threadId === thread.id && readThenFail.remaining-- <= 0) {
          error('fixture thread/read failed');
          break;
        }
        if (!withholdThreadRead) reply({ thread: threadView(thread, params.includeTurns === true), readState: null });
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
        reply(opened(thread, params));
        break;
      case 'thread/turns/list':
        reply({ data: thread.history ?? [], nextCursor: null, backwardsCursor: null });
        break;
      case 'thread/items/list':
        reply({ data: [], nextCursor: null, backwardsCursor: null });
        break;
      case 'thread/queue/list':
        reply({ queuedSubmissions: thread.queue, queueState: 'running' });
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
        complete(thread, 'completed', params.notify !== false);
        reply({});
        break;
      case 'test/idle-notice':
        broadcast('thread/status/changed', thread.id, { status: { type: 'idle' } });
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
