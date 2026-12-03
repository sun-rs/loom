import type { TerminalSnapshot } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/terminal-snapshot.ts'
import { buildMainModelSnapshotReplayWrites } from '../vendor/src/renderer/src/components/terminal-pane/snapshots/terminal-snapshot-replay-paint.ts'
import { ABORT_TRUNCATED_CONTROL_STRING, PROCESS_BOUNDARY_GROUND, buildKittyKeyboardRestore } from '../vendor/src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts'
import { C1_TO_7BIT_PREFIX, capPartialEscapeTail, extractPartialEscapeTail } from '../vendor/src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts'
import { buildResumeGapChunk } from '../vendor/src/main/runtime/rpc/methods/terminal/terminal-stream-replay.ts'

const visibleOsc = new Set(['0', '1', '2', '4', '7', '8', '10', '11', '12', '104', '110', '111', '112', '133'])
const oscEnd = /(?:\x07|\x1b\\)$/

// A physical display has no onData hook to suppress additional terminal replies.
function projectDisplay(data: string): string {
  return data
    .replace(/\x1b[PX^_][^\x1b\x18\x1a]*(?:\x1b\\|[\x18\x1a]|(?=\x1b|$))|\x1bZ/g, '')
    .replace(/\x1b\[[\x00-\x1a\x20-\x3f\x7f]*[\x40-\x7e]/g, (csi) => {
      const body = csi.slice(2).replace(/[\x00-\x1f\x7f]/g, '')
      return /(?:[cntx]|[$][pw]|\*y|#R)$/.test(body) || /^(?:3J|\?2031[hl]|\?u)$/.test(body) ? '' : csi
    })
    .replace(/\x1b\][^\x07\x18\x1a\x1b]*(?:\x07|\x1b\\|[\x18\x1a]|(?=\x1b|$))/g, (osc) => {
      const [code, ...fields] = osc.slice(2).replace(oscEnd, '').replace(/[\x00-\x1f\x7f]/g, '').split(';')
      return oscEnd.test(osc) && visibleOsc.has(code) && !fields.includes('?') ? osc : ''
    })
}

export class TerminalDisplayFilter {
  private pending = ''

  accept(chunk: string): string {
    const combined = this.pending + chunk.replace(/[\x90\x98\x9b-\x9f]/g,
      (byte) => C1_TO_7BIT_PREFIX[byte.charCodeAt(0)] ?? '\x1b\\')
    let tail = extractPartialEscapeTail(combined)
    // A split ST must retain the entire OSC or DCS until its backslash arrives.
    if (tail === '\x1b') {
      const prefix = extractPartialEscapeTail(combined.slice(0, -1))
      if (/^\x1b[\]PX^_]/.test(prefix)) tail = prefix + tail
    }
    this.pending = capPartialEscapeTail(tail)
    const data = combined.slice(0, combined.length - tail.length)
    const display = buildResumeGapChunk([{ data, seq: data.length, rawLength: data.length, transformed: false }])
    return projectDisplay(display?.data ?? '')
  }
}

export const restoreOuterTerminal = ABORT_TRUNCATED_CONTROL_STRING + PROCESS_BOUNDARY_GROUND

export function paintTerminalSnapshot(snapshot: TerminalSnapshot, filter: TerminalDisplayFilter): string {
  const writes = buildMainModelSnapshotReplayWrites({
    data: snapshot.scrollbackAnsi + snapshot.rehydrateSequences + snapshot.snapshotAnsi,
    carriesNormalBuffer: true,
    alternateScreen: snapshot.modes.alternateScreen
  }, { paneOnAlternateScreen: false })
  return restoreOuterTerminal + filter.accept(
    writes.join('') + buildKittyKeyboardRestore(snapshot.modes.kittyKeyboardFlags) + (snapshot.pendingEscapeTailAnsi ?? '')
  )
}
