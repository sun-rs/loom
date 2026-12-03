import type { NdjsonRejectedRecord } from './main-process-ndjson-framer.ts'
import type { CodexAppServerConnectionHandlers } from './codex-app-server-connection-types.ts'
import {
  CodexAppServerFrameSizeError,
  oversizedLineError
} from './codex-app-server-frame-size-error.ts'
import { isProviderRecord } from './provider-json-record.ts'
import { CodexAppServerRequestError } from './codex-app-server-request-error.ts'
import {
  classifyJsonRpcPrefix,
  type JsonRpcPrefix
} from './json-rpc-record-prefix.ts'

const OVERSIZED_REQUEST_ERROR_CODE = -32001
const MAX_REMEMBERED_TIMEOUTS = 64

export type CodexPendingRequest = {
  method: string
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | undefined
  /** Runs on reply/timeout before promise continuations; replies retain stdout notification order. */
  onReply?: (result?: unknown) => void
}

export function createCodexAppServerRecordDispatcher(input: {
  handlers: CodexAppServerConnectionHandlers
  writeResponse: (payload: Record<string, unknown>) => void
  onProtocolFailure: (error: Error) => void
  /** Replies through this id answer a previous app's requests (a reattach's replay): not ours. */
  previousAppRequestsThrough?: number
}): {
  addPending: (id: number, waiter: CodexPendingRequest) => void
  deletePending: (id: number) => void
  timeOutPending: (id: number) => void
  failPending: (error: Error) => void
  dispatch: (message: Record<string, unknown>) => void
  rejectOversized: (rejected: NdjsonRejectedRecord & { kind: 'line-too-long' }) => void
} {
  const pending = new Map<number, CodexPendingRequest>()
  const timedOutMethods = new Map<number, string>()
  let highestIssued = -1

  const timeOutPending = (id: number): void => {
    const waiter = pending.get(id)
    if (!waiter) {
      return
    }
    pending.delete(id)
    waiter.onReply?.()
    timedOutMethods.set(id, waiter.method)
    const oldest = timedOutMethods.keys().next()
    if (timedOutMethods.size > MAX_REMEMBERED_TIMEOUTS && !oldest.done) {
      timedOutMethods.delete(oldest.value)
    }
  }

  const failPending = (error: Error): void => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    pending.clear()
  }

  const dispatch = (message: Record<string, unknown>): void => {
    const hasMethod = typeof message.method === 'string'
    const hasId = typeof message.id === 'number' || typeof message.id === 'string'
    if (hasMethod && hasId) {
      input.handlers.onServerRequest?.({
        id: message.id as number | string,
        method: message.method as string,
        params: message.params
      })
      return
    }
    if (hasMethod) {
      input.handlers.onNotification?.(message.method as string, message.params)
      return
    }
    if (typeof message.id !== 'number') {
      input.handlers.onUnhandledFrame?.('frame:unclassified', message)
      return
    }
    const waiter = pending.get(message.id)
    if (!waiter && message.id <= (input.previousAppRequestsThrough ?? 0)) {
      return
    }
    if (!waiter) {
      timedOutMethods.delete(message.id)
      return
    }
    pending.delete(message.id)
    clearTimeout(waiter.timer)
    const error = message.error
    waiter.onReply?.(isProviderRecord(error) ? undefined : message.result)
    if (isProviderRecord(error)) {
      const detail = typeof error.message === 'string' ? error.message : 'unknown error'
      waiter.reject(new CodexAppServerRequestError(
        waiter.method,
        typeof error.code === 'number' ? error.code : null,
        `${waiter.method} failed: ${detail}`,
        error.data
      ))
      return
    }
    waiter.resolve(message.result)
  }

  const rejectOversized = (rejected: NdjsonRejectedRecord & { kind: 'line-too-long' }): void => {
    // Whole records were lost with it, so no single request can absorb the failure.
    const classification: JsonRpcPrefix = rejected.droppedCompleteRecords
      ? { kind: 'unknown' }
      : classifyJsonRpcPrefix(rejected.prefix)
    const payload = {
      reason: 'record-too-large',
      observedBytes: rejected.observedBytes,
      maxBytes: rejected.maxLineBytes,
      classification: classification.kind,
      ...('id' in classification ? { id: classification.id } : {}),
      ...('method' in classification ? { method: classification.method } : {})
    }
    if (classification.kind === 'response') {
      const waiter = pending.get(classification.id)
      if (waiter) {
        pending.delete(classification.id)
        clearTimeout(waiter.timer)
        waiter.reject(
          new CodexAppServerFrameSizeError(
            waiter.method,
            rejected.observedBytes,
            rejected.maxLineBytes
          )
        )
      } else if (classification.id <= highestIssued) {
        // Ids only grow, so this answers a request that timed out; dropped like any late reply.
        timedOutMethods.delete(classification.id)
      } else {
        // No request ever had this id, so nothing can take the blame alone.
        input.handlers.onUnhandledFrame?.('frame:oversized-response', payload)
        input.onProtocolFailure(oversizedLineError(rejected))
        return
      }
      input.handlers.onUnhandledFrame?.('frame:oversized-response', payload)
      return
    }
    if (classification.kind === 'server-request') {
      input.writeResponse({
        id: classification.id,
        error: {
          code: OVERSIZED_REQUEST_ERROR_CODE,
          message: `request exceeds ${rejected.maxLineBytes} byte limit`
        }
      })
      input.handlers.onUnhandledFrame?.('frame:oversized-request', payload)
      return
    }
    // Dropping a notification could lose a finished item or a turn's end, so the session ends.
    const notification = classification.kind === 'notification'
    input.handlers.onUnhandledFrame?.(
      notification ? 'frame:oversized-notification' : 'frame:oversized-unclassified',
      payload
    )
    const oversized = new CodexAppServerFrameSizeError(
      'method' in classification ? classification.method : null,
      rejected.observedBytes,
      rejected.maxLineBytes,
      notification ? 'notification' : 'message'
    )
    input.onProtocolFailure(oversized)
  }

  return {
    addPending: (id, waiter) => {
      highestIssued = Math.max(highestIssued, id)
      pending.set(id, waiter)
    },
    deletePending: (id) => pending.delete(id),
    timeOutPending,
    failPending,
    dispatch,
    rejectOversized
  }
}
