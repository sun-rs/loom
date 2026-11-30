import assert from 'node:assert/strict';
import { execFile, mkdtempSync } from '../fixtures/test-process.mjs';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { relay as waveRelay } from '../relay/project.mjs';
import { inbox, receipt } from './engine.mjs';
import { conclusoryReply, deliveryId, payloadDigest, wireText } from './message.mjs';
import { lookup, publish } from './store.mjs';
import { inputPlan, nativeDelivery, tui } from './tui.mjs';
import { oarDelivery } from '../daemon/oar.mjs';
import { bindTuiSession } from '../tui/index.mjs';
import { providers } from '../tui/providers.mjs';
import { hcStatus } from '../adapters/hc-status.mjs';

const exec = promisify(execFile);
const tuiSamples = file => readFileSync(new URL('../tasks/TUI-REL-0/fixtures/' + file + '.txt', import.meta.url), 'utf8');
const screens = {
  codex: { idle: tuiSamples('codex-idle'), busy: tuiSamples('codex-busy-local') },
  claude: { idle: tuiSamples('claude-idle'), busy: tuiSamples('claude-busy-early') },
  agy: { idle: tuiSamples('agy-idle-good'), busy: tuiSamples('agy-clean-busy') },
};

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'loom-inbox-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const eventDir = join(root, '.project/relay/events');
  mkdirSync(eventDir, { recursive: true });
  const sends = [];
  const keys = [];
  const terminals = new Map();
  let refuse;
  const call = async (command, addr, ...args) => {
    if (command === 'get') return structuredClone(terminals.get(addr));
    if (command === 'read') {
      const term = terminals.get(addr);
      const mode = term.status.state === 'working' ? 'busy' : 'idle';
      return { text: term.frame ?? screens[term.argv[0]][mode], complete: term.complete !== false, how: 'screen' };
    }
    if (command === 'keys') return keys.push([addr, ...args]);
    if (command === 'send') {
      if (refuse === 'status_mismatch') throw Object.assign(new Error(refuse), { kind: refuse });
      sends.push([addr, ...args]);
      if (refuse) throw new Error(refuse);
      return;
    }
    assert.fail(command);
  };
  const transport = tui(root, call, (message, snapshot) => call('send', message.target.addr,
    wireText(message.id, message.text), ...(snapshot.terminal.status?.state === 'idle' ? ['--if', 'idle'] : [])));
  const reopen = () => inbox(root, transport, () => {});
  const terminal = (addr, provider = 'codex', state = 'working', startup = true) => {
    const cwd = join(root, addr);
    mkdirSync(cwd);
    const result = {
      address: addr, cwd, argv: [provider], created_ms: 1000, state: 'live', turn: 0,
      status_ms: 2000, status: { state },
    };
    terminals.set(addr, result);
    if (startup) event(result, 'SessionStart');
    return result;
  };
  const event = (term, name, turn_id, fields = {}) => {
    const provider = term.argv[0];
    const ids = provider === 'agy' ? { conversationId: term.address } : { session_id: term.address, turn_id };
    appendFileSync(join(eventDir, `${term.address}.jsonl`), JSON.stringify({
      cwd: term.cwd, receivedAt: Date.now(), hook_event_name: name, ...ids, ...fields,
    }) + '\n');
  };
  const submit = async (term, requestedMode = 'queue', from, fields) => {
    const { binding, observation } = await transport.resolve(term.address);
    const { mode } = inputPlan(binding.provider, requestedMode);
    const message = {
      id: randomUUID(), phase: 'queued', createdAt: Date.now(), text: 'identical input', target: binding,
      requestedMode, mode, active: observation.active, barrier: mode === 'queue' ? observation.active : undefined,
      from: from ? (await transport.resolve(from.address)).binding : undefined,
      ...fields,
    };
    publish(root, message);
    return message.id;
  };
  return {
    root, call, sends, keys, terminal, event, submit, reopen, lookup: id => lookup(root, id),
    refuse: kind => { refuse = kind; },
  };
}

test('a native submission still reconciles when the wrapper withheld Enter', () => {
  const id = randomUUID();
  const sessionId = randomUUID();
  const observation = {
    provider: 'claude', book: new Map([[id, { hostReceipt: { accepted: false } }]]),
    tui: { bookPath: 'fixture' },
    events: [{ hook_event_name: 'UserPromptSubmit', session_id: sessionId, receivedAt: 2000,
      prompt: wireText(id, 'manually submitted draft') }],
  };
  assert.equal(nativeDelivery({ id, attemptAt: 1000 }, observation).sessionId, sessionId);
});

test('a persisted holder short-write refusal surfaces the byte range after reopening the inbox', async t => {
  const f = fixture(t);
  const pane = f.terminal('t1', 'claude', 'idle');
  const id = await f.submit(pane, 'queue', undefined, { phase: 'sending', attemptAt: 1100 });
  const failure = { id, written: 1022, total: 2191, reason: 'INPUT_CHANGED' };
  const store = inbox(f.root, {
    inspect: async () => ({ terminal: pane, state: 'draft-held', writeEvidence: { failedPartialWrite: failure } }),
    nativeDelivery: () => assert.fail('An explicitly failed partial write cannot be confirmed'),
  }, () => {});
  await store.step();
  const delivery = receipt(f.lookup(id));
  assert.equal(delivery.status, 'refused');
  assert.equal(delivery.issue, 'holder-partial-write');
  assert.deepEqual(delivery.partialWrite, { written: 1022, total: 2191, reason: 'INPUT_CHANGED' });
});

test('a Claude background Stop leaves the delivery open until the original task notification concludes', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'claude', 'idle');
  const from = f.terminal('t2', 'codex', 'idle');
  const at = Date.now() - 10_000;
  const id = await f.submit(target, 'queue', from, { phase: 'sending', attemptAt: at, expectReply: true });
  const path = join(target.cwd, 't1.jsonl');
  const append = (offset, type, fields) => appendFileSync(path, JSON.stringify({
    sessionId: 't1', cwd: target.cwd, timestamp: new Date(at + offset).toISOString(), type, ...fields,
  }) + '\n');
  const hook = (offset, name, turn, fields = {}) => f.event(target, name, turn,
    { ...fields, receivedAt: at + offset, transcript_path: path });
  const prompt = wireText(id, 'Run the checks');
  append(10, 'user', { uuid: 'original', message: { content: prompt } });
  append(20, 'assistant', { uuid: 'launch', message: { content: [
    { type: 'tool_use', id: 'tool-use-1', name: 'Bash', input: { run_in_background: true } },
  ] } });
  append(25, 'user', { toolUseResult: { backgroundTaskId: 'task-1' },
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool-use-1', content: 'Background task' }] } });
  append(30, 'assistant', { uuid: 'waiting', message: { content: '收到，继续等待', stop_reason: 'end_turn' } });
  append(40, 'system', { subtype: 'turn_duration' });
  hook(11, 'UserPromptSubmit', 'first-hook', { prompt });
  hook(39, 'Stop', 'first-hook', { last_assistant_message: '收到，继续等待' });
  await f.reopen().step();
  assert.equal(f.lookup(id).phase, 'received');
  assert.equal(f.lookup(id).completion, undefined);
  const notification = '<task-notification><task-id>task-1</task-id><tool-use-id>tool-use-1</tool-use-id><status>completed</status></task-notification>';
  append(100, 'user', { uuid: 'notification', message: { content: notification } });
  append(110, 'assistant', { uuid: 'conclusion', message: { content: 'PASS checks complete', stop_reason: 'end_turn' } });
  append(120, 'system', { subtype: 'turn_duration' });
  hook(101, 'UserPromptSubmit', 'task-hook', { prompt: notification });
  hook(119, 'Stop', 'task-hook', { last_assistant_message: 'PASS checks complete' });
  await f.reopen().step();
  await f.reopen().step();
  assert.equal(f.lookup(id).received.turnId, 'first-hook');
  assert.equal(f.lookup(id).completion.nativeTurnId, 'notification');
  assert.deepEqual(f.reopen().messages.filter(message => message.replyTo === id)
    .map(message => message.text.split('\n').at(-1)), ['PASS checks complete']);
});

test('automatic replies require a conclusion and honour an explicit NOREPLY', () => {
  for (const text of ['收到，继续等待', '核对一致，无需回复本条', '报到内容一致，我不另发消息', 'NOREPLY\nPASS']) {
    assert.equal(conclusoryReply(text), false);
    assert.equal(conclusoryReply(text, true), false);
  }
  for (const tag of ['DONE', 'BLOCKED', 'FAILED', 'PASS', 'REJECT', 'APPROVE']) assert.equal(conclusoryReply(`**${tag}**`), true);
  assert.equal(conclusoryReply('合入批准，SHA 已核对'), false);
  assert.equal(conclusoryReply('合入批准，SHA 已核对', true), true);
  assert.equal(conclusoryReply('I am still gathering evidence.', true), false);
  assert.equal(conclusoryReply('收到材料。\n\n**REJECT** 候选未过'), true);
  assert.equal(conclusoryReply('Example:\n```text\nREJECT example\n```'), false);
  assert.equal(conclusoryReply('收到材料。\n\n**NOREPLY**\n\nPASS'), false);
});

test('an automatic delivery keeps its inline module byte-for-byte on a refused attempt', async t => {
  const f = fixture(t);
  const pane = f.terminal('t1', 'codex', 'idle');
  const id = await f.submit(pane, 'queue', undefined, { replyKey: 'gate-reply' });
  const deliveryAppendix = '[loom-skill:reject-routing]\n' + '核对原件。'.repeat(50);
  let decorations = 0;
  const options = { decorate: () => {
    decorations++;
    return { deliveryAppendix, skillModules: ['reject-routing'] };
  } };
  f.refuse('status_mismatch');
  await f.reopen().step(undefined, options);
  const before = f.lookup(id).wireBody;
  assert.ok(before.endsWith(deliveryAppendix));
  f.refuse();
  await f.reopen().step(undefined, options);
  assert.equal(decorations, 1);
  assert.equal(f.lookup(id).wireBody, before);
  assert.equal(f.sends[0][1], wireText(id, before));
});

test('both pilot gate verdicts relay once via hook Stop, Claude transcript and OAR turn-end', async t => {
  const fixtures = JSON.parse(readFileSync(new URL('../tasks/RELAY-GATE-1/pilot-verdicts.json', import.meta.url), 'utf8'));
  for (const source of ['hook', 'transcript', 'OAR']) {
    for (const { body, id } of fixtures) await t.test(`${source} ${id.slice(0, 8)}`, async t => {
      const f = fixture(t);
      const at = Date.now() - 1000;
      const target = f.terminal('t1', source === 'transcript' ? 'claude' : 'codex', 'idle');
      const sender = f.terminal('t2', 'codex', 'idle');
      const request = await f.submit(target, 'queue', sender, { id, phase: 'sending', attemptAt: at,
        expectReply: true, gatePacket: '/fixture/gate.md' });
      let reopen = f.reopen;
      if (source === 'OAR') {
        const event = { type: 'turn-end', at: at + 10, sessionId: 'native', turnId: 'gate', streamId: 'stream',
          inputIds: [request], outcome: { kind: 'completed' }, finalReply: body };
        reopen = () => inbox(f.root, { nativeDelivery: oarDelivery,
          inspect: async () => ({ state: 'unknown', terminal: { turn: 1 }, events: [event] }) });
      } else if (source === 'transcript') {
        const path = join(target.cwd, 't1.jsonl');
        const prompt = wireText(request, 'Read gate packet');
        const rows = [{ type: 'user', uuid: 'gate', message: { content: prompt } },
          { type: 'assistant', uuid: 'final', message: { content: body, stop_reason: 'end_turn' } },
          { type: 'system', subtype: 'turn_duration' }];
        writeFileSync(path, rows.map((row, i) => JSON.stringify({ ...row, cwd: target.cwd, sessionId: 't1',
          timestamp: new Date(at + i + 10).toISOString() }) + '\n').join(''));
        f.event(target, 'UserPromptSubmit', 'gate-hook', { prompt, transcript_path: path, receivedAt: at + 10 });
      } else {
        f.event(target, 'UserPromptSubmit', 'gate', { deliveryId: request });
        f.event(target, 'Stop', 'gate', { last_assistant_message: body });
      }
      await reopen().step();
      await reopen().step();
      const replies = reopen().messages.filter(message => message.replyTo === request);
      assert.equal(replies.length, 1);
      const [preface, verdict] = body.split('\n\n');
      assert.equal(replies[0].text, `Loom reply from t1 (${request})\n\n${verdict}\n\n${preface}`);
      assert.equal(f.lookup(request).completion.body, body);
      if (source === 'transcript') assert.equal(f.lookup(request).completion.source, 'claude transcript turn_duration');
    });
  }
});

test('gate acknowledgements and explicit NOREPLY are recorded without an automatic wake', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'codex', 'idle');
  const sender = f.terminal('t2', 'codex', 'idle');
  for (const [body, reason] of [['收到，继续等待', 'acknowledgement'], ['已收到门禁材料。', 'acknowledgement'],
    ['**NOREPLY**', 'noreply']]) {
    const id = await f.submit(target, 'queue', sender, { phase: 'sending', attemptAt: Date.now() - 1000,
      expectReply: true, gatePacket: '/fixture/gate.md' });
    f.event(target, 'UserPromptSubmit', id, { deliveryId: id });
    f.event(target, 'Stop', id, { last_assistant_message: body });
    await f.reopen().step();
    assert.deepEqual(receipt(f.lookup(id)).relay, { status: 'suppressed', reason });
    assert.equal(f.reopen().messages.some(message => message.replyTo === id), false);
  }
});

for (const provider of ['agy', 'claude']) test(`invariant [egress] a bound ${provider} gate Stop relays its verdict before the transcript flushes`, async t => {
  const f = fixture(t);
  const target = f.terminal('t1', provider, 'idle');
  const sender = f.terminal('t2', 'codex', 'idle');
  const at = Date.now() - 1000;
  const id = await f.submit(target, 'queue', sender, { phase: 'sending', attemptAt: at,
    expectReply: true, gatePacket: '/fixture/gate.md' });
  if (provider === 'agy') {
    f.event(target, 'PreInvocation', undefined, { receivedAt: at + 1, deliveryId: id, initialNumSteps: 1 });
    f.event(target, 'Stop', undefined, { receivedAt: at + 2, fullyIdle: true, executionNum: 0, finalReply: 'APPROVE G1' });
  } else {
    f.event(target, 'Stop', undefined, { receivedAt: at + 2, deliveryId: id, last_assistant_message: 'APPROVE G1' });
  }
  await f.reopen().step();
  assert.equal(f.lookup(id).completion.body, 'APPROVE G1');
  assert.equal(f.reopen().messages.filter(message => message.replyTo === id).length, 1);
});

test('a native Claude v3 marker with incomplete user text corrects a prior delivered receipt', async t => {
  const f = fixture(t);
  const id = randomUUID();
  const target = { addr: 't9', backend: 'tui', provider: 'claude', tui: { transport: 'holder-v3' } };
  const transport = { nativeDelivery, inspect: async () => ({ state: 'idle', provider: 'claude', tui: target.tui,
    terminal: { address: target.addr }, events: [{ hook_event_name: 'UserPromptSubmit', session_id: 'native',
      receivedAt: 2000, prompt: wireText(id, 'first half\ufffd') }] }), send: () => assert.fail('Corrupted inputs are not resent') };
  const store = inbox(f.root, transport);
  const old = { id, target, text: 'first half and the complete suffix', createdAt: 900, attemptAt: 1000, phase: 'received',
    received: { at: 2000 }, completion: { body: 'stale response' }, mode: 'queue', requestedMode: 'queue' };
  store.enqueue(old);
  await store.step();
  let changed = f.lookup(id);
  assert.equal(changed.phase, 'corrupted');
  assert.equal(changed.received, undefined);
  assert.equal(changed.completion, undefined);
  assert.equal(receipt(changed).deliveryStatus, 'corrupted');
  assert.notEqual(changed.corruption.expected, changed.corruption.observed);
  await inbox(f.root, transport).step();
  assert.deepEqual(f.lookup(id), changed);
});

test('Claude wrapper from db8b48bc preserves the final payload newline and corrects the old verdict', async t => {
  const capture = JSON.parse(readFileSync(new URL('../tasks/UPGRADE-FAIL-1/claude-receipt.json', import.meta.url)));
  const { id, expected: text, observed: prompt, expectedDigest, legacyDigest } = capture;
  assert.equal(payloadDigest(text), expectedDigest);
  const target = { addr: 't9', backend: 'tui', provider: 'claude', tui: { transport: 'holder-v3' } };
  const at = 2000, sessionId = 'native', turnId = 'turn';
  const events = [{ hook_event_name: 'UserPromptSubmit', session_id: sessionId, turn_id: turnId, receivedAt: at, prompt }];
  const book = new Map([[id, { digest: expectedDigest, confirmation: { at, sessionId, turnId, count: 1, digests: [legacyDigest] } }]]);
  const observation = { state: 'idle', provider: 'claude', tui: target.tui, book, terminal: { address: target.addr }, events };
  const stored = { id, target, text, payloadDigest: expectedDigest, createdAt: 900, attemptAt: 1000,
    mode: 'queue', requestedMode: 'queue' };
  for (const phase of ['sending', 'corrupted']) {
    const f = fixture(t);
    const store = inbox(f.root, { nativeDelivery, inspect: async () => observation, send: () => assert.fail('No re-submission') });
    store.enqueue({ ...stored, phase, ...(phase === 'corrupted' && { issue: 'payload-mismatch',
      corruption: { at, sessionId, turnId, expected: expectedDigest, observed: legacyDigest } }) });
    await store.step();
    const verified = f.lookup(id);
    assert.equal(verified.phase, 'received');
    assert.equal(verified.payloadVerified, true);
    assert.equal(verified.corruption, undefined);
    assert.equal(verified.issue, undefined);
  }
});

test('one agy step can corrupt its first delivery and confirm its complete, independently reserved suffix', async t => {
  const f = fixture(t);
  const { parked } = JSON.parse(readFileSync(new URL('../tasks/PILOT2-FIX-2/agy-receipts.json', import.meta.url)));
  const first = parked.deliveryId;
  const second = parked.urgentId;
  const original = 'Complete first message with the missing suffix';
  const urgent = 'Complete urgent message with trailing whitespace \n';
  const book = new Map([[first, { digest: payloadDigest(original) }], [second, { digest: payloadDigest(urgent) }]]);
  const transcript = join(f.root, 'transcript_full.jsonl');
  writeFileSync(transcript, JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: new Date(2000).toISOString(),
    step_index: parked.nativeStep, content: `<USER_REQUEST>\n${wireText(first, 'Complete first�')}${wireText(second, urgent)}\n</USER_REQUEST>\n` }) + '\n');
  const target = { addr: 't9', backend: 'tui', provider: 'agy', tui: { transport: 'holder-v3' } };
  const native = { provider: 'agy', tui: target.tui, book, terminal: { cwd: f.root }, state: 'idle',
    events: [{ hook_event_name: 'PreInvocation', invocationNum: 0, conversationId: 'native', receivedAt: 2300,
      deliveryId: first, transcriptPath: transcript }] };
  const store = inbox(f.root, { nativeDelivery, inspect: async () => native, send: () => assert.fail('No re-submission') });
  for (const [id, text] of [[first, original], [second, urgent]]) store.enqueue({ id, target, text, phase: id === first ? 'received' : 'sending',
    createdAt: 1000, attemptAt: 2100, mode: 'queue', requestedMode: 'queue',
    ...(id === first && { received: { at: 2300 }, completion: { body: 'stale reply' } }) });
  await store.step();
  assert.equal(f.lookup(first).phase, 'corrupted');
  assert.equal(f.lookup(first).received, undefined);
  assert.equal(f.lookup(second).phase, 'received');
  assert.equal(f.lookup(second).received.sessionId, 'native');
  assert.equal(f.lookup(second).payloadVerified, true);
});

test('repairs both pilot-2 agy batch receipts from the bound native step without resubmitting', async t => {
  const capture = JSON.parse(readFileSync(new URL('../tasks/PILOT2-TOOLS-1/agy-receipt.json', import.meta.url)));
  const { primary, peer, expected, observed, receivedAt } = capture;
  const sessionId = 'native';
  for (const changeBody of [false, true]) {
    const f = fixture(t);
    const transcript = join(f.root, 'transcript_full.jsonl');
    const record = structuredClone(capture.native);
    if (changeBody) record.content = record.content.replace('worker results', 'worker result');
    writeFileSync(transcript, JSON.stringify(record) + '\n');
    const target = { addr: 't9', provider: 'agy', tui: { transport: 'holder-v3' } };
    const observation = { state: 'idle', provider: 'agy', tui: target.tui, terminal: { cwd: f.root },
      events: [{ hook_event_name: 'PreInvocation', invocationNum: 0, conversationId: sessionId,
        receivedAt, deliveryId: primary.id, transcriptPath: transcript }] };
    const transport = { nativeDelivery, inspect: async () => observation, send: () => assert.fail('No resend') };
    const store = inbox(f.root, transport);
    const old = { target, createdAt: receivedAt - 100, mode: 'queue', requestedMode: 'queue', phase: 'corrupted',
      issue: 'payload-mismatch', corruption: { expected, observed, at: receivedAt, sessionId } };
    store.enqueue({ ...old, ...primary, attemptAt: receivedAt - 50, payloadDigest: expected, combinedWaves: [peer.id] });
    store.enqueue({ ...old, ...peer, combinedInto: primary.id });
    await inbox(f.root, transport).step();
    for (const { id } of [primary, peer]) {
      const receipt = f.lookup(id);
      assert.equal(receipt.phase, changeBody ? 'corrupted' : 'received');
      if (!changeBody) assert.equal(receipt.corruption, undefined);
    }
    if (!changeBody) assert.equal(f.lookup(primary.id).payloadVerified, true);
  }
});

test('agy verifies the captured skill separators without accepting other payload changes', async t => {
  const { id, skillModules, wireBody, native, receivedAt: at } = JSON.parse(readFileSync(
    new URL('../tasks/DLV-AGY-1/agy-receipt.json', import.meta.url)));
  const sessionId = 'native';
  const expected = payloadDigest(wireBody);
  const observed = payloadDigest(native.content.split('\n</USER_REQUEST>')[0].slice(`<USER_REQUEST>\n[loom:${id}]\n`.length));
  const target = { addr: 't9', provider: 'agy', tui: { transport: 'holder-v3' } };
  const corruption = { expected, observed, at, sessionId };
  for (const [name, phase, content, modules, accepted, agyWholeLineBreaks] of [
    ['older holder receipt', 'sending', native.content, skillModules, true],
    ['one separator', 'sending', native.content.replace('\n[loom-skill:gate-pack]', '\n\n[loom-skill:gate-pack]'), skillModules, true],
    ['historical receipt', 'corrupted', native.content, skillModules, true],
    ['unbound module quote', 'sending', native.content, [], false],
    ['body blank line lost', 'sending', native.content.replace('\n\nLoom Workers', '\nLoom Workers'), skillModules, false],
    ['body changed', 'sending', native.content.replace('baseline verified', 'baseline verifier'), skillModules, false],
    ['module text truncated', 'corrupted', native.content.replace('触发条件', '触发'), skillModules, false],
    ['new holder separator lost', 'sending', native.content, skillModules, false, true],
  ]) await t.test(name, async t => {
    const f = fixture(t);
    const path = join(f.root, 'transcript_full.jsonl');
    writeFileSync(path, JSON.stringify({ ...native, content }) + '\n');
    const book = new Map([[id, { digest: expected, agyWholeLineBreaks, confirmation: { at, sessionId, digests: [observed] } }]]);
    const observation = { state: 'idle', provider: 'agy', tui: target.tui, book, terminal: { cwd: f.root },
      events: [{ hook_event_name: 'PreInvocation', invocationNum: 0, conversationId: sessionId,
        receivedAt: at, deliveryId: id, transcriptPath: path }] };
    const transport = { nativeDelivery, inspect: async () => observation, send: () => assert.fail('No resend') };
    const store = inbox(f.root, transport);
    store.enqueue({ id, target, text: 'Worker result', wireBody, payloadFrozen: true, payloadDigest: expected,
      skillModules: modules, createdAt: at - 500, attemptAt: at - 500, mode: 'queue', requestedMode: 'queue', phase,
      ...(phase === 'corrupted' && { issue: 'payload-mismatch', corruption }) });
    await inbox(f.root, transport).step();
    const verified = f.lookup(id);
    assert.equal(verified.phase, accepted ? 'received' : 'corrupted');
    assert.equal(verified.payloadVerified, accepted || undefined);
    assert.equal(verified.issue, accepted ? undefined : 'payload-mismatch');
    assert.equal(verified.received?.sessionId, accepted ? sessionId : undefined);
  });
});

test('Claude root transcript completion of a human-submitted delivery releases its FIFO queue', async t => {
  const f = fixture(t);
  const target = f.terminal('t9', 'claude', 'idle', false);
  const sessionId = randomUUID();
  const promptId = randomUUID();
  const path = join(target.cwd, `${sessionId}.jsonl`);
  const hook = (name, fields) => f.event(target, name, undefined, {
    session_id: sessionId, transcript_path: path, ...fields,
  });
  hook('SessionStart');
  const first = await f.submit(target);
  const second = await f.submit(target);
  f.refuse('held draft');
  await f.reopen().step();
  assert.equal(f.lookup(first).issue, 'uncertain');
  f.refuse();
  const at = Date.now();
  const prompt = wireText(first, 'identical input');
  hook('UserPromptSubmit', { prompt_id: promptId, receivedAt: at, prompt });
  const transcript = (offset, row) => appendFileSync(path, JSON.stringify({
    sessionId, cwd: target.cwd, timestamp: new Date(at + offset).toISOString(), ...row,
  }) + '\n');
  transcript(0, { type: 'user', message: { content: prompt } });
  transcript(1, { type: 'assistant', cwd: join(target.cwd, '.project'), message: { id: 'reply', content: 'correlated reply' } });
  transcript(2, { type: 'system', subtype: 'stop_hook_summary' });
  transcript(3, { type: 'system', subtype: 'turn_duration', isSidechain: true });
  transcript(4, { type: 'system', subtype: 'turn_duration', sessionId: randomUUID() });
  await f.reopen().step();
  assert.equal(f.lookup(first).received.turnId, promptId);
  assert.equal(f.lookup(first).completion, undefined);
  assert.deepEqual(f.sends.map(([, input]) => deliveryId(input)), [first]);

  transcript(5, { type: 'system', subtype: 'turn_duration', cwd: join(target.cwd, '.project') });
  await f.reopen().step();
  assert.deepEqual(f.lookup(first).completion, {
    at: at + 5, sessionId, turnId: promptId, body: 'correlated reply', source: 'claude transcript turn_duration',
  });
  assert.deepEqual(f.sends.map(([, input]) => deliveryId(input)), [first, second]);
});

test('an external agy turn settles an incomplete delivered turn and lets queued worker results through', async t => {
  const f = fixture(t);
  const target = f.terminal('t9', 'agy', 'idle');
  const started = Date.now();
  const first = await f.submit(target, 'queue', undefined, {
    startup: true, phase: 'received', attemptAt: started - 1,
    received: { at: started, sessionId: target.address },
  });
  const second = await f.submit(target, 'queue', undefined, { text: 'BLOCKED first worker', waveBatch: true });
  const third = await f.submit(target, 'queue', undefined, { text: 'BLOCKED second worker', waveBatch: true });
  f.event(target, 'PreInvocation', undefined, { receivedAt: started, invocationNum: 0, initialNumSteps: 1, deliveryId: first });
  f.event(target, 'PreInvocation', undefined, { receivedAt: started + 1, invocationNum: 1, initialNumSteps: 12 });
  await f.reopen().step();
  assert.equal(f.lookup(first).completion, undefined);
  assert.equal(f.sends.length, 0);

  f.event(target, 'PreInvocation', undefined, { receivedAt: started + 2, invocationNum: 0, initialNumSteps: 37 });
  f.event(target, 'Stop', undefined, {
    receivedAt: started + 3, fullyIdle: true, executionNum: 0, finalReply: 'external reply',
  });
  await f.reopen().step();
  assert.deepEqual(f.lookup(first).completion, {
    at: started + 2, sessionId: target.address, noReply: true, source: 'agy newer root PreInvocation',
  });
  assert.deepEqual(f.sends.map(([, input]) => deliveryId(input)), [second]);

  const end = Date.now() + 1;
  f.event(target, 'PreInvocation', undefined, { receivedAt: end, invocationNum: 0, initialNumSteps: 40, deliveryId: second });
  f.event(target, 'Stop', undefined, {
    receivedAt: end + 1, fullyIdle: true, executionNum: 1, deliveryId: second, finalReply: 'correlated reply',
  });
  await f.reopen().step();
  assert.equal(f.lookup(second).completion.body, 'correlated reply');
  assert.deepEqual(f.sends.map(([, input]) => deliveryId(input)), [second, third]);
});

test('queued Super messages and interrupts bypass uncertain writes and preserve late reconciliation', async t => {
  const f = fixture(t);
  const target = f.terminal('t9', 'codex', 'idle');
  const previous = await f.submit(target);
  const queued = await f.submit(target);
  f.refuse('transport lost after write');
  await f.reopen().step();
  assert.equal(f.lookup(previous).issue, 'uncertain');
  f.refuse(undefined);

  const urgent = await f.submit(target, 'queue', undefined, { superPriority: true });
  await f.reopen().step();
  assert.deepEqual(f.sends.map(([, input]) => deliveryId(input)), [previous, urgent]);
  assert.equal(f.lookup(queued).phase, 'queued');
  assert.ok(f.lookup(previous).bypassedAt);

  const at = Date.now();
  target.status.state = 'working';
  f.event(target, 'UserPromptSubmit', 'urgent', { deliveryId: urgent, receivedAt: at });
  const interrupt = await f.submit(target, 'interrupt');
  const mail = f.reopen();
  // This test peer has no guarded PTY socket. Observe dispatch through the
  // engine's injected transport and check the original turn binding.
  let stopped;
  const transport = {
    inspect: async () => ({ state: 'busy', active: { turnId: 'urgent' }, terminal: { turn: 1 } }),
    nativeDelivery: message => message.id === urgent ? { at, turnId: 'urgent' } : undefined,
    sameTurn: (a, b) => a.turnId === b.turnId,
    plan: () => ({ stop: ['esc'] }),
    interrupt: async message => { stopped = message.id; },
  };
  assert.equal(mail.messages.find(message => message.id === previous).phase, 'sending');
  await inbox(f.root, transport, () => {}).step();
  assert.equal(stopped, interrupt);
  f.event(target, 'UserPromptSubmit', 'prior', { deliveryId: previous });
  await f.reopen().step();
  assert.equal(receipt(f.lookup(previous)).deliveryStatus, 'delivered');
});

test('durably queues duplicate texts in FIFO order and waits for the matching native end', async t => {
  const f = fixture(t);
  const target = f.terminal('t1');
  f.event(target, 'UserPromptSubmit', 'busy');
  const first = await f.submit(target);
  const second = await f.submit(target);
  const relay = f.reopen();
  await relay.step();
  target.status.state = 'idle';
  target.turn += 1;
  f.event(target, 'Stop', 'stale');
  await relay.step();
  assert.equal(f.sends.length, 0);
  f.event(target, 'Stop', 'busy');
  await f.reopen().step();
  assert.deepEqual(f.sends, [['t1', wireText(first, 'identical input'), '--if', 'idle']]);
  f.event(target, 'UserPromptSubmit', 'first', { deliveryId: first });
  await f.reopen().step();
  assert.equal(receipt(f.lookup(first)).status, 'delivered');
  assert.equal(f.sends.length, 1);
  f.event(target, 'Stop', 'first', { last_assistant_message: 'first reply' });
  await f.reopen().step();
  f.event(target, 'UserPromptSubmit', 'second', { deliveryId: second });
  f.event(target, 'Stop', 'second', { last_assistant_message: 'second reply' });
  await f.reopen().step();
  assert.deepEqual(f.sends.map(([, text]) => deliveryId(text)), [first, second]);
  assert.equal(receipt(f.lookup(second)).status, 'delivered');
});

test('reconciles a lost send acknowledgement from the native marker across restarts', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'codex', 'idle');
  const id = await f.submit(target);
  f.refuse('acknowledgement lost');
  await f.reopen().step();
  assert.equal(receipt(f.lookup(id)).issue, 'uncertain');
  f.refuse();
  await f.reopen().step();
  assert.equal(f.sends.length, 1);
  f.event(target, 'UserPromptSubmit', 'accepted', { deliveryId: id });
  f.event(target, 'Stop', 'accepted', { last_assistant_message: 'recovered reply' });
  await f.reopen().step();
  await f.reopen().step();
  assert.equal(f.sends.length, 1);
  assert.equal(receipt(f.lookup(id)).status, 'delivered');
  assert.equal(f.lookup(id).completion.body, 'recovered reply');
});

test('reconciles one native acknowledgement for a streamed cohort after restart', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'codex', 'idle');
  const streamAt = Date.now();
  const first = await f.submit(target, 'queue', undefined, { streamAt, waveBatch: 'A', text: 'DONE worker A' });
  const second = await f.submit(target, 'queue', undefined, { streamAt, waveBatch: 'B', text: 'FAILED worker B' });
  f.refuse('acknowledgement lost');
  await f.reopen().step();
  assert.equal(f.sends.length, 1);
  assert.match(f.sends[0][1], /DONE worker A.*FAILED worker B/s);
  assert.equal(f.lookup(second).combinedInto, first);
  f.refuse(undefined);
  f.event(target, 'UserPromptSubmit', 'combined', { deliveryId: first });
  f.event(target, 'Stop', 'combined', { last_assistant_message: 'acknowledged both workers' });
  await f.reopen().step();
  assert.equal(f.sends.length, 1);
  assert.equal(f.lookup(first).phase, 'received');
  assert.equal(f.lookup(second).completion.body, 'acknowledged both workers');
});

test('retries after an explicit no-input refusal with the original delivery ID', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'codex', 'idle');
  const id = await f.submit(target);
  f.refuse('status_mismatch');
  await f.reopen().step();
  assert.equal(f.lookup(id).phase, 'queued');
  assert.equal(f.sends.length, 0);
  f.refuse();
  await f.reopen().step();
  assert.deepEqual(f.sends.map(([, text]) => deliveryId(text)), [id]);
});

test('queues TUI steering and routes only the final from the new prompt turn', async t => {
  const f = fixture(t);
  const target = f.terminal('t1');
  const sender = f.terminal('t2', 'agy', 'idle');
  f.event(target, 'UserPromptSubmit', 'original');
  const id = await f.submit(target, 'steer', sender, { expectReply: true });
  await f.reopen().step();
  assert.deepEqual(f.sends, []);
  target.status.state = 'idle';
  f.event(target, 'Stop', 'original', { last_assistant_message: 'prior' });
  await f.reopen().step();
  assert.deepEqual(f.sends, [['t1', wireText(id, 'identical input'), '--if', 'idle']]);
  f.event(target, 'UserPromptSubmit', 'new', { deliveryId: id });
  f.event(target, 'Stop', 'other', { last_assistant_message: 'wrong reply' });
  await f.reopen().step();
  assert.equal(receipt(f.lookup(id)).status, 'delivered');
  assert.equal(receipt(f.lookup(id)).downgraded, true);
  assert.equal(f.sends.length, 1);
  f.event(target, 'Stop', 'new', { last_assistant_message: 'DONE right reply' });
  const relay = f.reopen();
  await relay.step();
  assert.deepEqual(relay.routesForTurn('t1', f.lookup(id).completion), ['t2']);
  await f.reopen().step();
  assert.equal(f.sends.length, 2);
  const [addr, text] = f.sends[1];
  const replyId = deliveryId(text);
  assert.equal(addr, 't2');
  assert.ok(text.endsWith('right reply'));
  f.event(sender, 'PreInvocation', undefined, { deliveryId: replyId, invocationNum: 0 });
  f.event(sender, 'Stop', undefined, { deliveryId: replyId, executionNum: 0, fullyIdle: true });
  sender.status = { state: 'done', msg: 'RECEIVED' };
  sender.status_ms = Date.now();
  await f.reopen().step();
  assert.equal(f.lookup(replyId).completion.body, 'RECEIVED');
  assert.equal(f.sends.length, 2);
});

test('an automatic reply cannot produce another reply even if old metadata requests one', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'codex', 'idle');
  const sender = f.terminal('t2', 'codex', 'idle');
  const id = await f.submit(target, 'queue', sender, { expectReply: true, replyTo: randomUUID() });
  const mail = f.reopen();
  await mail.step();
  f.event(target, 'UserPromptSubmit', 'received', { deliveryId: id });
  f.event(target, 'Stop', 'received', { last_assistant_message: 'confirmation' });
  await mail.step();
  assert.equal(f.lookup(id).completion.body, 'confirmation');
  assert.equal(mail.messages.filter(message => message.replyTo === id).length, 0);
  assert.deepEqual(mail.routesForTurn('t1', f.lookup(id).completion), []);
});

test('downgrades stale steering rather than typing into the new working turn', async t => {
  const f = fixture(t);
  const target = f.terminal('t1');
  f.event(target, 'UserPromptSubmit', 'old');
  const id = await f.submit(target, 'steer');
  f.event(target, 'Stop', 'old', { last_assistant_message: 'previous' });
  target.turn += 1;
  f.event(target, 'UserPromptSubmit', 'new');
  await f.reopen().step();
  assert.equal(receipt(f.lookup(id)).downgraded, true);
  assert.equal(f.sends.length, 0);
  await f.reopen().step(); // Captures the new busy turn as the queued barrier.
  target.status.state = 'idle';
  await f.reopen().step();
  assert.equal(f.sends.length, 0);
  f.event(target, 'Stop', 'new', { last_assistant_message: 'next' });
  await f.reopen().step();
  assert.equal(f.sends.length, 1);
});

test('rejects an unguarded TUI interrupt without sending keys', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'agy');
  f.event(target, 'PreInvocation', undefined, { invocationNum: 0 });
  const id = await f.submit(target, 'interrupt');
  await f.reopen().step();
  assert.equal(f.lookup(id).phase, 'refused');
  assert.equal(f.lookup(id).issue, 'unsupported-interrupt');
  assert.deepEqual(f.keys, []);
  await f.reopen().step();
  assert.equal(f.keys.length, 0);
  assert.equal(f.sends.length, 0);
});

test('downgrades TUI steering to a queue and parses only native input markers', () => {
  assert.equal(inputPlan('claude', 'steer').mode, 'queue');
  assert.equal(inputPlan('agy', 'steer').mode, 'queue');
  const id = randomUUID();
  assert.equal(deliveryId(`<USER_REQUEST>\n<hc from="t1">${wireText(id, 'test')}</hc>\n</USER_REQUEST>`), id);
  assert.equal(deliveryId(`unrelated quote\n${wireText(id, 'test')}`), undefined);
});

test('reconciles a previous Claude TUI steer only in the transcript turn containing its marker', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'claude');
  const from = f.terminal('t2', 'codex', 'idle');
  f.event(target, 'UserPromptSubmit');
  const id = await f.submit(target, 'steer', from, { mode: 'steer', phase: 'sending', attemptAt: Date.now(), expectReply: true });
  await f.reopen().step();
  const when = f.lookup(id).attemptAt;
  const file = join(target.cwd, 'claude-session.jsonl');
  const row = (type, timestamp, content, name) => JSON.stringify({
    type, uuid: name, timestamp: new Date(when + timestamp).toISOString(),
    message: { id: name, role: type, content, stop_reason: type === 'assistant' ? 'end_turn' : null },
  });
  writeFileSync(file, [
    row('user', -5, 'original prompt', 'p0'),
    row('assistant', 3, 'original reply', 'a0'),
    row('user', 12, wireText(id, 'identical input'), 'p1'),
    row('assistant', 15, 'DONE associated reply', 'a1'),
  ].join('\n') + '\n');
  f.event(target, 'UserPromptSubmit', undefined, { deliveryId: id, receivedAt: when + 1 });
  f.event(target, 'Stop', undefined, { transcript_path: file, receivedAt: when + 5 });
  await f.reopen().step();
  assert.equal(receipt(f.lookup(id)).status, 'steered');
  assert.equal(f.lookup(id).completion, undefined);
  f.event(target, 'Stop', undefined, { transcript_path: file, receivedAt: when + 20 });
  await f.reopen().step();
  await f.reopen().step();
  assert.ok(f.sends.find(([addr]) => addr === from.address)?.[1].endsWith('associated reply'));
});

test('rejects a stale interrupt and preserves the later active turn', async t => {
  const f = fixture(t);
  const target = f.terminal('t1');
  f.event(target, 'UserPromptSubmit', 'old');
  const id = await f.submit(target, 'interrupt');
  f.event(target, 'Stop', 'old', { last_assistant_message: 'finished naturally' });
  target.turn += 1;
  f.event(target, 'UserPromptSubmit', 'new');
  await f.reopen().step();
  await f.reopen().step();
  assert.equal(f.lookup(id).phase, 'refused');
  assert.equal(f.lookup(id).issue, 'target-turn-ended');
  assert.deepEqual([f.keys, f.sends], [[], []]);
});

test('keeps a queued worker in its wave and avoids a duplicate copy to from', async t => {
  const f = fixture(t);
  const target = f.terminal('t1');
  const from = f.terminal('t2', 'codex', 'idle');
  const other = f.terminal('t3', 'codex', 'idle');
  f.event(target, 'UserPromptSubmit', 'original');
  const id = await f.submit(target, 'steer', from, { expectReply: true });
  const mail = f.reopen();
  await mail.step();
  target.status.state = 'idle';
  f.event(target, 'Stop', 'original');
  await mail.step();
  f.event(target, 'UserPromptSubmit', 'new', { deliveryId: id });
  f.event(target, 'Stop', 'new', { last_assistant_message: 'DONE directed body' });
  f.event(other, 'Stop', 'other', { last_assistant_message: 'other result' });
  const registry = join(f.root, '.project/workers.md');
  writeFileSync(registry, 'A | t1 | codex | dispatched | | wave=W1\nB | t3 | codex | dispatched | | wave=W1\n');
  await mail.step();
  const step = waveRelay(f.root, ['t2'], 900_000, f.call, () => {}, mail.routesForTurn);
  await step();
  await mail.step();
  await step();
  const copies = f.sends.filter(([addr]) => addr === 't2').map(([, text]) => text);
  assert.equal(copies.length, 2);
  assert.equal(copies.filter(text => text.includes('directed body')).length, 1);
  assert.match(copies.find(text => text.startsWith('波次')), /B t3 DONE\nother result/);
});

test('replays all four native TUI drafts through inbox with zero attempts', async t => {
  const { root } = fixture(t);
  const script = fileURLToPath(new URL('../tasks/TUI-REL-0/replay-inbox.mjs', import.meta.url));
  const { stdout } = await exec(process.execPath, [script, root]);
  const results = stdout.trim().split('\n').map(JSON.parse);
  assert.equal(results.length, 4);
  assert.ok(results.every(row => row.sends === 0 && row.inbox === 'unknown'));
});

test('records missing or conflicting readiness and sends only after both signals are idle', async t => {
  const f = fixture(t);
  const target = f.terminal('t1', 'codex', 'idle', false);
  const id = await f.submit(target);
  await f.reopen().step();
  assert.equal(f.lookup(id).phase, 'queued');
  assert.deepEqual(f.lookup(id).waitingForWritable, { screen: 'idle', native: 'unknown', hc: 'idle', complete: true });
  f.event(target, 'UserPromptSubmit', 'previous');
  await f.reopen().step();
  assert.equal(f.lookup(id).waitingForWritable.native, 'busy');
  f.event(target, 'Stop', 'unrelated');
  await f.reopen().step();
  assert.equal(f.lookup(id).waitingForWritable.native, 'busy');
  f.event(target, 'Stop', 'previous');
  target.frame = tuiSamples('codex-draft');
  await f.reopen().step();
  assert.equal(f.lookup(id).waitingForWritable.screen, 'unknown');
  assert.equal(f.lookup(id).waitingForWritable.native, 'idle');
  assert.deepEqual([f.keys, f.sends], [[], []]);
  delete target.frame;
  target.complete = false;
  await f.reopen().step();
  assert.equal(f.lookup(id).waitingForWritable.complete, false);
  assert.equal(f.sends.length, 0);
  target.complete = true;
  await f.reopen().step();
  assert.deepEqual(f.sends.map(([, text]) => deliveryId(text)), [id]);
  assert.equal(f.lookup(id).waitingForWritable, undefined);
});

test('a fresh hc done releases a queued turn when the holder independently confirms idle', async t => {
  const f = fixture(t);
  const pane = f.terminal('leader');
  const since = Date.now();
  const id = randomUUID();
  const submitted = [];
  let ready = false;
  const transport = tui(f.root, f.call, undefined, async (binding, action, params) => {
    if (action === 'submit') {
      submitted.push(params.id);
      f.event(pane, 'UserPromptSubmit', 'submitted', { deliveryId: params.id });
      return { kind: 'confirmed' };
    }
    assert.equal(action, 'state');
    const phase = ready ? 'idle' : 'busy';
    return { phase, ready, screen: { kind: phase, empty: ready }, host: { generation: '1' },
      native: { phase, sessionId: 'leader', activeSince: since, activeTurn: 'original' } };
  });
  publish(f.root, { id, phase: 'queued', createdAt: since, mode: 'queue', text: 'queued while the pane was busy',
    target: { addr: pane.address, cwd: pane.cwd, provider: 'codex', createdAt: pane.created_ms, tui: { transport: 'holder-v3' } } });
  const step = () => inbox(f.root, transport, () => {}).step();
  await step();
  assert.equal(f.lookup(id).barrier.turnId, 'original');
  pane.status = { app: 'codex', state: 'done' };
  pane.status_ms = since + 1;
  await step();
  assert.equal(f.lookup(id).phase, 'queued');
  ready = true;
  pane.status_ms = since - 1;
  await step();
  assert.equal(f.lookup(id).phase, 'queued');
  pane.status_ms = since + 1;
  for (const state of ['busy', 'running']) {
    pane.status.state = state;
    await step();
    assert.equal(f.lookup(id).phase, 'queued');
  }
  pane.status.state = 'done';
  await step();
  assert.deepEqual(submitted, [id]);
  assert.equal(f.lookup(id).waitingForWritable, undefined);
  await step();
  assert.equal(f.lookup(id).phase, 'received');
  assert.deepEqual(submitted, [id]);
});

for (const provider of ['agy', 'claude']) {
  test(`T215 ${provider} replays provider evidence through the holder and inbox`, async t => {
    const f = fixture(t);
    const at = Date.now() - 1000;
    const pane = f.terminal('leader', provider, 'working', false);
    pane.status.app = provider === 'agy' ? 'antigravity' : 'claude-code';
    pane.status_ms = at;
    const hookSink = join(f.root, '.project/relay/events/leader.jsonl');
    const transcript = join(pane.cwd, 'leader.jsonl');
    const fields = provider === 'agy' ? { executionNum: 1 } : { transcript_path: transcript, prompt: 'original work' };
    f.event(pane, provider === 'agy' ? 'PreInvocation' : 'UserPromptSubmit', 'original', { ...fields, receivedAt: at });
    let screen = screens[provider].busy;
    const sent = [];
    const holder = bindTuiSession({ read: () => ({ text: screen, draft: '', writable: true }),
      async writeIf(input, _, verify) {
        assert.ok(await verify({ text: screen }));
        sent.push(deliveryId(input));
        f.event(pane, provider === 'agy' ? 'PreInvocation' : 'UserPromptSubmit', 'submitted', {
          executionNum: 2, prompt: input,
        });
        return { accepted: true };
      },
    }, providers[provider], {
      cwd: pane.cwd, evidenceRoot: f.root, hookSink, sessionId: 'leader', requireNative: true,
      readHcStatus: () => hcStatus(pane, provider),
    });
    const transport = tui(f.root, f.call, undefined, (_, command, params) => {
      if (command === 'state') return holder.readState({ passive: true });
      assert.equal(command, 'submit');
      return holder.submit(params);
    });
    const { binding } = await transport.resolve('leader');
    binding.tui = { transport: 'holder-v3' };
    const mail = inbox(f.root, transport, () => {});
    const id = randomUUID();
    mail.enqueue({ id, target: binding, phase: 'queued', mode: 'queue', requestedMode: 'queue', createdAt: at, text: 'next' });
    const observe = () => mail.step();
    await observe();
    const queued = () => receipt(f.lookup(id));
    assert.equal(f.lookup(id).barrier.turnId, provider === 'agy' ? '1' : 'original');
    assert.equal(queued().reason, 'waiting-turn-end');
    assert.ok(queued().waitingForWritable.missing.includes('native-stop'));

    if (provider === 'agy') {
      f.event(pane, 'Stop', 'original', { ...fields, fullyIdle: false, receivedAt: at + 10 });
      screen = screens.agy.idle;
      for (const [state, status_ms] of [['working', at], ['unrecognized', at + 11], ['done', at + 5]]) {
        Object.assign(pane, { status: { app: 'antigravity', state }, status_ms });
        await observe();
        assert.equal(queued().reason, 'waiting-turn-end');
        assert.ok(queued().waitingForWritable.missing.includes('hc-status'));
        assert.deepEqual(sent, []);
      }
      screen = '⚠ request failed (code 429): resource exhausted\n' + screens.agy.idle;
      pane.status_ms = at + 11;
    } else {
      const row = (type, offset, message) => ({ sessionId: 'leader', cwd: pane.cwd, type, uuid: type,
        timestamp: new Date(at + offset).toISOString(), message });
      writeFileSync(transcript, [row('user', 1, { content: 'original work' }),
        row('assistant', 10, { content: 'complete', stop_reason: 'end_turn' })].map(JSON.stringify).join('\n') + '\n');
      pane.status.state = 'done';
      pane.status_ms = at + 11;
      screen = 'You’ve hit your limit · resets 4pm (America/New_York)\n' + screens.claude.idle;
    }
    await observe();
    assert.equal(queued().reason, 'waiting-writable');
    assert.equal(queued().waitingForWritable.screen, 'rate-limit');
    assert.ok(queued().waitingForWritable.missing.includes('holder'));
    assert.deepEqual(sent, []);
    screen = screens[provider].idle;
    await observe();
    await observe();
    assert.deepEqual(sent, [id]);
  });
}

test('delivery SLA rechecks native evidence before one guarded same-ID retry and survives reopen', async t => {
  const { root } = fixture(t);
  const target = { addr: 'leader', provider: 'claude', backend: 'tui' };
  const id = randomUUID();
  const at = Date.now();
  let time = at;
  let native;
  let retryCount = 0;
  let inspectCount = 0;
  const transport = {
    inspect: async () => ({ state: 'idle', terminal: { turn: 1 }, writeEvidence: {
      submittedDeliveryId: id, retryableDeliveryId: id, inspectCount: ++inspectCount,
    } }),
    nativeDelivery: () => native,
    send() { throw Object.assign(new Error('No native turn'), { kind: 'no-native-turn' }); },
    retryMissingTurn(message, frame) {
      assert.equal(message.id, id);
      assert.equal(message.text, 'body');
      assert.equal(frame.writeEvidence.inspectCount, inspectCount);
      retryCount++;
    },
  };
  const reopen = () => inbox(root, transport, () => {});
  let mail = reopen();
  mail.enqueue({ id, target, phase: 'queued', mode: 'queue', requestedMode: 'queue', createdAt: at, text: 'body' });
  const tick = () => mail.step(undefined, { now: () => time, stallMs: 120_000 });
  await tick();
  assert.equal(receipt(lookup(root, id)).deliveryStatus, 'accepted');
  time += 119_999;
  await tick();
  assert.equal(receipt(lookup(root, id), time).reason, 'no-native-turn');
  assert.equal(retryCount, 0);
  time++;
  await tick();
  assert.equal(receipt(lookup(root, id), time).deliveryStatus, 'stalled');
  assert.equal(retryCount, 1);
  mail = reopen();
  time += 120_000;
  await tick();
  assert.equal(retryCount, 1);
  native = { at: time, turnId: 'native' };
  await tick();
  assert.equal(receipt(lookup(root, id), time).deliveryStatus, 'delivered');
});

test('a busy target gets a longer fixed SLA and still stalls without hook changes', async t => {
  const { root } = fixture(t);
  const target = { addr: 'worker', provider: 'codex' };
  const id = randomUUID();
  const at = Date.now();
  let time = at;
  const transport = {
    inspect: async () => ({ state: 'busy', active: { turnId: 'unchanged' }, terminal: { turn: 1 } }),
    sameTurn: (left, right) => left.turnId === right.turnId,
    send: () => assert.fail('Never write a queued input into this busy target'),
  };
  const mail = inbox(root, transport);
  mail.enqueue({ id, target, phase: 'queued', mode: 'queue', requestedMode: 'queue', createdAt: at, text: 'body' });
  const tick = () => mail.step(undefined, { now: () => time });
  time += 359_999;
  await tick();
  assert.equal(receipt(lookup(root, id), time).deliveryStatus, 'accepted');
  time++;
  await tick();
  const pending = receipt(lookup(root, id), time);
  assert.equal(pending.deliveryStatus, 'stalled');
  assert.equal(pending.ageMs, 360_000);
  assert.equal(pending.reason, 'waiting-turn-end');
});

test('T215 R2 protects stalled and barred queue heads and preserves order through Super release', async t => {
  const { root } = fixture(t);
  const at = Date.now();
  const sent = [];
  const transport = { inspect: () => ({ state: 'idle', terminal: { turn: 1 } }),
    send: ({ id }) => { sent.push(id); },
    nativeDelivery: ({ id }) => sent.includes(id) ? { at, completion: { at, noReply: true } } : undefined };
  const open = () => inbox(root, transport);
  let mail = open();
  const enqueue = (name, addr, fields = {}) => mail.enqueue({ id: randomUUID(), text: name, target: { addr },
    createdAt: at - 1000, phase: 'queued', mode: 'queue', ...fields }).id;
  const front = enqueue('before the held head', 'leader');
  const stalled = enqueue('stalled head', 'leader', { stalledAt: at - 1 });
  const follower = enqueue('higher priority follower', 'leader', { superPriority: true });
  const turn = enqueue('waiting for a turn to end', 'auditor', { pendingReason: 'waiting-turn-end' });
  const writable = enqueue('waiting for writable', 'worker', { pendingReason: 'waiting-writable' });
  const marked = enqueue('persisted barrier', 'worker-2', { barrier: { since: at - 2000 } });
  const other = enqueue('independent', 'worker-3');
  mail.protectUpgradeQueue({ id: randomUUID(), startedAt: at, finishedAt: at + 1 });
  await mail.step();
  assert.deepEqual(sent.sort(), [front, other].sort());
  assert.deepEqual([stalled, follower, turn, writable, marked].map(id => lookup(root, id).phase), Array(5).fill('upgrade-held'));

  mail = open();
  const late = enqueue('arrived after the upgrade', 'leader', { createdAt: at + 2, superPriority: true });
  const release = id => mail.disposeDelivery({ action: 'release', id }, at + 2, 'super');
  release(follower);
  await mail.step();
  assert.equal(lookup(root, late).phase, 'upgrade-held');
  assert.equal(sent.length, 2);
  release(late);
  release(stalled);
  for (let i = 0; i < 4; i++) await mail.step();
  assert.deepEqual(sent.slice(2), [stalled, follower, late]);
});

for (const [age, afterStop] of [[122_426, 611], [159_381, 169]]) {
  test(`agy delivery at ${age} ms keeps the busy SLA after Stop and restart`, async t => {
    const { root } = fixture(t);
    const id = randomUUID();
    const target = { addr: 'leader', provider: 'agy' };
    const at = Date.now();
    let time = at;
    let state = 'unknown';
    let active = { turnId: 'native-before-stop' };
    let sends = 0;
    const transport = {
      inspect: async () => ({ state, active, terminal: { turn: 1 } }),
      nativeDelivery: () => undefined,
      send: () => { sends++; },
    };
    let mail = inbox(root, transport);
    mail.enqueue({ id, target, phase: 'queued', mode: 'queue', requestedMode: 'queue', createdAt: at, text: 'next' });
    const tick = () => mail.step(undefined, { now: () => time });
    time += age - afterStop - 1_000;
    await tick();
    assert.equal(sends, 0);
    active = undefined;
    time = at + age;
    mail = inbox(root, transport);
    await tick();
    assert.equal(receipt(lookup(root, id), time).deliveryStatus, 'accepted');
    state = 'idle';
    time += 1_000;
    await tick();
    assert.equal(sends, 1);
    assert.equal(lookup(root, id).stalledAt, undefined);
  });
}
