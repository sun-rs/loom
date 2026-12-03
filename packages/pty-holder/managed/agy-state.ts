import { lstatSync, readFileSync } from 'node:fs'
import { compileScreenCondition, type ScreenMatcher } from './orca/agent-state-rule-matchers'
import { isAntigravityStopStillBusy, isAntigravityStopFailed, isAntigravityStopCanceled } from './orca/antigravity-event-rules'
import { foldAgentLeadStatus, heldTurnCountsAsFinished } from './orca/agent-lead-status-fold'
import { readFirstString } from './orca/interactive-tool'
import rules from './orca/antigravity.json' with { type: 'json' }
import type { ScreenCondition } from './orca/agent-state-rules-schema'

const tray: ScreenMatcher[] = rules.rules.filter(rule => rule.id.startsWith('composer_ready_background_tasks'))
  .map(rule => compileScreenCondition(rule.when as ScreenCondition))
const composerReady = compileScreenCondition(rules.rules.find(rule => rule.id === 'composer_ready')!.when as ScreenCondition)

export function agyStop(payload: Record<string, unknown>, path: string, nativeId: string,
  lines: readonly string[], held: boolean, backgroundQuiet: boolean) {
  const fullyIdle = !isAntigravityStopStillBusy(payload)
  const continuationActive = payload.continuationActive === true || payload.continuation_active === true
    ? true : payload.continuationActive === false || payload.continuation_active === false ? false : undefined
  const backgroundBusy = !fullyIdle
  const foregroundDone = backgroundBusy && backgroundQuiet && (tray.some(matches => matches(lines)) || (held && composerReady(lines))) &&
    heldTurnCountsAsFinished(foldAgentLeadStatus({ leadState: 'done', childWorkLiveness: 'monitoring' }), undefined, false)
  if (continuationActive || (backgroundBusy && !foregroundDone)) return null
  let rows: Record<string, unknown>[]
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return null
    rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  } catch { return null }
  const inputStep = Number(rows.findLast(row => row.type === 'USER_INPUT' || row.type === 'REQUEST')?.step_index)
  const finalStep = Number(rows.at(-1)?.step_index)
  if (!Number.isSafeInteger(inputStep) || !Number.isSafeInteger(finalStep) || finalStep < inputStep) return null
  const identity = { inputStep, nativeId }
  const reason = readFirstString(payload, ['terminationReason', 'termination_reason'])
  const terminal = isAntigravityStopCanceled(payload) ? { ...identity, kind: 'aborted', terminationReason: 'USER_CANCELED' }
    : isAntigravityStopFailed(payload) ? { ...identity, kind: 'failed', failure: { kind: 'provider' } }
    : reason === 'NO_TOOL_CALL' ? { ...identity, kind: 'completed', finalStep, terminationReason: reason } : undefined
  return { fullyIdle, continuationActive, backgroundBusy, foregroundDone, terminal }
}
