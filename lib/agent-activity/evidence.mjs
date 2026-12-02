import { createHash } from 'node:crypto';
import { edit, shell } from './formats.mjs';
import { clip, redact, testEvidence, testTotals } from './privacy.mjs';
import { closeMessages, collectMessage, record, toolKey, transportOf } from './collection.mjs';
import { digest } from './store.mjs';
import { recordedTime } from './time.mjs';

const id = value => (typeof value === 'string' || Number.isSafeInteger(value)) ?
  createHash('sha256').update(String(value)).digest('hex') : null;
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const integer = value => Number.isSafeInteger(value) ? value : null;
const elapsed = (start, end) => start !== null && end !== null && end >= start ? end - start : null;
const bounded = (value, max = 1024) => clip(redact(value), max);
const verbatim = value => typeof value === 'string' ? value : null;
const list = value => Array.isArray(value) ? value : [];
const denied = new Set(['sandbox_denied', 'sandbox_rejected', 'sandbox_blocked', 'sandbox_violation']);

function text(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = value.flatMap(part => typeof part === 'string' ? [part] : typeof part?.text === 'string' ? [part.text] : []);
    return parts.length ? parts.join('\n') : null;
  }
  return typeof value?.message === 'string' ? value.message : typeof value?.text === 'string' ? value.text : null;
}

function args(value) {
  if (typeof value !== 'string') return value ?? {};
  try { return JSON.parse(value) ?? {}; } catch { return {}; }
}

function files(value, display) {
  return list(value).map(file => typeof file === 'string' ? file : file?.path ?? file?.file)
    .filter(file => typeof file === 'string' && file.length > 0)
    .map(file => ({ path: display(file, 2048), pathKey: id(file) }));
}

function patchTargets(value) {
  if (typeof value !== 'string') return [];
  return [...value.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): ([^\r\n]+)\r?$/gm)].map(match => match[1]);
}

function changes(value, display) {
  if (Array.isArray(value)) return files(value, display);
  if (!value || typeof value !== 'object') return [];
  return files(Object.entries(value).flatMap(([path, change]) =>
    [path, change?.move_path ?? change?.movePath]), display);
}

function invocation(value, tool, display, collecting) {
  const parameters = value.arguments ?? value.input ?? value.args ?? value.parameters ?? (collecting ? value.invocation?.arguments : undefined);
  const input = args(parameters);
  const command = value.command ?? value.cmd ?? value.action?.command ?? input.command ?? input.cmd ?? input.CommandLine ??
    input.shell_command ?? value.CommandLine;
  const argv = Array.isArray(command) && command.every(part => typeof part === 'string') ? command : null;
  const commandText = argv ? renderArgv(argv, collecting) : verbatim(command);
  const paths = files([input.path, input.file_path, input.filePath, input.TargetFile, input.TargetPath, input.Path,
    input.notebook_path, value.path, value.file_path, ...list(input.paths), ...patchTargets(input.patch ?? value.input)], display);
  const explicitNull = collecting && ['arguments', 'input', 'args', 'parameters'].some(key => value[key] === null);
  return {
    command: display(commandText, 2048),
    test: shell.test(tool) && commandText ? testLabel(argv, commandText) : null,
    paths,
    ...(collecting ? { parameters: parameters ?? (explicitNull ? null : undefined), commandInput: argv ?? commandText } : {}),
  };
}

const shellWrapper = argv => argv?.length === 3 && /(?:^|\/)(?:sh|bash|zsh)$/.test(argv[0]) && /^-(?:l?c|cl)$/.test(argv[1]);

function renderArgv(argv, collecting) {
  if (shellWrapper(argv)) {
    const [binary, flag, script] = argv;
    return [binary, flag, JSON.stringify(collecting ? script : redact(script))].join(' ');
  }
  return argv.map(arg => {
    const assignment = /^((?:--)?[A-Za-z_][\w.-]*=)([\s\S]*)$/.exec(arg);
    if (assignment) return assignment[1] + JSON.stringify(assignment[2]);
    return /^[\w./:@+-]+$/.test(arg) ? arg : JSON.stringify(arg);
  }).join(' ');
}

function testLabel(argv, command) {
  let words;
  if (shellWrapper(argv)) {
    command = argv[2];
    argv = null;
  }
  if (argv) words = argv;
  else {
    // Require a simple invocation with no operators, expansions or redirections.
    if (/[\r\n;|&<>\\\x60$#]/.test(command)) return null;
    const tokens = command.match(/(?:[^ \t"']|"[^"]*"|'[^']*')+/g);
    if (!tokens || tokens.join(' ') !== command.trim().replace(/[ \t]+/g, ' ')) return null;
    words = tokens.map(word => word.replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single));
  }
  let start = 0;
  if (words[start] === 'env') start++;
  while (/^[A-Za-z_]\w*=/.test(words[start])) start++;
  const [program, operation, script] = words.slice(start);
  const binary = program?.split('/').at(-1);
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(binary) &&
      (operation === 'test' || operation === 'run' && script === 'test')) return binary + ' test';
  if (binary === 'node' && words.slice(start + 1).includes('--test') && operation === '--test') return 'node --test';
  if (['cargo', 'go'].includes(binary) && operation === 'test') return binary + ' test';
  if (['pytest', 'vitest', 'jest'].includes(binary)) return binary;
  if (/^python[23]?$/.test(binary ?? '') && operation === '-m' && script === 'pytest') return 'python -m pytest';
  return null;
}

function codexOutput(output) {
  if (output === null) return {};
  const header = /^(?:Chunk ID:[^\r\n]*\r?\n)?(?:Wall time: ([\d.]+) seconds\r?\n)?(?:Process exited with code (-?\d+)|Process running with session ID [^\r\n]+)(?:\r?\n|$)/.exec(output);
  if (!header) return {};
  const plain = output.slice(header[0].length).replace(/^(?:Original token count: \d+\r?\n)?(?:Final output|Output):[ \t]*(?:\r?\n|$)/, '');
  return { code: integer(Number(header[2])), duration: number(Number(header[1]) * 1000), text: plain, process: true,
    background: header[2] === undefined };
}

function resultData(row, source, call, display) {
  const output = text(row.aggregated_output ?? row.aggregatedOutput ?? row.output ?? row.content ?? row.error) ??
    ([row.stdout, row.stderr].filter(value => typeof value === 'string').join('\n') || null);
  const wrapped = source === 'codex-output' && call.isShell ? codexOutput(output) : {};
  const code = integer(row.exitCode ?? row.exit_code ?? row.metadata?.exit_code) ?? wrapped.code ??
    (source === 'claude' && row.is_error === true ?
      integer(Number(/^(?:Error: )?Exit code[ :]+(-?\d+)(?=\s|$)/i.exec(output ?? '')?.[1])) : null);
  const duration = number(row.durationMs ?? row.duration_ms) ?? wrapped.duration ??
    (typeof row.duration?.secs === 'number' ? number(row.duration.secs * 1000 + (row.duration.nanos ?? 0) / 1e6) : null);
  const structuredDenial = [row.error?.code, row.error?.name, row.code, row.failure, row.status].some(value => denied.has(value)) ||
    row.sandbox_denied === true;
  const policyFailure = structuredDenial || Boolean(row.denied) || ['denied', 'declined', 'rejected', 'refused', 'cancelled',
    'aborted', 'interrupted', 'canceled', 'cancelled_by_user'].includes(row.status ?? row.result) ||
    row.interrupted === true;
  const reportedError = policyFailure || row.is_error === true || row.isError === true || row.success === false ||
    ['failed', 'error', 'ERROR', 'FAILED'].includes(row.status ?? row.result);
  const failed = reportedError || code !== null && code !== 0;
  const background = Boolean(row.backgroundTaskId) || row.status === 'running' || wrapped.background === true;
  const successful = !failed && !background && (row.success === true || code === 0 ||
    ['done', 'DONE', 'completed', 'ok', 'success', 'succeeded'].includes(row.status ?? row.result) ||
    source === 'claude' && (row.is_error === false || output !== null));
  const process = !policyFailure && (code !== null || wrapped.process === true ||
    background || (source === 'claude' || source === 'opencode' || source === 'oar' || source === 'kimi') && successful);
  const changed = changes(row.changes, display);
  const confirmedPatch = (source === 'codex-output' && !failed && call.isEdit &&
    /^Success\. Updated the following files:\r?$/m.test((output ?? '').split('\n', 1)[0])) ?
    files((output ?? '').split(/\r?\n/).slice(1).flatMap(line => /^[ADM] (.+)$/.exec(line)?.[1] ?? []), display) : [];
  const nativePaths = [...changed, ...files(row.changedFiles ?? row.changed_files, display),
    ...(call.isEdit ? files(row.files ?? row.paths, display) : []), ...confirmedPatch];
  const editPaths = !failed && (successful || confirmedPatch.length) ?
    (nativePaths.length ? nativePaths : call.isEdit ? call.paths : []) : [];
  return { reportedError, structuredDenial, output: wrapped.text ?? output, duration, code, process, editPaths, background };
}

const uniquePaths = values => [...new Map(values.map(value => [value.pathKey, value])).values()];

export function newIndex() {
  return {
    facts: [], calls: new Map(), turns: new Map(), beginnings: new Map(), ended: new Set(), compactions: new Map(),
    approvals: new Set(), count: 0, current: 0, activeScope: null, currentPrompt: null,
    agyBatch: new Set(), agyBackground: new Map(), anonymous: 0,
  };
}

export function project(index, decode, row, origin, options, projectBound, sourcePartial = false) {
  const history = index.history;
  const display = history ? verbatim : bounded;
  let turnKey = null;
  let time = null;
  let offset = {};
  let eventKey = null;
  const scoped = key => (index.activeScope ?? '') + '/' + key;
  const currentTurn = () => (turnKey ? index.turns.get(scoped(turnKey)) : undefined) ?? index.current;
  const location = () => ({ ...origin, ...offset, turn: currentTurn(), at: time });
  const emit = (kind, details, content = null) => {
    if (sourcePartial) return;
    const fact = { kind, source: location(), ...details };
    index.facts.push(fact);
    if (!history) return;
    const messageId = eventKey ?? origin.messageId;
    const key = messageId == null ? null : digest([kind, index.activeScope, messageId, details.pathKey, bounded(details.type, 100)]);
    const { message, ...metadata } = fact;
    record(history, kind, key, fact.source, content, [metadata]);
  };
  function turn(key) {
    if (sourcePartial) return currentTurn();
    const label = id(key);
    const composite = label === null ? null : scoped(label);
    const here = location();
    const transport = history && transportOf(here);
    const identity = history && (composite ?? digest(['turn', index.activeScope, transport ?? here.sha256]));
    const existing = composite === null ? history?.turnIdentity.get(identity) : index.turns.get(composite);
    index.current = existing ?? ++index.count;
    if (composite !== null) index.turns.set(composite, index.current);
    if (time !== null && !index.beginnings.has(index.current)) index.beginnings.set(index.current, location());
    turnKey = label;
    if (history && !history.turns.has(index.current)) {
      history.turnIdentity.set(identity, index.current);
      history.turns.set(index.current, { turn: index.current, key: composite, identity, start: location(), end: null, durationMs: null });
    }
    return index.current;
  }
  function end(number = currentTurn()) {
    if (sourcePartial) return;
    const turn = history?.turns.get(number);
    if (turn && !turn.end) {
      turn.end = { ...location(), turn: number };
      turn.durationMs = elapsed(turn.start.at, time);
    }
    const start = index.beginnings.get(number);
    if (!start || index.ended.has(number)) return;
    const durationMs = elapsed(start.at, time);
    if (durationMs === null) return;
    index.ended.add(number);
    index.facts.push({ kind: 'timing', source: { ...location(), turn: number }, start, durationMs });
  }
  function issue(kind, type, message, exitCode = null) {
    emit(kind, { type: display(type, 100), message: history ? null : bounded(text(message), 1024), exitCode }, text(message));
  }
  function callKey(key) {
    return typeof key === 'symbol' ? key : id(key) === null ? null : scoped(id(key));
  }
  function updateCall(key, row, name) {
    const item = index.calls.get(callKey(key));
    if (!item) return;
    if (history || item.command === null || row.command != null || row.cmd != null) {
      const updated = invocation(row, name ?? item.tool, display, Boolean(history));
      if (updated.command !== null && (item.command === null || row.command != null || row.cmd != null)) {
        item.command = updated.command;
        item.test = updated.test;
        if (history) {
          item.commandInput = updated.commandInput;
          item.commandSource = location();
        }
      }
      if (history && updated.parameters !== undefined) {
        item.parameters = updated.parameters;
        item.parametersSource = location();
      }
      item.paths = uniquePaths([...item.paths, ...updated.paths]);
    }
  }
  function result(key, value, source) {
    if (sourcePartial) return;
    const call = index.calls.get(callKey(key));
    if (!call) return;
    const data = resultData(value, source, call, display);
    if (!history) data.output = redact(data.output);
    if (history && data.background) return;
    const fragments = call.historyKey ? history.take(call.historyKey) : null;
    if (data.output === null && fragments?.chunks.length) data.output = fragments.chunks.join('');
    const canonical = ['process', 'edit'].includes(source);
    const previous = call.result;
    if (previous && !canonical && call.canonical) {
      previous.durationMs ??= data.duration;
      if (previous.output === null) applyTest(previous, data.output, call);
      captureTool(call, fragments);
      return;
    }
    const here = location();
    const completed = (data.process || previous?.executed || false) && call.isShell && call.command !== null;
    const next = {
      source: here, exitCode: data.code ?? previous?.exitCode ?? null, executed: completed,
      durationMs: data.duration ?? (data.background ? null : elapsed(call.source.at, here.at)) ?? previous?.durationMs ?? null,
      failed: data.reportedError, sandboxDenied: data.structuredDenial, edits: uniquePaths([...(previous?.edits ?? []), ...data.editPaths]),
      output: null, testOutput: null, ...(history ? { fullOutput: null } : {}),
    };
    applyTest(next, data.output, call);
    if (next.output === null && previous) {
      next.output = previous.output;
      next.testOutput = previous.testOutput;
      if (history) next.fullOutput = previous.fullOutput;
    }
    call.canonical ||= canonical;
    call.result = next;
    captureTool(call, fragments);
  }
  function captureTool(call, fragments) {
    if (!history) return;
    const end = call.result;
    const priority = (call.canonical ? 2 : 0) + Number(end.fullOutput !== null);
    const facts = materializeCall(call).map(({ tail, truncated, message, ...fact }) => fact);
    if (end.exitCode !== null && end.exitCode !== 0 && !end.failed && !end.sandboxDenied) {
      facts.push({ kind: 'errors', type: 'nonzero_exit', source: end.source, callSource: call.source, exitCode: end.exitCode });
    }
    const hasParameters = call.parameters !== undefined;
    const parameters = hasParameters ? call.parameters : call.commandInput;
    record(history, 'tools', call.historyKey, end.source, end.fullOutput, facts,
      { priority, contentOmitted: end.fullOutput === null && Boolean(fragments?.omitted),
        ...(hasParameters || parameters != null ? { parameters,
          parametersSource: (hasParameters ? call.parametersSource : call.commandSource) ?? call.source } : {}) });
  }
  function applyTest(target, output, call) {
    if (output === null) return;
    target.output = clip(output, 1024);
    if (history) target.fullOutput = output;
    if (call.test !== null) {
      target.testOutput = history ? { totals: testTotals(output) } : testEvidence(output, options.tailLines, options.tailChars);
    }
  }
  return decode(row, {
    collecting: Boolean(history),
    context(key, at) {
      turnKey = id(key);
      time = recordedTime(at, projectBound);
    },
    scope(key) {
      const scope = id(key);
      if (index.activeScope !== scope) {
        index.activeScope = scope;
        index.current = 0;
        index.currentPrompt = null;
      }
    },
    pointer(pointer) { offset = { ...offset, pointer }; },
    event(key, inputId) { eventKey = key == null ? null : digest([inputId ?? null, key]); },
    stream(streamId, seq) {
      offset = { streamId: typeof streamId === 'string' ? display(streamId, 256) : integer(streamId), seq: integer(seq) };
    },
    turn,
    end(key, confirmed = true) {
      end();
      if (history && !sourcePartial) closeMessages(history, index.activeScope ?? '', key, location(), confirmed);
    },
    message(key, role, value, inputId, partial = false) {
      if (history) collectMessage(history, index.activeScope ?? '', inputId, key, role, text(value), location(), partial || sourcePartial);
    },
    messageBoundary(key, confirmed) {
      if (history && !sourcePartial) closeMessages(history, index.activeScope ?? '', key, location(), confirmed);
    },
    toolDelta(key, value, inputId) {
      if (!history || id(key) === null) return;
      const here = location();
      const stable = toolKey(index.activeScope, key);
      if (history.records.has(stable)) return;
      const transport = transportOf(here);
      history.append(stable, index.activeScope ?? '', id(inputId), text(value), transport, here.turn);
      const pending = history.fragments.get(stable);
      if (pending) pending.tool = stable;
    },
    child(key, inputId, agentPath, content) {
      if (!history || !Array.isArray(agentPath) || !agentPath.length || typeof content !== 'string') return;
      const stable = key != null ? digest(['child', index.activeScope ?? '', inputId == null ? null : String(inputId), agentPath, String(key)]) : null;
      record(history, 'subagents', stable, location(), content, [],
        { agentPath: agentPath.slice(0, 16).map(verbatim).filter(Boolean) });
    },
    active(key) {
      const label = id(key);
      if (label === null && index.currentPrompt !== null) return;
      index.currentPrompt = turn(key);
    },
    finishPrompt(key) {
      const label = id(key);
      const existing = label === null ? undefined : index.turns.get(scoped(label));
      if (existing === undefined && index.currentPrompt === null) {
        // A terminal event can be the only native turn boundary (ACP).
        const terminalTime = time;
        time = null;
        turn(key);
        time = terminalTime;
      }
      end(existing ?? index.currentPrompt ?? currentTurn());
      index.currentPrompt = null;
    },
    compact(key, representation = 'marker', paired = false) {
      const label = id(key);
      const group = scoped(label ?? ('turn-' + currentTurn()));
      const tally = index.compactions.get(group) ?? { marker: 0, replacement: 0 };
      if (label !== null && (tally.marker || tally.replacement)) return;
      const before = Math.max(tally.marker, tally.replacement);
      tally[representation]++;
      index.compactions.set(group, tally);
      if (!paired || Math.max(tally.marker, tally.replacement) > before) emit('compactions', {});
    },
    approvalOnce(key, record) {
      const label = scoped(id(key));
      if (index.approvals.has(label)) return;
      const before = index.facts.length;
      record();
      if (index.facts.length > before) index.approvals.add(label);
    },
    call(key, name, value) {
      if (typeof name !== 'string' || !name) return key;
      if (id(key) === null && typeof key !== 'symbol') key = Symbol(++index.anonymous);
      const label = callKey(key);
      if (index.calls.has(label)) updateCall(key, value, name);
      else {
        const item = {
          source: location(), tool: display(name, 120), isShell: shell.test(name), isEdit: edit.test(name),
          ...invocation(value, name, display, Boolean(history)), result: null, canonical: false,
          ...(history ? { historyKey: typeof key === 'symbol' ?
            digest(['tool', origin.fileIdentity, origin.byteOffset, location().pointer, String(key)]) :
            toolKey(index.activeScope, key) } : {}),
        };
        index.calls.set(label, item);
      }
      return key;
    },
    updateCall,
    result,
    finalTool(key, name, value) {
      if (history && !index.calls.has(callKey(key))) key = this.call(key, name ?? 'tool', value);
      result(key, value, 'oar');
    },
    issue,
    files(values, type) { for (const path of files(values, display)) emit('files', { ...path, type }); },
    clearAgyBatch() { index.agyBatch.clear(); },
    addAgyCall(key) { if (index.calls.get(callKey(key))?.isShell) index.agyBatch.add(key); },
    agyResult(key, value) {
      const remaining = [...index.agyBatch].filter(candidate => !index.calls.get(callKey(candidate))?.result);
      if (key != null || remaining.length === 1) result(key ?? remaining[0], value, 'agy');
    },
    agyBackground(task) {
      const remaining = [...index.agyBatch].filter(candidate => !index.calls.get(callKey(candidate))?.result);
      if (remaining.length !== 1) return;
      if (!history) result(remaining[0], { status: 'running' }, 'agy');
      index.agyBackground.set(id(task), remaining[0]);
    },
    agyFinished(task, value) {
      const key = index.agyBackground.get(id(task));
      if (key != null) result(key, value, 'agy');
      index.agyBackground.delete(id(task));
    },
  });
}

function materializeCall(call) {
  const end = call.result;
  const base = { source: call.source, resultSource: end?.source ?? null };
  const facts = [{ ...base, kind: 'tools', tool: call.tool, durationMs: end?.durationMs ?? null }];
  if (!end) return facts;
  if (end.executed) {
    const command = { ...base, command: call.command, exitCode: end.exitCode, durationMs: end.durationMs };
    facts.push({ ...command, kind: 'commands' });
    if (call.test !== null) {
      facts.push({ ...command, kind: 'tests', label: call.test, ...(end.testOutput ?? testEvidence(null, 0, 0)) });
    }
  }
  if (end.failed || end.sandboxDenied) {
    const kind = end.sandboxDenied ? 'denials' : 'errors';
    facts.push({ source: end.source, callSource: call.source, kind, type: end.sandboxDenied ? 'sandbox_denied' : 'tool_result',
      message: end.output, exitCode: end.exitCode });
  }
  for (const path of end.edits) facts.push({ source: end.source, callSource: call.source, kind: 'files', ...path, type: 'tool_result' });
  return facts;
}

export function materialize(index) {
  return [...index.facts, ...Array.from(index.calls.values()).flatMap(materializeCall)]
    .sort((a, b) => a.source.byteOffset - b.source.byteOffset);
}
