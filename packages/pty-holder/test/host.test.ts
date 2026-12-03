import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import type { DaemonCreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import type { DaemonEvent, DataEvent } from '@loom/pty-holder-protocol/protocol/daemon-stream-events'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import { probeSocketConnect } from '@loom/pty-holder-protocol/endpoint/publication/daemon-endpoint-probe'
import { createOutOfProcessLauncher } from '../launch/daemon-out-of-process-launcher'
import { DaemonSpawner, getDaemonSocketPath, getDaemonTokenPath, getMirrorTokenPath } from '../launch/daemon-spawner'
import { cleanupDaemonForProtocol } from '../launch/daemon-protocol-cleanup'
import { createLegacyDaemonAdapters } from '../providers/routing/daemon-legacy-adapters'
import { PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import type { DaemonEndpointIdentity } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { checkDaemonHealthWithCoverage } from '../health/daemon-health'

const entry = fileURLToPath(new URL('../dist/service.js', import.meta.url))
const runFile = promisify(execFile)
const id = 'test-pty'

async function eventually<T>(read: () => T | Promise<T>, expected: (value: T) => boolean): Promise<T> {
  const until = Date.now() + 4500
  do {
    const value = await read()
    if (expected(value)) return value
    await delay(20)
  } while (Date.now() < until)
  throw new Error('timed out waiting for observation')
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'loom-pty-host-test-'))
  chmodSync(root, 0o700)
  const protocols = new Set<number>()
  const clients = new Set<DaemonClient>()
  const connect = async (protocolVersion = PROTOCOL_VERSION) => {
    const client = new DaemonClient({
      socketPath: getDaemonSocketPath(root, protocolVersion),
      tokenPath: getDaemonTokenPath(root, protocolVersion),
      protocolVersion
    })
    clients.add(client)
    try {
      await client.ensureConnected()
      const owner = client.getDaemonIdentity()
      assert.ok(owner)
      return { client, owner }
    } catch (error) {
      client.disconnect()
      throw error
    }
  }
  const retire = async (protocolVersion: number, owner: DaemonEndpointIdentity) => {
    const connection = await connect(protocolVersion).catch(() => null)
    if (!connection) return false
    try {
      return await cleanupDaemonForProtocol(connection.client, owner)
    } finally {
      connection.client.disconnect()
    }
  }
  t.after(async () => {
    try {
      for (const client of clients) client.disconnect()
      for (const protocol of protocols) {
        const connected = await connect(protocol).catch(() => null)
        if (connected) {
          try {
            const { sessions } = await connected.client.request<ListSessionsResult>('listSessions', undefined)
            for (const session of sessions) {
              await connected.client.request('kill', { sessionId: session.sessionId, immediate: true })
            }
            await eventually(async () => {
              const result = await connected.client.request<{ retiring: boolean }>('shutdownIfIdle', undefined)
              return result.retiring
            }, Boolean)
          } finally {
            connected.client.disconnect()
          }
        }
        await eventually(() => probeSocketConnect(getDaemonSocketPath(root, protocol)), (value) => value !== 'connected')
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  })
  return {
    root, connect, retire,
    async start(installedEntry = entry) {
      const spawner = new DaemonSpawner({
        runtimeDir: root,
        launcher: createOutOfProcessLauncher(root, { entryPath: installedEntry })
      })
      protocols.add(PROTOCOL_VERSION)
      const endpoint = await spawner.ensureRunning()
      spawner.getHandle()?.releaseAdoptionLease?.()
      const { client, owner } = await connect()
      client.disconnect()
      return { endpoint, owner }
    },
    async startLegacy(protocolVersion: number) {
      protocols.add(protocolVersion)
      const child = spawn(process.execPath, ['--input-type=module', '-e', `
        import { serve } from ${JSON.stringify(entry)};
        await serve(process.argv[1], { protocolVersion: Number(process.argv[2]), onIdleShutdown: () => process.exit(0) });
      `, root, String(protocolVersion)], { stdio: 'ignore', detached: true })
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(20_000) })
      child.unref()
      await eventually(() => probeSocketConnect(getDaemonSocketPath(root, protocolVersion)), (value) => value === 'connected')
      return { exited }
    }
  }
}

function connectEvents(t: TestContext, client: DaemonClient): DaemonEvent[] {
  t.after(() => client.disconnect())
  const events: DaemonEvent[] = []
  client.onEvent((event) => events.push(event as DaemonEvent))
  return events
}

function create(client: DaemonClient, cwd: string, sessionId = id) {
  return client.request<DaemonCreateOrAttachResult>('createOrAttach', {
    sessionId, cwd, cols: 80, rows: 24, shellOverride: '/bin/bash',
    terminalShellArgs: ['--noprofile', '--norc', '-c', 'exec /bin/cat']
  })
}

function attach(client: DaemonClient, sessionId = id) {
  return client.request<DaemonCreateOrAttachResult>('createOrAttach', {
    sessionId, attachOnly: true, cols: 80, rows: 24
  })
}

function write(client: DaemonClient, data: string, sessionId = id) {
  return client.request('write', { sessionId, data })
}

async function readScreen(client: DaemonClient, sessionId = id): Promise<TerminalSnapshot> {
  const { snapshot } = await client.request<{ snapshot: TerminalSnapshot }>('getSnapshot', { sessionId })
  assert.ok(snapshot)
  return snapshot
}

test('competing starts adopt one authenticated endpoint and spawn health passes', async (t) => {
  const f = fixture(t)
  const [left, right] = await Promise.all([f.start(), f.start()])
  assert.equal(left.owner.launchNonce, right.owner.launchNonce)
  assert.equal(left.owner.pid, right.owner.pid)
  assert.equal(lstatSync(left.endpoint.socketPath).mode & 0o777, 0o600)
  assert.equal(lstatSync(left.endpoint.tokenPath).mode & 0o777, 0o600)
  assert.deepEqual(await checkDaemonHealthWithCoverage(left.endpoint.socketPath, left.endpoint.tokenPath), {
    verdict: 'healthy', coverage: 'pty-spawn'
  })
})

test('only a publisher replaces a dead canonical endpoint', async (t) => {
  const f = fixture(t)
  const old = await f.start()
  process.kill(old.owner.pid, 'SIGKILL')
  await eventually(() => probeSocketConnect(old.endpoint.socketPath), (state) => state === 'refused')
  assert.ok(lstatSync(old.endpoint.socketPath).isSocket())
  const next = await f.start()
  assert.notEqual(next.owner.launchNonce, old.owner.launchNonce)
  assert.notEqual(next.owner.pid, old.owner.pid)
})

for (const produceWhileDetached of [false, true]) {
  test(`attachOnly keeps PID and incarnation with ${produceWhileDetached ? 'detached output' : 'a silent producer'}`, async (t) => {
    const f = fixture(t)
    await f.start()
    const { client: first } = await f.connect()
    const original = await first.request<DaemonCreateOrAttachResult>('createOrAttach', {
      sessionId: id, cwd: f.root, cols: 80, rows: 24, shellOverride: '/bin/bash',
      terminalShellArgs: ['--noprofile', '--norc', '-c', 'stty raw -echo; printf "raw-cat-ready"; exec /bin/cat']
    })
    await eventually(() => readScreen(first), (screen) => screen.snapshotAnsi.includes('raw-cat-ready'))
    await write(first, 'before-reconnect')
    const before = await eventually(() => readScreen(first), (screen) => screen.snapshotAnsi.includes('before-reconnect'))
    assert.ok(before.outputSequence! > 0)
    const producer = produceWhileDetached ? (await f.connect()).client : null
    if (producer) await attach(producer)
    await first.request('detach', { sessionId: id })
    first.disconnect()

    if (producer) {
      await write(producer, 'during-disconnect')
      await eventually(() => readScreen(producer), (screen) => screen.snapshotAnsi.includes('during-disconnect'))
      await producer.request('detach', { sessionId: id })
    }
    const { client: second } = await f.connect()
    const events = connectEvents(t, second)
    const resumed = await attach(second)
    assert.equal(resumed.isNew, false)
    assert.equal(resumed.pid, original.pid)
    assert.equal(resumed.incarnationId, original.incarnationId)
    const detachedOutput = produceWhileDetached ? 'during-disconnect' : ''
    assert.equal(resumed.snapshot?.outputSequence, before.outputSequence! + detachedOutput.length)
    if (detachedOutput) assert.ok(resumed.snapshot!.snapshotAnsi.includes(detachedOutput))
    await write(second, 'after-reconnect')
    const chunks = () => events.filter((event): event is DataEvent => event.sessionId === id && event.event === 'data')
    await eventually(chunks, (data) => data.map((entry) => entry.payload.data).join('').includes('after-reconnect'))
    let waterline = resumed.snapshot!.outputSequence!
    for (const { payload } of chunks()) {
      const count = payload.rawLength ?? payload.data.length
      if (!count) continue
      waterline += count
      assert.equal(payload.seq, waterline)
    }
    await second.request('resize', { sessionId: id, cols: 93, rows: 29 })
    const resized = await readScreen(second)
    assert.equal(resized.cols, 93)
    assert.equal(resized.rows, 29)
  })
}

test('a mismatched protocol is rejected without touching the serving endpoint', async (t) => {
  const f = fixture(t)
  const { endpoint, owner } = await f.start()
  const bad = new DaemonClient({ ...endpoint, protocolVersion: PROTOCOL_VERSION - 1 })
  t.after(() => bad.disconnect())
  await assert.rejects(() => bad.ensureConnected(), /Protocol version mismatch/)
  const { client } = await f.connect()
  connectEvents(t, client)
  assert.equal(client.getDaemonIdentity()?.launchNonce, owner.launchNonce)
})

test('legacy and current protocol owners coexist; legacy retires only after its child exits', async (t) => {
  const f = fixture(t)
  const oldVersion = PROTOCOL_VERSION - 1
  const { exited } = await f.startLegacy(oldVersion)
  const { client: legacy, owner: old } = await f.connect(oldVersion)
  const created = await create(legacy, f.root)
  legacy.disconnect()
  const { endpoint: next, owner } = await f.start()
  assert.notEqual(getDaemonSocketPath(f.root, oldVersion), next.socketPath)
  assert.notEqual(old.pid, owner.pid)
  assert.equal(await f.retire(oldVersion, old), false)

  const { client: newClient } = await f.connect()
  await assert.rejects(() => attach(newClient), /not found/i)
  const fresh = await create(newClient, f.root, 'new-pty')
  assert.notEqual(fresh.pid, created.pid)

  const adapters = await createLegacyDaemonAdapters(f.root)
  const route = adapters.find((adapter) => adapter.protocolVersion === oldVersion)
  assert.ok(route)
  const oldClient = route.client
  try {
    await oldClient.ensureConnected()
    assert.equal((await attach(oldClient)).incarnationId, created.incarnationId)
    await oldClient.request('kill', { sessionId: id, immediate: true })
    await eventually(() => oldClient.request<ListSessionsResult>('listSessions', undefined), (result) => result.sessions.length === 0)
  } finally {
    oldClient.disconnect()
  }
  assert.equal(await eventually(() => f.retire(oldVersion, old), Boolean), true)
  assert.equal(await eventually(() => probeSocketConnect(getDaemonSocketPath(f.root, oldVersion)), (outcome) => outcome === 'refused'), 'refused')
  assert.deepEqual(await exited, [0, null])
  assert.equal((await attach(newClient, 'new-pty')).pid, fresh.pid)
})

test('a stale installation on the same protocol preserves a live owner and replaces it only when idle', async (t) => {
  const f = fixture(t)
  const old = await f.start()
  const { client } = await f.connect()
  const created = await create(client, f.root)
  client.disconnect()
  const newInstall = join(f.root, 'install', 'release-2')
  mkdirSync(newInstall, { recursive: true })
  const newEntry = join(newInstall, 'service.mjs')
  copyFileSync(entry, newEntry)
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(newInstall, 'node_modules'))
  const adopted = await f.start(newEntry)
  assert.equal(adopted.owner.launchNonce, old.owner.launchNonce)
  const { client: original } = await f.connect()
  assert.equal((await attach(original)).pid, created.pid)
  await original.request('kill', { sessionId: id, immediate: true })
  await eventually(() => original.request<ListSessionsResult>('listSessions', undefined), (result) => result.sessions.length === 0)
  original.disconnect()

  const replacement = await eventually(() => f.start(newEntry), (value) => value.owner.entryPath === newEntry)
  assert.equal(replacement.endpoint.socketPath, old.endpoint.socketPath)
  assert.notEqual(replacement.owner.launchNonce, old.owner.launchNonce)
})

test('loom runtime v1 exits and v2 takes over the same fake TUI without restarting the holder', async (t) => {
  const f = fixture(t)
  const clientPath = fileURLToPath(new URL('../dist/index.js', import.meta.url))
  const script = `
    import { DaemonClient } from ${JSON.stringify(clientPath)};
    const [socketPath, tokenPath, root, phase] = process.argv.slice(1);
    const client = new DaemonClient({socketPath, tokenPath});
    await client.ensureConnected();
    const session = await client.request('createOrAttach', phase === 'create'
      ? {sessionId:'test-pty',cwd:root,cols:80,rows:24,shellOverride:'/bin/bash',
         terminalShellArgs:['--noprofile','--norc','-c','exec /bin/cat']}
      : {sessionId:'test-pty',attachOnly:true,cols:80,rows:24});
    if (phase === 'reconnect') {
      await client.request('write', { sessionId: 'test-pty', data: 'from-v2\\r' });
    }
    console.log(JSON.stringify({
      holderPid:client.getDaemonIdentity()?.pid,
      launchNonce:client.getDaemonIdentity()?.launchNonce,
      pid:session.pid,incarnationId:session.incarnationId
    }));
    client.disconnect();
  `
  const { endpoint } = await f.start()
  const invoke = (phase: string) => runFile(process.execPath, [
    '--import', 'tsx', '--input-type=module', '-e', script,
    endpoint.socketPath, endpoint.tokenPath, f.root, phase
  ], { cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: 8_000 })
  const first = await invoke('create')
  const second = await invoke('reconnect')
  assert.deepEqual(JSON.parse(second.stdout), JSON.parse(first.stdout))
  const { client } = await f.connect()
  await eventually(() => readScreen(client), (snapshot) => snapshot.snapshotAnsi.includes('from-v2'))
})

test('PtyHost cuts status with the attach snapshot, emits a gap and resumes at a new connection', async (t) => {
  const f = fixture(t)
  const { OrcaPtyHost } = await import('../orca-pty-host')
  await f.start()
  const { client, owner } = await f.connect()
  const created = await create(client, f.root)
  const { sessions } = await client.request<ListSessionsResult>('listSessions', undefined)
  const row = sessions.find((session) => session.sessionId === id)
  assert.ok(row?.pid && row.cwd && created.incarnationId)
  const host = new OrcaPtyHost({
    runtimeDir: f.root, protocolVersion: PROTOCOL_VERSION,
    launchNonce: owner.launchNonce, incarnationId: created.incarnationId,
    binding: {
      coreId: owner.launchNonce, address: id, createdMs: row.createdAt,
      pid: row.pid, cwd: row.cwd, programEpoch: created.incarnationId,
      nativeId: 'fake-cat', profile: 'test'
    }
  })
  const events: import('@loom/pty-holder-protocol/pty-host-contract').PtyObservation[] = []
  const unsubscribe = host.subscribe((event) => events.push(event))
  try {
    const before = await host.status()
    const cut = host.getAttachCut()
    assert.ok(cut)
    assert.equal(before, cut.status)
    assert.equal(host.outputSequence, cut.terminal.outputSequence)
    assert.deepEqual(events, [{ kind: 'snapshot', snapshot: before }])
    await write(client, 'observation-waterline\r')
    await eventually(() => host.outputSequence, (seq) => (seq ?? -1) > (cut.terminal.outputSequence ?? 0))

    const transport = (host as unknown as { client: { controlSocket: { destroy(): void } } }).client
    transport.controlSocket.destroy()
    await eventually(() => events, (seen) => seen.some((item) => item.kind === 'gap'))
    const after = await host.status()
    assert.equal(after.connection, before.connection + 1)
    assert.equal(after.binding.pid, before.binding.pid)
    assert.match(host.getAttachCut()!.terminal.snapshotAnsi, /observation-waterline/)

    await client.request('kill', { sessionId: id, immediate: true })
    await eventually(() => events, (seen) =>
      seen.some((item) => item.kind === 'event' && item.snapshot.state === 'closed'))
  } finally {
    unsubscribe()
    await host.dispose()
  }
})

test('a slow stream receives dataGap and reattaches to the complete owner snapshot', async (t) => {
  const f = fixture(t)
  const { endpoint } = await f.start()
  const { client: owner } = await f.connect()
  const created = await owner.request<DaemonCreateOrAttachResult>('createOrAttach', {
    sessionId: id, cwd: f.root, cols: 80, rows: 24, shellOverride: '/bin/bash',
    terminalShellArgs: ['--noprofile', '--norc', '-c',
      'IFS= read -r _; printf "%*s" 2400000 ""; printf "\\r\\nflood-finished\\n"; exec /bin/cat']
  })
  const slow = new DaemonClient({
    socketPath: endpoint.socketPath,
    tokenPath: getMirrorTokenPath(f.root, 'observe')
  })
  const gaps: DaemonEvent[] = []
  slow.onEvent((event) => {
    if ((event as DaemonEvent).event === 'dataGap') gaps.push(event as DaemonEvent)
  })
  try {
    await slow.ensureConnected()
    await attach(slow)
    const stream = (slow as unknown as { streamSocket: { pause(): void; resume(): void } }).streamSocket
    stream.pause()
    await write(owner, 'start-flood\r')
    const complete = await eventually(() => readScreen(owner), (screen) => screen.snapshotAnsi.includes('flood-finished'))
    assert.ok(complete.outputSequence! >= 2_400_000)
    stream.resume()
    await eventually(() => gaps, (seen) => seen.length > 0)
    const resumed = await attach(slow)
    assert.equal(resumed.pid, created.pid)
    assert.equal(resumed.snapshot?.outputSequence, complete.outputSequence)
    assert.match(resumed.snapshot!.snapshotAnsi, /flood-finished/)
  } finally {
    slow.disconnect()
  }
})
