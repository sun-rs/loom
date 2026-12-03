import { CodexAppServerTimeoutError } from './codex-app-server-request-error.ts'
import { codexFrameThreadId, codexTurnId } from './codex-shared-server-frames.ts'

const MAX_RECENT_COMPLETED_TURNS = 1_024

/** Every turn running on one server, seen before any chat's queue so backpressure can't hide it,
 *  plus turn/starts still in flight, so Stop can prove each of a chat's turns ended. */
export class CodexSharedServerTurns {
  private readonly running = new Map<string, string>()
  private readonly recentlyCompleted = new Set<string>()
  private readonly pendingStarts = new Map<string, Set<Promise<unknown>>>()
  /** A start without a reply or a native active snapshot without an observed turn ID. */
  private readonly unansweredStarts = new Set<string>()

  trackStart(threadId: string, request: Promise<unknown>): void {
    const pending = this.pendingStarts.get(threadId) ?? new Set()
    pending.add(request)
    this.pendingStarts.set(threadId, pending)
    const settle = (): void => {
      pending.delete(request)
      if (pending.size === 0 && this.pendingStarts.get(threadId) === pending) {
        this.pendingStarts.delete(threadId)
      }
    }
    request.then(settle, (error: unknown) => {
      if (error instanceof CodexAppServerTimeoutError) {
        this.unansweredStarts.add(threadId)
      }
      settle()
    })
  }

  noteStarted(threadId: string, turnId: string): void {
    if (!this.recentlyCompleted.has(turnId)) {
      this.unansweredStarts.delete(threadId)
      this.running.set(threadId, turnId)
    }
  }

  observe(method: string, params: unknown): void {
    const threadId = codexFrameThreadId(params)
    const turnId = codexTurnId(params)
    if (!threadId || !turnId) {
      return
    }
    if (method === 'turn/started') {
      this.noteStarted(threadId, turnId)
    } else if (method === 'turn/completed') {
      this.complete(threadId, turnId)
    }
  }

  reconcile(threadId: string, status: unknown): void {
    if (status === 'active' && !this.running.has(threadId)) this.unansweredStarts.add(threadId)
    if (status !== 'idle') return
    this.unansweredStarts.delete(threadId)
    const running = this.running.get(threadId)
    if (running) this.complete(threadId, running)
  }

  runningOn(threadId: string): string | undefined {
    return this.running.get(threadId)
  }

  awaitingStatus(threadId: string): boolean {
    return this.unansweredStarts.has(threadId)
  }

  anyStartPending(threads: readonly string[]): boolean {
    return threads.some(
      (threadId) => this.pendingStarts.has(threadId) || this.unansweredStarts.has(threadId)
    )
  }

  /** The process is gone, so every turn it ran is over. */
  endAll(): void {
    this.running.clear()
    this.pendingStarts.clear()
    this.unansweredStarts.clear()
  }

  private complete(threadId: string, turnId: string): void {
    if (this.running.get(threadId) === turnId) {
      this.running.delete(threadId)
    }
    this.recentlyCompleted.add(turnId)
    if (this.recentlyCompleted.size > MAX_RECENT_COMPLETED_TURNS) {
      const oldest = this.recentlyCompleted.values().next()
      if (!oldest.done) {
        this.recentlyCompleted.delete(oldest.value)
      }
    }
  }
}
