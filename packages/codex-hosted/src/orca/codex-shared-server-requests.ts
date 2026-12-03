import { field, type CodexSharedServerFrame } from './codex-shared-server-frames.ts'

type RequestFrame = Extract<CodexSharedServerFrame, { kind: 'request' }>
type RequestId = number | string

/** Ids Codex no longer owes an answer for, for the server process's life. Codex numbers them in
 *  order, so numeric ids are kept as ranges; any other id is kept as itself. */
class SettledRequestIds {
  /** Sorted, disjoint [from, to] ranges. */
  private ranges: [number, number][] = []
  private readonly others = new Set<string>()

  has(id: RequestId): boolean {
    if (typeof id !== 'number') {
      return this.others.has(id)
    }
    return this.ranges.some(([from, to]) => id >= from && id <= to)
  }

  add(id: RequestId): void {
    if (typeof id !== 'number') {
      this.others.add(id)
      return
    }
    const last = this.ranges.at(-1)
    if (last && id === last[1] + 1) {
      // Answers mostly arrive in order, so the newest range grows in place.
      last[1] = id
      return
    }
    if (this.has(id)) {
      return
    }
    const added: [number, number] = [id, id]
    const ranges = [...this.ranges, added].sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const range of ranges) {
      const last = merged.at(-1)
      if (last && range[0] <= last[1] + 1) {
        last[1] = Math.max(last[1], range[1])
      } else {
        merged.push([range[0], range[1]])
      }
    }
    this.ranges = merged
  }
}

/**
 * Each native connection receives its own requests and answers each ID at most once.
 * An unacknowledged request remains the native server's responsibility on detach.
 */
export class CodexSharedServerRequests {
  private readonly pending = new Set<RequestId>()
  private readonly settled = new SettledRequestIds()

  /** False for a copy: already held here, answered, or resolved. */
  admit(frame: RequestFrame): boolean {
    const { id } = frame.request
    if (this.settled.has(id) || this.pending.has(id)) {
      return false
    }
    this.pending.add(id)
    return true
  }

  /** True the first time: an answer is sent at most once per id. */
  answer(id: RequestId): boolean {
    if (!this.pending.delete(id)) {
      return false
    }
    this.settled.add(id)
    return true
  }

  /** Codex no longer waits on it (`serverRequest/resolved`). */
  resolved(params: unknown): void {
    const id = field(params, 'requestId')
    if (typeof id === 'number' || typeof id === 'string') {
      this.settled.add(id)
      this.pending.delete(id)
    }
  }

  clear(): void {
    this.pending.clear()
  }
}
