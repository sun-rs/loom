import { nativeHookFields } from '../../lib/agent-session/lib/native-evidence.mjs';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalize } from './hooks.mjs';
import { deliveryId } from '../../inbox/message.mjs';
import { hostMetadataDenial, hostToolDenial } from '../../lib/host-tool-guard.mjs';
import { recordSeniorToolDenial } from '../../lib/senior-tool-guard.mjs';
import { literalShellArgv } from '../../lib/shell-executables.mjs';

const [sink] = process.argv.slice(2);
const payload = JSON.parse(readFileSync(0, 'utf8'));
const { LOOM_SENIOR_TOOL_LOG: guardLog, LOOM_SENIOR_TOOL_PROJECT: project } = process.env;
let metadataDenial;
if (payload.hook_event_name === 'PreToolUse') {
  const denial = hostToolDenial(payload.tool_name, payload.tool_input, process.env, payload.cwd) ??
    recordSeniorToolDenial(guardLog, project, payload.cwd, payload.tool_name, payload.tool_input);
  if (denial) process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: denial,
  } }));
  if (denial === hostMetadataDenial) {
    const argv = literalShellArgv(payload.tool_input?.command ?? payload.tool_input?.cmd);
    metadataDenial = { reason: denial, ...(argv && { commandDigest: createHash('sha256').update(JSON.stringify(argv)).digest('hex') }) };
  }
}
const startup = payload.hook_event_name === 'SessionStart' &&
  typeof payload.session_id === 'string' && payload.session_id;
if (sink && !payload.isSidechain && !payload.agent_id && (startup || normalize(payload))) {
  // Keep native identifiers for the caller to correlate events and deduplicate replays.
  // Follow relay/hooks.mjs and omit prompt text, tool arguments, and outputs.
  const fields = ['hook_event_name', 'session_id', 'turn_id', 'transcript_path', 'cwd', 'source',
    'tool_name', 'tool_use_id', 'last_assistant_message'];
  const row = { receivedAt: Date.now(), deliveryId: deliveryId(payload.prompt), is_interrupt: payload.is_interrupt,
    ...(metadataDenial && { metadataDenial }),
    ...nativeHookFields(payload, fields, value => typeof value === 'string' || value === null) };
  const line = Buffer.from(`${JSON.stringify(row)}\n`);
  mkdirSync(dirname(sink), { recursive: true, mode: 0o700 });
  const fd = openSync(sink, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND |
    constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Codex hook sink must be a regular file');
    if (writeSync(fd, line) !== line.length) throw new Error('Incomplete Codex hook append');
  } finally {
    closeSync(fd);
  }
}
