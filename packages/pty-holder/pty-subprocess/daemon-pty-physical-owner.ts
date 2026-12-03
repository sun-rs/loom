// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/pty-subprocess/daemon-pty-physical-owner.ts

import type { DisposableNativePty } from './native-pty-spawn'
import type * as pty from 'node-pty'
import { forceKillPosixPtyProcessGroups } from '../upstream/src/main/pty/process-retirement/posix-pty-process-groups'
import {
  IdlePtyTeardownRefusal,
  type PosixIdlePtyGuard
} from '../upstream/src/main/pty/process-retirement/idle-pty-teardown-refusal'
import { PendingPtyGroupSweep } from '../upstream/src/main/pty/process-retirement/pending-pty-group-sweep'
import { SessionTerminationController } from '../sessions/session-termination-controller'
import { shutdownOwnedTerminalProcess } from '../terminal-host/terminal-host-session-shutdown'
import { resolveProcessExitCause } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/terminal-exit-cause'

export function createDaemonPtyPhysicalOwner(proc: pty.IPty) {
  const nativeProc: DisposableNativePty = proc
  let exit: { exitCode: number; signal?: number } | null = null
  const exitListeners = new Set<Parameters<pty.IPty['onExit']>[0]>()
  let disposed = false
  const groupSweep = new PendingPtyGroupSweep()
  const killRoot = (): void => {
    process.kill(proc.pid, 'SIGKILL')
  }
  const forceKillPosix = async (idleGuard?: PosixIdlePtyGuard): Promise<void> => {
    if (exit) {
      return
    }
    // A reaped root frees its pid and TTY for reuse, so a table read that outlives it signals nothing.
    await groupSweep.track(
      forceKillPosixPtyProcessGroups(proc.pid, killRoot, {
        ownsRoot: () => exit === null,
        idleGuard
      }).catch((error: unknown) => {
        if (error instanceof IdlePtyTeardownRefusal) {
          throw error
        }
        proc.kill()
      })
    )
  }
  const kill = (): void => {
    if (!exit) proc.kill()
  }

  const forceKill = forceKillPosix
  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    const destroy = (): void => {
      try {
        nativeProc.destroy?.()
      } catch {}
    }
    nativeProc.kill = () => {}
    groupSweep.afterSettled(destroy)
  }
  const termination = new SessionTerminationController({
    sessionId: String(proc.pid),
    subprocess: { kill, forceKill, signal: (signal) => proc.kill(signal), dispose },
    isExited: () => exit !== null,
    releaseProducerPause: ({ resume }) => {
      if (resume) {
        proc.resume()
      }
    }
  })
  let nativeExitSubscription: pty.IDisposable | undefined
  const retireNativeExitSubscription = (): void => {
    const subscription = nativeExitSubscription
    nativeExitSubscription = undefined
    subscription?.dispose()
  }
  const observeExit = (): void => {
    if (exit || nativeExitSubscription) {
      return
    }
    nativeExitSubscription = proc.onExit((event) => {
      if (exit) {
        return
      }
      exit = {
        exitCode: event.exitCode,
        ...(event.signal !== undefined ? { signal: event.signal } : {})
      }
      termination.markPhysicalExit()
      const errors: unknown[] = []
      try {
        retireNativeExitSubscription()
      } catch (error) {
        errors.push(error)
      }
      try {
        const listeners = [...exitListeners]
        for (const listener of listeners) {
          if (exitListeners.delete(listener)) {
            try {
              listener(exit)
            } catch (error) {
              errors.push(error)
            }
          }
        }
      } finally {
        exitListeners.clear()
      }
      if (errors.length > 0) {
        throw errors[0]
      }
    })
    if (exit) {
      retireNativeExitSubscription()
    }
  }
  return {
    observeExit,
    resolveExitCause: resolveProcessExitCause,
    completion: termination.physicalCompletion,
    exitCode: () => exit?.exitCode ?? null,
    onExit: (listener: Parameters<pty.IPty['onExit']>[0]): pty.IDisposable => {
      if (exit) {
        listener(exit)
      } else {
        exitListeners.add(listener)
      }
      return {
        dispose: () => {
          exitListeners.delete(listener)
        }
      }
    },
    hasExited: () => exit !== null,
    kill,
    forceKill,
    dispose,
    recover: () => {
      try {
        observeExit()
      } catch {
        // Observation failure must not revoke the returned process's cleanup authority.
      }
      return shutdownOwnedTerminalProcess({
        pid: proc.pid,
        isAlive: () => exit === null,
        close: async () => {
          await termination.forceKillAndWaitForExit()
          dispose()
        }
      })
    }
  }
}
