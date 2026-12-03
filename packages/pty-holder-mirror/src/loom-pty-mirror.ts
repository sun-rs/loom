import { once } from 'node:events'
import { lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { parseArgs } from 'node:util'
import { getDaemonSocketPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import { daemonSocketDirIsTrusted } from '@loom/pty-holder-protocol/endpoint/publication/daemon-socket-endpoint-path'
import { createLegacyDaemonAdapters } from '../vendor/src/main/daemon/providers/routing/daemon-legacy-adapters.ts'
import { MirrorSession } from './mirror-session.ts'
import { paintTerminalSnapshot, restoreOuterTerminal, TerminalDisplayFilter } from './terminal-display.ts'

const usage = `Usage
  loom-pty-mirror attach <session> [--observe] [--runtime-dir <dir>]
  loom-pty-mirror history <session> --history-dir <orca-history>

Attach uses the manual input and size lease by default. An observer can exit with Ctrl+].
A manual mirror closes when its terminal closes or it receives SIGHUP or SIGTERM.
Use LOOM_PTY_RUNTIME_DIR or repeat --runtime-dir to name the holder endpoints.
In history, press any key to leave a saved alternate screen.
`

async function findEndpoints(directories: string[], observe: boolean) {
  const endpoints = await Promise.all([...new Set(directories)].map((directory) => {
    const entry = lstatSync(directory)
    const socketPath = getDaemonSocketPath(directory)
    if (!entry.isDirectory() || entry.uid !== process.getuid?.() ||
        (entry.mode & 0o077) !== 0 || !daemonSocketDirIsTrusted(socketPath)) {
      throw new Error('Untrusted PTY holder runtime directory')
    }
    return createLegacyDaemonAdapters(directory, observe ? 'observe' : 'manual')
  }))
  return endpoints.flat()
}

async function attach(sessionId: string, directories: string[], observe: boolean): Promise<void> {
  const { stdin, stdout } = process
  const size = () => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 })
  const mirror = new MirrorSession({
    sessionId,
    endpoints: () => findEndpoints(directories, observe),
    observe,
    size,
    render: (ansi) => stdout.write(ansi),
    waitForDrain: async (signal) => {
      if (stdout.writableNeedDrain) {
        await once(stdout, 'drain', { signal })
      }
    }
  })
  const rawBefore = stdin.isRaw
  let ended = false
  let inputGeneration: string | null = null
  let decoder = new StringDecoder('utf8')
  let resizing = false
  let resizePending = false
  const close = () => { void mirror.close() }
  const onData = (chunk: Buffer) => {
    if (observe) {
      if (chunk.length === 1 && chunk[0] === 0x1d) {
        close()
      }
      return
    }
    const generation = mirror.inputGeneration
    if (inputGeneration !== generation) {
      inputGeneration = generation
      decoder = new StringDecoder('utf8')
    }
    if (generation === null) {
      return
    }
    const input = decoder.write(chunk)
    if (input) {
      stdin.pause()
      void mirror.write(input).finally(() => {
        if (!ended) {
          stdin.resume()
        }
      })
    }
  }
  const onResize = () => {
    if (observe) {
      return
    }
    resizePending = true
    if (resizing) {
      return
    }
    resizing = true
    void (async () => {
      while (resizePending && !ended) {
        resizePending = false
        await mirror.resize()
      }
    })().finally(() => { resizing = false })
  }
  const onExit = () => {
    if (stdin.isTTY) {
      stdin.setRawMode(rawBefore)
    }
  }
  if (stdin.isTTY) {
    stdin.setRawMode(true)
  }
  process.on('exit', onExit)
  for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT'] as const) {
    process.on(signal, close)
  }
  stdout.on('error', close)
  stdout.on('resize', onResize)
  stdin.on('error', close)
  stdin.on('data', onData)
  if (stdin.isTTY) {
    stdin.on('end', close)
  }
  try {
    void mirror.start()
    const { exitCode, error } = await mirror.finished
    process.exitCode = exitCode < 0 ? 1 : Math.min(exitCode, 255)
    if (error) {
      throw error
    }
  } finally {
    ended = true
    stdin.off('data', onData)
    stdin.off('end', close)
    stdin.off('error', close)
    stdin.pause()
    if (stdin.isTTY) {
      stdin.unref()
    }
    stdout.off('resize', onResize)
    for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT'] as const) {
      process.off(signal, close)
    }
    onExit()
    process.off('exit', onExit)
    if (stdout.isTTY && !stdout.destroyed) {
      stdout.write(restoreOuterTerminal)
    }
  }
}

async function history(sessionId: string, directory: string): Promise<void> {
  const { HistoryReader } = await import('../vendor/src/main/daemon/history/restoration/history-reader.ts')
  const reader = new HistoryReader(directory)
  const snapshot = await reader.detectColdRestoreState(sessionId, { ignoreCleanEnd: true })
  if (snapshot.status !== 'restored') {
    throw new Error(snapshot.status === 'unreadable' ? 'Terminal history is unreadable' : 'No terminal history')
  }
  if (snapshot.hasUnreadableRecovery) {
    process.stderr.write('The terminal history has an unreadable tail. Showing the recoverable checkpoint.\n')
  }
  const info = snapshot.restoreInfo
  const ansi = paintTerminalSnapshot({
    ...info,
    scrollbackLines: info.scrollbackLines ?? 0,
    scrollbackAnsi: !info.modes.alternateScreen && info.scrollbackAnsi === info.snapshotAnsi
      ? ''
      : info.scrollbackAnsi
  }, new TerminalDisplayFilter())
  const { stdin, stdout } = process
  if (!stdout.isTTY) {
    stdout.write(ansi)
    return
  }
  if (info.modes.alternateScreen && stdin.isTTY) {
    const wasRaw = stdin.isRaw
    let ready!: () => void
    const dismissal = new Promise<void>((resolve) => { ready = resolve })
    const signals = ['SIGHUP', 'SIGTERM', 'SIGINT'] as const
    stdin.setRawMode(true)
    stdin.once('data', ready)
    stdin.once('end', ready)
    for (const signal of signals) {
      process.once(signal, ready)
    }
    try {
      stdout.write(ansi)
      await dismissal
    } finally {
      stdin.off('data', ready)
      stdin.off('end', ready)
      for (const signal of signals) {
        process.off(signal, ready)
      }
      stdin.setRawMode(wasRaw)
      stdin.pause()
      stdin.unref()
      stdout.write(restoreOuterTerminal)
    }
  } else {
    stdout.write(ansi + restoreOuterTerminal)
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      observe: { type: 'boolean' },
      'runtime-dir': { type: 'string', multiple: true },
      'history-dir': { type: 'string' }
    }
  })
  if (values.help) {
    process.stdout.write(usage)
    return
  }
  const [command, sessionId] = positionals
  if (positionals.length !== 2 || !sessionId) {
    throw new Error(usage)
  }
  if (command === 'attach' && !values['history-dir']) {
    const defaultDirectory = process.env.LOOM_PTY_RUNTIME_DIR
    const directories = values['runtime-dir'] ?? (defaultDirectory ? [defaultDirectory] : [])
    if (directories.length === 0) {
      throw new Error('Specify --runtime-dir or LOOM_PTY_RUNTIME_DIR for the PTY holder')
    }
    await attach(sessionId, directories.map((directory) => resolve(directory)), values.observe === true)
  } else if (command === 'history' && values['history-dir'] && !values.observe && !values['runtime-dir']) {
    await history(sessionId, resolve(values['history-dir']))
  } else {
    throw new Error(usage)
  }
}

await main().catch((error: unknown) => {
  process.stderr.write(`loom-pty-mirror: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
