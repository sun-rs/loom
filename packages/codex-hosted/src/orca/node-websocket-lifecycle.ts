import type { WebSocket } from 'ws'
import { CodexSharedLeaseQueue } from './codex-shared-lease-queue.ts'

/** A Unix connection holds reads while its next hop is flushing. */
export function attachNodeWebSocketLifecycle(
  ws: WebSocket,
  onMessage: (text: string) => void | Promise<unknown>
): void {
  let finalized = false
  let writing = false
  const queue = new CodexSharedLeaseQueue<string>({
    canDispatch: () => !finalized && !writing,
    dispatch: (text) => {
      writing = true
      void Promise.resolve().then(() => onMessage(text)).catch(() => closeNodeWebSocket(ws, 1011)).finally(() => {
        writing = false
        queue.drain()
        if (!finalized && !writing && ws.readyState === ws.OPEN) ws.resume()
      })
    }
  })
  ws.on('message', (data, binary) => {
    if (binary) {
      closeNodeWebSocket(ws, 1003)
      return
    }
    ws.pause()
    const text = String(data)
    queue.push(text, Buffer.byteLength(text))
    queue.drain()
  })
  const finalize = (): void => {
    if (finalized) return
    finalized = true
    queue.clear()
  }
  ws.once('close', finalize)
  ws.once('error', finalize)
  if (ws.readyState === ws.OPEN) ws.resume()
}

// A peer that never acknowledges close cannot retain Unix socket capacity.
export function closeNodeWebSocket(ws: WebSocket, code = 1000): void {
  if (ws.readyState !== ws.OPEN) return
  ws.close(code)
  ws.resume()
  const terminateTimer = setTimeout(() => ws.terminate(), 1_000)
  terminateTimer.unref?.()
  ws.once('close', () => clearTimeout(terminateTimer))
}
