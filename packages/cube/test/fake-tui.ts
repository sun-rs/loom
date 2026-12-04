import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const profile = process.argv[2]
const modernAgy = profile === 'agy' && process.argv.includes('--fake-agy-1.5.24')
const arg = (name: string) => process.argv[process.argv.indexOf(name) + 1]
const cwd = process.cwd()
const screenOnly = profile === 'claude' && !process.argv.includes('--settings')
const nativeId = profile === 'agy' ? randomUUID() : arg('--session-id')
const transcript = profile === 'agy'
  ? join(arg('--app-data-dir'), 'brain', nativeId, '.system_generated', 'logs', modernAgy ? 'transcript_full.jsonl' : 'transcript.jsonl')
  : join(screenOnly ? join(cwd, 'claude') : process.env.CLAUDE_CONFIG_DIR!, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), nativeId + '.jsonl')
const config = screenOnly ? null : JSON.parse(readFileSync(profile === 'agy'
  ? join(arg('--gemini-dir'), 'config', 'hooks.json') : arg('--settings'), 'utf8'))
const hooks = profile === 'agy' ? config.cube : config?.hooks
let trustDialog = screenOnly && process.argv.includes('--fake-trust-dialog')
if (screenOnly) assert.deepEqual(process.argv.slice(3), [
  ...(trustDialog ? ['--fake-trust-dialog'] : []), '--session-id', nativeId
])
let step = 0
let rootId: string
let waitingBackend = false
let working = false
function hook(name: string, facts: Record<string, unknown> = {}) {
  if (!hooks) return
  const row = hooks[name][0]
  execSync(row.command ?? row.hooks[0].command, { input: JSON.stringify({
    hook_event_name: name, hookEventName: name, session_id: nativeId, conversationId: nativeId,
    cwd, transcript_path: transcript, transcriptPath: transcript, ...facts,
  }) })
}
function writeRow(row: Record<string, unknown>) {
  const at = new Date().toISOString()
  const identity = profile === 'agy' ? { step_index: step++, created_at: at }
    : { sessionId: nativeId, cwd, timestamp: at, uuid: randomUUID() }
  const result = { ...identity, ...row }
  appendFileSync(transcript, JSON.stringify(result) + '\n')
  return (result as { uuid?: string }).uuid!
}
function finish(aborted: boolean) {
  working = false
  if (profile === 'agy') {
    if (modernAgy && aborted) {
      writeRow({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'ERROR', error: 'context canceled by user' })
      return
    }
    writeRow(aborted ? { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE' }
      : { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'native response' })
    hook('Stop', { fullyIdle: !waitingBackend, terminationReason: aborted ? 'USER_CANCELED' : 'NO_TOOL_CALL' })
  } else {
    writeRow(aborted ? { type: 'user', parentUuid: rootId, interruptedMessageId: rootId,
      message: { role: 'user', content: '[Request interrupted by user]' } }
      : { type: 'assistant', parentUuid: rootId,
        message: { role: 'assistant', id: randomUUID(), stop_reason: 'end_turn', content: [{ type: 'text', text: 'native response' }] } })
    hook('Stop')
  }
}
function submit(text: string) {
  rootId = writeRow(profile === 'agy' ? { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE',
    content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>' } : { type: 'user', parentUuid: null, message: { role: 'user', content: text } })
  working = true
  hook(profile === 'agy' ? 'PreInvocation' : 'UserPromptSubmit', { initialNumSteps: step })
  if (text.endsWith('wait for escape')) return
  if (profile === 'agy' && text.endsWith('background timer')) {
    waitingBackend = true
    paint()
    if (modernAgy) setTimeout(() => {
      waitingBackend = false
      writeRow({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE', content: 'Background command finished' })
      hook('PreInvocation', { initialNumSteps: step })
      finish(false)
      paint()
    }, 4500)
  }
  if (screenOnly) {
    setTimeout(() => { if (working) finish(false); paint() }, 200)
  } else finish(false)
}

const startPaste = '\x1b[200~'
const endPaste = '\x1b[201~'
const rule = '────────────────────'
const prompt = profile === 'agy' ? '> ' : '❯ '
let pending = ''
let draft = ''
let enters = 0

function paint(): void {
  if (trustDialog) {
    process.stdout.write('\x1b]0;✳ Claude Code\x07\x1b[H\x1b[2JDo you trust this workspace?\r\n❯ 1. Yes\r\n   2. No')
    return
  }
  const rows = draft.split('\n')
  const draftRows = rows.map((row, index) => (index === 0 ? prompt : '  ') + row)
  const body = [
    'fake composer · Enter count ' + enters,
    rule,
    ...draftRows,
    rule,
    ...(waitingBackend ? ['● [12:00] timer running', rule] : []),
    profile === 'agy' ? '? for shortcuts' : ''
  ]
  const cursorRow = 2 + rows.length
  const cursorColumn = 3 + [...(rows.at(-1) ?? '')].length
  const title = screenOnly ? `\x1b]0;${working ? '⠋' : '✳'} Claude Code\x07` : ''
  process.stdout.write(title + '\x1b[?2004h\x1b[H\x1b[2J' + body.join('\r\n') +
    '\x1b[' + cursorRow + ';' + cursorColumn + 'H')
}

function receive(data: string): void {
  pending += data
  while (pending) {
    if (pending.startsWith(startPaste)) {
      const end = pending.indexOf(endPaste, startPaste.length)
      if (end === -1) return
      draft = pending.slice(startPaste.length, end)
      pending = pending.slice(end + endPaste.length)
      paint()
      continue
    }
    if (pending !== '\x1b' && startPaste.startsWith(pending)) return
    const key = pending[0]
    pending = pending.slice(1)
    if (key === '\r') {
      enters += 1
      const text = draft
      draft = ''
      submit(text)
    } else if (key === '\x1b') {
      if (working) finish(true)
    } else {
      draft += key
    }
    paint()
  }
}

process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
process.stdin.on('data', receive)
if (trustDialog) process.once('SIGUSR2', () => { trustDialog = false; paint() })
paint()
hook('SessionStart')

export {}
