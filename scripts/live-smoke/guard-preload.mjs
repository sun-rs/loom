import { fileURLToPath } from 'node:url';
import { installBudget } from './budget.mjs';

const supervisor = new URL('../../packages/codex-hosted/src/supervisor.ts', import.meta.url);
if (process.argv[1] === fileURLToPath(supervisor)) {
  const { UnixWebSocket } = await import('../../packages/codex-hosted/src/unix-websocket.ts');
  installBudget(UnixWebSocket);
}
