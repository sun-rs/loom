const profile = process.argv[2]
const scenario = process.argv[3]
const startPaste = '\x1b[200~'
const endPaste = '\x1b[201~'
const rule = '────────────────────'
const prompt = profile === 'agy' ? '> ' : profile === 'codex' ? '› ' : '❯ '
let pending = ''
let draft = ''
let modal = scenario === 'permission'
let busy = false
let enters = 0
let pastedBytes = 0

function paint(): void {
  const rows = draft.split('\n')
  const fold = draft && (scenario === 'folded' || scenario === 'bad-fold-count')
  // Orca's agy PTY fixture paints the chip over the idle > caret.
  const draftRows = rows.map((row, index) => (index === 0 ? prompt : '  ') + row)
  if (fold) draftRows.splice(0, draftRows.length,
    (profile === 'agy' ? '' : prompt) + `[Pasted text #1 +${rows.length - 1 + (scenario === 'bad-fold-count' ? 7 : 0)} lines]`)
  const body = [
    'fake composer · Enter count ' + enters + (pastedBytes ? ' · Paste bytes ' + pastedBytes : ''),
    ...(scenario === 'agy-history' ? [rule, '> earlier input', '  earlier reply'] : []),
    rule,
    ...draftRows.map((row, index) => profile === 'codex' && index === 0 ? '\x1b[1m›\x1b[22m' + row.slice(1) : row),
    rule,
    ...(profile === 'codex' ? ['  gpt-6.2-sol medium · ~/fixture · Protected thread', '  ← for agents · ? for shortcuts'] :
      [profile === 'agy' ? '? for shortcuts' : ''])
  ]
  if (busy) body.push('BUSY')
  if (modal) {
    if (profile === 'agy') body.push(
      'Tool', rule, 'Requesting permission for:', 'fake command',
      'Run this command?', '> 1. Yes, run command', '2. No, cancel', '↑/↓ Enter confirm'
    )
    else body.push('Do you want to proceed?', '❯ 1. Yes', '   2. No', 'Enter to select')
  }
  const cursorRow = modal ? body.length : 2 + draftRows.length + (scenario === 'agy-history' ? 3 : 0)
  const cursorColumn = modal ? 1 : 1 + [...draftRows.at(-1)!].length
  process.stdout.write('\x1b[?2004h\x1b[H\x1b[2J' + body.join('\r\n') +
    '\x1b[' + cursorRow + ';' + cursorColumn + 'H')
}

function receive(data: string): void {
  pending += data
  while (pending) {
    if (pending.startsWith(startPaste)) {
      const end = pending.indexOf(endPaste, startPaste.length)
      if (end === -1) return
      draft = pending.slice(startPaste.length, end)
      pastedBytes = Buffer.byteLength(draft)
      if (scenario === 'alter-whitespace') draft += ' '
      pending = pending.slice(end + endPaste.length)
      modal = scenario === 'popup' || scenario === 'transient-popup'
      busy = scenario === 'busy'
      paint()
      if (scenario === 'transient-popup') {
        setTimeout(() => {
          modal = false
          paint()
        }, 80)
      }
      continue
    }
    if (startPaste.startsWith(pending)) return
    const key = pending[0]
    pending = pending.slice(1)
    if (key === '\r') {
      enters += 1
      draft = ''
      modal = false
    } else if (scenario === 'agy-preflight-replay' && (key === '\x15' || key === '\x0b')) {
      draft = ''
    } else if (key === '\x1b') {
      modal = false
    } else {
      draft += key
    }
    paint()
  }
}

process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
process.stdin.on('data', receive)
paint()

export {}
