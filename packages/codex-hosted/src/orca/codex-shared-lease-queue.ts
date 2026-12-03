/** A paused chat that resumes replays this much of its queue per task, then yields, as a pipe
 *  read would. */
const DRAIN_CHUNK_BYTES = 64 * 1024

type QueueOwner<T> = {
  /** Reading and not ended: frames may go to the chat now. */
  canDispatch: () => boolean
  dispatch: (frame: T) => void
}

/** One chat's frames held while it is paused or catching up, in arrival order. */
export class CodexSharedLeaseQueue<T> {
  /** Drained slots are emptied at once, so a paused replay holds no frame it already sent. */
  private frames: ({ frame: T; bytes: number } | null)[] = []
  /** Next frame to dispatch; drained slots are dropped once they are half the array, so a long
   *  drain stays linear. */
  private head = 0
  private draining = false
  private scheduled = false

  private readonly owner: QueueOwner<T>
  constructor(owner: QueueOwner<T>) {
    this.owner = owner
  }

  get pending(): number {
    return this.frames.length - this.head
  }

  /** Holds a frame; returns how many are now held. */
  push(frame: T, bytes: number): number {
    this.frames.push({ frame, bytes })
    return this.pending
  }

  clear(): void {
    this.frames = []
    this.head = 0
  }

  drain(): void {
    if (this.draining) {
      return
    }
    this.draining = true
    let budget = DRAIN_CHUNK_BYTES
    try {
      while (budget > 0 && this.pending > 0 && this.owner.canDispatch()) {
        const { frame, bytes } = this.frames[this.head]!
        this.frames[this.head] = null
        this.head += 1
        budget -= bytes
        this.owner.dispatch(frame)
      }
    } finally {
      if (this.head * 2 >= this.frames.length) {
        this.frames.splice(0, this.head)
        this.head = 0
      }
      this.draining = false
    }
    if (!this.scheduled && this.pending > 0 && this.owner.canDispatch()) {
      this.scheduled = true
      setImmediate(() => {
        this.scheduled = false
        this.drain()
      })
    }
  }
}
