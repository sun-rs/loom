import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createActivity, openActivityFile } from '../index.mjs';
import {
  migrateV1_0ToV1_1, migrateV1_1ToV1_2, migrateV1_2ToV1_3, migrateV1_3ToV1_4, migrateV1_4ToV1_5,
} from '../kimi-wire-migrations.mjs';

const jsonl = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
const tap = 'TAP version 13\nok 1 - fixture\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n';
const codexEvent = (type, row, timestamp = 10) => ({ type: 'event_msg', timestamp, payload: { type, ...row } });
const codexItem = (type, row, timestamp = 10) => ({ type: 'response_item', timestamp, payload: { type, ...row } });
const frame = (time, ...events) => ({ kind: 'frame', receivedAt: time, sessionId: 's', agentPath: [], body: { events } });
const loop = (type, properties, time = 10) => ({ type: 'context.append_loop_event', agentId: 'main',
  time, event: { type, turnId: 0, ...properties } });
const step = (type, row, time = 10, source = 'MODEL') => ({ source, type, created_at: time, ...row });
const assistant = (content, timestamp = 10) => ({ type: 'assistant', timestamp, message: { content } });
const user = (content, timestamp = 10, other = {}) => ({ type: 'user', timestamp, message: { content }, ...other });
const request = (id, name, input) => ({ type: 'tool_use', id, name, input });
const reply = (id, content, is_error = false) => ({ type: 'tool_result', tool_use_id: id, content, is_error });

const native = {
  codex: (command, output, issue, path) => [
    codexEvent('task_started', { turn_id: 't1' }, 0),
    codexItem('function_call', { call_id: 'c', name: 'exec_command', arguments: JSON.stringify({ cmd: command }) }, 2),
    codexEvent('exec_command_end', { call_id: 'c', command, exit_code: 0, aggregated_output: output, duration: { secs: 0, nanos: 5e6 } }, 7),
    codexItem('function_call_output', { call_id: 'c', output: 'Process exited with code 0\nOutput:\n' + output }, 8),
    codexEvent('patch_apply_end', { call_id: 'e', success: true, changes: { [path]: { type: 'add' } } }),
    codexEvent('sandbox_denied', { reason: issue }),
    codexEvent('exec_approval_request', { reason: issue }),
    codexEvent('context_compacted', {}),
    { type: 'compacted', payload: { message: 'ignored' } },
    codexEvent('task_complete', { turn_id: 't1', last_agent_message: '所有测试正常' }, 40),
  ],
  claude: (command, output, issue, path) => [
    user('所有测试正常', 0, { uuid: 't1' }),
    assistant([request('c', 'Bash', { command }), request('e', 'Edit', { file_path: path })], 2),
    user([reply('c', output)], 7, { toolUseResult: { exitCode: 0, durationMs: 5 } }),
    user([reply('e', 'edited')]),
    { type: 'system', subtype: 'compact_boundary', uuid: 'p' },
    { type: 'control_request', request: { subtype: 'can_use_tool', reason: issue } },
    { type: 'error', message: issue },
  ],
  agy: (command, output, issue, path) => [
    step('USER_INPUT', { step_index: 1, content: '所有测试正常' }, 0, 'USER_EXPLICIT'),
    step('PLANNER_RESPONSE', { step_index: 2, tool_calls: [{ id: 'c', name: 'run_command', args: { CommandLine: command } }] }, 2),
    step('GENERIC', { content: 'Command exited with code 0.\nCommand output:\n' + output }, 7),
    step('TOOL_CALL', { tool_call: { id: 'e', name: 'write_to_file', args: { TargetFile: path } } }),
    step('TOOL_RESULT', { tool_call_id: 'e', result: { status: 'DONE' } }),
    step('COMPACTION', { step_index: 5 }, 10, 'SYSTEM'),
    step('SANDBOX_DENIED', { reason: issue }, 10, 'SYSTEM'),
  ],
  opencode: (command, output, issue, path) => ({
    info: { id: 'session' },
    messages: [
      { info: { id: 't1', role: 'user', time: { created: 0 } }, parts: [{ type: 'text', text: '所有测试正常' }] },
      { info: { id: 'a', parentID: 't1', role: 'assistant', time: { created: 1, completed: 40 }, finish: 'stop',
        error: { name: 'RuntimeError', data: { message: issue } } },
      parts: [
        { type: 'tool', callID: 'c', tool: 'bash', state: { status: 'completed', input: { command }, output,
          metadata: { exit: 0 }, time: { start: 2, end: 7 } } },
        { type: 'patch', files: [path] },
        { type: 'compaction', id: 'p' },
      ] },
    ],
  }),
  kimi: (command, output, issue, path) => [
    { type: 'turn.prompt', agentId: 'main', time: 0, turnId: 0 },
    loop('tool.call', { call: { id: 'c', function: { name: 'Shell', arguments: JSON.stringify({ command }) } } }, 2),
    loop('tool.result', { callId: 'c', result: { exitCode: 0, output } }, 7),
    loop('tool.call', { id: 'e', name: 'WriteFile', arguments: { path } }),
    loop('tool.result', { callId: 'e', result: { success: true, files: [path] } }),
    loop('context.compacted', { uuid: 'p' }),
    { type: 'approval.requested', reason: issue, time: 22 },
    { type: 'turn.ended', reason: 'completed', time: 40, turnId: 0 },
  ],
  oar: (command, output, issue, path) => [
    frame(0, { kind: 'turn_active', inputId: 't1' }),
    frame(2, { kind: 'tool_call_started', callId: 'c', tool: 'exec_command' }),
    frame(3, { kind: 'tool_call_input', callId: 'c', input: { command } }),
    frame(7, { kind: 'tool_call_ended', callId: 'c', result: 'succeeded', exitCode: 0, content: [{ text: output }] }),
    frame(8, { kind: 'tool_call_started', callId: 'e', tool: 'edit', input: { path } }),
    frame(9, { kind: 'tool_call_ended', callId: 'e', result: 'ok' }),
    frame(10, { kind: 'compaction_ended', outcome: 'completed', compactionId: 'p' }),
    frame(22, { kind: 'app_request', type: 'item/commandExecution/requestApproval', requestId: 'r', reason: issue }),
    frame(40, { kind: 'turn_ended', outcome: { kind: 'completed' }, inputId: 't1' }),
  ],
};

const projectId = 'project-a';
const bound = session => ({ ...session, projectId });
const hist = (activity, session, options = {}) => activity.query(bound(session), { projectId, kind: 'timeline', ...options });
const serializedBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

function harness(t, format, rows, settings = {}) {
  const dir = mkdtempSync(join(process.cwd(), '.activity-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'transcript');
  const render = format === 'opencode' ? JSON.stringify : jsonl;
  writeFileSync(path, render(rows));
  const activity = createActivity({ openSource: openActivityFile, ...settings });
  return { activity, session: { id: 'fixture', format, path } };
}

const secrets = {
  jwt: ['eyJmaXh0dXJl', 'ZmFrZXBheWxvYWQ', 'c2lnbmF0dXJl'].join('.'),
  service: ['sk', 'fabricatedSyntheticValue'].join('-'),
  addr: ['synthetic.actor', 'example.invalid'].join('@'),
  bearer: 'notAnActualBearerSecret',
  env: 'environment assignment value',
  flag: 'command flag value',
  body: 'private specimen body',
  header: 'nonstandard header value',
};

function secretInput() {
  const header = ['-----BEGIN', 'OPENSSH', 'PRIVATE KEY-----'].join(' ');
  const footer = header.replace('BEGIN', 'END');
  const command = 'VISIBLE="' + secrets.env + '" npm test --quiet --token "' + secrets.flag + '"';
  const output = [secrets.jwt, secrets.service, secrets.addr, 'Bearer ' + secrets.bearer, header, secrets.body, footer,
    'Authorization: ' + secrets.header, 'safe output'].join('\n');
  return { command, output };
}

function historySecrets() {
  const suffix = 'FabricatedSyntheticValue';
  const tokens = ['sk-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'xoxb-', 'xoxp-', 'xoxa-',
    'xoxr-', 'xoxs-', 'AIza', 'npm_', 'pypi-', 'kmi-'].map(prefix => prefix + suffix);
  const pem = operation => ['-----' + operation, 'OPENSSH', 'PRIVATE KEY-----'].join(' ');
  const values = [...tokens, ...['AKIA', 'ASIA'].map(prefix => prefix + '1234567890ABCDEF'), secrets.jwt,
    'Bearer ' + secrets.bearer + '/+==', [pem('BEGIN'), secrets.body, pem('END')].join('\r\n')];
  return { values, masked: values.map(() => '[REDACTED]').join('\r\n'), exact: values.join('\r\n') };
}

for (const [format, fixture] of Object.entries(native)) {
  test(format + ' native evidence, source attribution, summary and unknown channels', t => {
    const { activity, session } = harness(t, format, fixture('npm test', tap, 'recorded incident', 'src/example.mjs'));
    const slice = kind => activity.query(session, { kind, range: { from: 1, to: 1 } });
    assert.deepEqual(slice('commands').items.map(({ command, exitCode, durationMs }) =>
      [command, exitCode, durationMs]), [['npm test', 0, 5]]);
    assert.deepEqual(slice('files').items.map(fact => fact.path), ['src/example.mjs']);
    assert.deepEqual(slice('tests').items.map(({ totals, tail }) => [totals, tail]),
      [[{ passed: 1, total: 1 }, tap.trimEnd()]]);
    const [{ source, resultSource }] = slice('commands').items;
    assert.equal(source.file, session.path);
    assert.equal(source.turn, 1);
    assert.equal(resultSource.turn, 1);
    assert.ok(format === 'opencode' ? source.pointer === '/messages/1/parts/0' : resultSource.line > source.line);
    assert.equal(slice('tools').items.length, format === 'opencode' ? 1 : 2);
    assert.equal(slice('compactions').items.length, 1);
    assert.ok(slice('incidents').items.some(fact => fact.message === 'recorded incident'));
    const expectedTurnMs = ['codex', 'opencode', 'kimi', 'oar'].includes(format) ? 40 : null;
    assert.equal(slice('timing').counts.turnDurationMs, expectedTurnMs);
    const { line, counts } = activity.summarize(session);
    assert.match(line, /^执行 npm test exit 0 1\/1；命令 1；文件改动 1/);
    assert.doesNotMatch(line, /[\r\n]|通过|正常|没问题|成功|失败/);
    assert.equal(counts.denials, ['codex', 'agy'].includes(format) ? 1 : null);
    assert.ok([...line].length <= 200);
    assert.deepEqual(activity.query(session, { kind: 'tools', range: { from: 0, to: 0 } }).items, []);
  });

  test('invariant [egress] ' + format + ' removes synthesized secrets from summary, slices and cursor', t => {
    const { command, output } = secretInput();
    const cursors = new Map();
    const { activity, session } = harness(t, format, fixture(command, output, output, 'src/' + secrets.addr), { cursors });
    const categories = ['commands', 'files', 'tests', 'incidents', 'tools', 'timing', 'compactions'];
    const slices = categories.map(kind => activity.query(session, { kind }));
    const querySession = { ...session, id: secrets.jwt, logicalFile: 'logs/' + secrets.addr };
    const page = hist(activity, querySession, { since: 0, limit: 1, maxBytes: 16000 });
    const filtered = hist(activity, querySession, { since: 0, maxBytes: 16000 });
    assert.ok(page.nextCursor);
    assert.ok(filtered.items.length > 1);
    const byteLimit = serializedBytes(page);
    const capped = hist(activity, querySession, { since: 0, maxBytes: byteLimit });
    assert.deepEqual(capped, page);
    assert.equal(capped.truncated, true);
    assert.equal(filtered.items[0].source.file, 'logs/[REDACTED]');
    const resumed = hist(activity, querySession, { since: 0, cursor: page.nextCursor, limit: 1, maxBytes: 16000 });
    let expired;
    assert.throws(() => hist(activity, querySession, { cursor: secrets.jwt, maxBytes: 16000 }),
      error => { expired = String(error.stack); return error.code === 'cursor-expired'; });
    const publicResult = JSON.stringify([activity.summarize(session), ...slices, page, capped, filtered, resumed, expired]);
    const stored = JSON.stringify([...cursors.values()], (_, item) => item instanceof Map ? [...item] : item);
    for (const value of Object.values(secrets)) {
      assert.ok(!publicResult.includes(value));
      assert.ok(!stored.includes(value));
    }
    assert.match(publicResult, /safe output/);
    assert.match(publicResult, /\[REDACTED\]/);
  });
  test('invariant [persistence] ' + format + ' stores verbatim text and parameters with selective masking at egress', t => {
    const { values, exact, masked } = historySecrets();
    const ordinary = 'KEY=ordinary --token-limit 127 ' + secrets.addr;
    const command = 'KEY=ordinary npm test -- --token-limit 127 ' + values[0];
    const output = ordinary + '\r\n' + exact + '\r\n\x1b[2J字\\u0041\n';
    const rows = fixture(command, output, output, 'src/' + secrets.addr);
    const input = Buffer.from(format === 'opencode' ? JSON.stringify(rows) + '\n' : jsonl(rows));
    const scratch = mkdtempSync(join(process.cwd(), '.activity-test-'));
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const storeRoot = join(scratch, 'store');
    const source = bound({ id: values[0], format, path: '/synthetic/history', logicalFile: 'logs/' + secrets.addr });
    const restart = () => createActivity({ projectId, storeRoot, authorizeRaw: () => true, auditRaw() {}, openSource: () => ({
      stat: () => ({ identity: 'synthetic', revision: 'one', size: input.length }),
      read: (offset, length) => input.subarray(offset, offset + length), close() {},
    }) });
    const activity = restart();
    const ingested = activity.ingest(source);
    assert.ok(ingested.lastLoomSeq > 1);
    const snapshots = readdirSync(storeRoot, { recursive: true }).filter(name => /\/snapshot-[^/]+$/.test(name));
    assert.equal(snapshots.length, 1);
    const snapshot = join(storeRoot, snapshots[0]);
    assert.equal(lstatSync(snapshot).mode & 0o777, 0o600);
    const disk = JSON.parse(readFileSync(snapshot, 'utf8').split('\n')[1]);
    const tool = disk.records.find(record => record.facts.some(fact => fact.kind === 'commands'));
    assert.ok(tool?.content === output, 'the snapshot preserves the exact tool output');
    const inputKey = { agy: 'CommandLine', codex: 'cmd' }[format] ?? 'command';
    const params = JSON.stringify({ [inputKey]: command });
    const serialized = ['codex', 'kimi'].includes(format);
    assert.ok(JSON.stringify(tool.parameters) === (serialized ? JSON.stringify(params) : params), 'the snapshot preserves tool parameters');

    const next = restart();
    const first = next.overview(source);
    const second = next.query(source, { kind: 'timeline', raw: false });
    const detail = next.detail(source, tool.loomSeq);
    const exposed = JSON.stringify([first, second, detail]);
    assert.ok(!values.some(secret => exposed.includes(secret)) && !exposed.includes(secrets.body) && !exposed.includes(secrets.bearer));
    assert.ok(detail.content === output.replace(exact, masked), 'the default body masks only the selected shapes');
    assert.ok(second.items.some(row => row.preview.includes(ordinary)));
    assert.equal(first.session.id, '[REDACTED]');
    assert.deepEqual(next.timeline(source), second);
    assert.deepEqual(next.timeline(source, { grep: values[0] }).items, []);

    const opts = { raw: true, role: 'auditor', subject: 'audit-fixture', maxBytes: 2048 };
    const raw = next.detail(source, tool.loomSeq, opts);
    assert.ok(raw.content === output && raw.command === command, 'raw detail preserves the exact body and command');
    assert.deepEqual(raw.source, detail.source);
    assert.ok(next.detail(source, tool.loomSeq, { ...opts, field: 'parameters' }).content === params);
    assert.ok(next.detail(source, tool.loomSeq, { field: 'parameters' }).content === params.replace(values[0], '[REDACTED]'));
    assert.ok(next.overview(source, opts).session.id === values[0]);
    const rawTimeline = next.timeline(source, { ...opts, grep: values[0] });
    assert.ok(rawTimeline.items.some(row => row.summary === command));
    assert.ok([first, raw, rawTimeline].every(page => serializedBytes(page) <= 2048));
    assert.ok(serializedBytes(second) <= 4096);
    assert.throws(() => next.detail(source, tool.loomSeq, { ...opts, maxBytes: 1 }), { code: 'max-bytes-too-small' });
    assert.throws(() => next.detail(source, tool.loomSeq, { ...opts, projectId: 'foreign' }), { code: 'project-mismatch' });
  });
}

for (const [cli, turns] of Object.entries({ codex: 3, claude: 5, agy: 5, opencode: 5, kimi: 5 })) {
  test('recorded OAR ' + cli + ' lifecycle replay', () => {
    const path = fileURLToPath(new URL('./fixtures/recorded-oar-' + cli + '.ndjson', import.meta.url));
    const activity = createActivity({ openSource: openActivityFile });
    const s = { id: cli, format: 'oar', path };
    const result = activity.summarize(s);
    assert.equal(result.turnCount, turns);
    assert.equal(result.counts.commands, null);
    assert.equal(result.counts.compactions, null);
    assert.equal(result.counts.timing, ['codex', 'claude'].includes(cli) ? (cli === 'codex' ? 2 : 5) : null);
  });
}

test('recorded OAR relay and Kimi wire retain distinct turn timing and unknowns', () => {
  const activity = createActivity({ openSource: openActivityFile });
  const opens = (file, format) => ({ id: 'replay', format, path: fileURLToPath(new URL('./fixtures/' + file, import.meta.url)) });
  const relay = opens('recorded-oar-relay.ndjson', 'oar');
  assert.deepEqual(activity.query(relay, { kind: 'timing' }).items.map(x => x.source.turn), [1, 2]);
  assert.equal(activity.query(relay, { kind: 'errors' }).items[0].type, 'turn_failed');
  const wire = opens('recorded-kimi-wire.jsonl', 'kimi');
  assert.equal(activity.summarize(wire).counts.commands, null);
  assert.ok(activity.summarize(wire).counts.turnDurationMs > 0);
});

test('invariant [idempotency] append seeks, partial last row, UTF-8, malformed lines and cursor reuse', t => {
  const reads = [];
  const cursors = new Map();
  const openSource = path => {
    const file = openActivityFile(path);
    return { ...file, read(start, length) { reads.push([start, length]); return file.read(start, length); } };
  };
  const rows = [codexEvent('task_started', { turn_id: 't1' }), ...Array.from({ length: 300 }, () =>
    codexEvent('token_count', { data: 'padding'.repeat(12) }))];
  const { activity, session } = harness(t, 'codex', rows, { openSource, cursors });
  const before = Buffer.byteLength(jsonl(rows));
  assert.equal(activity.summarize(session).counts.commands, 0);
  assert.ok(reads.some(([offset, length]) => offset === 0 && length === before));
  reads.length = 0;
  assert.equal(createActivity({ openSource, cursors }).summarize(session).counts.commands, 0);
  assert.deepEqual(reads, []);
  const next = Buffer.from(jsonl([codexEvent('error', { message: '汉字' })]));
  const cut = next.indexOf(Buffer.from('汉')) + 1;
  appendFileSync(session.path, Buffer.concat([Buffer.from('{broken}\n'), next.subarray(0, cut)]));
  const partial = activity.summarize(session);
  assert.equal(partial.malformedLines, 1);
  assert.equal(partial.pending, true);
  assert.equal(partial.counts.errors, null);
  assert.ok(reads.some(([offset]) => offset === before));
  assert.ok(reads.every(([offset, length]) => offset >= before - 256 || length <= 256));
  appendFileSync(session.path, next.subarray(cut));
  const slices = activity.query(session, { kind: 'errors' });
  assert.equal(slices.items[0].message, '汉字');
  assert.equal(slices.items[0].source.byteOffset, before + 9);
  assert.equal(slices.items[0].source.line, 303);
  assert.equal(slices.pending, false);
  assert.deepEqual(activity.query(session, { kind: 'errors' }), slices);
});

test('invariant [retry] truncation, inode replacement and in-place rewrite discard stale facts', t => {
  const { activity, session } = harness(t, 'codex', native.codex('npm test', tap, 'issue', 'a.mjs'));
  const query = () => activity.query(session, { kind: 'commands' }).items;
  assert.equal(query()[0].command, 'npm test');
  writeFileSync(session.path, jsonl([codexEvent('task_started', { turn_id: 'new' })]));
  assert.deepEqual(query(), []);
  const again = mode => jsonl(native.codex(mode, tap, 'issue', 'new.mjs'));
  writeFileSync(session.path, again('npm test'));
  assert.equal(query()[0].command, 'npm test');
  writeFileSync(session.path, again('go  test'));
  assert.equal(query()[0].command, 'go  test');
  writeFileSync(session.path + '.next', again('node --test'));
  renameSync(session.path + '.next', session.path);
  assert.equal(query()[0].command, 'node --test');
  writeFileSync(session.path, again('pytest') + ' '.repeat(4096) + '\n');
  assert.equal(query()[0].command, 'pytest');
});

test('invariant [retry] short reads and incompatible appends leave the previous cursor intact', t => {
  let fail = false;
  const cursors = new Map();
  const { activity, session } = harness(t, 'codex', native.codex('npm test', tap, 'issue', 'a.mjs'), {
    cursors,
    openSource(path) {
      const file = openActivityFile(path);
      return { ...file, read: (start, length) => file.read(start, length - (fail ? 1 : 0)) };
    },
  });
  const old = activity.summarize(session);
  const stored = [...cursors.values()][0];
  appendFileSync(session.path, jsonl([codexEvent('error', { message: 'later' }), { schemaVersion: 2 }]));
  fail = true;
  assert.throws(() => activity.summarize(session), { code: 'source-changed' });
  fail = false;
  assert.throws(() => activity.summarize(session), { code: 'unsupported-version' });
  assert.equal([...cursors.values()][0], stored);
  assert.equal(stored.index.facts.filter(fact => fact.kind === 'errors').length, old.counts.errors);
});

test('bounded ranges, paging and tails preserve the original evidence within the caps', t => {
  const rows = [
    ...native.claude('npm test', '前缀\n宽字符末尾\n', 'test failure', 'same.mjs'),
    user('second', 40, { uuid: 't2' }),
    assistant([request('d', 'Bash', { command: 'go test ./...' })], 41),
    user([reply('d', 'unrecognized output')], 42),
  ];
  const { activity, session } = harness(t, 'claude', rows, { tailLines: 1, tailChars: 2, maxItems: 1, summaryChars: 35 });
  const all = activity.query(session, { kind: 'tests', limit: 50 });
  assert.equal(all.truncated, true);
  assert.equal(all.nextOffset, 1);
  assert.equal(all.items[0].tail, '末尾');
  assert.equal(all.items[0].totals, null);
  assert.equal(all.items[0].truncated, true);
  const second = activity.query(session, { kind: 'tests', offset: 1 });
  assert.equal(second.items[0].exitCode, null);
  assert.equal(second.nextOffset, null);
  assert.match(activity.summarize(session, { from: 1, to: 1 }).line, /^执行 npm test exit 0 未识别/);
  assert.match(activity.summarize(session, { from: 2, to: 2 }).line, /^执行 go test exit 未知 未识别/);
  assert.equal(activity.summarize(session, { from: 3, to: 3 }).counts.commands, null);
  assert.ok([...activity.summarize(session).line].length <= 35);
  assert.throws(() => activity.query(session, { kind: 'files', range: { from: 2, to: 1 } }), { code: 'invalid-range' });
  assert.throws(() => activity.query(session, { kind: 'unknown' }), { code: 'invalid-kind' });
  assert.throws(() => activity.query(session, { kind: 'files', limit: 0 }), { code: 'invalid-slice' });
  all.items[0].command = 'mutated';
  assert.equal(activity.query(session, { kind: 'tests' }).items[0].command, 'npm test');
});

test('reported work requires execution or confirmed edits, with no guessed result or test totals', t => {
  const rows = [
    user('npm test 900/900; edited ghost.mjs; sandbox denied', 0, { uuid: 't1' }),
    assistant([request('pending', 'Bash', { command: 'npm test' }), request('reject', 'Edit', { file_path: 'ghost.mjs' }),
      request('echo', 'Bash', { command: 'echo npm test' }),
      request('test', 'Bash', { command: 'npm test' })], 3),
    user([reply('reject', 'declined', true), reply('echo', tap), reply('test', 'all passed 900/900')], 7),
  ];
  const { activity, session } = harness(t, 'claude', rows);
  const selected = activity.summarize(session);
  assert.equal(selected.counts.commands, 2);
  assert.equal(selected.counts.files, 0);
  assert.equal(selected.counts.tests, 1);
  assert.equal(selected.counts.denials, null);
  assert.match(selected.line, /exit 未知 未识别/);
  assert.doesNotMatch(selected.line, /900|ghost/);
});

test('unsupported versions and unknown, oversized or inaccessible sources use bounded errors', t => {
  const { activity, session } = harness(t, 'codex', [{ unfamiliar: 'opaque body' }]);
  assert.throws(() => activity.summarize(session), { code: 'unsupported-format' });
  assert.throws(() => activity.summarize({ ...session, schemaVersion: 50 }), { code: 'unsupported-version' });
  assert.throws(() => activity.summarize({ ...session, path: session.path + '.missing' }), { code: 'source-unavailable' });
  assert.throws(() => activity.summarize({ ...session, format: 'opencode' }), { code: 'unsupported-format' });
  appendFileSync(session.path, '{');
  assert.throws(() => activity.summarize({ ...session, format: 'opencode' }), { code: 'invalid-export' });
  const bounded = createActivity({ openSource: openActivityFile, maxSnapshotBytes: 8, maxRecordBytes: 8 });
  assert.equal(bounded.summarize(session).malformedLines, 1);
  assert.throws(() => bounded.summarize({ ...session, format: 'opencode' }), { code: 'source-too-large' });
  const broken = createActivity({ openSource() { throw new Error(secrets.service); } });
  assert.throws(() => broken.summarize(session), error => error.code === 'source-unavailable' &&
    !String(error.stack).includes(secrets.service) && !('cause' in error));
});

test('OpenCode rereads changed exports and skips byte reads on unchanged revisions', t => {
  const reads = [];
  const sample = native.opencode('npm test', tap, 'error', 'one.mjs');
  const { session, activity } = harness(t, 'opencode', sample, { openSource(path) {
    const reader = openActivityFile(path);
    return { ...reader, read(offset, length) { reads.push(offset); return reader.read(offset, length); } };
  } });
  assert.equal(activity.summarize(session).counts.tools, 1);
  assert.equal(activity.summarize(session).counts.tools, 1);
  assert.deepEqual(reads, [0]);
  sample.messages[1].parts.push({ type: 'patch', files: ['two.mjs'] });
  writeFileSync(session.path, JSON.stringify(sample, null, 2));
  assert.deepEqual(activity.query(session, { kind: 'files' }).items.map(fact => fact.path), ['one.mjs', 'two.mjs']);
  assert.deepEqual(reads, [0, 0]);
});

test('only confirmed edits are counted, while a Claude end-turn supplies recorded elapsed time', t => {
  const rows = [
    user('first', 10, { uuid: 't1' }),
    assistant([request('list', 'ListFiles', {}), request('grep', 'Bash', { command: 'grep needle example' })], 15),
    user([reply('list', 'listed')], 20, { toolUseResult: { files: ['read-only.mjs'] } }),
    user([reply('grep', '')], 21, { toolUseResult: { exitCode: 1 } }),
    { type: 'assistant', timestamp: 25, message: { stop_reason: 'end_turn', content: [] } },
  ];
  const { activity, session } = harness(t, 'claude', rows);
  const { counts } = activity.summarize(session);
  assert.equal(counts.files, 0);
  assert.equal(counts.errors, 0);
  assert.equal(counts.turnDurationMs, 15);
  assert.equal(activity.query(session, { kind: 'commands' }).items[0].exitCode, 1);
});

test('invariant [egress] argv preserves credential boundaries before rendering and masking', t => {
  const argv = ['env', 'VISIBLE=' + secrets.env, 'npm', 'test', '--token=' + secrets.flag];
  const wrapped = ['/bin/zsh', '-lc', 'VISIBLE="' + secrets.env + '" npm test --token "' + secrets.flag + '"'];
  for (const command of [argv, wrapped]) {
    const { activity, session } = harness(t, 'codex', native.codex(command, tap, 'note', 'file.mjs'));
    const result = JSON.stringify(activity.query(session, { kind: 'tests' }));
    assert.ok(!result.includes(secrets.env));
    assert.ok(!result.includes(secrets.flag));
    assert.ok(!result.includes('flag value'));
    assert.match(result, /"label":"npm test"/);
  }
});

test('agy background completion uses the recorded task ID and preserves the call-turn slice', t => {
  const { activity, session } = harness(t, 'agy', [
    step('USER_INPUT', { step_index: 1 }, 0, 'USER_EXPLICIT'),
    step('PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', id: 'a', args: { CommandLine: 'node --test' } }] }, 1),
    step('GENERIC', { content: 'Tool is running as a background task with task id: fixture-bg\nTask Description: test' }, 2),
    step('USER_INPUT', { step_index: 2 }, 3, 'USER_EXPLICIT'),
  ]);
  const read = () => activity.query(session, { kind: 'tests', range: { from: 1, to: 1 } }).items[0];
  assert.equal(read().exitCode, null);
  assert.equal(read().durationMs, null);
  const completion = task => step('SYSTEM_MESSAGE', {
    content: '<SYSTEM_MESSAGE>\n[Message] content=Task id "' + task +
      '" finished with result:\nCommand exited with code 0.\nCommand output:\n' + tap + '</SYSTEM_MESSAGE>',
  }, 8, 'SYSTEM');
  appendFileSync(session.path, jsonl([completion('unrelated')]));
  assert.equal(read().exitCode, null);
  appendFileSync(session.path, jsonl([completion('fixture-bg')]));
  assert.equal(read().exitCode, 0);
  assert.equal(read().durationMs, 7);
  assert.equal(read().resultSource.turn, 2);
  assert.equal(read().totals.total, 1);
});

test('timeline combines closed turn and time windows, with ordered and separately counted unknown times', t => {
  const rows = native.codex('npm test', tap, 'incident', 'example.mjs');
  rows.splice(4, 0, codexEvent('error', { message: 'later' }, 20),
    codexEvent('error', { message: 'tie A' }, 10), codexEvent('error', { message: 'tie B' }, 10),
    codexEvent('error', { message: 'unknown' }, null), codexEvent('approval_request', { reason: 'undated' }, null));
  rows.push(codexEvent('task_started', { turn_id: 't2' }, 1), codexEvent('error', { message: 'other turn' }, 10));
  const { session, activity } = harness(t, 'codex', rows);
  const page = hist(activity, session, { turn: 1 });
  assert.deepEqual(new Set(page.items.map(item => item.kind)),
    new Set(['commands', 'files', 'tests', 'errors', 'denials', 'approvals', 'tools', 'timing', 'compactions']));
  assert.deepEqual(page.items.filter(item => item.kind === 'errors').map(item => item.message),
    ['tie A', 'tie B', 'later', 'unknown']);
  assert.equal(page.items.find(item => item.message === 'unknown').source.at, null);
  const selected = hist(activity, session, { turn: { from: 1, to: 1 }, since: '1970-01-01T00:00:00.010Z', until: 10 });
  assert.deepEqual(selected.items.filter(item => item.kind === 'errors').map(item => item.message), ['tie A', 'tie B']);
  assert.equal(selected.missingTime, 2);
  assert.equal(hist(activity, session, { kind: 'errors', turn: 1, since: 50 }).counts.errors, null);
  const relative = hist(activity, { ...session, timeBasis: 'relative' }, { kind: 'errors', since: 0, turn: 1 });
  assert.equal(relative.missingTime, 1);
  assert.equal(relative.relativeTime, 3);
  assert.deepEqual(relative.items, []);
  for (const bad of ['2025-02-30', '2026-12-01T10:30:00', 0.5]) {
    assert.throws(() => hist(activity, session, { since: bad }), { code: 'invalid-time-range' });
  }
  assert.throws(() => hist(activity, session, { since: 11, until: 10 }), { code: 'invalid-time-range' });
});

test('invariant [idempotency] page cursors reproduce across instances and bind the complete query and source revision', t => {
  const { session, activity } = harness(t, 'codex', native.codex('npm test', tap, 'incident', 'example.mjs'));
  const options = { since: 0, limit: 2 };
  const first = hist(activity, session, options);
  const next = { ...options, cursor: first.nextCursor };
  assert.ok(first.nextCursor);
  assert.equal(first.nextOffset, 2);
  const second = hist(activity, session, next);
  assert.deepEqual(hist(createActivity({ openSource: openActivityFile }), session, next), second);
  const all = [...first.items, ...second.items];
  let cursor = second.nextCursor;
  while (cursor) {
    const page = hist(activity, session, { ...options, cursor });
    all.push(...page.items);
    cursor = page.nextCursor;
  }
  assert.deepEqual(all, hist(activity, session, { since: 0 }).items);
  for (const change of [{ since: 3 }, { turn: 1 }, { kind: 'commands' }]) {
    assert.throws(() => hist(activity, session, { ...next, ...change }), { code: 'cursor-expired' });
  }
  assert.throws(() => hist(activity, { ...session, id: 'other' }, next), { code: 'cursor-expired' });
  appendFileSync(session.path, '{');
  assert.throws(() => hist(activity, session, next), { code: 'cursor-expired' });
  const updated = hist(activity, session, options);
  assert.equal(updated.pending, true);
  writeFileSync(session.path, jsonl([{ schemaVersion: 9 }]));
  assert.throws(() => hist(activity, session, { ...options, cursor: updated.nextCursor }), { code: 'cursor-expired' });
});

test('project isolation rejects cross-project bindings before I/O and prevents cross-project cursor use', t => {
  let opens = 0;
  const { session, activity } = harness(t, 'codex', native.codex('npm test', tap, 'incident', 'example.mjs'), {
    openSource(path) { opens++; return openActivityFile(path); },
  });
  assert.throws(() => activity.query(bound(session), { kind: 'commands' }), { code: 'project-required' });
  assert.throws(() => activity.query(bound(session), { projectId: 'project-b', kind: 'timeline' }), { code: 'project-mismatch' });
  assert.throws(() => activity.summarize(session, undefined, { projectId }), { code: 'project-required' });
  assert.equal(opens, 0);
  const { nextCursor } = hist(activity, session, { limit: 1 });
  assert.throws(() => activity.query({ ...session, projectId: 'project-b' }, { projectId: 'project-b', kind: 'timeline',
    limit: 1, cursor: nextCursor }), { code: 'cursor-expired' });
  assert.deepEqual(
    createActivity({ openSource: openActivityFile, projectId }).query(bound(session), { kind: 'timeline', limit: 1 }),
    hist(activity, session, { limit: 1 }),
  );
});

test('maxBytes measures complete UTF-8 pages and a blocked item can resume without loss', t => {
  const rows = [codexEvent('task_started', { turn_id: 't1' }, 0),
    codexEvent('error', { message: '短' }, 1), codexEvent('error', { message: '长宽𠮷😀'.repeat(250) }, 2),
    codexEvent('error', { message: '末' }, 3)];
  const { session, activity } = harness(t, 'codex', rows);
  const exact = serializedBytes(hist(activity, session, { limit: 1 }));
  const page = hist(activity, session, { maxBytes: exact });
  assert.equal(serializedBytes(page), exact);
  assert.deepEqual(page.items.map(item => item.message), ['短']);
  assert.equal(page.truncated, true);
  const blocked = hist(activity, session, { maxBytes: exact + 100, cursor: page.nextCursor });
  assert.deepEqual(blocked.items, []);
  assert.equal(blocked.blockedByMaxBytes, true);
  assert.equal(blocked.nextCursor, page.nextCursor);
  assert.ok(serializedBytes(blocked) <= exact + 100);
  const resumed = hist(activity, session, { maxBytes: 8000, cursor: blocked.nextCursor });
  assert.equal(resumed.items.length, 2);
  assert.equal(resumed.items[1].message, '末');
  assert.equal(resumed.nextCursor, null);
  assert.throws(() => hist(activity, session, { maxBytes: 1 }), { code: 'max-bytes-too-small' });
});

test('OAR sources retain stream, sequence and nested pointer while masking inputs and IDs', t => {
  const streamId = ['fake-stream', 'example.invalid'].join('@');
  const rows = [
    { ...frame(1, { kind: 'turn_active', inputId: 'p' }), streamId, seq: 20 },
    { ...frame(2, { kind: 'tool_call_started', callId: 'c', tool: 'Shell', input: { command: 'npm test' } }), streamId, seq: 21 },
    { ...frame(3, { kind: 'tool_call_ended', callId: 'c', result: 'succeeded', exitCode: 0 }), streamId, seq: 22 },
  ];
  const { session, activity } = harness(t, 'oar', rows);
  const [fact] = hist(activity, session, { kind: 'commands' }).items;
  assert.equal(fact.source.file, 'transcript');
  assert.deepEqual({ ...fact.source, file: undefined }, { file: undefined, line: 2,
    byteOffset: Buffer.byteLength(jsonl(rows.slice(0, 1))), turn: 1, at: 2, streamId: '[REDACTED]', seq: 21,
    pointer: '/body/events/0' });
  assert.equal(fact.resultSource.seq, 22);
  assert.equal(fact.resultSource.at, 3);
});

test('legacy offset, range and summaries still support unbound sessions', t => {
  const { session, activity } = harness(t, 'codex', native.codex('npm test', tap, 'incident', 'example.mjs'));
  const first = activity.query(session, { kind: 'tools', range: { from: 1, to: 1 }, offset: 0, limit: 1 });
  assert.deepEqual(Object.keys(first), ['kind', 'items', 'counts', 'malformedLines', 'pending', 'turnCount', 'truncated', 'nextOffset']);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.items[0].source.file, session.path);
  assert.equal(activity.query(session, { kind: 'tools', offset: first.nextOffset }).nextOffset, null);
  assert.equal(activity.summarize(session, { from: 1, to: 1 }).counts.commands, 1);
});

test('Kimi legacy wire migration preserves original coordinates and validates versions before replay', t => {
  const rows = [
    { type: 'wire.header', version: '1.0', note: '测试' },
    { type: 'turn.prompt', turnId: 7, time: 1 },
    { type: 'context.append_message', turnId: 7, time: 2, message: { role: 'assistant', toolCalls: [
      { type: 'function', id: 'c', function: { name: 'Shell', arguments: '{"command":"npm test"}' } },
    ] } },
    loop('tool.result', { callId: 'c', result: { exitCode: 0, output: tap }, turnId: 7 }, 3),
  ];
  const { session, activity } = harness(t, 'kimi', rows);
  const [fact] = activity.query(session, { kind: 'tests' }).items;
  assert.equal(fact.command, 'npm test');
  assert.equal(fact.source.line, 3);
  assert.equal(fact.source.byteOffset, Buffer.byteLength(jsonl(rows.slice(0, 2))));
  assert.equal(fact.resultSource.line, 4);
  writeFileSync(session.path, jsonl([{ type: 'wire.header', version: '1.6' }, ...rows.slice(1)]));
  assert.throws(() => activity.query(session, { kind: 'tests' }), { code: 'unsupported-version' });
});

test('gold Codex rollout prefers explicit exits and patch moves over display output', t => {
  const rows = native.codex('npm test', tap, 'incident', 'example.mjs');
  rows[3].payload.output = 'Process exited with code 73\nOutput:\nignored';
  rows[4].payload.changes = { 'before.mjs': { type: 'update', move_path: 'after.mjs' } };
  const { session, activity } = harness(t, 'codex', rows);
  assert.equal(activity.query(session, { kind: 'commands' }).items[0].exitCode, 0);
  assert.deepEqual(activity.query(session, { kind: 'files' }).items.map(x => x.path), ['before.mjs', 'after.mjs']);
  assert.equal(activity.summarize(session).counts.compactions, 1);
});

test('gold Claude result-only user row handles parallel results without borrowing shared exit metadata', t => {
  const clipped = [{ type: 'text', text: 'trimmed output' }];
  const rows = [user('request', 1, { uuid: 't1' }),
    assistant([request('a', 'Bash', { command: 'npm test' }), request('b', 'Bash', { command: 'go test' })], 2),
    user([reply('b', clipped), reply('a', 'Error: Exit code 2', true)], 3, { toolUseResult: { exitCode: 99 } }),
    user('tool bookkeeping', 4, { tool_use_result: { elided: true } }),
    assistant([request('side', 'Bash', { command: 'pytest' })], 4),
    { ...assistant([request('ignored', 'Bash', { command: 'npm test' })], 5), isSidechain: true },
  ];
  const { session, activity } = harness(t, 'claude', rows);
  assert.equal(activity.summarize(session).turnCount, 1);
  assert.equal(activity.query(session, { kind: 'tools' }).items.length, 3);
  assert.deepEqual(activity.query(session, { kind: 'commands' }).items.map(x => x.exitCode), [2, null]);
});

test('gold OpenCode export retains snapshot pointers and timing across intermediate tool steps', t => {
  const root = native.opencode('npm test', tap, 'incident', 'example.mjs');
  root.messages[1].info.finish = 'tool-calls';
  root.messages[1].parts.push({ type: 'step-finish', reason: 'tool-calls' });
  root.messages.push({ info: { id: 'b', parentID: 't1', role: 'assistant', finish: 'stop', time: { completed: 65 } }, parts: [] });
  const { session, activity } = harness(t, 'opencode', root);
  const [timing] = activity.query(session, { kind: 'timing' }).items;
  assert.equal(timing.source.pointer, '/messages/2/info/time/completed');
  assert.equal(timing.durationMs, 65);
  assert.equal(activity.query(session, { kind: 'commands' }).items[0].exitCode, 0);
  assert.equal(activity.summarize(session).counts.approvals, null);
});

test('gold agy brain USER_REQUEST starts a turn and CHECKPOINT preserves ambiguity and does not assert compaction', t => {
  const rows = [
    step('USER_REQUEST', { step_index: 1 }, 1, 'USER_EXPLICIT'),
    step('PLANNER_RESPONSE', { tool_calls: ['a', 'b'].map(id => ({ id, name: 'run_command', args: { CommandLine: 'npm test' } })) }, 2),
    step('GENERIC', { content: 'Command exited with code 0.' }, 3),
    step('CHECKPOINT', { step_index: 4 }, 4, 'SYSTEM'),
    step('GENERIC', { tool_call_id: 'b', content: 'Command exited with code 9.' }, 5),
  ];
  const { session, activity } = harness(t, 'agy', rows);
  const [fact] = activity.query(session, { kind: 'commands', range: { from: 1, to: 1 } }).items;
  assert.equal(fact.exitCode, 9);
  assert.equal(fact.resultSource.line, 5);
  assert.equal(activity.summarize(session).counts.compactions, null);
});

test('invariant [retry] project-bound append verifies the old prefix and handles changed middle bytes deterministically', t => {
  const padding = codexEvent('token_count', { padding: '.'.repeat(2048) });
  const start = codexEvent('task_started', { turn_id: 't1' }, 0);
  const issue = message => codexEvent('error', { message }, 1);
  const original = [start, padding, issue('old'), padding, issue('end')];
  const { session, activity } = harness(t, 'codex', original);
  const first = hist(activity, session, { limit: 1 });
  const more = { cursor: first.nextCursor, limit: 1 };
  const rewritten = [start, padding, issue('new'), padding, issue('end'), issue('add')];
  writeFileSync(session.path, jsonl(rewritten));
  assert.throws(() => hist(activity, session, more), { code: 'cursor-expired' });
  const page = hist(activity, session);
  assert.deepEqual(page.items.map(x => x.message), ['new', 'end', 'add']);
  assert.deepEqual(page, hist(createActivity({ openSource: openActivityFile }), session));

  appendFileSync(session.path, '{');
  assert.equal(hist(activity, session).pending, true);
  appendFileSync(session.path, jsonl([issue('repaired')]).slice(1));
  const appended = hist(activity, session);
  assert.equal(appended.pending, false);
  assert.deepEqual(appended.items.map(x => x.message), ['new', 'end', 'add', 'repaired']);
  assert.deepEqual(appended, hist(createActivity({ openSource: openActivityFile }), session));
});

test('invariant [egress] bound logical fallback redacts a whole pathname before picking a basename', () => {
  const row = Buffer.from(jsonl([codexEvent('error', { message: 'bounded' }, 1)]));
  const session = { id: 'fixture', format: 'codex', path: '/logs/' + ['Bearer', 'prefix/synthetic', 'suffix'].join(' ') };
  const activity = createActivity({ openSource(path, binding) {
    assert.equal(path, session.path);
    assert.deepEqual(binding, { projectId, sessionId: session.id, format: session.format });
    return {
      stat: () => ({ identity: 'generation', revision: 'version', size: row.length }),
      read: (offset, length) => row.subarray(offset, offset + length),
      close() {},
    };
  } });
  assert.equal(hist(activity, session).items[0].source.file, '[REDACTED] suffix');
});

test('vendored Kimi migrations retain upstream version boundaries and leave source records untouched', () => {
  const call = Object.freeze({ type: 'function', id: 'c', function: Object.freeze({ name: 'Shell', arguments: null }) });
  const row = Object.freeze({ type: 'context.append_message', message: Object.freeze({ toolCalls: Object.freeze([call]) }) });
  assert.deepEqual(migrateV1_0ToV1_1.migrateRecord(row).message.toolCalls, [
    { type: 'function', id: 'c', name: 'Shell', arguments: null },
  ]);
  assert.equal(row.message.toolCalls[0], call);
  const approval = { type: 'permission.record_approval_result', action: 'run command',
    result: { scope: 'session', decision: 'approved' } };
  assert.equal(migrateV1_1ToV1_2.migrateRecord(approval).sessionApprovalRule, 'Bash');
  for (const record of [{ ...approval, action: 'run background command' },
    { ...approval, sessionApprovalRule: 'existing' }, { ...approval, result: { decision: 'rejected' } }]) {
    assert.equal(migrateV1_1ToV1_2.migrateRecord(record), record);
  }
  assert.equal(migrateV1_2ToV1_3.migrateRecord(approval), approval);
  const usage = { type: 'goal.account_usage', time: 12, tokensUsed: 4, wallClockMs: 8, goalId: 'legacy' };
  const update = migrateV1_3ToV1_4.migrateRecord(usage);
  assert.deepEqual(update, { type: 'goal.update', time: 12, tokensUsed: 4, wallClockMs: 8 });
  assert.deepEqual(migrateV1_4ToV1_5.migrateRecord(update), { ...update, wallClockResumedAt: 12 });
  const paused = { ...update, status: 'paused' };
  assert.equal(migrateV1_4ToV1_5.migrateRecord(paused), paused);
});

test('Kimi wire version persists across append and a conflicting header leaves an old index intact', t => {
  const rows = [{ type: 'wire.header', version: '1.1' }, { type: 'turn.prompt', turnId: 0, time: 0 }];
  const { session, activity } = harness(t, 'kimi', rows);
  assert.throws(() => activity.summarize({ ...session, wireVersion: '1.5' }), { code: 'unsupported-version' });
  assert.equal(activity.summarize(session).turnCount, 1);
  appendFileSync(session.path, jsonl([loop('tool.call', { call: { id: 'c', name: 'Shell', arguments: { command: 'npm test' } } }, 1),
    loop('tool.result', { callId: 'c', exitCode: 0 }, 2)]));
  assert.equal(activity.query(session, { kind: 'commands' }).items[0].resultSource.line, 4);
  appendFileSync(session.path, jsonl([{ type: 'wire.header', version: '1.5' }]));
  assert.throws(() => activity.summarize(session), { code: 'unsupported-version' });
  writeFileSync(session.path, jsonl(rows));
  assert.equal(activity.summarize(session).turnCount, 1);
  assert.deepEqual(activity.query(session, { kind: 'commands' }).items, []);
});
