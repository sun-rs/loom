#!/opt/homebrew/bin/node
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexModel, defaultCodexHome, limits } from './config.mjs';
import { pilotRpcRefusal } from './codex-policy.mjs';
import { admitsNoMcp } from '../../packages/codex-hosted/src/mcp-admission.ts';

const cwd = process.cwd();
const runtime = process.env.LOOM_WORKER_RUNTIME, profile = process.env.LOOM_CODEX_PROFILE;
const codex = process.env.LOOM_CODEX_BACKEND;
const effort = process.env.LOOM_CODEX_EFFORT ?? 'medium';
if (!['medium', 'high'].includes(effort)) throw new Error('Unsupported Codex reasoning effort');
if (!runtime || !profile || !codex) throw new Error('Missing managed Worker policy');
const state = JSON.parse(readFileSync(join(runtime, '.pilot-worker.json'), 'utf8'));
const env = { ...process.env, CODEX_HOME: defaultCodexHome, CODEX_SQLITE_HOME: runtime, RUST_LOG: 'off' };
for (const key of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_ACCOUNT', 'NODE_OPTIONS']) delete env[key];

const backend = spawn(codex, [
  ...process.argv.slice(2), '-c', 'model=' + JSON.stringify(codexModel), '-c', 'model_provider="openai"',
  '-c', 'web_search="disabled"',
  '-c', `model_reasoning_effort=${JSON.stringify(effort)}`,
  '-c', 'otel.exporter="none"',
  '-c', 'otel.log_user_prompt=false',
], { env, stdio: ['pipe', 'pipe', 'ignore'] });

function ledger(event) {
  writeFileSync(join(runtime, '.native-evidence.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', { flag: 'a', mode: 0o600 });
}
function book() {
  // App admission accounts for the shared limit. The proxy also checks
  // its own native starts and the deadline before sending a turn.
  if (Date.now() >= state.deadline || used >= state.turns || state.turns > limits.codex) return false;
  const fd = openSync(join(runtime, `.turn-${++used}`), 'wx', 0o600);
  closeSync(fd);
  ledger({ label: 'codex.turn.start', number: used });
  return true;
}
const send = row => backend.stdin.write(JSON.stringify(row) + '\n');
const emit = row => process.stdout.write(JSON.stringify(row) + '\n');
const refusal = (id, message) => emit({ id, error: { code: -32602, message } });
let verified = false, used = 0, openId, thread, opening;
const accountId = 'pilot-account-admission';
const toolsId = 'pilot-tool-admission';
const held = [];
const timer = setTimeout(() => backend.kill(), Math.max(1, state.deadline - Date.now()));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => backend.kill());
process.stdin.on('end', () => backend.stdin.end());
backend.once('error', () => process.exit(1));
backend.once('exit', code => { clearTimeout(timer); process.exitCode = code ?? 1; process.stdin.destroy(); });

function admit(row) {
  const { id, method } = row;
  if (method === undefined) return;
  const error = pilotRpcRefusal(row, { thread, opened: openId !== undefined, cwd, model: codexModel, book });
  if (error) return id === undefined ? undefined : refusal(id, error);
  if (method === 'thread/start') {
    openId = id;
    row.params = { cwd, model: codexModel, permissions: profile, approvalPolicy: 'never', ephemeral: true, experimentalRawEvents: true };
  }
  send(row);
}
const input = createInterface({ input: process.stdin });
input.on('line', line => {
  const row = JSON.parse(line);
  if (row.method === 'initialize') return admit(row);
  if (row.method === 'initialized') {
    admit(row);
    send({ id: accountId, method: 'account/read', params: { refreshToken: false } });
    return;
  }
  if (verified) admit(row);
  else held.push(row);
});
createInterface({ input: backend.stdout }).on('line', line => {
  const row = JSON.parse(line);
  if (row.id === toolsId) {
    if (!admitsNoMcp(row.result, process.argv.slice(2))) return refusal(openId, 'Native Codex has external MCP servers');
    thread = opening.result.thread?.id;
    return emit(opening);
  }
  if (row.id === accountId) {
    const account = row.result?.account;
    verified = account?.type === 'chatgpt' && account?.planType === 'pro' &&
      typeof account.email === 'string' && !/billie[._ -]*fitser/i.test(account.email);
    ledger({ label: 'codex.account', defaultHome: true, chatgptPro: verified });
    for (const waiting of held.splice(0)) verified ? admit(waiting) : refusal(waiting.id, 'Default account did not pass pilot admission');
    return;
  }
  if (openId !== undefined && row.id === openId && row.result) {
    const { model, reasoningEffort } = row.result;
    if (model !== codexModel || reasoningEffort !== effort || row.result.activePermissionProfile?.id !== profile || row.result.approvalPolicy !== 'never') {
      refusal(openId, 'Native Codex did not confirm the Worker model and permissions');
      return;
    }
    ledger({ label: 'codex.thread', model, effort: reasoningEffort });
    opening = row;
    return send({ id: toolsId, method: 'mcpServerStatus/list', params: { threadId: row.result.thread?.id, limit: 100, detail: 'toolsAndAuthOnly' } });
  }
  if (row.method === 'model/rerouted' && row.params?.toModel !== codexModel) {
    ledger({ label: 'codex.reroute' });
    backend.kill();
    return;
  }
  if (row.method !== 'account/updated') emit(row);
});
