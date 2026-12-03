#!/usr/bin/env node
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createIncrementalNdjsonFramer } from './orca/main-process-ndjson-framer.ts';
import { BRIDGE_SOCKET_ENV, CLIENT_ROLE, object, rpcId, rpcMessage, type RpcId } from './protocol.ts';
import { AppServerClient } from './app-server-client.ts';
import { connectUnixWebSocket } from './unix-websocket.ts';

export function bridgeSocket(args: readonly string[], socketPath: string | undefined): string {
  const basic = args.length === 3;
  const nativeOverride = args.length === 5 && args[1] === '-c' &&
    /^sandbox_mode="(?:read-only|workspace-write|danger-full-access)"$/.test(args[2] ?? '');
  if ((!basic && !nativeOverride) || args[0] !== 'app-server' || args.at(-2) !== '--listen' ||
      args.at(-1) !== 'stdio://' || !socketPath || !isAbsolute(socketPath) || socketPath.includes('\0')) {
    throw new Error('Expected app-server [-c sandbox_mode="<known mode>"] --listen stdio:// and the hosted socket');
  }
  return socketPath;
}

async function activeResume(path: string, reply: unknown) {
  const thread = object(object(reply).thread);
  if (typeof thread.id !== 'string' || object(thread.status).type !== 'active') return;
  const { client } = await AppServerClient.connect(path);
  try {
    const result = await client.request('thread/read', { threadId: thread.id, includeTurns: true }, 2000);
    const fresh = object(result.thread);
    const running = Array.isArray(fresh.turns) ? fresh.turns.map(object).filter(turn => turn.status === 'inProgress') : [];
    const [turn] = running;
    if (fresh.id === thread.id && running.length === 1 && typeof turn?.id === 'string' && turn.id) {
      return { method: 'turn/started', params: { threadId: thread.id, turn: { id: turn.id, status: turn.status }, resumedFromRead: true } };
    }
  } finally { client.close(); }
}

async function main(): Promise<void> {
  const path = bridgeSocket(process.argv.slice(2), process.env[BRIDGE_SOCKET_ENV]);
  const connection = await connectUnixWebSocket(path, { [CLIENT_ROLE]: 'oar' });
  const input = process.stdin.setEncoding('utf8');
  let sending = false;
  let ended = false;
  let resume: RpcId | undefined;
  const framer = createIncrementalNdjsonFramer(
    (_, line) => {
      const request = rpcMessage(line);
      if (request.method === 'thread/resume' && rpcId(request.id)) resume = request.id;
      sending = true;
      input.pause();
      void connection.send(line).then(sent => {
        sending = false;
        if (!sent) return;
        framer.resume();
        if (!sending && ended) connection.close();
        else if (!sending) input.resume();
      });
    },
    () => connection.close(1009),
    { shouldPause: () => sending },
  );
  input.on('data', (chunk: string) => framer.feed(chunk));
  input.once('end', () => {
    ended = true;
    if (!sending) connection.close();
  });
  connection.onClose(code => {
    if (!ended || code !== 1000) {
      process.exitCode = 1;
      process.stderr.write('Hosted Codex WebSocket disconnected\n');
    }
    framer.reset();
    input.destroy();
  });
  connection.read(async text => {
    const message = rpcMessage(text);
    let prefix = '';
    if (resume !== undefined && message.id === resume && message.method === undefined) {
      resume = undefined;
      // OAR buffers startup notices until it has the resume reply and can adopt the turn.
      const active = await activeResume(path, message.result).catch(() => undefined);
      if (active) prefix = JSON.stringify(active) + '\n';
    }
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(prefix + JSON.stringify(message) + '\n', error => error ? reject(error) : resolve()));
  });
  process.stdout.on('error', () => connection.close(1011));
  await once(input, 'close');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Hosted Codex bridge failed') + '\n');
    process.exitCode = 1;
  }
}
