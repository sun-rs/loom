import type { CodexSharedServerLease } from './codex-shared-server-lease.ts'

/** The chat left stopping nothing of its run. What it never saw is dropped (Codex has it), and its
 *  unanswered requests wait for the thread's next chat. */
export function endCodexLeaseQuietly(lease: CodexSharedServerLease): void {
  lease.unregister()
  for (const giveUp of lease.outstanding) {
    giveUp(new Error('codex app-server connection closed'))
  }
  lease.outstanding.clear()
}
