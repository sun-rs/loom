import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { getDaemonSocketPath, getDaemonTokenPath, getMirrorTokenPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import type { DaemonCreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import { PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { startExternalHolder } from './external-holder.ts'

const cli = fileURLToPath(new URL('../src/loom-pty-mirror.mjs', import.meta.url))

function attach(root: string, id: string, marker?: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = execFile(process.execPath, [cli, 'attach', id, '--observe', '--runtime-dir', root],
      { timeout: 6_500 }, (error, stdout, stderr) => {
        const code = error?.code
        if (error && typeof code !== 'number') reject(error)
        else resolve({ code: typeof code === 'number' ? code : 0, stdout, stderr })
      })
    let seen = ''
    child.stdout?.on('data', (chunk) => {
      seen += chunk
      if (marker && seen.includes(marker) && !child.stdin?.writableEnded) child.stdin?.end('\x1d')
    })
  })
}

test('the mirror CLI discovers v67 and v68 in the same private runtime directory', { timeout: 22_000 }, async (t) => {
  const root = await mkdtemp('/tmp/lh3-generations-')
  const holders: Awaited<ReturnType<typeof startExternalHolder>>[] = []
  const owners = [PROTOCOL_VERSION - 1, PROTOCOL_VERSION].map((protocolVersion) => new DaemonClient({
    protocolVersion,
    socketPath: getDaemonSocketPath(root, protocolVersion),
    tokenPath: getDaemonTokenPath(root, protocolVersion)
  }))
  t.after(async () => {
    for (const owner of owners) owner.disconnect()
    for (const holder of holders.reverse()) await holder.stop()
    await rm(root, { recursive: true, force: true })
  })
  holders.push(await startExternalHolder(root, PROTOCOL_VERSION - 1))
  holders.push(await startExternalHolder(root))
  const [old, current] = owners
  await Promise.all(owners.map((owner) => owner.ensureConnected()))
  assert.deepEqual((await current.request<ListSessionsResult>('listSessions', undefined)).sessions, [])
  const marker = 'HOST3-V67-OWNER'
  const sessionId = 'old-cat'
  const created = await old.request<DaemonCreateOrAttachResult>('createOrAttach', {
    sessionId, cols: 80, rows: 24, cwd: root, shellOverride: '/bin/bash',
    terminalShellArgs: ['--noprofile', '--norc', '-c', `printf '%s\\n' '${marker}'; exec /bin/cat`]
  })

  await t.test('attaches to the live old incarnation without taking out the PTY', async () => {
    const result = await attach(root, sessionId, marker)
    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, new RegExp(marker))
    const { sessions } = await old.request<ListSessionsResult>('listSessions', undefined)
    const survivor = sessions.find((session) => session.sessionId === sessionId)
    assert.equal(survivor?.pid, created.pid)
    assert.equal(survivor?.incarnationId, created.incarnationId)
  })

  await t.test('reports not found after inventorying both holders', async () => {
    const result = await attach(root, 'no-such-session')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /Session not found: no-such-session/)
  })

  await t.test('reports unverified when the old socket or its observer token is unavailable', async () => {
    for (const path of [getMirrorTokenPath(root, 'observe', PROTOCOL_VERSION - 1), getDaemonSocketPath(root, PROTOCOL_VERSION - 1)]) {
      await rename(path, path + '.held')
      try {
        const result = await attach(root, 'no-such-session')
        assert.equal(result.code, 1)
        assert.match(result.stderr, /owner could not be verified/i)
      } finally {
        await rename(path + '.held', path)
      }
    }
  })
})
