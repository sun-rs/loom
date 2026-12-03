import type { CodexAppServerConnection } from './codex-app-server-connection-types.ts'

/** The caller owns the bound; null leaves cancellation to its startup signal. */
export async function initializeCodexAppServerConnection(
  connection: Pick<CodexAppServerConnection, 'request' | 'notify'>,
  timeoutMs: number | null
): Promise<unknown> {
  const reply = await connection.request(
    'initialize',
    {
      clientInfo: { name: 'loom-codex-host', version: '0.1.0' },
      capabilities: {
        experimentalApi: true
      }
    },
    { timeoutMs }
  )
  connection.notify('initialized')
  return reply
}
