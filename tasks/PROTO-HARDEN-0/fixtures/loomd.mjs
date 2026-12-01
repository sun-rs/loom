import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAgentState } from '../../../lib/agent-state/index.mjs';
import { readReply } from '../../../lib/agent-state/transcript.mjs';
import { agentStateDirectory } from '../../../daemon/agent-status.mjs';
import { main } from '../../../daemon/main.mjs';
import { eventPath } from '../../../daemon/io.mjs';
import { deliveryId } from '../../../inbox/message.mjs';
import { realHc } from './real-hc.mjs';

const project = process.argv[2];
const idleScreens = Object.fromEntries(Object.entries({ codex: 'codex-idle', claude: 'claude-idle', agy: 'agy-idle-good' })
  .map(([provider, path]) => [provider, readFileSync(new URL(`../../TUI-REL-0/fixtures/${path}.txt`, import.meta.url), 'utf8')]));
const persist = join(project, 'panes.json');
const readPanes = () => JSON.parse(readFileSync(persist, 'utf8'));
const putPanes = panes => writeFileSync(persist, JSON.stringify(panes));
function get(addr) {
  return readPanes().find(pane => pane.address === addr);
}

const table = createAgentState({ directory: agentStateDirectory(project), hc: false });
const agentState = {
  ...table,
  hcOnline: () => true,
  lookup(address) {
    if (address.startsWith('oar:')) return table.lookup(address);
    const pane = get(address);
    if (pane) return { address, loomAddr: pane.loom, pid: pane.pid, created: pane.created_ms,
      cli: pane.provider, state: pane.status.state, turn: pane.turn, seq: pane.turn,
      kind: pane.status.kind, since: pane.status_ms, observedAt: pane.status_ms,
      turnFrame: pane.turnFrame, closed: pane.state !== 'live' };
  },
  readReply(address, criteria) {
    const pane = get(address);
    return pane?.transcript && readReply(pane.provider, pane.transcript, criteria);
  },
};

const fixtureHc = {
  agentState,
  async openPane(job, row) {
    const panes = readPanes();
    const terminal = { address: 't' + (panes.length + 1), loom: row.addr, sessionId: randomUUID(), state: 'live',
      created_ms: Date.now(), status_ms: Date.now(), turn: 0, pid: 200 + panes.length,
      cwd: row.cwd, provider: row.cli, status: { state: 'idle' } };
    terminal.transcript = row.cli === 'claude' ? join(project, 'projects', 'fixture', terminal.sessionId + '.jsonl') :
      join(project, 'rollout-' + terminal.sessionId + '.jsonl');
    mkdirSync(dirname(terminal.transcript), { recursive: true });
    writeFileSync(terminal.transcript, '');
    panes.push(terminal);
    putPanes(panes);
    appendFileSync(eventPath(project, row.addr), JSON.stringify({ cwd: project, session_id: terminal.sessionId,
      transcript_path: terminal.transcript, receivedAt: terminal.created_ms, hook_event_name: 'SessionStart' }) + '\n', { flush: true });
    return { terminal };
  },
  async getPane(job, row) { return row.pane ? get(row.pane) : readPanes().find(pane => pane.loom === row.addr); },
  async callHc(command, addr, ...args) {
    const panes = readPanes();
    const terminal = panes.find(pane => pane.address === addr);
    if (!terminal) throw Object.assign(new Error('No such fixture pane'), { kind: 'not_found' });
    if (command === 'get') return terminal;
    if (command === 'read') return { text: terminal.frame ?? idleScreens[terminal.provider], complete: true, how: 'screen' };
    if (command === 'kill') {
      terminal.state = 'finished';
      terminal.finished_ms = Date.now();
      putPanes(panes);
      return terminal;
    }
    if (command !== 'send') throw new Error('Unexpected hc fixture command: ' + command);
    const [text] = args;
    const id = deliveryId(text);
    const body = text.split('\n').slice(1).join('\n').replace(/\n\n\[agent-delivery:[0-9a-f-]{36}\]$/, '');
    const turn = ++terminal.turn;
    const at = Date.now();
    const common = { receivedAt: at, cwd: project, session_id: terminal.sessionId, turn_id: String(turn) };
    const start = { ...common, hook_event_name: 'UserPromptSubmit', ...(body === 'NO MARKER' ? {} : { deliveryId: id }) };
    const final = { ...common, hook_event_name: 'Stop', last_assistant_message: 'OK ' + body };
    const path = eventPath(project, terminal.loom);
    appendFileSync(join(project, 'native-deliveries.jsonl'), JSON.stringify({ backend: 'tui', session: terminal.sessionId, text }) + '\n', { flush: true });
    appendFileSync(path, JSON.stringify(start) + '\n' + JSON.stringify(final) + '\n', { flush: true });
    const typed = body === 'NO MARKER' ? body : text;
    const answer = 'OK ' + body;
    const transcript = terminal.provider === 'claude' ? [
      { type: 'user', uuid: String(turn), message: { content: typed } },
      { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } },
    ] : [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: String(turn) } },
      { type: 'event_msg', payload: { type: 'user_message', message: typed } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: String(turn), last_agent_message: answer } },
    ];
    appendFileSync(terminal.transcript, transcript.map(row => JSON.stringify({ ...row, timestamp: at }) + '\n').join(''), { flush: true });
    terminal.status_ms = at;
    terminal.status = { state: 'done' };
    terminal.turnFrame = { turn, seq: turn, at };
    putPanes(panes);
    return { address: addr, started: true, turn: turn - 1 };
  },
};

await main(['--project', project], { pollInterval: process.env.LOOM_REAL_HC ? 100 : 2,
  sessionOptions: process.env.LOOM_REAL_HC ? realHc : fixtureHc,
  ...(process.env.LOOM_TEST_WATCH_MS && { watchOptions: { busyMs: Number(process.env.LOOM_TEST_WATCH_MS) } }) });
