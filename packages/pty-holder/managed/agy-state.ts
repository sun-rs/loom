import { lstatSync, readFileSync } from 'node:fs'
import { compileScreenCondition, type ScreenMatcher } from './orca/agent-state-rule-matchers'
import { isAntigravityStopStillBusy, isAntigravityStopFailed, isAntigravityStopCanceled } from './orca/antigravity-event-rules'
import { foldAgentLeadStatus, heldTurnCountsAsFinished } from './orca/agent-lead-status-fold'
import { readFirstString } from './orca/interactive-tool'
import rules from './orca/antigravity.json' with { type: 'json' }
import type { ScreenCondition } from './orca/agent-state-rules-schema'

const tray: ScreenMatcher[] = rules.rules.filter(rule => rule.id.startsWith('composer_ready_background_tasks'))
  .map(rule => compileScreenCondition(rule.when as ScreenCondition))
export const agyComposerReady = compileScreenCondition(rules.rules.find(rule => rule.id === 'composer_ready')!.when as ScreenCondition)

export function agyStop(payload: Record<string, unknown>, path: string, nativeId: string,
  lines: readonly string[], held: boolean, backgroundQuiet: boolean, cancelFrom?: number) {
  const fullyIdle = !isAntigravityStopStillBusy(payload)
  const continuationActive = payload.continuationActive === true || payload.continuation_active === true
    ? true : payload.continuationActive === false || payload.continuation_active === false ? false : undefined
  const backgroundBusy = !fullyIdle
  const foregroundDone = backgroundBusy && backgroundQuiet && (tray.some(matches => matches(lines)) || (held && agyComposerReady(lines))) &&
    heldTurnCountsAsFinished(foldAgentLeadStatus({ leadState: 'done', childWorkLiveness: 'monitoring' }), undefined, false)
  if (continuationActive || (backgroundBusy && !foregroundDone)) return null
  let rows: Record<string, unknown>[]
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return null
    rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  } catch { return null }
  const inputStep = Number(rows.findLast(row => (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') ||
    (row.type === 'REQUEST' && row.source === 'USER'))?.step_index)
  const last = rows.at(-1)
  const finalStep = Number(last?.step_index)
  if (!Number.isSafeInteger(inputStep) || !Number.isSafeInteger(finalStep) || finalStep < inputStep) return null
  const identity = { inputStep, nativeId }
  const reason = readFirstString(payload, ['terminationReason', 'termination_reason'])
  // agy 1.5.24 can persist cancellation of an in-flight planner without emitting Stop.
  const canceled = cancelFrom !== undefined && finalStep >= cancelFrom && finalStep > inputStep &&
    last?.type === 'PLANNER_RESPONSE' && last.source === 'MODEL' && last.status === 'ERROR' && last.error === 'context canceled by user' &&
    (last.conversation_id ?? nativeId) === nativeId && last.parent_conversation_id == null && last.agent_path == null
  if (cancelFrom !== undefined && !canceled) return null
  const terminal = canceled || isAntigravityStopCanceled(payload) ? { ...identity, kind: 'aborted', terminationReason: 'USER_CANCELED' }
    : isAntigravityStopFailed(payload) ? { ...identity, kind: 'failed', failure: { kind: 'provider' } }
    : reason === 'NO_TOOL_CALL' ? { ...identity, kind: 'completed', finalStep, terminationReason: reason } : undefined
  return { fullyIdle, continuationActive, backgroundBusy, foregroundDone, terminal }
}
