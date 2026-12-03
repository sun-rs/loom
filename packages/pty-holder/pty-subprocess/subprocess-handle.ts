// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/pty-subprocess/subprocess-handle.ts

import { createDaemonPtyPhysicalOwner } from './daemon-pty-physical-owner'
import type { DisposableNativePty } from './native-pty-spawn'
import type * as pty from 'node-pty'
import type { RecognizedAgentProcess } from '@loom/pty-holder-protocol/upstream/src/shared/agent-status/process/agent-process-recognition'
import { readPtySlavePath } from '../upstream/src/shared/terminal/pty/native-process/pty-slave-line-discipline-echo'
import { signalPosixPtyForegroundGroup } from '../upstream/src/main/pty/process-retirement/posix-pty-foreground-group'
import {
  observePtyForeground,
  readPtyForegroundGroup,
  ptyForegroundGroupReader
} from '../upstream/src/main/pty/process-retirement/pty-master-foreground-observation'
import { readPtsName } from '../upstream/src/main/pty/process-retirement/node-pty-pts-name'
import { isValidPtySize } from '@loom/pty-holder-protocol/protocol/daemon-pty-size'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { createPtyForegroundProcessTracker } from './foreground-process-tracker'
import { PtyPreListenerEvents } from './pre-listener-events'
import { ptyProcessNameIsSpawnFile } from './spawn-file-foreground-process'

export type DaemonPtyPhysicalOwner = ReturnType<typeof createDaemonPtyPhysicalOwner>

// Normal exit also retires the master first; let the exit report win before calling input closed.
export const MASTER_CLOSE_EXIT_GRACE_MS = 1_000

export function createDaemonPtySubprocessHandle(args: {
  process: pty.IPty
  physicalOwner?: DaemonPtyPhysicalOwner
  shellPath: string
  spawnCwd: string
  env: Record<string, string>
  startupCommandDeliveredInShellArgs: boolean
  reportsChildExitStatus: boolean
  requestedCwd?: string
  sessionId: string
  startupAgentRecognition: RecognizedAgentProcess | null
}): SubprocessHandle {
  const reportsChildExitStatus = args.reportsChildExitStatus
  const shellPath = args.shellPath
  const proc = args.process
  // node-pty exposes destroy at runtime but omits it from IPty.
  const nativeProc: DisposableNativePty = proc
  const physical = args.physicalOwner ?? createDaemonPtyPhysicalOwner(proc)
  physical.observeExit()
  const events = new PtyPreListenerEvents()
  let dead = false
  // I/O failure is not exit evidence; keep termination and producer flow control available.
  let ioFailed = false
  let disposed = false
  let masterRetired = false
  let masterError: string | null = null
  let masterRetiredTimer: ReturnType<typeof setTimeout> | null = null
  let inputClosedNotified = false
  let inputClosedListener: ((reason: string) => void) | null = null
  const notifyInputClosed = (reason: string): void => {
    if (dead || inputClosedNotified) {
      return
    }
    inputClosedNotified = true
    inputClosedListener?.(reason)
  }
  const failIo = (operation: 'write' | 'resize'): void => {
    ioFailed = true
    notifyInputClosed(`${operation}_failed`)
  }
  const clearMasterRetiredTimer = (): void => {
    if (masterRetiredTimer) {
      clearTimeout(masterRetiredTimer)
      masterRetiredTimer = null
    }
  }
  const foreground = createPtyForegroundProcessTracker({
    process: proc,
    shellPath: args.shellPath,
    cwd: args.requestedCwd,
    sessionId: args.sessionId,
    startupAgentRecognition: args.startupAgentRecognition,
    isDead: () => dead
  })

  const acceptData = (data: string): void => {
    foreground.recordOutput(data)
    events.acceptData(data)
  }
  proc.onData(acceptData)
  const retireMaster = (): void => {
    masterRetired = true
    if (dead || masterRetiredTimer) {
      return
    }
    masterRetiredTimer = setTimeout(() => {
      masterRetiredTimer = null
      notifyInputClosed(masterError ? `master_closed: ${masterError}` : 'master_closed')
    }, MASTER_CLOSE_EXIT_GRACE_MS)
    masterRetiredTimer.unref?.()
  }
  nativeProc.on?.('error', (error) => {
    // node-pty's own handler ran first; only errors that retired the master are input loss.
    if (nativeProc._writable === false) {
      masterError = error instanceof Error ? error.message : String(error)
      retireMaster()
    }
  })
  nativeProc.on?.('close', retireMaster)
  const acceptExit = ({ exitCode, signal }: { exitCode: number; signal?: number }): void => {
    // Exit listeners may re-enter cleanup; retire signal authority before notifying them.
    dead = true
    clearMasterRetiredTimer()
    foreground.markDead()
    // Neutralize kill before an async socket-close SIGHUP can target a recycled PID.
    nativeProc.kill = () => {}
    events.acceptExit(
      exitCode,
      physical.resolveExitCause({
        exitCode,
        signal,
        hostReportsChildExitStatus: reportsChildExitStatus
      })
    )
  }
  const exitSubscription = physical.onExit(acceptExit)

  const slavePath = readPtySlavePath(proc)
  const readForegroundGroup = ptyForegroundGroupReader(proc)
  return {
    pid: proc.pid,
    processNameIsSpawnFile: ptyProcessNameIsSpawnFile(proc),
    // Only the login(1) wrapper hides the shell's exit status, and it forks the shell as its child.
    shellIsRootChild: !reportsChildExitStatus,
    shellPath: args.shellPath,
    shellCwd: args.spawnCwd,
    shellPathEnv: args.env.PATH,
    ...(slavePath ? { slavePath } : {}),
    ...(readForegroundGroup ? { readForegroundGroup } : {}),
    ...(args.startupCommandDeliveredInShellArgs
      ? { startupCommandDeliveredInShellArgs: true }
      : {}),
    observeForeground: () => observePtyForeground(proc, () => !dead && !ioFailed && !masterRetired),
    getForegroundProcess: foreground.getForegroundProcess,
    confirmForegroundProcess: foreground.confirmForegroundProcess,
    confirmShellForeground: foreground.confirmShellForeground,
    pendingForegroundRefresh: foreground.pendingForegroundRefresh,
    write: (data) => {
      if (dead || ioFailed || masterRetired) {
        return
      }
      try {
        proc.write(data)
      } catch {
        failIo('write')
      }
    },
    isInputClosed: () => dead || ioFailed || masterRetired,
    onInputClosed: (cb) => {
      inputClosedListener = cb
    },
    resize: (cols, rows) => {
      if (dead || ioFailed || masterRetired || !isValidPtySize(cols, rows)) {
        return
      }
      try {
        proc.resize(cols, rows)
      } catch {
        failIo('resize')
      }
    },
    pause: () => {
      if (dead) {
        return
      }
      try {
        proc.pause()
      } catch {}
    },
    resume: () => {
      if (dead) {
        return
      }
      try {
        proc.resume()
      } catch {}
    },
    clear: () => {
      if (dead || ioFailed) {
        return
      }
      try {
        proc.clear()
      } catch {}
    },
    kill: () => {
      if (!dead) {
        physical.kill()
      }
    },
    terminateOwnedTree: () => 'unavailable',
    forceKill: (idleGuard) => {
      if (!dead) {
        return physical.forceKill(idleGuard)
      }
    },
    signal: (sig) => {
      if (dead) {
        return
      }
      if (nativeProc.signalProcess) {
        try {
          nativeProc.signalProcess(sig)
        } catch {}
        return
      }
      const signalRootPid = (): void => {
        try {
          process.kill(proc.pid, sig)
        } catch {}
      }
      // SIGWINCH belongs to the tty foreground group; destructive signals keep the root-pid target.
      if (sig === 'SIGWINCH') {
        void signalPosixPtyForegroundGroup(proc.pid, readPtsName(proc), sig, signalRootPid, {
          readForegroundGroup: () => readPtyForegroundGroup(proc),
          ownsRoot: () => !physical.hasExited()
        })
        return
      }
      signalRootPid()
    },
    onData: (cb) => events.onData(cb),
    onExit: (cb) => events.onExit(cb),
    getMasterFd: () => {
      if (dead || ioFailed || masterRetired || !('fd' in proc)) {
        return null
      }
      const fd = proc.fd
      return typeof fd === 'number' && Number.isInteger(fd) && fd >= 0 ? fd : null
    },
    releaseMasterFdAfterHandover: () => {
      if (dead) {
        return
      }
      dead = true
      masterRetired = true
      if (
        '_writeStream' in proc &&
        typeof proc._writeStream === 'object' &&
        proc._writeStream !== null &&
        'dispose' in proc._writeStream &&
        typeof proc._writeStream.dispose === 'function'
      ) {
        try {
          proc._writeStream.dispose()
        } catch {}
      }
      if (
        '_socket' in proc &&
        typeof proc._socket === 'object' &&
        proc._socket !== null &&
        'destroy' in proc._socket &&
        typeof proc._socket.destroy === 'function'
      ) {
        try {
          proc._socket.destroy()
        } catch {}
      }
    },
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      dead = true
      clearMasterRetiredTimer()
      inputClosedListener = null
      exitSubscription.dispose()
      events.clear()
      physical.dispose()
    }
  }
}
