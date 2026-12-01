import { readArtifacts, sessionProject } from './artifacts.mjs';
import { adapterFor, readTranscript, transcriptFor } from './sessions.mjs';
import { transcriptRows } from './turns.mjs';

const numeric = (...values) => values.find(Number.isFinite) ?? null;
const codexWindow = raw => raw.findLast(row => row.payload?.type === 'token_count' &&
  Number.isFinite(row.payload.info?.model_context_window))?.payload.info;

export function reportedContext(result, root, raw) {
  const journal = root.findLast(row => row.contextUsage || row.context || row.usage?.context);
  const reported = result.signals?.context ?? result.contextUsage ?? result.runtimeStatus?.contextUsage ??
    journal?.contextUsage ?? journal?.context ?? journal?.usage?.context;
  const context = reported?.value ?? reported;
  const codex = codexWindow(raw);
  const tokens = reported != null ? numeric(context?.tokens, context?.contextTokens) :
    numeric(codex?.last_token_usage?.total_tokens);
  const contextWindow = reported != null ? numeric(context?.contextWindow, context?.window) :
    numeric(codex?.model_context_window);
  const percent = numeric(context?.percent, tokens !== null && contextWindow > 0 ? 100 * tokens / contextWindow : null);
  return { tokens, contextWindow, percent };
}

export function presentState(result, session, directory) {
  const project = sessionProject(directory, session);
  const artifacts = project && readArtifacts(project);
  const events = artifacts?.journal(session.addr) ?? [];
  const root = events.filter(row => !row.agent_id && !row.isSidechain &&
    (!session.sessionId || (row.session_id ?? row.sessionId ?? row.conversationId) === session.sessionId));
  let transcript = null;
  let raw = [];
  try {
    const path = transcriptFor(session);
    const text = readTranscript(path);
    transcript = adapterFor(session).transcript.parse(text);
    raw = transcriptRows(text).map(item => item.row);
  } catch { /* The daemon can still report current signals without a bound transcript. */ }

  const signal = result.signals ?? {};
  const compactEvents = root.filter(row => row.type === 'compaction_ended' || row.hook_event_name === 'PostCompact');
  const compactRows = raw.filter(row => !row.isSidechain && row.parent_tool_use_id == null && row.parentToolUseId == null &&
    (row.type === 'compacted' || row.type === 'compact_boundary' || row.type === 'system' && row.subtype === 'compact_boundary'));
  const journalTurns = root.filter(row => row.type === 'turn-start' || row.hook_event_name === 'UserPromptSubmit' ||
    row.hook_event_name === 'PreInvocation' && Number(row.invocationNum ?? 0) === 0);
  return { ...result, signals: { ...signal, context: reportedContext(result, root, raw),
    compactions: numeric(signal.compactions, result.compactions, raw.length || root.length ?
      Math.max(compactEvents.length, compactRows.length) : null),
    turns: numeric(signal.turns, result.turns, journalTurns.length || null, transcript?.turns.length),
    usage: signal.usage ?? result.usage ?? root.findLast(row => row.type === 'usage')?.usage ?? transcript?.usage ?? null,
  } };
}

export function stateView(result, session) {
  const { signals, warnings = [] } = result;
  const percent = signals.context.percent;
  const fields = [
    ['Role', session.role], ['Card', session.task], ['Runtime', [session.cli, session.model].filter(Boolean).join(' ')],
    ['State', result.state], ['Working directory', session.cwd], ['Context', percent == null ? undefined : `${percent.toFixed(1)}%`],
    ['Compactions', signals.compactions], ['Turns', signals.turns],
    ['Pending deliveries', result.pendingDeliveries?.length ?? result.deliveries?.length],
    ...warnings.map(warning => ['Warning', warning]),
  ];
  return { title: result.addr, columns: ['Field', 'Value'], rows: fields.filter(([, value]) => value != null && value !== '') };
}
