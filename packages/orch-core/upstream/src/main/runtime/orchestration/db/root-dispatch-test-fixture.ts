import type { DispatchContextRow } from './orchestration-records'
import type { OrchestrationDb } from './orchestration-db'
import type { DispatchSessionPort } from './dispatch-context/dispatch-session-port'

export function fixtureTarget(nativeId: string, openId = 'worker:1') {
  return { runtime: 'tui', nativeId, openId }
}

export const fixturePort: DispatchSessionPort = {
  resolveTarget(address) {
    return { kind: 'live', target: { key: { ...address, openId: 'worker:1' }, cursor: undefined } }
  },
  writer: ({ key }) => ({ key, channel: 'tui' }),
  authenticateCaller: evidence => evidence === fixtureCaller
    ? { key: fixtureTarget('term_worker') }
    : undefined
}

export const fixtureCaller = Object.freeze({})

/** Legacy tests dispatch as an uncapped root; nesting-specific tests supply their own authority. */
export function createRootDispatch(
  db: OrchestrationDb,
  taskId: string,
  assigneeHandle: string
): DispatchContextRow {
  return db.createDispatchContext({
    taskId,
    target: fixtureTarget(assigneeHandle),
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
}
