import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setImmediate as flush, setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { getDaemonSocketPath, getDaemonTokenPath, getMirrorTokenPath } from '../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import type { DaemonCreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import type { HolderSendResult } from '../holder-send-result'
import type { PtySnapshot } from '@loom/pty-holder-protocol/pty-host-contract'
import type { ActionReceipts, WriteReceipt, WriteStage } from '@loom/pty-holder-protocol/write-receipts'
import { OwnerSessionInput } from '../owner-session-input'
import { agyStop } from '../managed/agy-state'

const service = new URL('../dist/service.js', import.meta.url)
const runtimeClient = new URL('../dist/index.js', import.meta.url)
const fakeCli = fileURLToPath(new URL('../fixtures/fake-composer.ts', import.meta.url))
const runFile = promisify(execFile)
const sessionId = 'fake-composer'

test('agy can end a scoped planner cancellation without Stop', t => {
  const root = mkdtempSync('/tmp/lhs-agy-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'transcript_full.jsonl')
  const input = { type: 'USER_INPUT', source: 'USER_EXPLICIT', step_index: 0 }
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'ERROR', step_index: 1 }
  const canceled = { ...planner, error: 'context canceled by user' }
  const write = (...rows: object[]) => writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  const resolve = (initialNumSteps = 1) => agyStop({}, path, 'native', [], false, false, initialNumSteps)?.terminal ?? null
  write(input)
  assert.equal(resolve(), null)
  write(input, { ...planner, error: 'provider deadline exceeded' })
  assert.equal(resolve(), null)
  write(input, canceled)
  assert.deepEqual(resolve(), { kind: 'aborted', nativeId: 'native', inputStep: 0, terminationReason: 'USER_CANCELED' })
  assert.equal(resolve(2), null)
  write(input, canceled, { ...input, step_index: 2 })
  assert.equal(resolve(), null)
})

async function readSnapshot(client: DaemonClient, expected: RegExp): Promise<TerminalSnapshot> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { snapshot } = await client.request<{ snapshot: TerminalSnapshot }>('getSnapshot', { sessionId })
    if (snapshot && expected.test(snapshot.snapshotAnsi)) return snapshot
    await delay(20)
  }
  throw new Error('Fake composer did not reach the expected screen')
}

for (const scenario of ['normal', 'popup']) {
  test(`terminal.send ${scenario} via a separate client process, with durable action lookup`, async () => {
    const root = mkdtempSync('/tmp/lhs-')
    const daemon = spawn(process.execPath, ['--input-type=module', '-e', `
      import { serve } from ${JSON.stringify(service.href)};
      let authorized, authority;
      const server = await serve(process.argv[1], {
        readAuthority: session => session === authorized ? authority : null
      });
      process.on('message', async (message) => {
        if (message === 'stop') {
          await server.shutdown();
          process.exit(0);
        }
        authorized = server.host.getSession(${JSON.stringify(sessionId)});
        authority = message;
        process.send('authority-updated');
      });
    `, root], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    const exited = once(daemon, 'exit')
    async function setAuthority(status: PtySnapshot, focused: boolean) {
      const response = once(daemon, 'message', { signal: AbortSignal.timeout(5_000) })
      daemon.send({ status, focused })
      assert.equal((await response)[0], 'authority-updated')
    }
    const socketPath = getDaemonSocketPath(root)
    const tokenPath = getDaemonTokenPath(root)
    const owner = new DaemonClient({ socketPath, tokenPath })
    const observe = new DaemonClient({ socketPath, tokenPath: getMirrorTokenPath(root, 'observe') })
    try {
      assert.deepEqual(await once(daemon, 'message', { signal: AbortSignal.timeout(5_000) }).then(([message]) => (message as { type: string }).type), 'ready')
      await owner.ensureConnected()
      assert.equal(owner.supportsTerminalSend(), true)
      if (scenario === 'normal') {
        const request = { terminal: sessionId, actionId: 'read-fault' }
        const pathname = join(root, 'write-receipts.sqlite')
        mkdirSync(pathname)
        try {
          const { send } = await owner.request<{ send: HolderSendResult }>('terminal.sendReceipt', request)
          const unavailable = { outcome: 'unknown', requested: null, written: null, reason: 'receipt_store_unavailable' }
          assert.deepEqual(send, { actionId: request.actionId, outcome: 'unknown', paste: unavailable, submit: unavailable })
        } finally {
          rmSync(pathname, { recursive: true })
        }
        const { send } = await owner.request<{ send: HolderSendResult }>('terminal.sendReceipt', request)
        assert.deepEqual([send.paste, send.submit], Array(2).fill({
          outcome: 'unknown', requested: null, written: null, reason: 'receipt_missing'
        }))
      }
      await observe.ensureConnected()
      assert.equal(observe.supportsTerminalSend(), false)
      await assert.rejects(() => observe.request('terminal.sendReceipt', {
        terminal: sessionId, actionId: 'send-from-client'
      }), /unavailable/)
      const identity = owner.getDaemonIdentity()!
      const terminal = await owner.request<DaemonCreateOrAttachResult>('createOrAttach', {
        sessionId, cols: 80, rows: 24, cwd: root, shellOverride: process.execPath,
        terminalShellArgs: [fakeCli, 'claude', scenario]
      })
      const { sessions } = await owner.request<ListSessionsResult>('listSessions', undefined)
      const row = sessions.find((candidate) => candidate.sessionId === sessionId)
      assert.ok(row?.pid && row.cwd && terminal.incarnationId)
      const status: PtySnapshot = {
        connection: 1, seq: 1, turn: 0, state: 'idle',
        binding: {
          coreId: identity.launchNonce, address: sessionId, createdMs: row.createdAt, pid: row.pid,
          programEpoch: terminal.incarnationId, cwd: row.cwd, nativeId: 'fake-composer', profile: 'claude'
        }
      }
      await setAuthority(status, true)
      const target = {
        runtimeDir: root, protocolVersion: PROTOCOL_VERSION, launchNonce: identity.launchNonce,
        incarnationId: terminal.incarnationId, tokenPath, binding: status.binding
      }
      const script = `
        import { OrcaPtyHost } from ${JSON.stringify(runtimeClient.href)};
        const [target,expect,operation,actionId] = process.argv.slice(1);
        const host = new OrcaPtyHost(JSON.parse(target));
        try {
          const result = operation === 'send'
            ? await host.send('fake-composer',actionId,'approved text',JSON.parse(expect))
            : await host.getSendReceipt('fake-composer',actionId);
          console.log(JSON.stringify(result));
        } finally {
          await host.dispose();
        }
      `
      const invoke = async (operation: 'send' | 'receipt', actionId: string): Promise<HolderSendResult> => {
        const result = await runFile(process.execPath, ['--input-type=module', '-e', script,
          JSON.stringify(target), JSON.stringify(status), operation, actionId], { timeout: 8_000 })
        return JSON.parse(result.stdout) as HolderSendResult
      }

      await readSnapshot(owner, /fake composer/)
      const first = await invoke('send', 'send-from-client')
      assert.equal(first.actionId, 'send-from-client')
      assert.equal(first.outcome, scenario === 'normal' ? 'submitted' : 'pasted')
      assert.equal(first.paste.outcome, 'full')
      assert.equal(first.submit.outcome, scenario === 'normal' ? 'full' : 'zero')
      assert.deepEqual(await invoke('receipt', 'send-from-client'), first)
      assert.deepEqual(await invoke('send', 'send-from-client'), first)
      const after = await readSnapshot(owner, scenario === 'normal' ? /Enter count 1/ : /Enter count 0/)
      assert.doesNotMatch(after.snapshotAnsi, /Enter count 2/)

      await setAuthority(status, false)
      const unavailable = await invoke('send', 'unfocused')
      assert.equal(unavailable.outcome, 'zero')
      assert.equal(unavailable.paste.outcome, 'zero')
      assert.equal(unavailable.submit.outcome, 'zero')
      assert.deepEqual(await invoke('receipt', 'unfocused'), unavailable)
    } finally {
      owner.disconnect()
      observe.disconnect()
      if (daemon.connected) daemon.send('stop')
      const terminateTestChild = setTimeout(() => daemon.kill('SIGKILL'), 5_000).unref()
      try {
        assert.deepEqual(await exited, [0, null])
      } finally {
        clearTimeout(terminateTestChild)
        rmSync(root, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  })
}

test('invariant idempotency in-flight action shares settlement and later actions serialize', async () => {
  const root = mkdtempSync('/tmp/lhs-queue-')
  const session = {
    sessionId, incarnationId: 'incarnation', pid: 1, createdAt: 1,
    getCwd: () => root, onParsedOutput() {}, setAutomaticReply() {}
  }
  const connection = () => ({ access: 'owner', streamSocket: { destroyed: false } }) as never
  const original = connection()
  const other = connection()
  const awaitingSubmit = Promise.withResolvers<void>()
  const continueSubmit = Promise.withResolvers<void>()
  const receipts = new Map<string, Map<WriteStage, WriteReceipt>>()
  const wrote: string[] = []
  const record = (id: string, stage: WriteStage, receipt: WriteReceipt) => {
    const stages = receipts.get(id) ?? new Map<WriteStage, WriteReceipt>()
    if (!stages.has(stage)) stages.set(stage, receipt)
    receipts.set(id, stages)
    return stages.get(stage)!
  }
  const missing = { outcome: 'unknown', reason: 'receipt_missing', requested: null, written: null } as const
  const lookup = (id: string): ActionReceipts => {
    const stages = receipts.get(id)
    return { paste: stages?.get('paste') ?? missing, submit: stages?.get('submit') ?? missing }
  }
  const write = (id: string, stage: WriteStage) => {
    wrote.push(`${id}:${stage}`)
    record(id, stage, { outcome: 'full', requested: 1, written: 1 })
    return { kind: 'accepted' }
  }
  const port = {
    async inspectDraft(id: string, _expect: unknown, text?: string) {
      if (text === undefined) return 'empty'
      if (id === 'A') {
        awaitingSubmit.resolve()
        await continueSubmit.promise
      }
      return 'exact'
    },
    paste: (id: string) => write(id, 'paste'), submit: (id: string) => write(id, 'submit'),
    releaseWrite() {},
    skipWrite: (id: string, stage: WriteStage, reason: string) =>
      record(id, stage, { outcome: 'zero', requested: stage === 'submit' ? 1 : 0, written: 0, reason }),
    lookupReceipt: lookup
  }
  const input = new OwnerSessionInput({ getSession: () => session } as never, (() => port) as never)
  for (const client of [original, other]) input.attach(client, sessionId, session.incarnationId)
  const expect: PtySnapshot = { binding: {
    address: sessionId, coreId: 'holder', createdMs: session.createdAt, pid: session.pid,
    programEpoch: session.incarnationId, cwd: root, nativeId: sessionId, profile: 'claude'
  }, connection: 1, seq: 1, turn: 0, state: 'idle' }
  const prompt = { runtimeDir: root, launchNonce: 'holder', protocolVersion: 68,
    lookup: (_sessionId: string, actionId: string) => lookup(actionId) }
  const send = (actionId: string, client = original) => input.send(client, {
    terminal: sessionId, expectedIncarnationId: session.incarnationId, actionId,
    text: 'fixture', enter: true, agentPrompt: true, expect
  }, prompt)
  const first = send('A')
  try {
    await awaitingSubmit.promise
    const completed: string[] = []
    const duplicate = send('A', other).then(result => (completed.push('duplicate'), result))
    const next = send('B').then(result => (completed.push('next'), result))
    const inFlightReceipt = input.getSendReceipt(sessionId, 'A', prompt).then((result) => {
      completed.push('receipt')
      return result
    })
    const expired = send('C', other)
    input.detach(other, sessionId)
    await flush()
    assert.deepEqual(completed, [])
    assert.deepEqual(wrote, ['A:paste'])
    continueSubmit.resolve()
    assert.deepEqual(await duplicate, await first)
    assert.deepEqual(await inFlightReceipt, await first)
    assert.equal((await next).outcome, 'submitted')
    const refusal = await expired
    assert.equal(refusal.outcome, 'zero')
    assert.deepEqual(await send('C'), refusal)
    record('D', 'paste', { outcome: 'unknown', reason: 'write_completion_unrecorded', requested: 1, written: null })
    assert.equal((await send('D')).outcome, 'unknown')
    assert.deepEqual(wrote, ['A:paste', 'A:submit', 'B:paste', 'B:submit'])
  } finally {
    continueSubmit.resolve()
    await first
    rmSync(root, { recursive: true })
  }
})
