import { connectCodexAppServer, type AppServerClient as OrcaClient } from './orca/codex-app-server-connection.ts';
import { CLIENT_ROLE, rpcMessage } from './protocol.ts';
import { connectUnixWebSocket } from './unix-websocket.ts';

export type AppServerClient = OrcaClient;

export const AppServerClient = {
  async connect(path: string, role?: 'host'): Promise<{ client: AppServerClient; version: string }> {
    const socket = await connectUnixWebSocket(path, role ? { [CLIENT_ROLE]: role } : {});
    return connectCodexAppServer(socket, rpcMessage);
  },
};
