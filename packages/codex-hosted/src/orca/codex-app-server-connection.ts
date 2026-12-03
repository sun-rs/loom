import { readRecord as object } from './codex-item-field-readers.ts'
import { CodexAppServerExitError } from './codex-app-server-exit-error.ts'
import { initializeCodexAppServerConnection } from './codex-app-server-handshake.ts'
import { createCodexAppServerRecordDispatcher } from './codex-app-server-record-dispatch.ts'
import { CodexAppServerTimeoutError } from './codex-app-server-request-error.ts'

export const DEFAULT_CODEX_REQUEST_TIMEOUT_MS = 10_000

/** One RPC connection to the native server. A socket loss proves no process exit. */
export type AppServerClient = {
  request(method: string, params?: JsonObject, timeoutMs?: number): Promise<JsonObject>
  observe(fn: (message: JsonObject) => void): () => void
  close(): void
}

type JsonObject = Record<string, unknown>
type AppServerTransport = {
  alive: boolean
  send(text: string): Promise<boolean>
  read(onText: (text: string) => void): void
  onClose(onClose: () => void): void
  close(code?: number): void
}

export async function connectCodexAppServer(
  socket: AppServerTransport,
  decode: (text: string) => JsonObject
): Promise<{ client: AppServerClient; version: string }> {
  const observers = new Set<(message: JsonObject) => void>()
  const send = (payload: JsonObject) => socket.send(JSON.stringify(payload))
  const close = () => socket.close()
  let nextRequestId = 1
  let terminalError: Error | undefined
  const dispatchNotice = (message: JsonObject) => { for (const observe of observers) observe(message) }
  const dispatcher = createCodexAppServerRecordDispatcher({
    handlers: {
      onNotification: (method, params) => dispatchNotice({ method, params }),
      onServerRequest: ({ id, method, params }) => dispatchNotice({ id, method, params })
    },
    writeResponse: send,
    onProtocolFailure: () => socket.close(1009)
  })
  socket.read(text => dispatcher.dispatch(decode(text)))
  socket.onClose(() => {
    terminalError = new CodexAppServerExitError('RPC lost its app-server connection')
    dispatcher.failPending(terminalError)
    observers.clear()
  })

  function request(
    method: string,
    params?: Record<string, unknown>,
    options: { timeoutMs?: number | null; onReply?: (result?: unknown) => void } = {}
  ): Promise<unknown> {
    if (!socket.alive) {
      return Promise.reject(new Error(`codex app-server connection is closed (${method})`))
    }
    if (terminalError) {
      return Promise.reject(terminalError)
    }
    const id = nextRequestId++
    const timeoutMs =
      options.timeoutMs === undefined ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS : options.timeoutMs
    return new Promise<unknown>((resolve, reject) => {
      // Null requests are bounded by their caller; timed requests belong to this call.
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              dispatcher.timeOutPending(id)
              reject(new CodexAppServerTimeoutError(`codex app-server ${method} exceeded ${timeoutMs}ms`))
            }, timeoutMs)
      dispatcher.addPending(id, { method, resolve, reject, timer, onReply: options.onReply })
      void send(params === undefined ? { method, id } : { method, id, params }).then((sent) => {
        if (sent) return
        dispatcher.deletePending(id)
        clearTimeout(timer)
        reject(new CodexAppServerExitError(`${method} lost its app-server connection`))
      })
    })
  }

  const connection = {
    request,
    notify: (method: string, params?: JsonObject) => { void send({ method, params }) }
  }
  try {
    const initialized = object(await initializeCodexAppServerConnection(connection, 2000))
    const match = typeof initialized.userAgent === 'string'
      ? /\/(\d+\.\d+\.\d+\S*)/.exec(initialized.userAgent) : null
    if (!match?.[1]) throw new Error('Codex initialize did not report a version')
    const client: AppServerClient = {
      request: (method, params, timeoutMs) => request(method, params, { timeoutMs }).then(object),
      observe(fn) {
        observers.add(fn)
        return () => { observers.delete(fn) }
      },
      close
    }
    return { client, version: match[1] }
  } catch (error) {
    close()
    throw error
  }
}
