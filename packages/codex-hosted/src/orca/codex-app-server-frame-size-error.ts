import type { NdjsonRejectedRecord } from './main-process-ndjson-framer.ts'
const MB = 2 ** 20

function size(bytes: number): string {
  return bytes >= MB ? `${Math.round(bytes / MB)} MB` : `${bytes} bytes`
}

/** A Codex line over the size limit: a reply fails its request, anything else ends the session. */
export class CodexAppServerFrameSizeError extends Error {

  readonly method: string | null
  readonly observedBytes: number
  readonly maxBytes: number

  constructor(
    method: string | null,
    observedBytes: number,
    maxBytes: number,
    kind: 'response' | 'notification' | 'message' = 'response'
  ) {
    super(
      `A Codex ${method ? `${method} ` : ''}${kind} was over the ${size(maxBytes)} limit for one message`
    )
    this.name = 'CodexAppServerFrameSizeError'
    this.method = method
    this.observedBytes = observedBytes
    this.maxBytes = maxBytes
  }
}

/** A line over the limit with nothing known about what it was. */
export function oversizedLineError(
  rejected: NdjsonRejectedRecord & { kind: 'line-too-long' }
): CodexAppServerFrameSizeError {
  return new CodexAppServerFrameSizeError(
    null,
    rejected.observedBytes,
    rejected.maxLineBytes,
    'message'
  )
}
