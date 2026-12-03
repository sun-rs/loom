import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

export function parseLinuxStartTicks(statLine: string): string | null {
  const commandEnd = statLine.lastIndexOf(')')
  if (commandEnd === -1) {
    return null
  }
  // Field 22 is index 19 after removing pid and the parenthesized command.
  const startTicks = statLine
    .slice(commandEnd + 1)
    .trim()
    .split(/\s+/)[19]
  return startTicks ?? null
}

export async function readBootIdentity(): Promise<string | undefined> {
  if (process.platform === 'linux') {
    try {
      const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
      return bootId || undefined
    } catch {
      return undefined
    }
  }

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await promisify(execFile)('sysctl', ['-n', 'kern.bootsessionuuid'], {
        encoding: 'utf8',
        timeout: 1_000
      })
      const bootSessionId = stdout.trim()
      return bootSessionId || undefined
    } catch {
      return undefined
    }
  }

  return undefined
}
