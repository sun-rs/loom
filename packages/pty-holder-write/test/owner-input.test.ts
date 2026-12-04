import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import xterm from '@xterm/headless'
import { spawn } from 'node-pty'
import type { PtySnapshot } from '@loom/pty-holder-protocol/pty-host-contract'
import { createOwnerInputFactory, createWritePort, OwnerInput, ReceiptLedger, inspectDraft, paste as writePaste, releaseWrite, submit, readActionReceipts } from '../index.ts'
import type { OwnerView } from '../owner-input.ts'
import { projectTerminalVisibleLines } from '../upstream/src/main/daemon/emulation/terminal-screen-projection.ts'
import { readHeadlessTerminalRows } from '../upstream/src/main/daemon/emulation/headless-terminal-rows.ts'
import { readTerminalCursorLineContext } from '../upstream/src/shared/terminal/input/terminal-cursor-line-context.ts'
import { readScreenDraft } from '../screen-draft.ts'
import claudeComposer from '../fixtures/claude-2.1.331-composer.json' with { type: 'json' }
import startupRecordings from '../fixtures/claude4-startup.json' with { type: 'json' }
import type { TerminalCursorContext } from '@loom/pty-holder-protocol/terminal-cursor-context'
import type { TerminalVisibleProjectionSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'

const { Terminal } = xterm
const fakeCli = fileURLToPath(new URL('../fixtures/fake-composer.ts', import.meta.url))
const fixtureAction = 'action-1'
const fixtureText = 'expected draft'

async function waitFor(condition: () => boolean, description: string): Promise<void> {
  for (let attempts = 0; attempts < 200; attempts += 1) {
    if (condition()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for ' + description)
}

function tempDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'loom-host2-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  return directory
}

async function fakeOwner(t: TestContext, scenario = 'normal', profile = 'claude', replay?: typeof startupRecordings['run-1']) {
  const directory = tempDirectory(t)
  const path = join(directory, 'receipts.sqlite')
  const receipts = new ReceiptLedger(path)
  t.after(() => receipts.close())
  const cli = spawn(process.execPath, [fakeCli, profile, scenario], {
    name: 'xterm-256color', cwd: directory, cols: 80, rows: 24,
    env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color' }
  })
  const fd = (cli as typeof cli & { fd: number }).fd
  assert.ok(Number.isInteger(fd) && fd >= 0)
  t.after(() => cli.kill())

  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  t.after(() => terminal.dispose())
  const core = (terminal as unknown as { _core: { writeSync(data: string): void } })._core
  let sequence = 0
  let status: PtySnapshot = {
    connection: 1, seq: 1, turn: 0, state: 'idle',
    binding: {
      coreId: 'test-owner', address: 'S', createdMs: 1, pid: cli.pid,
      programEpoch: 'program-1', cwd: directory, nativeId: 'fake-native', profile
    }
  }

  const writes: Buffer[] = []
  const submitted: string[] = []
  const trace: string[] = []
  const eagain = replay?.eagainBeforeWrite.slice()
  const controls = {
    readFault: false,
    focused: true,
    manualHeld: false,
    outputUnapplied: false,
    maxWrite: Infinity,
    remainingWrite: Infinity,
    pausedAfterShortWrite: false,
    backpressureAt: 0,
    zeroSystemWrite: false,
    writeFault: false,
    enqueueOnRead: undefined as (() => void) | undefined
  }
  const model = {
    getVisibleRows: () => readHeadlessTerminalRows(terminal),
    getCursorLineContext: () => readTerminalCursorLineContext(terminal, terminal.rows)
  }
  function view(): OwnerView {
    trace.push('read')
    if (controls.readFault || controls.manualHeld) throw new Error('owner view unavailable')
    const enqueue = controls.enqueueOnRead
    controls.enqueueOnRead = undefined
    enqueue?.()
    return {
      status, focused: controls.focused,
      observedOutputSequence: sequence + Number(controls.outputUnapplied),
      screen: {
        outputSequence: sequence, cols: terminal.cols, rows: terminal.rows, cwd: directory,
        modes: {
          bracketedPaste: terminal.modes.bracketedPasteMode,
          mouseTracking: false, applicationCursor: false, alternateScreen: false
        },
        visibleProjection: projectTerminalVisibleLines(model)
      },
      cursor: model.getCursorLineContext()
    }
  }
  const owner = new OwnerInput({
    receipts, sessionId: 'S', readView: view,
    writeSync(bytes) {
      trace.push(bytes.toString())
      if (eagain && eagain[writes.length] > 0) {
        eagain[writes.length]--
        throw Object.assign(new Error('recorded PTY backpressure'), { code: 'EAGAIN' })
      }
      if (controls.writeFault || controls.zeroSystemWrite) {
        writes.push(Buffer.from(bytes))
        if (controls.writeFault) throw new Error('injected system write fault')
        return 0
      }
      if (controls.backpressureAt === writes.length && writes.length !== 0) {
        controls.backpressureAt = 0
        throw Object.assign(new Error('injected PTY backpressure'), { code: 'EAGAIN' })
      }
      if (controls.pausedAfterShortWrite && writes.length) {
        throw Object.assign(new Error('injected PTY backpressure'), { code: 'EAGAIN' })
      }
      const length = Math.min(bytes.length, replay?.pasteWrites[writes.length] ?? Infinity, controls.maxWrite, controls.remainingWrite)
      if (!length) return 0
      const written = writeSync(fd, bytes, 0, length)
      controls.remainingWrite -= written
      writes.push(Buffer.from(bytes.subarray(0, written)))
      return written
    },
    resizeSync(cols, rows) {
      trace.push('resize')
      terminal.resize(cols, rows)
      cli.resize(cols, rows)
    },
    onSubmitWritten(actionId) { submitted.push(actionId) }
  })

  function screenContains(text: string): boolean {
    return model.getVisibleRows().some((row) => row.text.includes(text))
  }
  cli.onData((data) => {
    core.writeSync(data)
    sequence += Buffer.byteLength(data)
    if (screenContains('BUSY')) status = { ...status, state: 'working', seq: status.seq + 1 }
    owner.observeOutput()
  })
  await waitFor(() => screenContains('fake composer'), 'fake composer')

  async function waitForPaint(text: string) {
    await waitFor(() => screenContains(text), text)
  }
  t.after(() => releaseWrite(owner, fixtureAction))
  return {
    owner, path, fd, controls, writes, submitted, trace, view, waitForPaint, screenContains,
    get status() { return status },
    reconnect() { status = { ...status, connection: status.connection + 1 } },
    replaceProgram() {
      status = { ...status, binding: { ...status.binding, programEpoch: 'program-2' } }
    }
  }
}

type Fixture = Awaited<ReturnType<typeof fakeOwner>>

async function paste(fixture: Fixture, text = fixtureText): Promise<void> {
  const { owner, status } = fixture
  assert.equal(await inspectDraft(owner, fixtureAction, status), 'empty')
  assert.deepEqual(await writePaste(owner, fixtureAction, status, text), { kind: 'accepted' })
}
async function stage(fixture: Fixture, text = fixtureText): Promise<void> {
  await paste(fixture, text)
  assert.equal(await inspectDraft(fixture.owner, fixtureAction, fixture.status, text), 'exact')
}

test('Claude 2.1.331 composer replays focused idle and pasted draft with the auto mode footer', () => {
  const replay = (stage: keyof typeof claudeComposer) => ({
    ...claudeComposer[stage],
    cursor: claudeComposer[stage].cursor as TerminalCursorContext
  })
  const idle = replay('idle')
  const pasted = replay('pasted')
  const draft = pasted.cursor.rows.at(-2)!.slice(2) + '\n只回复数字 42'
  const screen = (frame: typeof idle): TerminalVisibleProjectionSnapshot => ({
    ...frame.screen, cwd: null, modes: { ...frame.screen.modes, mouseTrackingMode: 'none' }
  })
  assert.deepEqual(readScreenDraft('claude', screen(idle), idle.cursor), { kind: 'draft', text: '' })
  assert.deepEqual(readScreenDraft('claude', screen(pasted), pasted.cursor, draft), { kind: 'draft', text: draft })
  assert.deepEqual(readScreenDraft('claude', screen(idle), { ...idle.cursor, activeBuffer: 'alternate' }), { kind: 'unknown' })
})

test('receipt reads degrade identically on ledger open and lookup failures', (t) => {
  const directory = tempDirectory(t)
  const unavailable = {
    outcome: 'unknown', requested: null, written: null, reason: 'receipt_store_unavailable'
  }
  const expected = { paste: unavailable, submit: unavailable }

  assert.deepEqual(readActionReceipts(() =>
    new ReceiptLedger(join(directory, 'missing', 'receipts.sqlite')).lookup('S', fixtureAction)
  ), expected)

  const receipts = new ReceiptLedger(join(directory, 'receipts.sqlite'))
  const owner = new OwnerInput({
    receipts, sessionId: 'S',
    readView: () => assert.fail('receipt lookup must not read the terminal'),
    writeSync: () => assert.fail('receipt lookup must not write the PTY'),
    resizeSync: () => assert.fail('receipt lookup must not resize the PTY')
  })
  assert.deepEqual(owner.lookupReceipt(fixtureAction), receipts.lookup('S', fixtureAction))
  receipts.close()
  assert.deepEqual(owner.lookupReceipt(fixtureAction), expected)
})

test('invariant [persistence] a skipped stage records zero bytes without entering the PTY write path', async (t) => {
  const f = await fakeOwner(t)
  f.controls.readFault = true
  const paste = { outcome: 'zero', requested: 0, written: 0, reason: 'preflight_refused' }
  const submit = { outcome: 'zero', requested: 1, written: 0, reason: 'enter_withheld' }
  assert.deepEqual(await f.owner.skipWrite(fixtureAction, 'paste', paste.reason), paste)
  assert.deepEqual(await f.owner.skipWrite(fixtureAction, 'submit', submit.reason), submit)
  assert.deepEqual(await f.owner.skipWrite(fixtureAction, 'submit', 'different_reason'), submit)
  const reopened = new ReceiptLedger(f.path)
  t.after(() => reopened.close())
  assert.deepEqual(reopened.lookup('S', fixtureAction), { paste, submit })
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.submitted, [])
})

test('invariant [idempotency] one bracketed paste and one Enter for an action, with durable receipts', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'accepted' })
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'accepted' })
  assert.deepEqual(await writePaste(f.owner, fixtureAction, f.status, fixtureText), { kind: 'accepted' })
  await f.waitForPaint('Enter count 1')
  assert.deepEqual(f.writes.map(String), ['\x1b[200~' + fixtureText + '\x1b[201~', '\r'])
  assert.deepEqual(f.submitted, [fixtureAction])
  const result = f.owner.lookupReceipt(fixtureAction)
  assert.deepEqual(result.paste, { outcome: 'full', requested: 26, written: 26 })
  assert.deepEqual(result.submit, { outcome: 'full', requested: 1, written: 1 })
  assert.deepEqual(await f.owner.skipWrite(fixtureAction, 'paste', 'preflight_refused'), result.paste)
  assert.deepEqual(await f.owner.skipWrite(fixtureAction, 'submit', 'enter_withheld'), result.submit)
  assert.deepEqual(f.owner.lookupReceipt(fixtureAction), result)
  assert.equal(f.writes.length, 2)
})

for (const scenario of ['popup', 'transient-popup', 'busy']) {
  test(scenario + ' after paste withholds Enter', async (t) => {
    const f = await fakeOwner(t, scenario)
    const expected = f.status
    await paste(f)
    await f.waitForPaint(scenario === 'busy' ? 'BUSY' : 'Enter to select')
    if (scenario === 'transient-popup') {
      await waitFor(() => !f.screenContains('Enter to select'), 'modal dismissal')
    }
    assert.equal((await submit(f.owner, fixtureAction, expected)).kind, 'refused')
    assert.equal(f.writes.length, 1)
    assert.equal(f.owner.lookupReceipt(fixtureAction).submit.outcome, 'zero')
    assert.deepEqual(f.submitted, [])
  })
}

test('human input, resize, query replies and focus loss revoke auto custody', async (t) => {
  const mutations = [
    (f: Fixture) => f.owner.manualWrite('x', () => true),
    (f: Fixture) => f.owner.resize(100, 30, () => true),
    (f: Fixture) => f.owner.automaticReply('y'),
    (f: Fixture) => { f.controls.focused = false; f.owner.observeOutput() },
    (f: Fixture) => { f.replaceProgram(); f.owner.observeOutput() }
  ]
  for (const mutate of mutations) {
    const f = await fakeOwner(t)
    await stage(f)
    const expected = f.status
    await mutate(f)
    assert.equal((await submit(f.owner, fixtureAction, expected)).kind, 'refused')
    assert.equal(f.writes.some((bytes) => bytes.equals(Buffer.from('\r'))), false)
  }
})

test('manual lease blocks future automation and validates admission inside the owner', async (t) => {
  const f = await fakeOwner(t)
  assert.equal(await inspectDraft(f.owner, fixtureAction, f.status), 'empty')
  f.controls.manualHeld = true
  f.owner.invalidate()
  assert.equal(await inspectDraft(f.owner, fixtureAction, f.status), 'unknown')
  await assert.rejects(f.owner.manualWrite('x', () => false), /input_not_admitted/)
  await assert.rejects(f.owner.resize(80, 24, () => false), /input_not_admitted/)
  assert.equal((await writePaste(f.owner, fixtureAction, f.status, fixtureText)).kind, 'refused')
  assert.deepEqual(f.writes, [])
})

test('Enter stays withheld when the composer adds a trailing space to the staged draft', async (t) => {
  const f = await fakeOwner(t, 'alter-whitespace')
  await paste(f)
  await f.waitForPaint(fixtureText)
  await delay(100)
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'refused')
  assert.equal(f.writes.length, 1)
})

test('Codex replays the framed composer and separate shortcut footer with one Enter', async (t) => {
  const f = await fakeOwner(t, 'normal', 'codex')
  await stage(f)
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'accepted' })
  await f.waitForPaint('Enter count 1')
  assert.deepEqual(f.writes.map(String), ['\x1b[200~' + fixtureText + '\x1b[201~', '\r'])
})

test('Codex preserves written draft evidence when final submit preflight fails', async (t) => {
  const f = await fakeOwner(t, 'normal', 'codex')
  await stage(f)
  f.controls.readFault = true
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'refused', reason: 'submit_preflight_failed' })
  assert.equal(f.owner.lookupReceipt(fixtureAction).paste.outcome, 'full')
  assert.equal(f.owner.lookupReceipt(fixtureAction).submit.written, 0)
  assert.deepEqual(f.submitted, [])
})

test('the final synchronous screen exception is durably zero Enter', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  f.controls.readFault = true
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'refused', reason: 'submit_preflight_failed' })
  assert.deepEqual(f.owner.lookupReceipt(fixtureAction).submit, {
    outcome: 'zero', requested: 1, written: 0, reason: 'submit_preflight_failed'
  })
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.submitted, [])
})

test('a write callback queued during the final read cannot interleave with Enter', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  let key: Promise<number> | undefined
  f.trace.length = 0
  f.controls.enqueueOnRead = () => { key = f.owner.manualWrite('m') }
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'accepted' })
  assert.equal(await key, 1)
  assert.deepEqual(f.trace, ['read', '\r', 'm'])
})

test('synchronous invalidation during the final read withholds Enter on an otherwise unchanged screen', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  f.controls.enqueueOnRead = () => f.owner.invalidate()
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'refused')
  assert.equal(f.owner.lookupReceipt(fixtureAction).submit.outcome, 'zero')
  assert.equal(f.writes.length, 1)
})

test('a projection behind raw output cannot authorize Enter', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  f.controls.outputUnapplied = true
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'refused')
  assert.equal(f.writes.length, 1)
})

function longPrompt(bytes: number): string {
  const line = '终'.repeat(10) + ' hello'
  return (line + '\n').repeat(5) + 'x'.repeat(bytes - 5 * (Buffer.byteLength(line) + 1))
}

for (const profile of ['claude', 'agy']) {
  for (const bytes of [1024, 8192, 32768]) {
    test(`${profile} ${bytes / 1024} KiB folded paste writes every byte despite PTY backpressure`, async (t) => {
      const f = await fakeOwner(t, 'folded', profile)
      const text = longPrompt(bytes)
      f.controls.maxWrite = 1022
      f.controls.backpressureAt = 1
      await paste(f, text)
      await f.waitForPaint('Paste bytes ' + bytes)
      assert.deepEqual(Buffer.concat(f.writes), Buffer.from('\x1b[200~' + text + '\x1b[201~'))
      assert.deepEqual(f.owner.lookupReceipt(fixtureAction).paste, {
        outcome: 'full', requested: bytes + 12, written: bytes + 12
      })
      assert.equal(await inspectDraft(f.owner, fixtureAction, f.status, text), 'exact')
      assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'accepted' })
      await f.waitForPaint('Enter count 1')
      assert.deepEqual(f.submitted, [fixtureAction])
    })
  }

  test(`${profile} attributes a folded PTY echo only after this action's paste`, async (t) => {
    const f = await fakeOwner(t, 'folded', profile)
    const text = longPrompt(480)
    await paste(f, text)
    await f.waitForPaint('Paste bytes 480')
    assert.equal(await inspectDraft(f.owner, fixtureAction, f.status, text), 'exact')
  })

  test(`${profile} keeps Enter withheld if the folded paste count differs`, async (t) => {
    const f = await fakeOwner(t, 'bad-fold-count', profile)
    const text = longPrompt(480)
    await paste(f, text)
    await f.waitForPaint('Paste bytes 480')
    assert.equal(await f.owner.inspectDraft(fixtureAction, f.status, text), 'unknown')
    assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'refused')
    assert.deepEqual(f.submitted, [])
  })
}

test('a short system write is recorded by byte count and does not authorize submit', async (t) => {
  const f = await fakeOwner(t)
  assert.equal(await inspectDraft(f.owner, fixtureAction, f.status), 'empty')
  f.controls.remainingWrite = 8
  assert.deepEqual(await writePaste(f.owner, fixtureAction, f.status, '汉字'), { kind: 'unknown', reason: 'partial_write' })
  assert.deepEqual(f.owner.lookupReceipt(fixtureAction).paste, {
    outcome: 'partial', requested: 18, written: 8, reason: 'partial_write'
  })
  f.controls.remainingWrite = Infinity
  assert.equal((await writePaste(f.owner, fixtureAction, f.status, '汉字')).kind, 'unknown')
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'refused')
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.submitted, [])
})

test('Claude post-trust replay waits for caught-up screen before admitting a paste', async (t) => {
  const f = await fakeOwner(t)
  const port = createWritePort(f.owner)
  f.controls.outputUnapplied = true
  const ready = port.inspectDraft(fixtureAction, f.status, undefined, () => true)
  await delay(10)
  assert.equal(f.writes.length, 0)
  f.controls.outputUnapplied = false
  assert.equal(await ready, 'empty')
})

test('Claude 994/4282-byte replay yields to PTY progress and resumes at the unwritten byte', async (t) => {
  for (const revoked of [false, true]) await t.test(revoked ? 'admission revoked' : 'still admitted', async (t) => {
    const f = await fakeOwner(t, 'folded')
    assert.equal(await f.owner.inspectDraft(fixtureAction, f.status), 'empty')
    f.controls.maxWrite = 994
    f.controls.pausedAfterShortWrite = true
    const payload = Array.from({ length: 20 }, () => 'x'.repeat(200)).join('\n').padEnd(4270, 'x')
    let current = true
    const write = f.owner.paste(fixtureAction, f.status, payload, () => current)
    await waitFor(() => f.writes.length > 0, 'first partial PTY write')
    f.controls.outputUnapplied = true
    // claude3/run-1 recorded 508 ms of EAGAIN after the initial 994 bytes.
    await delay(revoked ? 15 : 550)
    current = !revoked
    f.controls.outputUnapplied = false
    f.controls.pausedAfterShortWrite = false
    assert.deepEqual(await write, revoked
      ? { outcome: 'partial', requested: 4282, written: 994, reason: 'partial_write' }
      : { outcome: 'full', requested: 4282, written: 4282 })
    const frame = `\x1b[200~${payload}\x1b[201~`
    assert.equal(Buffer.concat(f.writes).toString(), revoked ? frame.slice(0, 994) : frame)
    if (!revoked) assert.equal(await inspectDraft(f.owner, fixtureAction, f.status, payload), 'exact')
    assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, revoked ? 'refused' : 'accepted')
    assert.deepEqual(f.submitted, revoked ? [] : [fixtureAction])
  })
})

test('Claude claude4/run-1 replays all five short writes and 149 backpressure retries before one Enter', async (t) => {
  const recording = startupRecordings['run-1']
  const f = await fakeOwner(t, 'folded', 'claude', recording)
  const payload = Array.from({ length: recording.foldedLines }, () => 'x'.repeat(200)).join('\n') + '\n'
  const text = payload.padEnd(4270, 'x')
  await stage(f, text)
  assert.deepEqual(f.writes.map(bytes => bytes.length), recording.pasteWrites)
  assert.equal(Buffer.concat(f.writes).toString(), `\x1b[200~${text}\x1b[201~`)
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'accepted')
  assert.deepEqual(f.writes.slice(-1).map(String), ['\r'])
  assert.deepEqual(f.submitted, [fixtureAction])
  await f.waitForPaint('Enter count 1')
  assert.equal(await f.owner.inspectDraft('next-action', f.status, undefined, true), 'empty')
})

test('Claude PTY stall deadline retains the partial receipt and withholds Enter', async (t) => {
  const f = await fakeOwner(t)
  assert.equal(await f.owner.inspectDraft(fixtureAction, f.status), 'empty')
  let now = performance.now()
  t.mock.method(performance, 'now', () => now)
  f.controls.maxWrite = 994
  f.controls.pausedAfterShortWrite = true
  const write = f.owner.paste(fixtureAction, f.status, 'x'.repeat(4270))
  await waitFor(() => f.writes.length === 1, 'first partial PTY write')
  now += 25_001
  assert.deepEqual(await write, { outcome: 'partial', requested: 4282, written: 994, reason: 'partial_write' })
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'refused')
  assert.equal(f.writes.length, 1)
})

test('a zero return and a thrown syscall settle differently', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  f.controls.zeroSystemWrite = true
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'refused', reason: 'system_write_zero' })
  assert.deepEqual(f.submitted, [])
  const second = await fakeOwner(t)
  await stage(second)
  second.controls.writeFault = true
  assert.deepEqual(await submit(second.owner, fixtureAction, second.status), { kind: 'unknown', reason: 'system_write_threw' })
  assert.deepEqual(second.submitted, [])
})

test('invariant [persistence] reconnect reads both receipts, and release preserves the draft', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  let current = true
  f.controls.enqueueOnRead = () => { current = false }
  assert.equal(await inspectDraft(f.owner, fixtureAction, f.status, fixtureText, () => current), 'unknown')
  await releaseWrite(f.owner, fixtureAction)
  f.reconnect()
  const reopened = new ReceiptLedger(f.path)
  t.after(() => reopened.close())
  const receipts = f.owner.lookupReceipt(fixtureAction)
  assert.equal(receipts.paste.outcome, 'full')
  assert.equal(receipts.submit.outcome, 'unknown')
  assert.deepEqual(reopened.lookup('S', fixtureAction), receipts)
  assert.ok(f.screenContains(fixtureText))
  assert.equal((await submit(f.owner, 'reconnected-action', f.status)).kind, 'refused')
  assert.equal(f.writes.length, 1)
})

test('a new connection can replace a stale empty ticket without input or repaint', async (t) => {
  const f = await fakeOwner(t)
  assert.equal(await inspectDraft(f.owner, fixtureAction, f.status), 'empty')
  f.reconnect()
  const replacement = 'replacement-action'
  assert.equal(await inspectDraft(f.owner, replacement, f.status), 'empty')
  assert.deepEqual(await writePaste(f.owner, replacement, f.status, fixtureText), { kind: 'accepted' })
  assert.equal(f.writes.length, 1)
})

test('invariant [retry] a crash after the actual Enter and before settlement stays unknown', async (t) => {
  const f = await fakeOwner(t)
  await stage(f)
  const source = new URL('../write-receipts.ts', import.meta.url).href
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', [
    'import { ReceiptLedger } from ' + JSON.stringify(source),
    'import { writeSync } from "node:fs"',
    'const ledger = new ReceiptLedger(process.argv[1])',
    'ledger.claim("S", "action-1", "submit", "program-1", 1)',
    'if (writeSync(3, Buffer.from([13])) !== 1) process.exit(2)',
    'process.kill(process.pid, "SIGKILL")'
  ].join('\n'), f.path], {
    env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe', f.fd]
  })
  assert.equal(child.signal, 'SIGKILL', child.stderr?.toString())
  const ledger = new ReceiptLedger(f.path)
  t.after(() => ledger.close())
  const unknown = { outcome: 'unknown', requested: 1, written: null, reason: 'write_completion_unrecorded' }
  assert.deepEqual(ledger.lookup('S', fixtureAction).submit, unknown)
  assert.deepEqual(await f.owner.skipWrite(fixtureAction, 'submit', 'enter_withheld'), unknown)
  assert.deepEqual(ledger.lookup('S', fixtureAction).submit, unknown)
  assert.deepEqual(await submit(f.owner, fixtureAction, f.status), { kind: 'unknown', reason: unknown.reason })
  await f.waitForPaint('Enter count 1')
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.submitted, [])
})

test('a full visible multiline draft preserves leading and trailing spaces', async (t) => {
  const f = await fakeOwner(t)
  await stage(f, '  first row  \nlast row  ')
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'accepted')
  await f.waitForPaint('Enter count 1')
})

test('the agy fixture accepts a visible cursor-bound draft and rejects an altered one', async (t) => {
  const f = await fakeOwner(t, 'normal', 'agy')
  await stage(f)
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'accepted')
  await f.waitForPaint('Enter count 1')
  const another = await fakeOwner(t, 'normal', 'agy')
  await stage(another)
  await another.owner.manualWrite('!')
  assert.equal((await submit(another.owner, fixtureAction, another.status)).kind, 'refused')
})

test('agy reads the empty live composer below a prior turn', async (t) => {
  const f = await fakeOwner(t, 'agy-history', 'agy')
  await stage(f)
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'accepted')
  await f.waitForPaint('Enter count 1')
})

test('an agy permission frame revokes a ticket even after the frame is dismissed', async (t) => {
  const f = await fakeOwner(t, 'transient-popup', 'agy')
  await paste(f)
  await f.waitForPaint('Run this command?')
  await waitFor(() => !f.screenContains('Run this command?'), 'agy modal dismissal')
  assert.equal((await submit(f.owner, fixtureAction, f.status)).kind, 'refused')
  assert.equal(f.writes.length, 1)
})

test('screen=permission refuses a delivery before writing any PTY bytes', async t => {
  const f = await fakeOwner(t, 'permission', 'agy')
  await f.waitForPaint('Run this command?')
  assert.equal(await inspectDraft(f.owner, fixtureAction, f.status), 'blocked')
  assert.equal((await f.owner.paste(fixtureAction, f.status, fixtureText)).written, 0)
  assert.equal((await f.owner.submit(fixtureAction, f.status)).written, 0)
  assert.equal(f.writes.length, 0)
  assert.equal(f.screenContains('Enter count 0'), true)
})

test('the factory passes authorized keys and resize to the same owner', async (t) => {
  const f = await fakeOwner(t)
  const ledger = new ReceiptLedger(f.path)
  t.after(() => ledger.close())
  const factory = createOwnerInputFactory({
    receipts: ledger, readAuthority: () => ({ status: f.status, focused: true })
  })
  const events: string[] = []
  const session = {
    sessionId: 'S', pid: f.status.binding.pid, incarnationId: 'test-incarnation',
    isTerminating: false, getMasterFd: () => f.fd, readOwnerWriteScreen: f.view,
    write(data: string, sink: (data: string) => number) {
      events.push('manual:' + data)
      return sink(data)
    },
    resize(cols: number, rows: number) { events.push('resize:' + cols + 'x' + rows) }
  }
  let manualHeld = true
  const owner = factory(session, () => manualHeld)
  assert.equal(factory.get(session), owner)
  const port = createWritePort(owner)
  assert.equal(await port.inspectDraft(fixtureAction, f.status), 'unknown')
  manualHeld = false
  assert.equal(await port.inspectDraft(fixtureAction, f.status), 'empty')
  assert.equal(await port.manualWrite('m', () => {
    events.push('authorized')
    return true
  }), 1)
  await port.resize(90, 30)
  assert.equal((await port.paste(fixtureAction, f.status, fixtureText)).kind, 'refused')
  assert.equal(port.lookupReceipt(fixtureAction).paste.outcome, 'zero')
  await f.waitForPaint('❯ m')
  assert.deepEqual(events, ['authorized', 'manual:m', 'resize:90x30'])
})

test('agy replay: full paste with failed submit preflight clears and verifies zero Enter', async t => {
  const f = await fakeOwner(t, 'agy-preflight-replay', 'agy')
  const prompt = ('x'.repeat(55) + '\n').repeat(14) + 'x'.repeat(34)
  await paste(f, prompt)
  await f.waitForPaint('Paste bytes 818')
  const receipt = await f.owner.skipWrite(fixtureAction, 'submit', 'submit_preflight_failed', () => true)
  assert.deepEqual(receipt, { outcome: 'zero', requested: 1, written: 0, reason: 'submit_preflight_failed_draft_cleared' })
  assert.deepEqual(f.submitted, [])
  await f.owner.releaseWrite(fixtureAction)
  assert.equal(await f.owner.inspectDraft('next-action', f.status), 'empty')
})
