import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { DaemonCreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import { getDaemonSocketPath, getDaemonTokenPath, getMirrorTokenPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { DaemonEvent } from '@loom/pty-holder-protocol/protocol/daemon-stream-events'
import type { TerminalSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import { startExternalHolder } from './external-holder.ts'
import { MirrorSession } from '../src/mirror-session.ts'
import { TerminalDisplayFilter } from '../src/terminal-display.ts'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'

const command = `
for ((i=1;i<=32;i++)); do printf 'host3 history %03d\\n' "$i"; done
printf 'host3 live\\n'
while IFS= read -rs message; do
  if [[ "$message" == 'test-da1' ]]; then
    printf '\\e[c'
    if IFS= read -rs -t 3 -d c response; then
      if IFS= read -rs -t 1 -d c duplicate; then
        printf 'host3 duplicate reply\\n'
      else
        printf 'host3 reply received\\n'
      fi
    fi
  else
    printf 'cat:%s\\n' "$message"
    if [[ "$message" == $'\\e[200~pasted-汉字\\e[201~\\e[<0;1;1M\\e[I' ]]; then
      printf 'host3 raw bytes match\\n'
    fi
  fi
done
`

async function until(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 3500
  while (!predicate()) {
    if (Date.now() > deadline) {
      assert.fail(description)
    }
    await delay(12)
  }
}

test('Orca escape boundaries keep split queries away from the outer terminal', () => {
  const chunks = [
    'text\x1b[31m\x1b[?1004h', '\x1b[', 'cX\x1b]10;?', '\x1b', '\\Y',
    '\x9b6n\x1bZ\x1bP+q', '4441\x1b\\Z', '\x1b]8;;https://example.test\x1b', '\\label',
    '\x1b]52;c;?\x07', '\x1b[\x006n', '\x1b[?1049h'
  ]
  const all = chunks.join('')
  const expected = 'text\x1b[31m\x1b[?1004hXYZ\x1b]8;;https://example.test\x1b\\label\x1b[?1049h'
  for (let split = 0; split <= all.length; split++) {
    const filter = new TerminalDisplayFilter()
    assert.equal(filter.accept(all.slice(0, split)) + filter.accept(all.slice(split)), expected, `split ${split}`)
  }
  const singleCharacter = new TerminalDisplayFilter()
  assert.equal([...all].map((part) => singleCharacter.accept(part)).join(''), expected)
  const bounded = new TerminalDisplayFilter()
  assert.equal(bounded.accept('\x1b]' + '8'.repeat(6000)), '')
  assert.equal(bounded.accept('continued\x07safe'), 'safe')
})

test('v68 mirror leases, multicasting, queries, slow readers and disconnect recovery on a real PTY', { timeout: 16000 }, async (t) => {
  const root = await mkdtemp('/tmp/lh3-test-')
  let holder: Awaited<ReturnType<typeof startExternalHolder>> | undefined
  const clients: DaemonClient[] = []
  const mirrors: MirrorSession[] = []
  t.after(async () => {
    for (const mirror of mirrors) {
      await mirror.close()
    }
    for (const client of clients) {
      client.disconnect()
    }
    await holder?.stop()
    await rm(root, { recursive: true, force: true })
  })

  holder = await startExternalHolder(root)
  const base = { socketPath: getDaemonSocketPath(root) }
  const connect = async (tokenPath: string) => {
    const client = new DaemonClient({ ...base, tokenPath })
    clients.push(client)
    await client.ensureConnected()
    return client
  }
  const owner = await connect(getDaemonTokenPath(root))
  const sessionId = 'bash-mirror-test'
  const spawn = {
    sessionId,
    shellOverride: '/bin/bash',
    terminalShellArgs: ['--noprofile', '--norc', '-c', command],
    cols: 60,
    rows: 8,
    cwd: root,
    shellReadySupported: false
  }
  const created = await owner.request<DaemonCreateOrAttachResult>('createOrAttach', spawn)
  assert.ok(created.incarnationId)
  const snapshot = await owner.request<{ snapshot: TerminalSnapshot }>('getSnapshot', { sessionId })
  assert.ok(snapshot.snapshot)

  function openMirror(observe: boolean) {
    const sink = { output: '', paints: 0, stallOn: '', resume: () => {} }
    let blocked: Promise<void> | undefined
    const mirror = new MirrorSession({
      sessionId,
      observe,
      size: () => ({ cols: 66, rows: 9 }),
      endpoints: () => [{
        ...base,
        tokenPath: observe ? getMirrorTokenPath(root, 'observe') : getMirrorTokenPath(root, 'manual'),
      }],
      render: (ansi) => {
        sink.output += ansi
        if (ansi.startsWith('\x18')) {
          sink.paints++
        }
        if (sink.stallOn && ansi.includes(sink.stallOn)) {
          sink.stallOn = ''
          blocked = new Promise<void>((resolve) => {
            sink.resume = () => {
              blocked = undefined
              resolve()
            }
          })
          return false
        }
        return true
      },
      waitForDrain: async () => { await blocked }
    })
    mirrors.push(mirror)
    return { mirror, sink }
  }

  const reader = openMirror(true)
  const writer = openMirror(false)
  await reader.mirror.start()
  await until(() => reader.sink.output.includes('host3 live'), 'bash provides live screen')
  await writer.mirror.start()
  assert.ok(writer.mirror.readyForInput, 'manual attach successfully acquires the lease')
  assert.equal(reader.mirror.readyForInput, false)
  assert.match(reader.sink.output, /host3 history 001/)
  assert.match(reader.sink.output, /host3 live/)
  assert.deepEqual(await owner.request('getSize', { sessionId }), { size: { cols: 66, rows: 9 } })

  const unauthorized = await connect(getMirrorTokenPath(root, 'observe'))
  const attach = { sessionId, attachOnly: true, cols: 66, rows: 9 }
  await unauthorized.request('createOrAttach', attach)
  await assert.rejects(unauthorized.request('write', { sessionId, data: 'refused\n' }), /authority/)
  await assert.rejects(unauthorized.request('resize', { sessionId, cols: 39, rows: 6 }), /authority/)
  const competitor = await connect(getMirrorTokenPath(root, 'manual'))
  await competitor.request('createOrAttach', attach)
  await assert.rejects(competitor.request('write', { sessionId, data: 'refused\n' }), /lease/)
  await assert.rejects(competitor.request('resize', attach), /already held/)

  const input = '\x1b[200~pasted-汉字\x1b[201~\x1b[<0;1;1M\x1b[I\n'
  await writer.mirror.write(input)
  await until(() => reader.sink.output.includes('host3 raw bytes match'), 'bash receives raw paste, mouse and focus in order')
  assert.ok(!reader.sink.output.includes('refused'), 'refused input never reaches bash')
  await until(() => reader.sink.output.includes('pasted-汉字'), 'read-only mirror sees writer output')
  await until(() => writer.sink.output.includes('pasted-汉字'), 'writer mirror sees its own output')

  await writer.mirror.write('test-da1\n')
  await until(() => reader.sink.output.includes('host3 reply received'), 'owner answers DA1')
  assert.ok(!reader.sink.output.includes('host3 duplicate reply'))
  assert.ok(!reader.sink.output.includes('\x1b[c'))
  assert.ok(!writer.sink.output.includes('\x1b[c'))

  // Stall this observer while the other mirror continues writing and receiving live output.
  reader.sink.stallOn = 'slow-marker'
  await writer.mirror.write('slow-marker\n')
  await until(() => reader.sink.stallOn === '', 'observer hits its own backpressure')
  const beforeStall = reader.sink.paints
  await writer.mirror.write('arrived-during-gap\n')
  await until(() => writer.sink.output.includes('arrived-during-gap'), 'writer continues while reader is stalled')
  reader.sink.resume()
  await until(
    () => reader.sink.paints > beforeStall && reader.sink.output.includes('arrived-during-gap'),
    'observer recovers missing output by snapshot'
  )

  const readerTransport = () =>
    (reader.mirror as unknown as { connection?: DaemonClient }).connection
  const beforeMarker = reader.sink.paints
  const { eventListeners } = readerTransport()! as unknown as {
    eventListeners: { each: (call: (listener: (event: DaemonEvent) => void) => void) => void }
  }
  eventListeners.each((listener) => listener({
    type: 'event', event: 'dataGap', sessionId, payload: { droppedChars: 17 }
  }))
  await until(() => reader.sink.paints > beforeMarker, 'a client-side v68 dataGap triggers a fresh snapshot')

  const { streamSocket } = readerTransport()! as unknown as { streamSocket: { destroy(): void } }
  streamSocket.destroy()
  const beforeDrop = reader.sink.paints
  await writer.mirror.write('after-stream-loss\n')
  await until(
    () => reader.sink.paints > beforeDrop && reader.sink.output.includes('after-stream-loss'),
    'observer reconnects after an actual stream socket close'
  )

  await writer.mirror.close()
  assert.equal((await writer.mirror.finished).exitCode, 0)
  await competitor.request('resize', { sessionId, cols: 70, rows: 10 })
  await competitor.request('write', { sessionId, data: 'new-lease\n' })
  await until(() => reader.sink.output.includes('new-lease'), 'new manual lease can write')
  const { sessions } = await owner.request<ListSessionsResult>('listSessions', undefined)
  const surviving = sessions.find((session) => session.sessionId === sessionId)
  assert.equal(surviving?.pid, created.pid)
  assert.equal(surviving?.incarnationId, created.incarnationId)

  // Simulate replacing the old PTY while the observer has independently dropped its connection.
  reader.sink.stallOn = 'hold-old-mirror'
  await competitor.request('write', { sessionId, data: 'hold-old-mirror\n' })
  await until(() => reader.sink.stallOn === '' && readerTransport() === undefined, 'old observer disconnects')
  await owner.request('kill', { sessionId, immediate: true })
  const replacement = await owner.request<DaemonCreateOrAttachResult>('createOrAttach', {
    ...spawn,
    terminalShellArgs: ['--noprofile', '--norc', '-c', "printf 'other-incarnation\\n'; exec /bin/cat"]
  })
  assert.notEqual(created.incarnationId, replacement.incarnationId)
  reader.sink.resume()
  const stopped = await reader.mirror.finished
  assert.equal(stopped.exitCode, 1)
  assert.match(String(stopped.error), /different PTY incarnation/)
  assert.ok(!reader.sink.output.includes('other-incarnation'))

})
