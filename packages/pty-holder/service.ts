import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createOwnerInputFactory, createWritePort, readAgyApproval, readClaudeScreenState, readActionReceipts, ReceiptLedger } from '@loom/pty-holder-write'
import type { PtySnapshot } from '@loom/pty-holder-protocol/pty-host-contract'
import type { OwnerWriteFactory, OwnerWriteSession } from '@loom/pty-holder-protocol/write-port'
import { DAEMON_EXIT_ENDPOINT_OCCUPIED, DaemonEndpointUnavailableError } from './endpoint/publication/daemon-endpoint-ownership'
import { ensureDaemonSocketDir, ensureOwnedPrivateDir } from '@loom/pty-holder-protocol/endpoint/publication/daemon-socket-endpoint-path'
import { readCurrentDaemonReadyIdentity } from './endpoint/identity/daemon-ready-identity'
import { parseArgs } from './launch/daemon-command-arguments'
import {
  getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath,
  getMirrorTokenPath
} from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import { replaceDaemonPidFile, unlinkOwnedDaemonTokenFile } from './launch/daemon-spawner'
import { PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import { DaemonServer } from './server/daemon-server'
import { createPtySubprocess } from './pty-subprocess/pty-subprocess'
import { createManagedState } from './managed/state'

export type HolderServeOptions = {
  ownerInputFactory?: OwnerWriteFactory
  readAuthority?(session: OwnerWriteSession): { status: PtySnapshot; focused: boolean } | null
  protocolVersion?: number
  launchNonce?: string
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
  onIdleShutdown?: () => void
}

export async function serve(runtimeDir: string, options: HolderServeOptions = {}) {
  const {
    protocolVersion = PROTOCOL_VERSION, launchNonce = randomUUID(),
    entryPath = fileURLToPath(import.meta.url), appVersion
  } = options
  if (!process.getuid) throw new Error('Loom PTY holder requires Unix')
  ensureOwnedPrivateDir(runtimeDir, process.getuid())
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  ensureDaemonSocketDir(socketPath)
  const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const readyIdentity = await readCurrentDaemonReadyIdentity(Date.now() - process.uptime() * 1000)
  const mirrorTokens = { observe: randomUUID(), manual: randomUUID() }
  const mirrorTokenPaths = {
    observe: getMirrorTokenPath(runtimeDir, 'observe', protocolVersion),
    manual: getMirrorTokenPath(runtimeDir, 'manual', protocolVersion)
  }
  let receipts: ReceiptLedger | undefined
  let defaultFactory: ReturnType<typeof createOwnerInputFactory> | undefined
  const getReceipts = () => receipts ??= new ReceiptLedger(join(runtimeDir, 'write-receipts.sqlite'))
  const readAgent = createManagedState(runtimeDir, launchNonce, readClaudeScreenState, readAgyApproval)
  const factory: OwnerWriteFactory = options.ownerInputFactory ?? ((session, manualInputHeld) => {
    if (!defaultFactory) {
      defaultFactory = createOwnerInputFactory({ receipts: getReceipts(), readAuthority: options.readAuthority ?? (source => {
        const session = server.host.getSession(source.sessionId)
        const status = readAgent(session)?.snapshots.at(-1)
        return session === source && status ? { status, focused: session.readOwnerWriteScreen().screen !== null } : null
      }) })
    }
    return createWritePort(defaultFactory(session, manualInputHeld))
  })
  const server = new DaemonServer({
    socketPath, tokenPath, pidPath, launchNonce, protocolVersion, entryPath, appVersion,
    startedAtMs: readyIdentity.startedAtMs,
    spawnerExecPath: options.spawnerExecPath ?? process.execPath,
    spawnSubprocess: createPtySubprocess,
    onIdleShutdown: options.onIdleShutdown,
    mirrorTokens,
    ownerInputFactory: factory,
    readAgent,
    ...(protocolVersion >= PROTOCOL_VERSION && !options.ownerInputFactory ? {
      ownerPrompt: {
        runtimeDir, protocolVersion, launchNonce,
        lookup: (sessionId, actionId) => readActionReceipts(() => getReceipts().lookup(sessionId, actionId))
      }
    } : {}),
    disposeOwnerInput: () => {
      receipts?.close()
      unlinkOwnedDaemonTokenFile(mirrorTokenPaths.observe, mirrorTokens.observe)
      unlinkOwnedDaemonTokenFile(mirrorTokenPaths.manual, mirrorTokens.manual)
    },
    publishEndpointOwnership: () => {
      // Only the endpoint publisher may update its private artifacts. The PID record is metadata.
      replaceDaemonPidFile(pidPath, { ...readyIdentity, entryPath, appVersion, launchNonce })
      for (const access of ['observe', 'manual'] as const) {
        writeFileSync(mirrorTokenPaths[access], mirrorTokens[access], { mode: 0o600 })
      }
    }
  })
  await server.start()
  if (process.connected) process.send?.({ type: 'ready', ...readyIdentity }, undefined, undefined, () => {})
  return server
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const runtimeDir = dirname(args.tokenPath)
  if (args.socketPath !== getDaemonSocketPath(runtimeDir) ||
      args.tokenPath !== getDaemonTokenPath(runtimeDir) ||
      (args.pidPath && args.pidPath !== getDaemonPidPath(runtimeDir))) {
    throw new Error('Use the Orca endpoint paths for this holder protocol')
  }
  // Orca daemon-entry exits after orderly retirement or signal-triggered resource disposal.
  const server = await serve(runtimeDir, { ...args, onIdleShutdown: () => process.exit(0) })
  const stop = () => void server.shutdown().then(() => process.exit(0), (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

if (process.argv[1] && existsSync(process.argv[1]) &&
    import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    if (error instanceof DaemonEndpointUnavailableError && error.reason === 'occupied') {
      if (process.connected) process.send?.({ type: 'endpoint-unavailable', reason: error.reason }, undefined, undefined, () => {})
      process.exitCode = DAEMON_EXIT_ENDPOINT_OCCUPIED
    } else {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
    if (process.connected) process.disconnect?.()
  })
}
