import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { test } from 'node:test'
import { HeadlessEmulator } from '../vendor/src/main/daemon/emulation/headless-emulator.ts'
import { HistoryReader } from '../vendor/src/main/daemon/history/restoration/history-reader.ts'
import { HistoryManager } from '../vendor/src/main/daemon/history/storage/history-manager.ts'
import { paintTerminalSnapshot, TerminalDisplayFilter } from '../src/terminal-display.ts'

test('checkpoint and incremental log restore the alternate frame and normal scrollback', async (t) => {
  const directory = await mkdtemp('/tmp/lh3-history-')
  const writer = new HistoryManager(directory)
  const live = new HeadlessEmulator({ cols: 40, rows: 4, scrollback: 10 })
  const display = new HeadlessEmulator({ cols: 40, rows: 4, scrollback: 10 })
  t.after(async () => {
    display.dispose()
    live.dispose()
    await writer.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await writer.openSession('saved-session', { cwd: directory, cols: 40, rows: 4 })
  await live.write('old scrollback\r\n1\r\n2\r\n3\r\n4\r\n5\r\n\x1b[?1049h\x1b[Halt checkpoint')
  const snapshot = live.getSnapshot()
  assert.equal(snapshot.modes.alternateScreen, true)
  assert.equal(await writer.checkpoint('saved-session', snapshot, { pendingOutputSeq: 1 }), 'committed')
  assert.equal(await writer.appendIncrements('saved-session', 2, [
    { kind: 'output', data: '\r\nrecent output' }
  ]), 'ok')
  await writer.closeSession('saved-session', 0)

  const reader = new HistoryReader(directory)
  const state = await reader.detectColdRestoreState('saved-session', { ignoreCleanEnd: true })
  assert.equal(state.status, 'restored')
  if (state.status === 'restored') {
    assert.equal(state.hasUnreadableRecovery, false)
    const { restoreInfo } = state
    assert.equal(restoreInfo.pendingOutputSeq, 2)
    assert.match(restoreInfo.scrollbackAnsi, /old scrollback/)
    const filter = new TerminalDisplayFilter()
    await display.write(paintTerminalSnapshot({
      ...restoreInfo, scrollbackLines: restoreInfo.scrollbackLines ?? 0
    }, filter))
    assert.equal(display.isAlternateScreen, true)
    assert.match(display.getVisibleLines().join('\n'), /alt checkpoint\nrecent output/)
    await display.write(filter.accept('\x1b[?1049l'))
    assert.equal(display.isAlternateScreen, false)
    assert.match(display.getBufferTailLines(10).join('\n'), /old scrollback/)
  }
})
