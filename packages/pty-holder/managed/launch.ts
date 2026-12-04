import { randomUUID } from 'node:crypto'
import { accessSync, constants, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { getDaemonSocketPath, getDaemonTokenPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import { PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { TerminalVisibleProjectionSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import { OrcaPtyHost } from '../orca-pty-host'
import { agyComposerReady } from './agy-state'
import { installHooks } from './hooks'
import { resolveAntigravityBrainDir } from './orca/antigravity-brain-paths'
import { applyScrubSafeAgentEnvAliases } from '../upstream/src/shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import type { AgentHistory, AgentManifest } from './state'

export type ManagedTuiOptions = {
  runtimeDir: string
  agent: 'claude' | 'agy'
  cwd: string
  resume?: string
  executable?: readonly [string, ...string[]]
  claudeHome?: string
  launchPrefix?: readonly [string, ...string[]]
  hooks?: boolean
  hookEndpointDir?: string
  agyDataDir?: string
  /** Called once on the quiet agy composer so the caller can submit the first native input. */
  onAgyReady?: (address: string) => void
}

export async function openManagedTui(options: ManagedTuiOptions): Promise<OrcaPtyHost> {
  const { runtimeDir, agent, resume } = options
  const cwd = realpathSync(options.cwd)
  const tokenPath = getDaemonTokenPath(runtimeDir)
  const client = new DaemonClient({ socketPath: getDaemonSocketPath(runtimeDir), tokenPath })
  const read = (sessionId: string, visibleProjection?: true) => client.request<{
    agent?: AgentHistory; snapshot?: Partial<TerminalVisibleProjectionSnapshot>
  }>('getSnapshot', { sessionId, scrollbackRows: 0, visibleProjection })
  try {
    await client.ensureConnected()
    let bound: AgentHistory | undefined
    if (resume) {
      const { sessions } = await client.request<ListSessionsResult>('listSessions', undefined)
      for (const session of sessions) {
        if (!session.isAlive || session.cwd !== cwd) continue
        const { agent: candidate } = await read(session.sessionId)
        if (candidate?.binding.nativeId === resume && candidate.binding.profile === agent) { bound = candidate; break }
      }
      if (!bound) throw new Error('The holder has no matching authorized live TUI session')
    } else {
      const sessionId = randomUUID()
      const directory = join(runtimeDir, sessionId)
      mkdirSync(directory, { mode: 0o700 })
      const [shellOverride, ...args] = options.executable ?? [agent === 'claude' ? '/Users/sun/.local/bin/claude' : 'agy']
      const [launcher, ...launchArgs] = options.launchPrefix ?? []
      const ccp = shellOverride === '/Users/sun/.local/bin/claude'
      if (ccp && (agent !== 'claude' || args.length)) throw new Error('CCP only accepts the holder session ID')
      const launchToken = ccp || (agent === 'claude' && options.hooks === false) ? '' : randomUUID()
      const claudeHome = resolve((ccp ? undefined : options.claudeHome ?? (launchToken ? process.env.CLAUDE_CONFIG_DIR : undefined)) ?? join(homedir(), '.claude'))
      const agyDataDir = resolve(options.agyDataDir ?? join(homedir(), '.gemini', 'antigravity-cli'))
      if (isAbsolute(shellOverride)) accessSync(shellOverride, constants.X_OK)
      if (launcher) accessSync(launcher, constants.X_OK)
      const agentArgs = [...(launchToken ? installHooks(directory, agent) : []),
        ...(agent === 'claude' ? ['--session-id', sessionId] : ['--app-data-dir', agyDataDir])]
      const brainDir = resolveAntigravityBrainDir({ args: agentArgs, env: {} })
      const hookDirectory = options.hookEndpointDir ? join(options.hookEndpointDir, sessionId) : directory
      if (launchToken && hookDirectory !== directory) mkdirSync(hookDirectory, { recursive: true, mode: 0o700 })
      const manifest: AgentManifest = { cwd, agent, launchToken, claudeHome, brainDir, hookDirectory }
      writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 })
      const endpoint = join(hookDirectory, 'endpoint.env')
      if (launchToken) writeFileSync(endpoint, '', { mode: 0o600 })
      const env = { CUBE_PTY_PANE_KEY: sessionId, CUBE_PTY_AGENT_HOOK_ENDPOINT: endpoint, CUBE_PTY_AGENT_LAUNCH_TOKEN: launchToken,
        ...(agent === 'claude' ? { CLAUDE_CONFIG_DIR: claudeHome } : {}) }
      applyScrubSafeAgentEnvAliases(env)
      await client.request('createOrAttach', { sessionId, cwd, cols: 240, rows: 30, shellOverride: launcher ?? shellOverride,
        terminalShellArgs: [...(launcher ? [...launchArgs, shellOverride] : []), ...args, ...agentArgs], env: launchToken ? env : undefined })
      let onReady = agent === 'agy' ? options.onAgyReady : undefined
      let previousOutput = -1
      for (let check = 0; !bound && check < (agent === 'agy' ? 600 : 100); check++) {
        const { agent: history, snapshot } = await read(sessionId, onReady ? true : undefined)
        bound = history
        if (!bound && onReady && snapshot?.visibleProjection && snapshot.outputSequence === previousOutput &&
            agyComposerReady(snapshot.visibleProjection.lines)) {
          onReady(sessionId)
          onReady = undefined
        }
        previousOutput = snapshot?.outputSequence ?? -1
        if (!bound) await delay(50)
      }
      if (!bound) throw new Error(`The TUI did not supply authorized ${agent === 'agy' ? 'SessionStart (requires native input on agy 1.5.24)' : 'session startup evidence'}`)
    }
    const { binding, path } = bound
    return new OrcaPtyHost({ runtimeDir, protocolVersion: PROTOCOL_VERSION, launchNonce: binding.coreId,
      tokenPath, incarnationId: binding.programEpoch, binding, transcriptPath: path })
  } finally {
    client.disconnect()
  }
}
