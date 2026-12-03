import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { PtyBinding, PtySnapshot, PtyState } from '@loom/pty-holder-protocol/pty-host-contract'
import type { Session } from '../sessions/session'
import { isWorkspaceCwdBucket } from './orca/adopted-transcript-source'
import { antigravityTranscriptPath, isSafeAntigravityConversationId } from './orca/antigravity-brain-paths'
import { readSpoolFile } from './orca/agent-hook-spool'
import { readFirstString } from './orca/interactive-tool'
import { trackAntigravityBackgroundCommand } from './orca/antigravity-events'
import { agyStop } from './agy-state'

export type AgentManifest = { cwd: string; agent: 'claude' | 'agy'; launchToken: string; claudeHome: string; brainDir: string }
export type AgentHistory = { binding: PtyBinding; path: string; snapshots: PtySnapshot[] }
const UUID = /^[a-f0-9-]{36}$/i

export function createManagedState(runtimeDir: string, coreId: string) {
  const states = new WeakMap<Session, { rows: number; history?: AgentHistory; screen?: { seq: number; since: number } }>()
  const agyWork = { antigravityChildWorkByPaneKey: new Map<string, { commands?: Set<string> }>() }
  return (session: Session): AgentHistory | undefined => {
    const address = session.sessionId
    if (!UUID.test(address) || !session.isAlive || session.isTerminating) return
    const directory = join(runtimeDir, address)
    let config: AgentManifest
    try { config = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) } catch { return }
    if (config.cwd !== session.getCwd()) return
    let state = states.get(session)
    if (!state) states.set(session, state = { rows: 0 })
    const { records } = readSpoolFile(join(directory, 'spool', 'pane-' + address + '.jsonl'))
    for (; state.rows < records.length; state.rows++) {
      const record = records[state.rows]
      if (record.paneKey !== address || record.launchToken !== config.launchToken || record.source !== config.agent ||
          !record.payload || typeof record.payload !== 'object') continue
      const payload = record.payload as Record<string, unknown>
      const event = record.hookEventName || readFirstString(payload, ['hookEventName', 'hook_event_name'])
      const nativeId = readFirstString(payload, ['session_id', 'conversationId', 'conversation_id'])
      const path = readFirstString(payload, ['transcriptPath', 'transcript_path'])
      if (!nativeId || !path || !isSafeAntigravityConversationId(nativeId) ||
          (payload.cwd !== config.cwd && !(Array.isArray(payload.workspacePaths) && payload.workspacePaths.includes(config.cwd))) ||
          payload.parentConversationId != null || payload.parent_conversation_id != null) continue
      if (!state.history) {
        const projects = join(config.claudeHome, 'projects')
        const authorized = config.agent === 'agy' ? path === antigravityTranscriptPath(config.brainDir, nativeId)
          : nativeId === address && dirname(dirname(path)) === projects && basename(path) === nativeId + '.jsonl' &&
            isWorkspaceCwdBucket(path, config.cwd)
        if (!authorized || event !== 'SessionStart') continue
        state.history = { path, snapshots: [], binding: { coreId, address, nativeId, profile: config.agent, cwd: config.cwd,
          pid: session.pid, programEpoch: session.incarnationId, createdMs: session.createdAt } }
      }
      const { binding, snapshots } = state.history
      if (binding.nativeId !== nativeId || state.history.path !== path) continue
      const prior = snapshots.at(-1)
      const emit = (status: PtyState, turn = prior?.turn ?? 0, detail?: ReturnType<typeof agyStop>) => {
        snapshots.push({ binding, connection: 1, turn, seq: snapshots.length, state: status, observedAt: Date.now(),
          ...(detail ? { agy: detail, ...(detail.foregroundDone ? { reason: '本轮已结束·等待后台' } : {}) } : {}) })
      }
      if (config.agent === 'agy') trackAntigravityBackgroundCommand(agyWork, address, event, nativeId, payload)
      if (event === 'SessionStart' && !prior) {
        try {
          if (!existsSync(path)) {
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
            writeFileSync(path, '', { flag: 'ax', mode: 0o600 })
          }
          if (!lstatSync(path).isFile()) break
        } catch { break }
        emit('idle')
      } else if ((event === 'UserPromptSubmit' || event === 'PreInvocation') && prior?.state !== 'working') emit('working')
      else if ((event === 'Stop' || event === 'StopFailure') && prior?.state === 'working') {
        const screen = config.agent === 'agy' ? session.readOwnerWriteScreen() : undefined
        const now = Date.now()
        const seq = screen?.observedOutputSequence
        if (seq !== undefined && seq !== state.screen?.seq) state.screen = { seq, since: now }
        const latest = state.rows === records.length - 1
        const detail = screen ? agyStop(payload, path, nativeId, screen.screen?.visibleProjection.lines ?? [],
          !!agyWork.antigravityChildWorkByPaneKey.get(address)?.commands?.size,
          latest && now - (state.screen?.since ?? now) >= 3000) : undefined
        if (config.agent === 'agy' && !detail && latest) break
        if (detail || config.agent === 'claude') {
          emit(event === 'StopFailure' ? 'error' : 'done', prior.turn + 1, detail)
          if (!detail?.backgroundBusy) emit('idle', prior.turn + 1)
        }
      }
    }
    return state.history?.snapshots.length ? state.history : undefined
  }
}
