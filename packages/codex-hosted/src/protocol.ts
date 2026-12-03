import { isProviderRecord } from './orca/provider-json-record.ts';
export { readRecord as object } from './orca/codex-item-field-readers.ts';

export type ClientRole = 'host' | 'oar' | 'tui';

export interface ModelRejection {
  role: ClientRole;
  method: string;
  model?: string;
}

export interface HostHealth {
  state: 'starting' | 'ready' | 'uncertain' | 'failed' | 'stopping';
  pid: number;
  backendPid?: number;
  version?: string;
  error?: string;
  exitEpoch?: number;
  modelReroute: boolean;
  rejected: ModelRejection[];
}

export const BRIDGE_SOCKET_ENV = 'LOOM_CODEX_HOST_SOCKET';
export const CODEX_MODEL = 'gpt-6.2-sol';
export const CLIENT_ROLE = 'x-loom-codex-role';
export type JsonObject = Record<string, unknown>;
export type RpcId = number | string;

export function rpcMessage(text: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON-RPC message');
  }
  if (!isProviderRecord(value)) {
    throw new Error('Expected a JSON-RPC object');
  }
  return value;
}

export function rpcId(value: unknown): value is RpcId {
  return typeof value === 'number' || typeof value === 'string';
}

export { CodexAppServerRequestError as RpcError } from './orca/codex-app-server-request-error.ts';
