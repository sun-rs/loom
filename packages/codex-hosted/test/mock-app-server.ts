#!/usr/bin/env node
import assert from 'node:assert/strict';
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
const effort = args.find(arg => arg.startsWith('model_reasoning_effort='))?.split('"')[1] ?? 'low';
const profile = args.find(arg => arg.startsWith('default_permissions='))?.split('"')[1];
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
const approvals = new Map<string, Thread>();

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
    reasoningEffort: effort, activePermissionProfile: profile && { id: profile }, disabledPluginIds: [], runtimeWorkspaceRoots: [], instructionSources: [],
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

function resolveApproval(id: string, thread: Thread): void {
  approvals.delete(id);
  broadcast('serverRequest/resolved', thread.id, { requestId: id });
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

function complete(thread: Thread, status: string): void {
  assert.ok(thread.turn);
  const turn = { ...thread.turn, status };
  thread.turn = undefined;
  if (status === 'completed') {
    const input = object((turn.items.at(-1)?.content as JsonObject[] | undefined)?.[0]).text;
    const simple = typeof input === 'string' ? /^(?:reply only |Reply with only the number )(\d+)\.?$/.exec(input) : null;
    const finalAnswer = process.env.MOCK_FINAL_ANSWER;
    const text = finalAnswer ?? simple?.[1] ?? (input === 'What is 12 times 8? Reply with only the number.' ? '96' : '42');
    const item = { type: 'agentMessage', id: randomUUID(), text, phase: finalAnswer === undefined ? null : 'final_answer', memoryCitation: null };
    turn.items.push(item);
    broadcast('item/started', thread.id, { turnId: turn.id, item: { ...item, text: '' } });
    broadcast('item/agentMessage/delta', thread.id, { turnId: turn.id, itemId: item.id, delta: item.text });
    broadcast('item/completed', thread.id, { turnId: turn.id, item });
  }
  (thread.history ??= []).push(turn);
  save();
  broadcast('turn/completed', thread.id, { turn });
  broadcast('thread/status/changed', thread.id, { status: { type: 'idle' } });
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
    if (typeof message.method !== 'string') {
      const id = typeof message.id === 'string' ? message.id : '';
      const thread = approvals.get(id);
      if (thread && subscriptions.has(thread.id)) resolveApproval(id, thread);
      return;
    }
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
      reply(initialized);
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
    if (method === 'modelProvider/list') {
      reply({ defaultProviderId: 'openai', canChangeDefault: true,
        data: [{ id: 'openai', name: 'OpenAI', baseUrl: null, canEdit: false, settings: { type: 'openai' } }] });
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
      if (profile) assert.deepEqual([params.permissions, params.approvalPolicy, home], [profile, 'never', join(process.env.HOME!, '.codex')]);
      const thread = { id: randomUUID(), name: null, model: CODEX_MODEL, modelProvider: 'openai', durable: false, queue: [] };
      threads.set(thread.id, thread);
      subscriptions.add(thread.id);
      reply(opened(thread, params));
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
    if (method === 'test/withhold-process-identity') {
      process.title = 'fixture-withheld';
      reply({ pid: process.pid });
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
        thread.durable = true;
        save();
        reply({});
        break;
      case 'thread/goal/get':
        reply({ goal: null });
        break;
      case 'thread/read':
        reply({ thread: threadView(thread, params.includeTurns === true), readState: null });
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
        start(thread, params, reply);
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
      case 'test/approval': {
        if (params.active === true && !thread.turn) {
          const turnId = randomUUID();
          thread.turn = { id: turnId, rootTurnId: turnId, status: 'inProgress', items: [], itemsView: 'full', error: null };
          broadcast('thread/status/changed', thread.id, { status: { type: 'active', activeFlags: ['waitingOnApproval'] } });
          broadcast('turn/started', thread.id, { turn: thread.turn });
        }
        const id = randomUUID();
        approvals.set(id, thread);
        for (const [online, attached] of peers) {
          if (attached.has(thread.id)) online.send(JSON.stringify({ id, method: 'item/commandExecution/requestApproval', params: {
            kind: 'command', threadId: thread.id, turnId: thread.turn?.id ?? 'approval-turn', itemId: id,
            startedAtMs: Date.now(), environmentId: null, command: '/usr/bin/true',
            cwd: process.cwd(), reason: 'Fixture harmless command', availableDecisions: ['accept', 'decline'],
          } }));
        }
        reply({ id });
        break;
      }
      case 'test/approval/withdraw': {
        const id = String(params.id);
        if (approvals.get(id) !== thread) { error('approval not found'); break; }
        resolveApproval(id, thread);
        reply({});
        break;
      }
      case 'test/reroute':
        broadcast('model/rerouted', thread.id, { toModel: 'fixture-other-model' });
        break;
      default:
        error('unexpected mock method ' + method);
    }
  });
});
server.listen(args[2].slice('unix://'.length));
