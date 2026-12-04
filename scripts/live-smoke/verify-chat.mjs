import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openHist } from '../../packages/cube/src/index.ts';
import { createCubeState } from '../../packages/cube-state/src/index.ts';
import { initialSessionView, reduceSessionView } from '../../packages/cube/node_modules/@botiverse/oar/dist/observe/index.js';

const runDir = process.argv[2];
const runtime = process.argv[3];
const display = JSON.parse(readFileSync(join(runDir, 'display.json'), 'utf8'));
const hist = openHist(join(runDir, 'hist.sqlite'), { readOnly: true });
const app = createCubeState(hist);
const prompts = ['Reply only CHATOK.', 'Count from 1 to 500.'];
try {
  await app.ready;
  const configs = hist.sessions().filter(session => session.key.runtime === runtime);
  const key = configs[0]?.key;
  if (!key) throw new Error('chat_hist_missing');
  const rows = [...hist.read({ key })];
  const records = rows.filter(row => row.source === 'oar-record').map(row => row.body);
  const root = (item) => item.sessionId === key.nativeId && item.agentPath.length === 0;
  const events = rows.filter(row => row.source === 'oar-event' && root(row.body)).map(row => row.body);
  const submitted = events.filter(event => event.kind === 'turn_started').map(event => event.input);
  const outcomes = events.filter(event => event.kind === 'turn_ended').map(event => event.outcome.kind);
  const abortRequest = records.find(row => root(row) && row.kind === 'request' && row.body.kind === 'abort');
  const abortAccepted = Boolean(abortRequest && records.some(row =>
    row.kind === 'response' && row.requestId === abortRequest.id && row.body.kind === 'accepted'));
  const view = records.reduce((view, row) => reduceSessionView(view, row), initialSessionView(key.nativeId));
  const flat = view.messages.flatMap(message => {
    if (message.kind === 'input') return [message.input.input];
    if (message.kind !== 'turn') return [];
    return [
      ...message.sections.flatMap(section => section.parts.filter(part => part.kind === 'text').map(part => part.text.trim())),
      ...(message.outcome?.kind === 'aborted' ? ['Interrupted'] : []),
    ];
  });
  const rawChatText = events.filter(event => event.kind === 'text_delta').map(event => event.text).join('');
  const shown = display.secondScreen ?? display.lastScreen ?? [];
  const expect = [prompts[0], 'CHATOK', prompts[1], 'Interrupted'];
  const inOrder = (lines, values) => {
    let next = 0;
    for (const value of lines) if (value === values[next]) next++;
    return next === values.length;
  };
  const state = app.get(key);
  const evidence = {
    prompts: submitted.length,
    expectedPrompts: JSON.stringify(submitted) === JSON.stringify(prompts),
    outcomes,
    abortAccepted,
    responseObserved: rawChatText.includes('CHATOK'),
    expectedOrderInView: inOrder(flat, expect),
    expectedOrderOnScreen: inOrder(shown, expect),
    uiHistoryMatch: inOrder(flat, expect) && inOrder(shown, expect),
    state: { status: state.status, outcome: state.lastTurnOutcome?.kind, gap: !!state.gap,
      converged: !state.currentTurn && state.cursor === configs[0].lastCursor,
    },
    rows: rows.length, sessions: configs.length,
    contiguous: rows.every((row, index) => row.cursor === index + 1),
  };
  console.log(JSON.stringify({ label: 'chat.history', ...evidence }));
  assert.ok(display.openedIdle && display.secondWorking && display.escapeSent && display.finalIdle);
  assert.equal(display.cliExit, 0);
  assert.deepEqual(outcomes, ['completed', 'aborted']);
  assert.equal(evidence.sessions, 1);
  assert.ok(evidence.expectedPrompts && evidence.abortAccepted && evidence.responseObserved &&
    evidence.uiHistoryMatch && evidence.contiguous && evidence.state.converged && !evidence.state.gap);
  assert.equal(evidence.state.status, 'exited');
  assert.equal(evidence.state.outcome, 'aborted');
  console.log(JSON.stringify({ label: 'chat.two-turns', result: 'PASS' }));
} finally {
  await app.close();
  hist.close();
}
