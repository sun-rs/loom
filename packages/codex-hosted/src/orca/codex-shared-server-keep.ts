import type { CodexAppServerConnection } from './codex-app-server-connection-types.ts'
import { PrioritySemaphore } from './priority-semaphore.ts'
import { CodexAppServerTimeoutError } from './codex-app-server-request-error.ts'
import { CODEX_SHARED_METADATA_READS } from './codex-shared-server-open-work.ts'

export class CodexSharedServerKeep {
  private readonly readPermits = new PrioritySemaphore(CODEX_SHARED_METADATA_READS)

  /**
   * The server's connection with its reads limited to four at once, across every caller. A read's
   * timeout runs from when it is asked, its wait for a permit included; one whose caller left
   * (`live` false) by then is never sent. Lower `priority` goes first (a close's own reads).
   */
  limited(
    connection: Pick<CodexAppServerConnection, 'request'>,
    { priority = 0, live = () => true }: { priority?: number; live?: () => boolean } = {}
  ): Pick<CodexAppServerConnection, 'request'> {
    return {
      request: async (method, params, options) => {
        const timeoutMs = typeof options?.timeoutMs === 'number' ? options.timeoutMs : null
        const askedAt = Date.now()
        const release = await this.readPermits
          .acquire(priority, timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs))
          .catch(() => {
            throw new CodexAppServerTimeoutError(
              `codex app-server ${method} waited past its timeout`
            )
          })
        try {
          if (!live()) {
            throw new Error(`codex app-server connection is closed (${method})`)
          }
          const remaining = timeoutMs === null ? null : timeoutMs - (Date.now() - askedAt)
          if (remaining !== null && remaining <= 0) {
            throw new CodexAppServerTimeoutError(
              `codex app-server ${method} waited past its timeout`
            )
          }
          const left = remaining === null ? {} : { timeoutMs: remaining }
          return await connection.request(method, params, { ...options, ...left })
        } finally {
          release()
        }
      }
    }
  }

}
