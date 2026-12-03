import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { getDaemonSocketPath, getDaemonTokenPath, getMirrorTokenPath } from '../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import type { DaemonCreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import type { HolderSendResult } from '../holder-send-result'
import type { PtySnapshot } from '@loom/pty-holder-protocol/pty-host-contract'

const service = new URL('../dist/service.js', import.meta.url)
const runtimeClient = new URL('../dist/index.js', import.meta.url)
const fakeCli = fileURLToPath(new URL('../fixtures/fake-composer.ts', import.meta.url))
const runFile = promisify(execFile)
const sessionId = 'fake-composer'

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
