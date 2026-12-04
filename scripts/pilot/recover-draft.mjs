#!/opt/homebrew/bin/node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { cubeRuntimes, openHist } from '../../packages/cube/src/index.ts';
import { openStore } from '../../packages/cube-hist/src/store.ts';
import { OrchestrationDb, connectStructuredMail, sessionMailTaker } from '../../packages/orch-core/dist/index.js';
import { cubeMailTransport } from '../../packages/orch-delivery/index.mjs';
import { DaemonClient, getDaemonSocketPath, getDaemonTokenPath } from '../../packages/pty-holder/dist/index.js';
import { classifyAgyScreen } from '../../packages/tui-runtime-agy/src/agy/screen.ts';
import { decodeAgyEntry } from '../../packages/tui-runtime-agy/src/agy/profile.ts';
import { project, workspace, limits } from './config.mjs';

const [messageId, inputId] = process.argv.slice(2);
if (!messageId?.startsWith('pilot-receipt:') || !/^[a-f0-9-]{36}$/.test(inputId ?? ''))
  throw new Error('Usage: recover-draft.mjs <stalled Pilot Worker receipt ID> <original input ID>');
const root = join(workspace, '.pilot');
const eventsPath = join(root, 'events.jsonl');
const readEvents = () => readFileSync(eventsPath, 'utf8').trim().split('\n').map(JSON.parse);
const events = readEvents();
const start = events.find(event => event.label === 'app.start');
const binding = events.find(event => event.label === 'role.ready' && event.role === 'leader').key;
const { runtimeDir, runId, deadline } = start;
const log = (event, detail = {}) => {
  const record = { at: new Date().toISOString(), event, messageId, inputId, ...detail };
  writeFileSync(join(root, 'delivery-recovery.jsonl'), JSON.stringify(record) + '\n', { flag: 'a', mode: 0o600 });
  console.log(JSON.stringify(record));
};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function requireProof(condition, message) {
  if (!condition) throw new Error(message);
}
const orchPath = join(root, 'orch.sqlite');
const reader = new DatabaseSync(orchPath, { readOnly: true });
const parked = reader.prepare('SELECT * FROM structured_mail_sends WHERE message_id = ?').get(messageId);
reader.close();
requireProof(parked?.operation_id === inputId && parked.mailbox_handle === 'run:' + runId &&
  parked.session_id === JSON.stringify([binding.runtime, binding.nativeId]), 'Original delivery hold is unavailable');
const frozen = JSON.parse(parked.binding);
const primaryHistory = openHist(join(root, 'hist.sqlite'), { readOnly: true });
const records = [...primaryHistory.read({ key: binding })].filter(row => row.source === 'oar-record');
primaryHistory.close();
const inputRow = records.find(row => row.body.body?.type === 'tui/input-frozen' &&
  row.body.body.native?.evidence?.inputId === inputId);
const proof = inputRow?.body.body.native.evidence;
const write = records.findLast(row => row.body.body?.type === 'tui/input' &&
  row.body.body.native?.evidence?.inputId === inputId)?.body.body.native.evidence.write;
requireProof(proof && proof.digest === digest(frozen.prompt) && write?.paste.outcome === 'full' &&
  write.submit.outcome === 'zero' && write.submit.reason === 'submit_preflight_failed', 'Submit-only recovery is not proven');
const expected = [proof.marker, ...frozen.prompt.split('\n')];
const expectedBytes = Buffer.from(expected.join('\n'));
requireProof(expected.every(line => line === line.trimEnd()), 'Rendered draft cannot prove trailing whitespace');

const client = new DaemonClient({ socketPath: getDaemonSocketPath(runtimeDir), tokenPath: getDaemonTokenPath(runtimeDir) });
const shutdown = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => shutdown.abort());
let recoveryStore, extraHistory, secondary, stopMail, core, watchMail;
try {
  await client.ensureConnected();
  let pane;
  const take = sessionId => client.request('getSnapshot', { sessionId, scrollbackRows: 0, visibleProjection: true });
  for (const candidate of (await client.request('listSessions')).sessions) {
    const { agent } = await take(candidate.sessionId);
    if (agent?.binding?.nativeId === binding.nativeId) { pane = candidate; break; }
  }
  requireProof(pane?.isAlive && pane.cwd === workspace && pane.pid !== 26721, 'Unexpected native session');
  const attached = await client.request('createOrAttach', {
    sessionId: pane.sessionId, attachOnly: true, cols: 240, rows: 30,
  });
  requireProof(!attached.isNew && attached.pid === pane.pid, 'Attachment replaced the native session');
  const prove = async () => {
    const { agent, snapshot } = await take(pane.sessionId);
    const lines = snapshot.visibleProjection.lines;
    const rootLine = lines.findIndex(line => line.startsWith('> ' + proof.marker));
    const current = agent.snapshots.at(-1);
    const transcript = realpathSync(agent.path);
    const visible = lines.slice(rootLine, rootLine + expected.length);
    const bytes = Buffer.from(visible.map(line => line.slice(2).trimEnd()).join('\n'));
    requireProof(agent.binding.nativeId === binding.nativeId && agent.binding.profile === 'agy' &&
      current.state === 'idle' && current.turn === proof.snapshot.turn && classifyAgyScreen(lines).kind === 'composer',
      'Native composer fence changed');
    requireProof(rootLine >= 0 && visible[0].startsWith('> ') && visible.slice(1).every(line => line.startsWith('  ')) &&
      /^─{8}/.test(lines[rootLine + expected.length] ?? '') && bytes.equals(expectedBytes),
      'Exact draft bytes cannot be proven');
    requireProof(transcript.startsWith(runtimeDir + '/'), 'Transcript escaped the Pilot runtime');
    const data = readFileSync(transcript);
    requireProof(data.length === proof.watermark.end && !data.includes(inputId), 'Native transcript advanced before recovery');
    return { agent, snapshot, transcript, offset: data.length };
  };

  const first = await prove();
  recoveryStore = openStore(join(root, 'recovered-draft-hist.sqlite'), false);
  const append = detail => recoveryStore.append(binding, new Date().toISOString(), [{
    source: 'native-pointer', body: { inputId, messageId, path: first.transcript, ...detail },
  }]);
  const claim = { inputId, byteLength: expectedBytes.length, sha256: digest(expectedBytes), cursor: inputRow.cursor };
  writeFileSync(join(root, 'draft-submit-' + inputId + '.json'), JSON.stringify(claim) + '\n', { flag: 'wx', mode: 0o600 });
  const before = await prove();
  requireProof(before.snapshot.outputSequence === first.snapshot.outputSequence && Date.now() < deadline, 'Composer output fence moved');
  append({ action: 'verified-submit-intent', offset: first.offset, ...claim });
  log('verified-draft', claim);
  await client.request('write', {
    sessionId: pane.sessionId, data: before.snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[13u' : '\r',
  });
  append({ action: 'owner-submit-ack', offset: first.offset });
  log('submit-ack');

  let completed;
  while (!shutdown.signal.aborted && Date.now() < deadline && !existsSync(join(root, 'final.json'))) {
    const { agent } = await take(pane.sessionId);
    const bytes = readFileSync(first.transcript);
    const tail = bytes.subarray(first.offset).toString();
    const rows = tail.trimEnd().split('\n').filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const position = proof.watermark;
    const inputs = rows.map(row => decodeAgyEntry(row, position, agent.binding)).filter(entry => entry?.kind === 'input');
    if (inputs.length > 1 || (inputs.length === 1 && inputs[0].text !== expectedBytes.toString()))
      throw new Error('Native transcript root does not match the submitted draft');
    if (inputs.length === 1 && agent.snapshots.at(-1)?.state === 'idle' && agent.snapshots.at(-1)?.turn > proof.snapshot.turn) {
      const end = agent.snapshots.findLast(snap => snap.agy?.terminal?.inputStep === inputs[0].sequence);
      if (end?.agy.terminal.kind === 'completed') {
        completed = { start: inputs[0], end, offset: bytes.length };
        break;
      }
    }
    await delay(200);
  }
  requireProof(completed, 'Native completion did not reconcile');
  append({ action: 'native-turn-completed', offset: completed.offset, startStep: completed.start.sequence,
    endStep: completed.end.agy.terminal.finalStep });
  log('native-turn-completed', { startStep: completed.start.sequence, endStep: completed.end.agy.terminal.finalStep });
  core = new OrchestrationDb(orchPath);
  const message = core.getMessageById(messageId);
  core.transaction(() => {
    requireProof(core.getStructuredMailSend(parked.mailbox_handle, messageId)?.operation_id === inputId,
      'Original structured delivery changed during recovery');
    for (const type of ['mail.received', 'turn.started', 'turn.completed']) core.events.append({
      eventId: JSON.stringify([type, messageId, inputId]), type, objectId: messageId, runId,
      dispatchId: message.sender_dispatch_id, attemptId: inputId, openId: binding.openId,
      to: { runtime: binding.runtime, nativeId: binding.nativeId },
      at: type === 'turn.completed' ? Date.now() : completed.start.observedAt ?? Date.now(),
      ...(type === 'turn.completed' && { status: 'completed' }),
      evidence: { openId: binding.openId, inputId, histPath: join(root, 'recovered-draft-hist.sqlite'),
        nativeStartStep: completed.start.sequence, nativeEndStep: completed.end.agy.terminal.finalStep },
    });
    requireProof(core.retireStructuredMailSend(parked, { read: true, taker: sessionMailTaker(parked.session_id) }),
      'Original delivery hold was not released');
  });

  // The original OAR open still contains its immutable zero-submit observation.
  // Reopen observation for normal mailbox delivery, retaining the native session
  // and the app's original Leader/card identity. The old holder stays live.
  extraHistory = openHist(join(root, 'recovery-mail-hist.sqlite'));
  const cube = cubeRuntimes({ history: extraHistory, tui: () => ({ runtimeDir, agent: 'agy' }) });
  let key;
  const off = cube.onSession(extraHistory, observed => { key = observed; return () => {}; });
  const runtime = cube.require('tui');
  try {
    secondary = await runtime.session(await runtime.installation(), { cwd: workspace, resume: binding.nativeId });
  } finally { off(); }
  requireProof(key.nativeId === binding.nativeId, 'Mailbox reopened a different native session');
  const channel = cubeMailTransport(extraHistory, { key, session: secondary }, 45_000);
  let admissions = 0;
  stopMail = connectStructuredMail(core, {
    ...channel,
    async watch(wake, signal) {
      watchMail = watch(root, (_event, file) => {
        if (file === 'orch.sqlite-wal') wake();
      });
      try { await channel.watch(wake, signal); }
      finally { watchMail.close(); }
    },
  }, { format(prompt, nextInputId, next) {
    const used = (start.used?.agy ?? 0) + readEvents().filter(e => e.label === 'turn.admitted' && e.runtime === 'agy').length;
    requireProof(Date.now() < deadline && used + admissions < limits.agy, 'Pilot agy budget exhausted');
    admissions++;
    log('mail-admitted', { nextInputId, nextMessageId: next.id, project });
    return prompt;
  }, onError(error) { log('mail-error', { reason: String(error.message).slice(0, 200) }); } });
  log('mailbox-observation-resumed', { newOpenId: key.openId });
  while (!shutdown.signal.aborted && Date.now() < deadline && !existsSync(join(root, 'final.json'))) await delay(500);
} finally {
  await stopMail?.();
  await secondary?.dispose().catch(() => {});
  extraHistory?.close();
  core?.close();
  recoveryStore?.close();
  client.disconnect();
}
