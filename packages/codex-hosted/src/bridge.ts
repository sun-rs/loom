#!/usr/bin/env node
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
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
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let detached = false;
  connection.onClose(() => {
    if (!detached) {
      process.exitCode = 1;
      process.stderr.write('Hosted Codex WebSocket disconnected\n');
    }
    lines.close();
    process.stdin.destroy();
  });
  connection.read(text => {
    const line = JSON.stringify(rpcMessage(text));
    if (!process.stdout.write(line + '\n')) {
      connection.pause();
      process.stdout.once('drain', () => connection.resume());
    }
  });
  process.stdout.on('error', () => {
    lines.close();
    process.stdin.destroy();
    connection.close(1011);
  });
  try {
    for await (const line of lines) connection.send(JSON.stringify(rpcMessage(line)));
  } finally {
    detached = true;
    connection.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Hosted Codex bridge failed') + '\n');
    process.exitCode = 1;
  }
}
