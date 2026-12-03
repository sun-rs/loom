#!/usr/bin/env node
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createIncrementalNdjsonFramer } from './orca/main-process-ndjson-framer.ts';
import { CLIENT_ROLE, rpcMessage } from './protocol.ts';
import { connectUnixWebSocket } from './unix-websocket.ts';

export const BRIDGE_SOCKET_ENV = 'LOOM_CODEX_HOST_SOCKET';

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

async function main(): Promise<void> {
  const path = bridgeSocket(process.argv.slice(2), process.env[BRIDGE_SOCKET_ENV]);
  const connection = await connectUnixWebSocket(path, { [CLIENT_ROLE]: 'oar' });
  const input = process.stdin.setEncoding('utf8');
  let sending = false;
  let ended = false;
  const framer = createIncrementalNdjsonFramer(
    (_, line) => {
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
    const line = JSON.stringify(rpcMessage(text));
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(line + '\n', error => error ? reject(error) : resolve()));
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
