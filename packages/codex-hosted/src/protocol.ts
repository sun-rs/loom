import { isProviderRecord } from './orca/provider-json-record.ts';
export { readRecord as object } from './orca/codex-item-field-readers.ts';

export type ClientRole = 'host' | 'oar' | 'tui';
export type InputSource = 'host' | 'oar' | 'human' | 'unknown';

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
export const INPUT_SOURCE = 'codex-hosted/inputSource';
export const TURN_BUSY = -32072;
export const TURN_QUEUED = -32073;
export const TURN_UNCONFIRMED = -32074;
export type JsonObject = Record<string, unknown>;
export type RpcId = number | string;
export const deliveryClock = () => Number(process.hrtime.bigint() / 1_000_000n);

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
