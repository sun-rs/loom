import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountName, nativeId } from './providers.mjs';

export function nativeHookFields(payload, fields, accepted) {
  const projected = {};
  for (const field of fields) {
    const value = payload[field] ?? (field.includes('_') ? payload[field] :
      payload[field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)]);
    if (accepted(value)) projected[field] = value;
  }
  return projected;
}

export function projectNative(cli, row) {
  if (!row || typeof row !== 'object') return null;
  if (cli === 'codex' && (row.hook_event_name !== 'SessionStart' || row.source === 'compact' ||
      row.isSidechain || row.agent_id)) return null;
  const sessionId = nativeId(cli, row.session_id ?? row.conversation_id ?? row.conversationId);
  const cwd = row.cwd ?? row.workspace?.current_dir ?? row.workspace?.project_dir;
  const account = accountName(row.account_email ?? row.account?.email ?? row.email);
  const model = cli === 'codex' && typeof row.model === 'string' && /^[a-z0-9./_-]{1,96}$/i.test(row.model) ? row.model : null;
  const agent_state = typeof row.agent_state === 'string' && /^[a-z_]{1,32}$/.test(row.agent_state) ? row.agent_state : null;
  const task_count = Number.isSafeInteger(row.task_count) && row.task_count >= 0 ? row.task_count : 0;
  return { sessionId, cwd: typeof cwd === 'string' && cwd.startsWith('/') ? cwd : null, account, ...(model && { model }),
    ...(cli === 'agy' && { agent_state, task_count }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cli, sink] = process.argv.slice(2);
  const parts = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 256 * 1024) process.exit(1);
    parts.push(chunk);
  }
  try {
    const projected = projectNative(cli === 'codex-id' ? 'codex' : cli, JSON.parse(Buffer.concat(parts)));
    const evidence = projected && (cli === 'codex-id' ? { sessionId: projected.sessionId, cwd: projected.cwd } : projected);
    if (evidence) {
      const temp = `${sink}.${randomUUID()}`;
      writeFileSync(temp, JSON.stringify(evidence), { mode: 0o600, flag: 'wx' });
      renameSync(temp, sink);
      if (cli === 'agy') process.stdout.write(`agent_state=${evidence.agent_state ?? 'unknown'} task_count=${evidence.task_count}\n`);
    }
  } catch { process.exitCode = 1; }
}
