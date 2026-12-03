import { readFileSync } from 'node:fs'
import {
  parseLinuxStartTicks,
  readBootIdentity
} from './managed-hook-owner-identity.ts'

/** PID-record repair needs the endpoint owner's incarnation, not this process's. */
export async function readDaemonProcessIncarnation(
  pid: number
): Promise<{ linuxStartTicks: string; bootId: string } | null> {
  if (process.platform !== 'linux') {
    return null
  }
  try {
    const linuxStartTicks = parseLinuxStartTicks(readFileSync(`/proc/${pid}/stat`, 'utf8'))
    const bootId = await readBootIdentity()
    return linuxStartTicks && bootId ? { linuxStartTicks, bootId } : null
  } catch {
    return null
  }
}
