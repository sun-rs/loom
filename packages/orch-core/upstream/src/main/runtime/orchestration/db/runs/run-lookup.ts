import type { RunRow } from '../orchestration-records'
import {
  runBoundToCoordinator,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import { ORCHESTRATION_RUN_PAGE_LIMIT } from '../../../../../shared/orchestration/orchestration-run-pagination'
import {
  isEquivalentPaneKey,
  RUN_PANE_KEY_MATCH_SUFFIX_SQL,
  paneKeyMatchSuffix
} from '../pane-key-match'
import { exposeRunTimestamps } from '../utc-timestamp'
import { encodeRunListCursor, decodeRunListCursor } from '../run-list-cursor'
import type { RunListPage } from '../run-list-page'
import type { OrchestrationDb } from '../orchestration-db'
import { RUN_COLUMN_LIST } from '../row-column-lists'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'

// Hoist explicit projections so per-publish queries hit the statement cache.
const RUN_BY_ID_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs WHERE id = ?`
const RUNS_BOUND_TO_PANE_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE coordinator_pane_key IS NOT NULL
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
         ORDER BY rowid DESC`
const CURRENT_RUN_FOR_EXACT_PANE_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE coordinator_pane_key = ?
         ORDER BY rowid DESC LIMIT 1`
const CURRENT_RUN_FOR_PANE_LEAF_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE coordinator_pane_key IS NOT NULL
           AND instr(coordinator_pane_key, ':') > 1
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
         ORDER BY rowid DESC LIMIT 1`
// Use one query to preserve newest-first rowid order across pane and session matches; filter identity in JavaScript.
const RUNS_BOUND_TO_COORDINATOR_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE (
           (coordinator_pane_key IS NOT NULL AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?)
           OR coordinator_orca_session_id = ?
         )
         ORDER BY rowid DESC`

export function getRun(this: OrchestrationDb, id: string): RunRow | undefined {
  const run = this.getRunRaw(id)
  return run ? exposeRunTimestamps(run) : undefined
}

export function listRuns(
  this: OrchestrationDb,
  params: { limit?: number; cursor?: string } = {}
): RunListPage {
  if (params.limit === undefined && params.cursor === undefined) {
    const rows = this.db
      .prepare('SELECT * FROM runs ORDER BY created_at DESC, id DESC')
      .all() as RunRow[]
    return { runs: rows.map(exposeRunTimestamps), nextCursor: null }
  }
  const limit = Math.min(
    Math.max(1, params.limit ?? ORCHESTRATION_RUN_PAGE_LIMIT),
    ORCHESTRATION_RUN_PAGE_LIMIT
  )
  const cursor = params.cursor ? decodeRunListCursor(params.cursor) : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * FROM runs is exactly the RunRow shape.
  const rows = (
    cursor
      ? this.db
          .prepare(
            // A row value seeks the (created_at, id) index; the OR form scans every Run.
            `SELECT * FROM runs
           WHERE (created_at, id) < (?, ?)
           ORDER BY created_at DESC, id DESC
           LIMIT ?`
          )
          .all(cursor.createdAt, cursor.id, limit + 1)
      : this.db
          .prepare('SELECT * FROM runs ORDER BY created_at DESC, id DESC LIMIT ?')
          .all(limit + 1)
  ) as RunRow[]
  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  return {
    runs: pageRows.map(exposeRunTimestamps),
    nextCursor: hasMore ? encodeRunListCursor(pageRows.at(-1) as RunRow) : null
  }
}

// One indexed seek for the newest equivalent Run: an unparseable key is equivalent only to itself,
// and a valid pane to any key with a nonempty tab prefix and the same leaf UUID.
export function getCurrentRunForPane(this: OrchestrationDb, paneKey: string): RunRow | undefined {
  const leaf = parsePaneKey(paneKey)?.leafId
  const sql = leaf ? CURRENT_RUN_FOR_PANE_LEAF_SQL : CURRENT_RUN_FOR_EXACT_PANE_SQL
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST projects the schema-owned Run row; the adapter exposes unknown.
  const run = this.db.prepare(sql).get(leaf ?? paneKey) as RunRow | undefined
  return run ? exposeRunTimestamps(run) : undefined
}

// The indexed suffix narrows candidates; pane equivalence still checks remints and exact matches.
export function runsBoundToPane(this: OrchestrationDb, paneKey: string): RunRow[] {
  return (
    this.db.prepare(RUNS_BOUND_TO_PANE_SQL).all(paneKeyMatchSuffix(paneKey)) as RunRow[]
  ).filter(
    (run) =>
      run.coordinator_pane_key !== null && isEquivalentPaneKey(run.coordinator_pane_key, paneKey)
  )
}

/** The newest Run `runsBoundToPane` returns, read row by row so older Runs are not loaded. */
export function firstRunBoundToPane(this: OrchestrationDb, paneKey: string): RunRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST projects the schema-owned Run row.
  const rows = this.db
    .prepare(RUNS_BOUND_TO_PANE_SQL)
    .iterate(paneKeyMatchSuffix(paneKey)) as Iterable<RunRow>
  for (const run of rows) {
    if (
      run.coordinator_pane_key !== null &&
      isEquivalentPaneKey(run.coordinator_pane_key, paneKey)
    ) {
      return run
    }
  }
  return undefined
}

export function getRunRaw(this: OrchestrationDb, id: string): RunRow | undefined {
  return this.db.prepare(RUN_BY_ID_SQL).get(id) as RunRow | undefined
}

export function getCurrentRunForCoordinator(
  this: OrchestrationDb,
  caller: OrchestrationCoordinatorKey
): RunRow | undefined {
  const run = this.runsBoundToCoordinator(caller)[0]
  return run ? exposeRunTimestamps(run) : undefined
}

/** The named Run when this caller still coordinates it; a coordinator keeps every Run it created. */
export function getCoordinatedRun(
  this: OrchestrationDb,
  caller: OrchestrationCoordinatorKey,
  runId: string
): RunRow | undefined {
  const run = this.runsBoundToCoordinator(caller).find((bound) => bound.id === runId)
  return run ? exposeRunTimestamps(run) : undefined
}

/** Runs bound to this caller by pane or by Orca session id, newest (current) first. */
export function runsBoundToCoordinator(
  this: OrchestrationDb,
  caller: OrchestrationCoordinatorKey
): RunRow[] {
  if (caller.orcaSessionId === null) {
    return caller.paneKey === null ? [] : this.runsBoundToPane(caller.paneKey)
  }
  const suffix = caller.paneKey === null ? null : paneKeyMatchSuffix(caller.paneKey)
  const rows = this.db.prepare(RUNS_BOUND_TO_COORDINATOR_SQL).all(suffix, caller.orcaSessionId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns the row shape its schema and row type define, like every row cast in db/.
  return (rows as RunRow[]).filter((run) => runBoundToCoordinator(run, caller))
}

export function requireRun(this: OrchestrationDb, runId: string): void {
  if (!this.getRunRaw(runId)) {
    throw new Error(`Run not found: ${runId}`)
  }
}

export type RunLookupMethods = {
  getRun: typeof getRun
  listRuns: typeof listRuns
  getCurrentRunForPane: typeof getCurrentRunForPane
  runsBoundToPane: typeof runsBoundToPane
  firstRunBoundToPane: typeof firstRunBoundToPane
  getCurrentRunForCoordinator: typeof getCurrentRunForCoordinator
  getCoordinatedRun: typeof getCoordinatedRun
  getRunRaw: typeof getRunRaw
  runsBoundToCoordinator: typeof runsBoundToCoordinator
  requireRun: typeof requireRun
}

export function attachRunLookup(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getRun,
    listRuns,
    getCurrentRunForPane,
    runsBoundToPane,
    firstRunBoundToPane,
    getCurrentRunForCoordinator,
    getCoordinatedRun,
    getRunRaw,
    runsBoundToCoordinator,
    requireRun
  })
}
