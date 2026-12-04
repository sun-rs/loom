#!/opt/homebrew/bin/node
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codex, codexModel, limits } from './config.mjs';

const cwd = process.cwd();
const state = JSON.parse(readFileSync(join(cwd, '.pilot-worker.json'), 'utf8'));
const env = { ...process.env, CODEX_HOME: cwd, CODEX_SQLITE_HOME: cwd, RUST_LOG: 'off' };
for (const key of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_ACCOUNT', 'NODE_OPTIONS']) delete env[key];

const backend = spawn(codex, [
  ...process.argv.slice(2), '-c', 'model=' + JSON.stringify(codexModel), '-c', 'model_provider="openai"',
  '-c', 'cli_auth_credentials_store="file"', '-c', 'web_search="disabled"',
  '-c', 'model_reasoning_effort="medium"', '-c', 'sandbox_mode="workspace-write"',
  '-c', 'otel.exporter="none"',
  '-c', 'otel.log_user_prompt=false', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
  '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'sandbox_workspace_write.network_access=false',
  '--disable', 'hooks', '--disable', 'plugins',
], { env, stdio: ['pipe', 'pipe', 'ignore'] });

function ledger(event) {
  writeFileSync(join(cwd, '.native-evidence.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', { flag: 'a', mode: 0o600 });
}
function book() {
  // OAR backend processes do not share memory. The host reserves a distinct
  // global range per card before spawn. A proxy may consume only its allocation.
  if (Date.now() >= state.deadline || used >= state.turns || state.turns > limits.codex) return false;
  const fd = openSync(join(cwd, `.turn-${++used}`), 'wx', 0o600);
  closeSync(fd);
  ledger({ label: 'codex.turn.start', number: used });
  return true;
}
const send = row => backend.stdin.write(JSON.stringify(row) + '\n');
const emit = row => process.stdout.write(JSON.stringify(row) + '\n');
const refusal = (id, message) => emit({ id, error: { code: -32602, message } });
const allowed = new Set(['initialize', 'initialized', 'thread/start', 'thread/read', 'turn/start', 'turn/interrupt', 'thread/unsubscribe', 'account/rateLimits/read']);
let verified = false, used = 0, openId, thread;
const accountId = 'pilot-account-admission';
const held = [];
const timer = setTimeout(() => backend.kill(), Math.max(1, state.deadline - Date.now()));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => backend.kill());
process.stdin.on('end', () => backend.stdin.end());
backend.once('error', () => process.exit(1));
backend.once('exit', code => { clearTimeout(timer); process.exitCode = code ?? 1; process.stdin.destroy(); });

function admit(row) {
  const { id, method, params = {} } = row;
  if (method === undefined) return;
  if (!allowed.has(method)) return id === undefined ? undefined : refusal(id, 'RPC is outside the pilot allowlist');
  if (method === 'thread/start') {
    if (openId !== undefined || params.cwd !== cwd || params.model !== codexModel) return refusal(id, 'Pilot thread cwd or Sol model mismatch');
    openId = id;
  }
  if (method === 'turn/start' && (params.threadId !== thread || !thread ||
    params.model && params.model !== codexModel || params.effort && params.effort !== 'medium' || !book()))
    return refusal(id, 'Pilot thread, model, reasoning effort or budget mismatch');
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
    if (model !== codexModel || reasoningEffort !== 'medium') {
      refusal(openId, 'Native Codex did not confirm Sol medium');
      return;
    }
    thread = row.result.thread?.id;
    ledger({ label: 'codex.thread', model, effort: reasoningEffort });
  }
  if (row.method === 'model/rerouted' && row.params?.toModel !== codexModel) {
    ledger({ label: 'codex.reroute' });
    backend.kill();
    return;
  }
  if (row.method !== 'account/updated') emit(row);
});
