import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { getDaemonSocketPath, getDaemonTokenPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import { startExternalHolder } from './external-holder.ts'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'

const execFile = promisify(execFileCallback)
test('optional hc terminal displays host snapshot and live output', { timeout: 20000 }, async () => {
  const root = await mkdtemp('/tmp/lh3-hc-')
  const sessionId = 'hc-read-mirror'
  const oldLine = 'HOST3-HC-SNAPSHOT'
  const liveLine = 'HOST3-HC-LIVE'
  let holder: Awaited<ReturnType<typeof startExternalHolder>> | undefined
  const owner = new DaemonClient({ socketPath: getDaemonSocketPath(root), tokenPath: getDaemonTokenPath(root) })
  let address: string | undefined
  try {
    holder = await startExternalHolder(root)
    await owner.ensureConnected()
    const created = await owner.request<{ pid: number }>('createOrAttach', {
      sessionId,
      cols: 80,
      rows: 24,
      cwd: root,
      shellOverride: '/bin/bash',
      terminalShellArgs: ['--noprofile', '--norc', '-c', `printf '%s\\n' '${oldLine}'; exec /bin/cat`],
      shellReadySupported: false
    })
    const cli = fileURLToPath(new URL('../src/loom-pty-mirror.mjs', import.meta.url))
    const launch = await execFile('hc', [
      'run', '--bg', '--no-parent', '--no-notify', '--json', '--cwd', root, '--',
      '/bin/bash', '--noprofile', '--norc', '-c', 'exec "$@"', 'bash',
      cli, 'attach', sessionId, '--observe', '--runtime-dir', root
    ], { timeout: 8000 })
    const launched: { address?: unknown } = JSON.parse(launch.stdout)
    assert.ok(typeof launched.address === 'string')
    assert.match(launched.address, /^t[0-9a-z]+$/)
    address = launched.address
    await owner.request('write', { sessionId, data: `${liveLine}\n` })
    let screen = (await execFile('hc', ['read', address, '--lines', '40'], { timeout: 4000 })).stdout
    let progress = ''
    if (!screen.includes(liveLine)) {
      progress = (await execFile('/usr/bin/env', [
        '-u', 'HC_TERMINAL_ID', 'hc', 'wait', address, '--output', liveLine, '--timeout', '5'
      ], { timeout: 7500 })).stdout
      screen = (await execFile('hc', ['read', address, '--lines', '40'], { timeout: 4000 })).stdout
    }
    if (!screen.includes(oldLine) || !screen.includes(liveLine)) {
      const status = await execFile('hc', ['get', address], { timeout: 4000 })
      assert.fail(JSON.stringify({ screen, progress, info: JSON.parse(status.stdout) }))
    }
    await execFile('hc', ['kill', address], { timeout: 8000 })
    const { sessions } = await owner.request<ListSessionsResult>('listSessions', undefined)
    assert.equal(sessions.find((session) => session.sessionId === sessionId)?.pid, created.pid)
    console.log(`hc ${address} read ${oldLine} and ${liveLine}; PTY PID ${created.pid} survived mirror close`)
    address = undefined
  } finally {
    if (address) {
      await execFile('hc', ['kill', address], { timeout: 8000 }).catch(() => {})
    }
    owner.disconnect()
    await holder?.stop()
    await rm(root, { recursive: true, force: true })
  }
})
