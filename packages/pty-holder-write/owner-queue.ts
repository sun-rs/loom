/** Owner jobs are synchronous. A PTY callback may enqueue work, which starts after the current job. */
export class OwnerQueue {
  private running = false
  private readonly pending: Array<() => void> = []

  run<T>(operation: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      this.pending.push(() => {
        try {
          resolve(operation())
        } catch (error) {
          reject(error)
        }
      })
      if (this.running) return
      this.running = true
      try {
        for (const job of this.pending) job()
      } finally {
        this.pending.length = 0
        this.running = false
      }
    })
  }
}
