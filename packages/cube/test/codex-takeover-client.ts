import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AppServerHost, type AppServerHostOptions } from 'agent-codex-host';
import { cubeRuntimes } from '../src/index.ts';

const [phase, options, threadId] = process.argv.slice(2);
const host = new AppServerHost(JSON.parse(options) as AppServerHostOptions);
const runtime = cubeRuntimes({ codex: host }).require('codex-hosted');
const installation = await runtime.installation?.();
assert.ok(installation?.kind === 'available');
const session = await runtime.session(installation, { cwd: host.cwd, resume: threadId });

try {
  if (phase === 'start') assert.equal((await session.prompt('Wait while I reconnect')).kind, 'accepted');
  const status = session.status().value.kind;
  if (phase === 'start') {
    assert.equal(status, 'running');
    console.log(JSON.stringify({ pid: process.pid, status }));
  } else {
    const result = await session.abort();
    assert.equal(result.kind, 'accepted', result.kind === 'rejected' ? result.reason : undefined);
    assert.equal(result.response.body.kind, 'accepted');
    const until = Date.now() + 2000;
    while (session.status().value.kind !== 'idle' && Date.now() < until) await delay(10);
    const ends = session.records().flatMap(record => record.kind === 'frame'
      ? record.body.events.filter(event => event.kind === 'turn_ended') : []);
    assert.equal(ends.length, 1);
    assert.equal(ends[0].outcome.kind, 'aborted');
    assert.ok(session.records().some(record => record.seq === result.response.seq &&
      record.kind === 'response' && record.body.kind === 'accepted'));
    assert.equal(session.status().value.kind, 'idle');
    assert.equal((await session.abort()).kind, 'rejected');
    console.log(JSON.stringify({ pid: process.pid, status, turn: ends[0].forkAnchor }));
  }
} finally {
  await session.dispose();
}
