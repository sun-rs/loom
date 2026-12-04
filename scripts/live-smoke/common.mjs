import { budgetStatus } from './budget.mjs';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AppServerHost, cubeRuntimes, openHist } from '../../packages/cube/src/index.ts';
import { AppServerClient } from '../../packages/codex-hosted/src/app-server-client.ts';
import { createCubeState } from '../../packages/cube-state/src/index.ts';

export const codexExe = '/opt/homebrew/bin/codex';
export const model = 'gpt-6.2-sol';
export { assert, join, delay, cubeRuntimes, openHist, createCubeState };
export function log(label, data = {}) {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), label, ...data }));
}
export function safeError(error) {
  return String(error.message ?? error).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/https?:\/\/[^\s"']+/g, '[url]').slice(0, 750);
}
export async function check(name, operation) {
  const started = performance.now();
  try {
    const evidence = await operation();
    log(name, { result: 'PASS', ms: Math.round(performance.now() - started), ...evidence });
    return evidence;
  } catch (error) {
    process.exitCode = 1;
    log(name, { result: 'FAIL', ms: Math.round(performance.now() - started), reason: safeError(error) });
    return undefined;
  }
}
export async function until(label, read, timeout = 30000, interval = 40) {
  const start = Date.now();
  do {
    const result = await read();
    if (result) return result;
    await delay(interval);
  } while (Date.now() - start < timeout);
  throw new Error('Timeout: ' + label + ' (' + timeout + 'ms)');
}
export function codexHost(base, tag, { inMemory = false, seed = false } = {}) {
  const cwd = join(base, 'cwd');
  const state = join(base, 'state');
  const codexHome = seed ? join(base, 'sqlite-seed-home') : join(homedir(), '.codex');
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  if (seed) mkdirSync(codexHome, { mode: 0o700 });
  const command = join(base, 'native-backend');
  const preload = new URL('./guard-preload.mjs', import.meta.url).href;
  const flags = inMemory ? [`log_dir=${JSON.stringify(base)}`, 'history.persistence="none"',
    'experimental_thread_store={type="in_memory",id="cube-live-smoke"}'] : [];
  if (!existsSync(command)) writeFileSync(command, [
    '#!/bin/sh',
    'exec ' + codexExe + ' "$@" -c \'daybreak=false\' -c \'include_collaboration_mode_instructions=false\' -c \'otel.exporter="none"\' -c \'otel.log_user_prompt=false\'' +
      flags.map(flag => ` -c '${flag.replaceAll("'", "'\\''")}'`).join(''),
    '',
  ].join('\n'), { mode: 0o700 });
  return new AppServerHost({
    scope: 'cube-live-smoke-' + tag + '-' + base,
    cwd: realpathSync(cwd), stateDir: state, codexHome,
    command, effort: 'low', sandbox: 'read-only', startupMs: seed ? 12_000 : 150_000,
    disabledFeatures: ['hooks', 'plugins'], disableWebSearch: true,
    env: { OPENAI_API_KEY: undefined, OPENAI_BASE_URL: undefined, CODEX_API_KEY: undefined,
      CODEX_ACCOUNT: undefined, RUST_LOG: 'off', ...(inMemory && { CODEX_SQLITE_HOME: base }),
      NODE_OPTIONS: '--import=' + preload },
  });
}
export async function rpc(host, method, parameters) {
  const endpoint = await host.ensure();
  const { client } = await AppServerClient.connect(endpoint.socket, 'host');
  try { return await client.request(method, parameters); }
  finally { client.close(); }
}
export async function preflight(host) {
  const started = performance.now();
  const health = await host.health() ?? (await host.ensure(), await host.health());
  const startupMs = Math.round(performance.now() - started);
  assert.ok(health?.backendPid && health?.pid);
  assert.ok(![health.pid, health.backendPid].includes(26721));
  assert.equal(health.modelReroute, false);
  assert.ok(budgetStatus().supervisors.includes(health.pid), 'Missing Codex supervisor turn guard');
  const { account } = await rpc(host, 'account/read', { refreshToken: false });
  assert.equal(account?.type, 'chatgpt');
  assert.equal(account.planType, 'pro');
  assert.ok(typeof account.email === 'string' && !/billie[._ -]*fitser/i.test(account.email), 'Default account did not pass smoke admission');
  const models = await rpc(host, 'model/list', { limit: 100 });
  assert.ok(models.data.some(item => item.model === model));
  log('codex.preflight', { accountType: account.type, plan: account.planType, model,
    backendPid: health.backendPid, supervisorPid: health.pid, version: health.version, startupMs });
  return health;
}
export function replayRecords(history, key) {
  return [...history.read({ key })].filter(row => row.source === 'oar-record').map(row => row.body);
}
export function nativeRecords(session, method, after = -1) {
  return session.records().filter(row => row.seq > after && row.kind === 'frame' && row.body.type === method);
}
export function latestSeq(session) { return session.records().at(-1)?.seq ?? -1; }
export function turnEnded(session, after, turnId) {
  return until('turn/completed ' + (turnId ?? ''), () =>
    nativeRecords(session, 'turn/completed', after).find(row => !turnId || row.body.native.turn.id === turnId));
}
export async function nativeTurns(host, id) {
  const result = await rpc(host, 'thread/read', { threadId: id, includeTurns: true });
  return result.thread.turns;
}
export async function prompt(session, input, inputId, ledger) {
  const before = latestSeq(session);
  const started = performance.now();
  if (ledger) appendFileSync(ledger, JSON.stringify({ attempt: 'prompt', threadId: session.id, inputId }) + '\n');
  const response = await session.prompt(input, { inputId });
  assert.equal(response.kind, 'accepted', response.reason);
  return { before, response, started };
}

export async function replayState(history, live, key, expected = {}) {
  const rows = [...history.read({ key })];
  assert.ok(rows.length, 'Missing Hist records');
  assert.ok(rows.every((row, index) => row.cursor === index + 1), 'Hist cursor gap');
  const head = history.sessions().find(row => row.key.runtime === key.runtime && row.key.nativeId === key.nativeId);
  assert.equal(head.lastCursor, rows.length);
  const snapshot = await until('live State reached Hist head', () =>
    live.get(key)?.cursor === head.lastCursor && live.get(key), 6000);
  const replay = createCubeState(history);
  try {
    await replay.ready;
    assert.deepEqual(replay.get(key), snapshot);
    assert.equal(snapshot.gap, undefined);
    if (expected.status) assert.equal(snapshot.status, expected.status);
    if (expected.outcome) assert.equal(snapshot.lastTurnOutcome?.kind, expected.outcome);
    return { rows: rows.length, status: snapshot.status, outcome: snapshot.lastTurnOutcome?.kind };
  } finally { await replay.close(); }
}
