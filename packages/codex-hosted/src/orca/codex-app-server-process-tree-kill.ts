import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { forceTerminateProcessTree, posixProcessGroupQuiet, signalProcessTree, waitForPosixProcessGroupQuiescence } from './process-tree-termination.ts'

/** Spawn seam for tests; native app-server launch is gated before exec. */
export type CodexAppServerSpawn = (
  program: string,
  args: string[],
  options: Record<string, unknown>
) => ChildProcess

export const spawnCodexAppServerProcess: CodexAppServerSpawn = (program, args, options) =>
  spawn(program, args, options)

export async function killCodexAppServerProcessTree(child: ChildProcess, canSignal: () => Promise<boolean>): Promise<boolean> {
  if (!child.pid) return true
  if (await posixProcessGroupQuiet(child.pid)) return true
  if (!await canSignal() || !await signalProcessTree(child, 'SIGTERM')) return false
  if (await waitForPosixProcessGroupQuiescence(child.pid, 750)) return true
  return await canSignal() && forceTerminateProcessTree(child)
}
