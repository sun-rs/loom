export type MirrorAccess = 'observe' | 'manual'

type ManualLease = {
  connection: object
  incarnation: string
}

/** This table lives inside the PTY owner. Connection objects come from the authenticated server. */
export class MirrorLeases {
  private readonly writers = new Map<string, ManualLease>()

  attach(
    connection: object,
    sessionId: string,
    incarnation: string,
    access: MirrorAccess,
    onAcquire: () => void
  ): void {
    if (access === 'observe') {
      return
    }
    const current = this.writers.get(sessionId)
    if (current?.incarnation === incarnation) {
      if (current.connection !== connection) {
        throw new Error('Manual input lease already held')
      }
      return
    }

    // The server supplies the actual live incarnation. Publish ownership before synchronously
    // invalidating automation so a callback cannot obtain a new automatic ticket mid-grant.
    const lease = { connection, incarnation }
    this.writers.set(sessionId, lease)
    try {
      onAcquire()
    } catch (error) {
      if (this.writers.get(sessionId) === lease) {
        this.writers.delete(sessionId)
      }
      throw error
    }
  }

  held(sessionId: string, incarnation: string): boolean {
    return this.writers.get(sessionId)?.incarnation === incarnation
  }

  assertManual(connection: object, sessionId: string, incarnation: string): void {
    const lease = this.writers.get(sessionId)
    if (lease?.connection !== connection || lease.incarnation !== incarnation) {
      throw new Error('Manual input lease required')
    }
  }

  /** Keep queued input fenced even if the same connection releases and reacquires the lease. */
  captureManual(connection: object, sessionId: string, incarnation: string): () => void {
    this.assertManual(connection, sessionId, incarnation)
    const lease = this.writers.get(sessionId)
    return () => {
      if (this.writers.get(sessionId) !== lease) {
        throw new Error('Manual input lease changed')
      }
    }
  }

  detach(connection: object, sessionId: string): void {
    if (this.writers.get(sessionId)?.connection === connection) {
      this.writers.delete(sessionId)
    }
  }

  disconnect(connection: object): void {
    for (const [sessionId, lease] of this.writers) {
      if (lease.connection === connection) {
        this.writers.delete(sessionId)
      }
    }
  }

  forget(sessionId: string, incarnation: string): void {
    if (this.held(sessionId, incarnation)) {
      this.writers.delete(sessionId)
    }
  }
}
