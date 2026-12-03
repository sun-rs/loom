type PooledServer = {
  readonly spec: { key: string }
  readonly draining: boolean
  stop: () => Promise<boolean>
}

/** One server per launch key. Keep unproven exits out of selection until reaped. */
export class CodexSharedServerPool<Server extends PooledServer> {
  private readonly servers = new Map<string, Server[]>()
  private readonly stopping = new Map<Server, Promise<boolean>>()
  private readonly unproven = new Set<Server>()

  liveServer(key: string): Server | undefined {
    return this.servers.get(key)?.find((server) => !server.draining)
  }

  canStart(key: string): boolean {
    return !this.servers.has(key) && ![...this.unproven, ...this.stopping.keys()].some(server => server.spec.key === key)
  }

  track(server: Server): Server {
    const group = this.servers.get(server.spec.key) ?? []
    group.push(server)
    this.servers.set(server.spec.key, group)
    return server
  }

  stop(server: Server): Promise<boolean> {
    const stopping = this.stopping.get(server)
    if (stopping) return stopping
    this.remove(server)
    this.unproven.delete(server)
    const pending = server.stop().then((proven) => {
      if (!proven) this.unproven.add(server)
      return proven
    }, () => {
      this.unproven.add(server)
      return false
    }).finally(() => this.stopping.delete(server))
    this.stopping.set(server, pending)
    return pending
  }

  private remove(server: Server): void {
    const group = this.servers.get(server.spec.key)
    if (!group) {
      return
    }
    const remaining = group.filter((candidate) => candidate !== server)
    if (remaining.length > 0) {
      this.servers.set(server.spec.key, remaining)
    } else {
      this.servers.delete(server.spec.key)
    }
  }
}
