import { createHash, createHmac } from 'node:crypto'
import { statSync } from 'node:fs'

export function codexSharedServerKey(config: { command: string }): string {
  const stat = statSync(config.command)
  const generation = [stat.dev, stat.ino, stat.mtimeMs]
  const key = createHash('sha256')
    .update(
      JSON.stringify({
        command: config.command,
        generation,
        config
      })
    )
    .digest('hex')
  return key
}

/** Caller-specified settings only. Persist the digest, never the explicit environment. */
export function explicitLaunchEnvironmentKey(env: NodeJS.ProcessEnv, secret: Buffer): string {
  const ordered = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHmac('sha256', secret).update(JSON.stringify(ordered)).digest('hex')
}
