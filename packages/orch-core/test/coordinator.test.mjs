import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Coordinator, OrchestrationDb, dispatchSessionAddress } from '@loom/orch-core'
import { createSessionRoster } from '../../orch-session/src/index.ts'

function setup(t, coordinatorFields = key => ({ coordinatorOrcaSessionId: dispatchSessionAddress(key) })) {
  let observe
  const roster = createSessionRoster({ onSession: (_, hook) => {
    observe = hook
    return () => {}
  } }, {}, () => true)
  const db = new OrchestrationDb(':memory:', roster)
  t.after(() => { roster.close(); db.close() })
  function session(nativeId, openId = 'first', admit = true) {
    const key = { runtime: 'tui', nativeId, openId }
    const detach = observe(key, { status: () => ({ value: { kind: 'idle' } }) }, 42)
    const evidence = admit ? roster.bind(roster.resolveTarget(key).target) : undefined
    return { key, evidence, detach }
  }
  const coordinator = session('coordinator')
  const run = db.createRun({
    objective: 'Coordinate tasks',
    ...coordinatorFields(coordinator.key)
  })
  const starts = []
  const runtime = {
    candidates: roster.candidates,
    permitsWorker: () => true,
    startWorker: async start => { starts.push(start); return 'accepted' },
    workerExitReason: async () => undefined,
    releaseWorker: async () => assert.fail('unexpected release')
  }
  const task = (spec, deps) => db.createTask({ runId: run.id, spec, deps })
  const complete = (worker, { task, dispatch }) => assert.equal(db.settleWorkerReport({
    taskId: task.id, dispatchId: dispatch.id, callerEvidence: worker.evidence,
    outcome: 'succeeded', result: 'done'
  }).action, 'settled')
  return { db, run, runtime, session, task, starts, complete }
}

test('the current coordinator handle and structured coordinator are both excluded until handoff', async t => {
  const { db, run, runtime, session, task, starts } = setup(t, key => ({
    coordinatorHandle: dispatchSessionAddress(key),
    coordinatorOrcaSessionId: dispatchSessionAddress({ ...key, nativeId: 'structured' })
  }))
  session('structured')
  task('Work')
  const scheduler = new Coordinator(db, runtime)
  await scheduler.tick(run.id)
  assert.equal(starts.length, 0)
  const next = session('next')
  db.bindRun({ runId: run.id, coordinatorHandle: dispatchSessionAddress(next.key) })
  await scheduler.tick(run.id)
  assert.deepEqual(starts.map(start => start.target.nativeId), ['coordinator'])
})

test('advances explicit dependencies and resolved gates in the selected Run', async t => {
  const { db, run, runtime, session, task, starts, complete } = setup(t)
  session('unbound', 'first', false)
  session('other-run-worker')
  const worker = session('worker')
  runtime.permitsWorker = (runId, key) => runId === run.id && key.nativeId !== 'other-run-worker'
  const other = db.createRun({ objective: 'Unrelated' })
  const foreign = db.createTask({ runId: other.id, spec: 'Foreign' })
  const first = task('First')
  const next = task('Next', [first.id])
  const gate = db.createGate({ taskId: next.id, question: 'Proceed?' })
  const scheduler = new Coordinator(db, runtime)
  assert.equal(await scheduler.tick(run.id), 'active')
  assert.deepEqual(starts.map(start => start.task.id), [first.id])
  assert.deepEqual(starts[0].target, worker.key)
  assert.equal(starts[0].dispatch.assignee_handle, dispatchSessionAddress(worker.key))
  assert.equal(starts[0].dispatch.process_incarnation, worker.key.openId)
  complete(worker, starts[0])
  assert.equal(await scheduler.tick(run.id), 'active')
  assert.equal(starts.length, 1)
  db.resolveGate(gate.id, 'Proceed')
  await scheduler.tick(run.id)
  assert.equal(starts[1].task.id, next.id)
  assert.equal(starts[1].gate.resolution, 'Proceed')
  complete(worker, starts[1])
  assert.equal(await scheduler.tick(run.id), 'all-done')
  assert.equal(db.getTask(foreign.id).status, 'ready')
})

test('invariant [retry] concurrent ticks count pending and unknown starts against each Run only', async t => {
  const { db, run, runtime, session, task, starts } = setup(t)
  const firstWorker = session('first-worker')
  session('second-worker')
  session('third-worker')
  const other = db.createRun({ objective: 'Another Run' })
  const foreign = db.createTask({ runId: other.id, spec: 'Foreign' })
  const first = task('First')
  const next = task('Next')
  const { promise: sending, resolve: finish } = Promise.withResolvers()
  const { promise: starting, resolve: entered } = Promise.withResolvers()
  const send = runtime.startWorker
  runtime.startWorker = async start => {
    if (start.task.id !== first.id) return send(start)
    entered()
    return sending
  }
  const scheduler = new Coordinator(db, runtime, { maxConcurrent: 1 })
  const competing = new Coordinator(db, runtime, { maxConcurrent: 1 })
  const tick = scheduler.tick(run.id)
  await starting
  await competing.tick(run.id)
  assert.equal(db.getTask(next.id).status, 'ready')
  assert.equal(db.getDispatchContext(first.id).status, 'pending')
  await competing.tick(other.id)
  assert.equal(starts[0].task.id, foreign.id)
  finish('unknown')
  await tick
  assert.equal(db.getTask(first.id).status, 'blocked')
  await scheduler.tick(run.id)
  assert.equal(starts.length, 1)
  assert.equal(db.getTask(next.id).status, 'ready')
  const dispatch = db.findActiveDispatchForAssignee(dispatchSessionAddress(firstWorker.key))
  db.markWorkerDispatchReady(dispatch.id, undefined, 'start_unknown')
  assert.equal(db.getTask(first.id).status, 'dispatched')
})

test('pauses an unavailable observation and recovers on confirmed exit through the worker ports', async t => {
  const { db, run, runtime, session, task, starts, complete } = setup(t)
  const work = task('Work')
  const scheduler = new Coordinator(db, runtime, { maxConcurrent: 1 })
  let worker = session('worker', 'first', false)
  runtime.createWorker = async () => {}
  assert.equal(await scheduler.tick(run.id), 'active')
  assert.equal(starts.length, 0)
  runtime.createWorker = async runId => {
    assert.equal(runId, run.id)
    worker = session('worker', 'second')
  }
  await scheduler.tick(run.id)
  const oldDispatch = starts[0].dispatch
  worker.detach()
  const reopened = session('worker', 'third')
  await scheduler.tick(run.id)
  assert.equal(starts.length, 1)
  assert.equal(db.getTask(work.id).status, 'dispatched')
  runtime.workerExitReason = async dispatch =>
    dispatch.id === oldDispatch.id && dispatch.process_incarnation === 'second' ? 'Process exited' : undefined
  const released = []
  runtime.releaseWorker = async dispatch => { released.push(dispatch.id) }
  await scheduler.tick(run.id)
  assert.deepEqual(released, [oldDispatch.id])
  assert.equal(db.getDispatchContextById(oldDispatch.id).status, 'failed')
  assert.equal(starts[1].dispatch.failure_count, 1)
  assert.deepEqual(starts[1].target, reopened.key)
  complete(reopened, starts[1])
  assert.equal(await scheduler.tick(run.id), 'all-done')
})

test('invariant [retry] proven write refusals requeue until the dispatch circuit opens', async t => {
  const { db, run, runtime, session, task } = setup(t)
  session('worker')
  runtime.startWorker = async () => 'refused'
  const work = task('Work')
  const scheduler = new Coordinator(db, runtime)
  assert.equal(await scheduler.tick(run.id), 'active')
  assert.equal(await scheduler.tick(run.id), 'active')
  assert.equal(await scheduler.tick(run.id), 'all-done')
  assert.equal(db.getTask(work.id).status, 'failed')
  assert.equal(db.getDispatchContext(work.id).status, 'circuit_broken')
  assert.equal(db.getDispatchContext(work.id).failure_count, 3)
})
