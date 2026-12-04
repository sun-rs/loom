import { afterEach, expect, it, vi } from 'vitest'
import { RESTORED_MAIL_BATCH, RestoredMailRedrive } from './restored-mail-redrive'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('contains throwing stopped/now callbacks, ignores re-entrant stop requeue, and arms no stale timer after sync delivery', () => {
  vi.useFakeTimers()

  // 1. Throwing stopped() inside a tick fails closed and clears pending work without throwing,
  //    even if the fault is transient on the post-probe stop check.
  let throwStopped = false
  const deliveredOnStopThrow: string[] = []
  const stopping = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      deliveredOnStopThrow.push(handle)
    },
    stopped: () => {
      if (throwStopped) {
        throw new Error('runtime torn down')
      }
      return false
    },
    now: () => Date.now()
  })
  stopping.start(['dispatch:a', 'dispatch:b'])
  throwStopped = true
  vi.advanceTimersToNextTimer()
  expect(deliveredOnStopThrow).toEqual([])
  expect(stopping.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  let throwStoppedOnceAfterProbe = false
  const transientStopDelivered: string[] = []
  const transientStop = new RestoredMailRedrive({
    agent: () => {
      throwStoppedOnceAfterProbe = true
      return 'running'
    },
    deliver: (handle) => {
      transientStopDelivered.push(handle)
    },
    stopped: () => {
      if (throwStoppedOnceAfterProbe) {
        throwStoppedOnceAfterProbe = false
        throw new Error('transient stop-check fault')
      }
      return false
    },
    now: () => Date.now()
  })
  transientStop.start(['dispatch:transient-stop'])
  vi.advanceTimersToNextTimer()
  expect(transientStopDelivered).toEqual([])
  expect(transientStop.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // 2. Throwing now() inside a tick falls back to Date.now() and still delivers.
  let throwNow = false
  const deliveredOnNowThrow: string[] = []
  const clockFault = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      deliveredOnNowThrow.push(handle)
    },
    stopped: () => false,
    now: () => {
      if (throwNow) {
        throw new Error('clock unavailable')
      }
      return Date.now()
    }
  })
  clockFault.start(['dispatch:clock'])
  throwNow = true
  vi.advanceTimersToNextTimer()
  expect(deliveredOnNowThrow).toEqual(['dispatch:clock'])
  expect(clockFault.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // 3. Re-entrant stop() during an unknown probe must not re-enqueue into the next stage,
  //    and stop() followed by a throw must not carry error-streak state into a later start().
  const restartedDelivered: string[] = []
  const reentrant = new RestoredMailRedrive({
    agent: (handle) => {
      if (handle === 'dispatch:reentrant-unknown') {
        reentrant.stop()
        return 'unknown'
      }
      if (handle === 'dispatch:stop-then-throw') {
        reentrant.stop()
        throw new Error('stopped mid-probe')
      }
      if (handle === 'dispatch:bad-a' || handle === 'dispatch:bad-b') {
        throw new Error('subsequent isolated fault')
      }
      return 'running'
    },
    deliver: (handle) => {
      restartedDelivered.push(handle)
    },
    stopped: () => false,
    now: () => Date.now()
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  reentrant.start(['dispatch:reentrant-unknown'])
  vi.advanceTimersToNextTimer()
  expect(reentrant.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  reentrant.start(['dispatch:stop-then-throw'])
  vi.advanceTimersToNextTimer()
  expect(reentrant.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  reentrant.start(['dispatch:bad-a', 'dispatch:bad-b', 'dispatch:healthy'])
  for (let step = 0; step < 10 && vi.getTimerCount() > 0; step++) {
    vi.advanceTimersToNextTimer()
  }
  expect(restartedDelivered).toEqual(['dispatch:healthy'])
  expect(reentrant.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // 4. Synchronous deliveries that drain the queue in one tick must leave zero stale timers.
  const synced: string[] = []
  const syncRedrive = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      synced.push(handle)
    },
    stopped: () => false,
    now: () => Date.now()
  })
  syncRedrive.start(['dispatch:s1', 'dispatch:s2'])
  vi.advanceTimersToNextTimer()
  expect(synced).toEqual(['dispatch:s1', 'dispatch:s2'])
  expect(syncRedrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
