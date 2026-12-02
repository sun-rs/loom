import {
  migrateV1_0ToV1_1, migrateV1_1ToV1_2, migrateV1_2ToV1_3, migrateV1_3ToV1_4, migrateV1_4ToV1_5,
} from './kimi-wire-migrations.mjs';

const list = value => Array.isArray(value) ? value : [];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const approvals = new Set(['approval_request', 'exec_approval_request', 'apply_patch_approval_request',
  'request_permissions', 'session/request_permission', 'permission_request', 'can_use_tool', 'approval',
  'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval']);
const denied = new Set(['sandbox_denied', 'sandbox_rejected', 'sandbox_blocked', 'sandbox_violation']);
const issues = new Set(['error', 'stream_error', 'api_error', 'runtime_error', 'tool_error']);
const shell = /^(?:bash|shell|shell_command|exec_command|run_command|terminal|commandExecution|functions\.exec_command)$/i;
const edit = /^(?:apply_patch|fileChange|edit|write|multiedit|notebookedit|write_to_file|write_?file|create_?file|replace_file_content|multi_replace_file_content|(?:\w+_)?fast_apply_edits)$/i;

export const formats = {
  codex: { decode: codex, zero: ['commands', 'tests', 'files', 'errors', 'tools', 'compactions'] },
  claude: { decode: claude, zero: ['commands', 'tests', 'files', 'errors', 'tools', 'compactions'] },
  agy: { decode: agy, zero: ['tools'] },
  opencode: { decode: opencode, snapshot: true, zero: ['commands', 'tests', 'files', 'errors', 'tools', 'compactions'] },
  kimi: { decode: kimi, prepare: prepareKimi, zero: [] },
  oar: { decode: oar, zero: [] },
};

function signals(out, type, row) {
  if (denied.has(type) || [row.code, row.error?.code, row.failure, row.status].some(value => denied.has(value))) {
    out.issue('denials', type, row.reason ?? row.message ?? row.error);
  } else if (approvals.has(type)) {
    const native = row.native ?? row;
    if (type === 'session/request_permission' && (native.toolCall?.title === 'AskUserQuestion' ||
        list(native.options).some(option => typeof option?.optionId === 'string' && /^q\d+_opt_\d+$/.test(option.optionId)))) return;
    out.issue('approvals', type, row.reason ?? row.message ?? native.reason);
  } else if (issues.has(type)) {
    out.issue('errors', type, row.message ?? row.error ?? row.reason);
  }
}

function codex(row, out) {
  if (!object(row.payload) || !['session_meta', 'turn_context', 'event_msg', 'response_item',
    'compacted', 'token_usage_record'].includes(row.type)) return false;
  const p = row.payload;
  out.context(p.turn_id, row.timestamp);
  if (row.type === 'turn_context' && p.turn_id != null) out.turn(p.turn_id);
  if (row.type === 'compacted') out.compact(p.compaction_id, 'replacement', true);
  if (row.type === 'response_item') {
    if (p.type === 'message' && ['assistant', 'user', 'developer'].includes(p.role)) {
      out.message(p.id ?? p.message_id, p.role, p.content, undefined, p.partial === true);
    }
    if (['function_call', 'custom_tool_call', 'local_shell_call', 'mcp_tool_call'].includes(p.type)) {
      out.call(p.call_id ?? p.id, p.name ?? (p.type === 'local_shell_call' ? 'exec_command' : p.type), p);
    } else if (['function_call_output', 'custom_tool_call_output', 'mcp_tool_call_output'].includes(p.type)) {
      out.result(p.call_id, p, 'codex-output');
    }
  }
  if (row.type !== 'event_msg') return true;
  const type = p.type;
  if (['agent_message', 'user_message'].includes(type) && p.message_id != null) {
    out.message(p.message_id, type === 'user_message' ? 'user' : 'assistant', p.message);
  }
  if (['agent_message_delta', 'text_delta', 'reasoning_delta'].includes(type)) {
    out.message(p.message_id ?? p.item_id, 'assistant', p.delta ?? p.text, undefined, true);
  }
  if (['task_started', 'turn_started'].includes(type)) out.turn(p.turn_id);
  if (['task_complete', 'turn_complete', 'turn_aborted'].includes(type)) out.end(undefined, type !== 'turn_aborted');
  if (type === 'context_compacted') out.compact(p.compaction_id, 'marker', true);
  if (['exec_command_begin', 'exec_command_end'].includes(type)) {
    out.call(p.call_id, 'exec_command', p);
    if (type === 'exec_command_end') out.result(p.call_id, p, 'process');
  }
  if (['patch_apply_begin', 'patch_apply_end', 'apply_patch_begin', 'apply_patch_end'].includes(type)) {
    out.call(p.call_id, 'apply_patch', p);
    if (type.endsWith('_end')) out.result(p.call_id, p, 'edit');
  }
  if (type === 'mcp_tool_call_begin') out.call(p.call_id, p.invocation?.tool ?? 'mcp_tool_call', p);
  if (type === 'mcp_tool_call_end') out.result(p.call_id, p);
  if (type === 'item_completed' && object(p.item) && typeof p.item.type === 'string') {
    const item = p.item;
    if (shell.test(item.type) || edit.test(item.type)) {
      out.call(item.call_id ?? item.id, item.type, item);
      out.result(item.call_id ?? item.id, item, shell.test(item.type) ? 'process' : 'edit');
    }
  }
  signals(out, type, p);
  return true;
}

function claude(row, out) {
  if (!['user', 'assistant', 'system', 'result', 'control_request', 'file-history-snapshot',
    'progress', 'summary', 'queue-operation', 'permission_request', 'error'].includes(row.type)) return false;
  if (row.isSidechain || row.parent_tool_use_id != null || row.parentToolUseId != null) return true;
  out.context(undefined, row.timestamp);
  if (row.subtype === 'compact_boundary') out.compact(row.uuid);
  const content = row.message?.content ?? row.content;
  const results = list(content).filter(part => part?.type === 'tool_result');
  if (row.type === 'user' && !row.subtype && !row.isMeta && !row.isCompactSummary && !(row.toolUseResult ?? row.tool_use_result) &&
      !results.length && (typeof content === 'string' || list(content).some(part => part?.type === 'text'))) out.turn(row.uuid);
  if (['user', 'assistant'].includes(row.type) && !row.isMeta && !row.isCompactSummary) {
    const message = Array.isArray(content) ? content.filter(part => part?.type === 'text') : content;
    if (row.type !== 'assistant' || row.message?.stop_reason !== null) {
      out.message(row.message?.id ?? row.uuid, row.type, message, undefined, row.partial === true || row.message?.partial === true);
    }
  }
  for (const part of list(content)) {
    if (row.type === 'assistant' && part?.type === 'tool_use') out.call(part.id, part.name, part);
    if (row.type === 'user' && part?.type === 'tool_result') {
      const metadata = results.length === 1 ? row.toolUseResult ?? row.tool_use_result : null;
      out.result(part.tool_use_id, { ...metadata, ...part }, 'claude');
    }
  }
  if (row.type === 'control_request') signals(out, row.request?.subtype, row.request ?? {});
  if (row.type === 'assistant' && row.message?.stop_reason === 'end_turn') out.end();
  signals(out, row.subtype ?? row.type, row);
  if (row.type === 'result' && row.is_error === true) out.issue('errors', 'result', row.errors ?? row.result);
  return true;
}

function agy(row, out) {
  if (!['MODEL', 'USER', 'USER_EXPLICIT', 'SYSTEM', 'TOOL'].includes(row.source) || typeof row.type !== 'string') return false;
  if (row.agent_id || row.agentId) return true;
  out.context(row.turn_id, row.completed_at ?? row.created_at ?? row.timestamp);
  if (['USER_EXPLICIT', 'USER'].includes(row.source) && ['USER_INPUT', 'USER_REQUEST', 'REQUEST'].includes(row.type)) out.turn(row.turn_id ?? row.step_index);
  if (['USER', 'USER_EXPLICIT'].includes(row.source) && ['USER_INPUT', 'USER_REQUEST', 'REQUEST'].includes(row.type) ||
      row.source === 'MODEL' && ['PLANNER_RESPONSE', 'MODEL_RESPONSE', 'RESPONSE'].includes(row.type)) {
    out.message(row.message_id ?? row.step_index, row.source === 'MODEL' ? 'assistant' : 'user', row.content,
      undefined, row.partial === true);
  }
  if (row.source === 'SYSTEM' && ['CONTEXT_COMPACTED', 'COMPACTION'].includes(row.type)) out.compact(row.compaction_id ?? row.step_index);
  const calls = list(row.tool_calls ?? row.toolCalls);
  if (calls.length) {
    out.clearAgyBatch();
    for (const entry of calls) {
      if (!object(entry)) continue;
      const id = out.call(entry.call_id ?? entry.tool_call_id ?? entry.id, entry.name ?? entry.tool_name, entry);
      out.addAgyCall(id);
      if (object(entry.result)) out.result(id, entry.result, 'agy');
    }
  }
  if (/^(?:(?:TOOL|FUNCTION)_(?:CALL|USE|RESULT|RESPONSE)|RUN_COMMAND)$/.test(row.type)) {
    const entry = row.tool_call ?? row.toolCall ?? row;
    const key = entry.call_id ?? entry.tool_call_id ?? entry.id ?? row.call_id ?? row.tool_call_id;
    const result = /RESULT|RESPONSE/.test(row.type);
    const name = entry.name ?? entry.tool_name ?? (row.type === 'RUN_COMMAND' ? 'run_command' : undefined);
    const id = name ? out.call(key, name, entry) : key;
    if (result || object(entry.result) || Number.isSafeInteger(entry.exit_code ?? entry.exitCode)) {
      out.result(id, { ...row, ...entry, ...entry.result }, 'agy');
    }
  }
  if (!calls.length && row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE') out.clearAgyBatch();
  if (row.source === 'MODEL' && row.type === 'GENERIC' && typeof row.content === 'string') {
    const body = row.content.replace(/^(?:(?:Created|Completed) At:[^\r\n]*\r?\n)+/, '').trimStart();
    const result = agyExit(body);
    if (result) out.agyResult(row.tool_call_id, result);
    const background = /^Tool is running as a background task with task id: ([^\s]+)(?:\s|$)/.exec(body);
    if (background) out.agyBackground(background[1]);
  }
  if (row.source === 'SYSTEM' && row.type === 'SYSTEM_MESSAGE' && typeof row.content === 'string') {
    const envelope = /^\[Message\][^\r\n]* content=Task id "([^"]+)" finished with result:[ \t]*\r?\n/m.exec(row.content);
    if (envelope) {
      const result = agyExit(row.content.slice(envelope.index + envelope[0].length).split(/\r?\n<\/SYSTEM_MESSAGE>/, 1)[0]);
      if (result) out.agyFinished(envelope[1], result);
    }
  }
  signals(out, row.type.toLowerCase(), row);
  return true;
}

function agyExit(body) {
  const result = /^Command exited with code (-?\d+)\.(?:[ \t\r\n]*Command output:[ \t]*(?:\r?\n)?([\s\S]*))?\s*$/.exec(body);
  return result ? { exitCode: Number(result[1]), output: result[2] } : null;
}

function opencode(root, out) {
  if (!object(root.info) || !Array.isArray(root.messages) ||
      root.messages.length && !root.messages.some(message => ['user', 'assistant'].includes(message?.info?.role))) return false;
  for (const [i, message] of root.messages.entries()) {
    const info = message?.info;
    if (!object(info)) continue;
    out.pointer('/messages/' + i + '/info');
    out.context(info.parentID, info.time?.created);
    if (info.role === 'user') out.turn(info.id);
    if (object(info.error)) out.issue('errors', 'message_error', info.error.data?.message ?? info.error.message ?? info.error.name);
    const parts = list(message.parts);
    for (const [j, part] of parts.entries()) {
      if (!object(part)) continue;
      out.pointer('/messages/' + i + '/parts/' + j);
      out.context(info.role === 'assistant' ? info.parentID : undefined, part.state?.time?.start ?? info.time?.created);
      if (part.type === 'tool' && object(part.state)) {
        const state = part.state;
        const id = out.call(part.callID ?? part.id, part.tool, state);
        if (['completed', 'error'].includes(state.status)) {
          out.context(info.parentID, state.time?.end);
          out.result(id, { ...state.metadata, ...state, exitCode: state.exitCode ?? state.metadata?.exit ?? state.metadata?.exitCode },
            'opencode');
        }
      }
      if (part.type === 'patch') out.files(part.files, 'patch');
      if (part.type === 'compaction') out.compact(part.id);
    }
    if (info.role === 'user' || info.role === 'assistant' && info.time?.completed != null) {
      out.pointer('/messages/' + i);
      out.context(info.role === 'user' ? info.id : info.parentID, info.time?.completed ?? info.time?.created);
      out.message(info.id, info.role, parts.filter(part => part?.type === 'text'));
    }
    if (info.role === 'assistant' && info.time?.completed != null) {
      out.pointer('/messages/' + i + '/info/time/completed');
      out.context(info.parentID, info.time.completed);
      if (info.finish === 'stop') out.end(info.parentID);
    }
  }
  return true;
}

const kimiMigrations = [migrateV1_0ToV1_1, migrateV1_1ToV1_2, migrateV1_2ToV1_3, migrateV1_3ToV1_4, migrateV1_4ToV1_5];
const currentWireVersion = kimiMigrations.at(-1).targetVersion;
const wireVersions = [currentWireVersion, ...kimiMigrations.map(migration => migration.sourceVersion)];
const isWireHeader = row => ['wire.header', 'header'].includes(row.type) ||
  row.type === undefined && (row.wireVersion != null || row.wire_version != null);

function prepareKimi(entries, hint, previous) {
  let version = previous?.version ?? hint ?? currentWireVersion;
  let seenRecord = previous?.seenRecord ?? false;
  if (!wireVersions.includes(version)) return null;
  const prepared = [];
  for (const entry of entries) {
    const { row } = entry;
    if (!row) {
      prepared.push(entry);
      continue;
    }
    if (isWireHeader(row)) {
      const declared = row.wireVersion ?? row.wire_version ?? row.version;
      if (seenRecord || !wireVersions.includes(declared) || (hint != null && hint !== declared)) return null;
      version = declared;
      seenRecord = true;
      prepared.push(entry);
      continue;
    }
    seenRecord = true;
    const start = kimiMigrations.findIndex(migration => migration.sourceVersion === version);
    const migrated = start < 0 ? row : kimiMigrations.slice(start)
      .reduce((record, migration) => migration.migrateRecord(record), row);
    prepared.push({ ...entry, row: migrated });
  }
  return { entries: prepared, formatState: { version, seenRecord } };
}

function kimi(row, out) {
  if (isWireHeader(row)) return true;
  if (typeof row.type !== 'string' || !/^(?:turn\.|context\.|session\.|agent\.|approval\.|compaction\.)/.test(row.type)) return false;
  if (row.agentId != null && row.agentId !== 'main') return true;
  const event = row.type === 'context.append_loop_event' ? row.event : row;
  if (!object(event)) return true;
  const key = row.turnId ?? event.turnId;
  out.context(key, row.time ?? row.timestamp ?? event.time);
  if (row.type === 'context.append_message' && object(row.message)) {
    const message = row.message;
    for (const call of list(message.toolCalls)) {
      if (object(call)) kimiCall(call, out);
    }
    if (['user', 'assistant'].includes(message.role)) {
      out.message(message.id ?? row.messageId, message.role, message.content, undefined, row.partial === true || message.partial === true);
    }
    if (message.role === 'tool') out.result(message.toolCallId ?? message.tool_call_id, message, 'kimi');
  }
  if (row.type === 'turn.prompt') {
    out.turn(key);
    out.message(row.messageId ?? row.id, 'user', row.prompt ?? row.text ?? row.content);
  }
  if (['text_delta', 'reasoning_delta'].includes(event.type)) {
    out.message(event.messageId ?? event.itemId ?? event.id, 'assistant', event.delta ?? event.text, undefined, true);
  }
  if (['message_ended', 'text_ended', 'reasoning_ended'].includes(event.type)) {
    out.message(event.messageId ?? event.itemId ?? event.id, 'assistant', event.text ?? event.content);
  }
  if (row.type === 'turn.ended') {
    out.end(undefined, !['error', 'failed', 'aborted', 'cancelled'].includes(row.reason));
    if (row.reason === 'error' || row.reason === 'failed') out.issue('errors', row.reason, row.error);
  }
  const call = event.toolCall ?? event.tool_call ?? event.call ?? event;
  const id = call.callId ?? call.toolCallId ?? call.call_id ?? call.tool_call_id ?? call.id;
  if (['tool.call', 'tool.call.started', 'tool_call_started'].includes(event.type)) {
    kimiCall(call, out);
  }
  if (['tool.result', 'tool.call.ended', 'tool_call_ended'].includes(event.type)) {
    const result = object(event.result) ? event.result : event;
    out.result(id ?? result.toolCallId ?? result.callId, result, 'kimi');
  }
  if (event.type === 'context.compacted' || (event.type === 'compaction.ended' && event.outcome === 'completed')) {
    out.compact(event.compactionId ?? event.uuid);
  }
  signals(out, event.type === 'approval.requested' ? 'approval_request' : event.type, event);
  return true;
}

function kimiCall(call, out) {
  const id = call.callId ?? call.toolCallId ?? call.call_id ?? call.tool_call_id ?? call.id;
  out.call(id, call.name ?? call.tool ?? call.function?.name, { ...call, arguments: call.function?.arguments ?? call.arguments });
}

const relayTypes = new Set(['stream-opened', 'stream-closed', 'turn-start', 'turn-end', 'turn-unconfirmed', 'exited',
  'input-received', 'input-failed', 'input-dropped', 'tool_call_started', 'tool_call_input', 'tool_call_ended',
  'compaction_ended', 'app_request', 'sandbox_denied', 'error', 'turn_active', 'turn_ended']);

function oar(row, out) {
  const raw = ['frame', 'request', 'response'].includes(row.kind) && object(row.body);
  const kind = row.kind ?? row.type;
  if (!raw && !relayTypes.has(kind) && !streamKinds.has(kind) && kind !== 'model-progress') return false;
  if (!out.collecting && list(row.agentPath).length) return true;
  const scope = row.streamId ?? row.sessionId;
  out.scope(scope);
  out.stream(scope, row.seq);
  out.event(row.eventId ?? row.requestId, row.inputId);
  const key = row.turnId ?? row.turn;
  out.context(key ?? row.inputId, row.receivedAt ?? row.at);
  if (list(row.agentPath).length) {
    if (raw) {
      for (const [i, event] of list(row.body.events).entries()) {
        if (!object(event)) continue;
        out.pointer('/body/events/' + i);
        childEvent(event, row.agentPath, row.inputId, out);
      }
    } else childEvent({ ...row, kind }, row.agentPath, row.inputId, out);
    return true;
  }
  if (raw) {
    if (row.kind === 'request' && row.body.kind === 'native' && row.direction === 'toApp') {
      out.approvalOnce(row.requestId ?? row.id, () => signals(out, row.body.type, row.body));
    }
    if (row.kind === 'response' && row.body.kind === 'exited') oarEvent(row.body, out);
    for (const [i, event] of list(row.body.events).entries()) {
      if (!object(event) || !out.collecting && list(event.agentPath).length) continue;
      out.pointer('/body/events/' + i);
      out.context(event.turnId ?? event.inputId ?? key ?? row.inputId, event.at ?? event.timestamp ?? row.receivedAt ?? row.at);
      if (list(event.agentPath).length) childEvent(event, event.agentPath, row.inputId, out);
      else oarEvent({ ...event, inputId: event.inputId ?? row.inputId }, out);
    }
    return true;
  }
  if (kind === 'turn-start') out.turn(key ?? row.inputId);
  if (kind === 'turn-end') {
    out.end(row.inputId, !['failed', 'cancelled', 'aborted'].includes(row.outcome?.kind));
    if (row.outcome?.kind === 'failed') out.issue('errors', 'turn_failed', row.outcome.failure);
  } else {
    oarEvent({ ...row, kind }, out);
  }
  return true;
}

const finalMessages = new Set(['message_ended', 'message_completed', 'text_ended', 'text_completed', 'reasoning_ended']);
const deltas = new Set(['text_delta', 'reasoning_delta', 'message_delta', 'text_partial', 'reasoning_partial']);
const toolDeltas = new Set(['tool_call_output_delta', 'tool_output_delta', 'tool_call_output']);
const streamKinds = new Set([...finalMessages, ...deltas, ...toolDeltas]);

export function streamOnly(row, format) {
  if (format !== 'oar') {
    const native = row.payload ?? row.event ?? row;
    return row.partial === true || row.message?.partial === true || native.partial === true ||
      deltas.has(native.type) || native.type === 'agent_message_delta' ||
      format === 'claude' && row.type === 'assistant' && row.message?.stop_reason === null;
  }
  const partial = event => deltas.has(event?.kind ?? event?.type) || toolDeltas.has(event?.kind ?? event?.type) ||
    (event?.kind ?? event?.type) === 'model-progress' || event?.partial === true;
  const events = list(row?.body?.events);
  return partial(row) || row?.kind === 'frame' && events.length > 0 && events.every(partial);
}

function childEvent(event, agentPath, inputId, out) {
  if (event.partial === true || !finalMessages.has(event.kind) &&
      !['tool_call_ended', 'turn_ended', 'error', 'sandbox_denied'].includes(event.kind)) return;
  const key = event.eventId ?? event.messageId ?? event.callId;
  const content = event.text ?? event.content ?? event.output ?? event.message ?? event.kind;
  out.child(key, event.inputId ?? inputId, agentPath, content);
}

function oarEvent(event, out) {
  const kind = event.kind;
  out.event(event.eventId ?? event.requestId ?? event.id, event.inputId);
  const messageId = event.messageId ?? event.itemId ?? event.eventId ?? event.id;
  const body = event.delta ?? event.text ?? event.content ?? event.output;
  if (deltas.has(kind) || finalMessages.has(kind)) {
    out.message(messageId, event.role ?? 'assistant', body, event.inputId, deltas.has(kind) || event.partial === true);
  }
  if (toolDeltas.has(kind)) out.toolDelta(event.callId, body, event.inputId);
  if (event.partial === true) return;
  if (kind === 'turn_active') out.active(event.inputId ?? event.turnId);
  if (kind === 'turn_ended') {
    const input = event.inputId ?? event.inputIds?.[0];
    out.finishPrompt(input);
    out.messageBoundary(input, !['failed', 'cancelled', 'aborted'].includes(event.outcome?.kind ?? event.outcome));
    if (event.outcome?.kind === 'failed') out.issue('errors', 'turn_failed', event.outcome.failure);
  }
  const exitCode = event.exitCode ?? event.code;
  if (kind === 'exited' && Number.isSafeInteger(exitCode) && exitCode !== 0) {
    out.issue('errors', 'runtime_exit', event.reason, exitCode);
  }
  if (kind === 'tool_call_started') out.call(event.callId, event.tool, event);
  if (kind === 'tool_call_input') out.updateCall(event.callId, event);
  if (kind === 'tool_call_ended') out.finalTool(event.callId, event.tool, event);
  if (kind === 'compaction_ended' && ['completed', 'succeeded'].includes(event.outcome?.kind ?? event.outcome)) {
    out.compact(event.compactionId);
  }
  if (kind === 'app_request') {
    if (event.requestId != null) out.approvalOnce(event.requestId, () => signals(out, event.type, event));
    else signals(out, event.type, event);
  } else signals(out, kind, event);
}

export { shell, edit };
