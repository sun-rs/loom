import { endCodexLeaseQuietly } from './codex-shared-lease-host.ts'

/** One peer's subscriptions. Detaching leaves work on the native server. */
export class CodexSharedServerLease {
  readonly threads = new Set<string>()
  readonly outstanding = new Set<(error: Error) => void>()
  private state: 'open' | 'ended' = 'open'
  readonly unregister: () => void

  constructor(unregister: () => void) {
    this.unregister = unregister
  }

  /** Releases this peer while the native server continues its run. */
  endQuietly(): void {
    if (this.state !== 'ended') {
      this.state = 'ended'
      endCodexLeaseQuietly(this)
    }
  }

}
