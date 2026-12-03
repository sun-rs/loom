/** Codex answered the call and refused it, rather than timing out or exiting. */
export class CodexAppServerRequestError extends Error {
  readonly data?: unknown
  readonly method: string
  readonly code: number | null

  constructor(
    method: string,
    code: number | null,
    message: string,
    data?: unknown
  ) {
    super(message)
    this.name = 'CodexAppServerRequestError'
    this.method = method
    this.code = code
    Object.defineProperty(this, 'data', { value: data, enumerable: false })

  }
}

export function isCodexAppServerRequestError(error: unknown): error is CodexAppServerRequestError {
  return error instanceof Error && error.name === 'CodexAppServerRequestError'
}

/** Codex refuses every goal method this way while its config sets `[features] goals = false`. */
export function isCodexGoalsDisabledError(error: unknown): error is CodexAppServerRequestError {
  return (
    isCodexAppServerRequestError(error) &&
    /(?:^|: )goals feature is disabled[.!]?$/i.test(error.message)
  )
}

/** Missing app-server subcommand or RPC method; only this class marks capability caches unsupported. */
export class CodexAppServerUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CodexAppServerUnsupportedError'
  }
}

export class CodexAppServerTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CodexAppServerTimeoutError'
  }
}

const JSON_RPC_METHOD_NOT_FOUND = -32601

export function isCodexAppServerUnsupportedError(error: unknown): boolean {
  return error instanceof Error && error.name === 'CodexAppServerUnsupportedError'
}

// Only method-not-found responses prove absence rather than a transient failure.
export function isCodexMethodNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const { code, message } = error as { code?: unknown; message?: unknown }
  return (
    code === JSON_RPC_METHOD_NOT_FOUND ||
    /method not found/i.test(typeof message === 'string' ? message : '')
  )
}

export function toCodexAppServerResponseError(
  method: string,
  error: { code?: number; message?: string }
): Error {
  if (isCodexMethodNotFoundError(error)) {
    return new CodexAppServerUnsupportedError(
      `codex app-server does not support ${method}: ${error.message ?? 'method not found'}`
    )
  }
  // Kept structured, so callers tell a refused request (e.g. an unknown method variant) from a failure.
  return new CodexAppServerRequestError(
    method,
    typeof error.code === 'number' ? error.code : null,
    `codex app-server ${method} failed: ${error.message ?? 'unknown error'}`,
  )
}

/** This Codex has no such RPC: method-not-found, or serde's unknown-variant refusal. */
export function isCodexMethodRefusal(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'CodexAppServerUnsupportedError') ||
    (isCodexAppServerRequestError(error) &&
      error.code === -32600 &&
      error.message.includes('unknown variant'))
  )
}
