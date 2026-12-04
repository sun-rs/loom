import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { PtyBinding, PtySnapshot, PtyState } from '@loom/pty-holder-protocol/pty-host-contract'
import type { TerminalVisibleProjectionSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import { containsAgentSpinnerGlyph } from '../upstream/src/shared/agent-status/title/agent-title-glyphs'
import { encodeClaudeProjectPath } from './orca/claude-project-dir-encoding'
import type { Session } from '../sessions/session'
import { isWorkspaceCwdBucket } from './orca/adopted-transcript-source'
import { antigravityTranscriptPath, isSafeAntigravityConversationId } from './orca/antigravity-brain-paths'
import { readSpoolFile } from './orca/agent-hook-spool'
import { readFirstString } from './orca/interactive-tool'
import { trackAntigravityBackgroundCommand } from './orca/antigravity-events'
import { agyComposerReady, agyStop } from './agy-state'

export type AgentManifest = { cwd: string; agent: 'claude' | 'agy'; launchToken: string; claudeHome: string; brainDir: string; hookDirectory?: string }
export type AgentHistory = { binding: PtyBinding; path: string; snapshots: PtySnapshot[] }
const UUID = /^[a-f0-9-]{36}$/i

export function createManagedState(runtimeDir: string, coreId: string,
  readClaudeScreen: (screen: TerminalVisibleProjectionSnapshot) => 'idle' | 'blocked' | undefined,
  readAgyApproval: (screen: TerminalVisibleProjectionSnapshot) => string | undefined) {
  const states = new WeakMap<Session, { rows: number; history?: AgentHistory; agyStart?: number; approval?: PtySnapshot['approval']; screen?: { seq: number; since: number } }>()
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
    const screen = config.launchToken ? null : session.readOwnerWriteScreen().screen
    const title = screen?.lastTitle ?? ''
    const status = screen && (readClaudeScreen(screen) ?? (containsAgentSpinnerGlyph(title) || title.startsWith('. ') ? 'working' : undefined))
    const records = config.launchToken ? readSpoolFile(join(config.hookDirectory ?? directory, 'spool', 'pane-' + address + '.jsonl')).records : []
    for (; status || state.rows < records.length; state.rows++) {
      const record = status ? {
        paneKey: address, launchToken: config.launchToken, source: config.agent, hookEventName: undefined, receivedAt: Date.now(),
        payload: { cwd: config.cwd, session_id: address, transcript_path: join(config.claudeHome, 'projects', encodeClaudeProjectPath(config.cwd), address + '.jsonl') }
      } : records[state.rows]
      if (record.paneKey !== address || record.launchToken !== config.launchToken || record.source !== config.agent ||
          !record.payload || typeof record.payload !== 'object') continue
      const payload = record.payload as Record<string, unknown>
      const event = record.hookEventName || readFirstString(payload, ['hookEventName', 'hook_event_name'])
      const nativeId = readFirstString(payload, ['session_id', 'conversationId', 'conversation_id'])
      const path = readFirstString(payload, ['transcriptPath', 'transcript_path'])
      if (!nativeId || !path || !isSafeAntigravityConversationId(nativeId) ||
          (payload.cwd !== config.cwd && !(Array.isArray(payload.workspacePaths) && payload.workspacePaths.includes(config.cwd))) ||
          payload.parentConversationId != null || payload.parent_conversation_id != null ||
          (payload.rootConversationId ?? payload.root_conversation_id ?? nativeId) !== nativeId) continue
      if (!state.history) {
        const projects = join(config.claudeHome, 'projects')
        const transcript = antigravityTranscriptPath(config.brainDir, nativeId)
        const authorized = config.agent === 'agy' ? path === transcript || path === join(dirname(transcript), 'transcript_full.jsonl')
          : nativeId === address && dirname(dirname(path)) === projects && basename(path) === nativeId + '.jsonl' &&
            isWorkspaceCwdBucket(path, config.cwd)
        if (!authorized || (!status && event !== 'SessionStart')) continue
        state.history = { path, snapshots: [], binding: { coreId, address, nativeId, profile: config.agent, cwd: config.cwd,
          pid: session.pid, programEpoch: session.incarnationId, createdMs: session.createdAt } }
      }
      const { binding, snapshots } = state.history
      if (binding.nativeId !== nativeId || state.history.path !== path) continue
      const prior = snapshots.at(-1)
      const emit = (status: PtyState, turn = prior?.turn ?? 0, detail?: ReturnType<typeof agyStop>, reason?: string) => {
        snapshots.push({ binding, connection: 1, turn, seq: snapshots.length, state: status, observedAt: Date.now(),
          ...(detail ? { agy: detail } : {}), ...(reason || detail?.foregroundDone ? { reason: reason ?? '本轮已结束·等待后台' } : {}) })
      }
      if (config.agent === 'agy') trackAntigravityBackgroundCommand(agyWork, address, event, nativeId, payload)
      if (event === 'PermissionRequest' && config.agent === 'claude') {
        const input = payload.tool_input as Record<string, unknown> | undefined
        const summary = readFirstString(input ?? {}, ['command']) ?? readFirstString(payload, ['tool_name'])
        state.approval = summary ? { summary, requestId: readFirstString(payload, ['tool_use_id', 'toolUseId']) } : undefined
      }
      if (event === 'PostToolUse' || event === 'PostToolUseFailure' || event === 'UserPromptSubmit') state.approval = undefined
      if (event === 'PreInvocation') state.agyStart = Number.isSafeInteger(payload.initialNumSteps) ? Number(payload.initialNumSteps) : undefined
      if ((event === 'SessionStart' && !prior) || (status === 'idle' && prior?.state !== 'idle')) {
        try {
          if (!existsSync(path)) {
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
            writeFileSync(path, '', { flag: 'ax', mode: 0o600 })
          }
          if (!lstatSync(path).isFile()) break
        } catch { break }
        const escape = prior?.state === 'working' && session.lastEscapeWrite
        const interrupted = config.agent === 'claude' && escape && escape.at >= (prior.observedAt ?? Infinity) &&
          Date.now() - escape.at <= 5_000 && session.startupIngress.acceptedRawSequence > escape.outputSequence
        emit('idle', status && prior ? prior.turn + 1 : undefined, undefined, interrupted ? 'claude_escape_idle' : undefined)
      } else if (status && status !== prior?.state) {
        emit(status, status === 'working' && prior?.state === 'blocked' ? prior.turn + 1 : undefined)
      } else if ((event === 'UserPromptSubmit' || event === 'PreInvocation') && prior?.state !== 'working') emit('working')
      else if ((event === 'Stop' || event === 'StopFailure') && (prior?.state === 'working' || prior?.state === 'blocked')) {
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
          state.approval = undefined
          emit(event === 'StopFailure' ? 'error' : 'done', prior.turn + 1, detail)
          if (!detail?.backgroundBusy) emit('idle', prior.turn + 1)
        }
      }
      if (status) break
    }
    const history = state.history
    const prior = history?.snapshots.at(-1)
    if (history && (prior?.state === 'working' || (prior?.state === 'blocked' && prior.approval))) {
      const view = session.readOwnerWriteScreen()
      const screen = view.screen?.outputSequence === view.observedOutputSequence ? view.screen : undefined
      const summary = screen && (config.agent === 'agy' ? readAgyApproval(screen) :
        readClaudeScreen(screen) === 'blocked' ? state.approval?.summary : undefined)
      const requestId = summary ? state.approval?.requestId : undefined
      if (screen && (summary?.slice(0, 240) !== prior.approval?.summary || requestId !== prior.approval?.requestId)) {
        history.snapshots.push({ ...prior, seq: prior.seq + 1, observedAt: Date.now(),
          turn: prior.turn + Number(!summary), state: summary ? 'blocked' : 'working',
          approval: summary ? { requestId, summary: summary.slice(0, 240) } : undefined })
        if (summary) return history
        if (!summary) state.approval = undefined
      }
    }
    if (config.agent === 'agy' && history && prior?.state === 'working' && state.rows === records.length && state.agyStart !== undefined) {
      const lines = session.readOwnerWriteScreen().screen?.visibleProjection.lines
      const detail = lines && agyComposerReady(lines) && agyStop({}, history.path, history.binding.nativeId, lines, false, false, state.agyStart)
      if (detail) history.snapshots.push({ ...prior, seq: prior.seq + 1, turn: prior.turn + 1,
        state: 'idle', observedAt: Date.now(), agy: detail } as PtySnapshot)
    }
    return state.history?.snapshots.length ? state.history : undefined
  }
}
