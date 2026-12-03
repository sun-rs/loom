export const CODEX_MODEL = 'gpt-6.2-sol';
export const CLIENT_ROLE = 'x-loom-codex-role';
export const INPUT_SOURCE = 'codex-hosted/inputSource';
export const TURN_BUSY = -32072;
export const TURN_QUEUED = -32073;
export const TURN_UNCONFIRMED = -32074;
export type JsonObject = Record<string, unknown>;
export type RpcId = number | string;

export function object(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {};
}

export function rpcMessage(text: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON-RPC message');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected a JSON-RPC object');
  }
  return object(value);
}

export function rpcId(value: unknown): value is RpcId {
  return typeof value === 'number' || typeof value === 'string';
}

export { CodexAppServerRequestError as RpcError } from './orca/codex-app-server-request-error.ts';
export { AppServerClient } from './orca/codex-app-server-connection.ts';
