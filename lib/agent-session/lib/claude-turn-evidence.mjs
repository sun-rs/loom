import { basename } from 'node:path';

const grace = 2500;
export const provesClaudeTurnEnd = turn => turn.status === 'completed' && turn.boundary && Boolean(turn.reply) && !turn.pendingTools;

export function provesIdleClaudeSession(turns, endedAt) {
  const completedBackgrounds = new Set(turns.filter(provesClaudeTurnEnd).flatMap(turn => turn.backgroundPrompts ?? []));
  if (turns.some(turn => turn.status === 'paused' && !turn.prompts.some(prompt => completedBackgrounds.has(prompt)))) return false;
  const last = turns.at(-1);
  const context = last?.calls?.at(-1)?.inputTokens;
  return Boolean(last && provesClaudeTurnEnd(last) && Number.isFinite(context) && context > 0 &&
    context < 400_000 && Date.parse(last.endedAt) <= endedAt);
}

const eventRank = row => row.hook_event_name === 'UserPromptSubmit' ? 0 :
  ['Stop', 'StopFailure', 'Interrupt'].includes(row.hook_event_name) ? 1 : 2;

export function claudeTurnEvidence(terminal, events, sessionId, {
  hcDoneAt, existingPath, transcriptPath, readClaudeTranscriptSnapshot, withEndTurnEdges, deliveryId,
}) {
  const bound = events.filter(row => !row.agent_id && !row.isSidechain && row.session_id);
  const id = sessionId ?? bound.at(-1)?.session_id;
  if (!id) return events;
  const session = bound.filter(row => row.session_id === id);
  const starts = [];
  const byPrompt = new Map();
  for (const row of session) {
    const key = row.prompt_id ?? row.turn_id;
    if (row.hook_event_name === 'UserPromptSubmit') {
      const entry = { row, key };
      starts.push(entry);
      if (key) byPrompt.set(key, entry);
    } else if (['Stop', 'StopFailure', 'Interrupt'].includes(row.hook_event_name)) {
      const entry = key ? byPrompt.get(key) : starts.at(-1);
      if (entry) entry.ended = true;
    }
  }
  const pendingBackground = (stop, anchor = byPrompt.get(stop.prompt_id ?? stop.turn_id)?.row) =>
    stop.session_id === id && stop.hook_event_name === 'Stop' && session.some(event =>
      event.backgroundBash && event.receivedAt <= stop.receivedAt &&
      (anchor ? event.receivedAt >= anchor.receivedAt : stop.prompt_id && event.prompt_id === stop.prompt_id));
  const markPending = () => events.map(event => pendingBackground(event) ? { ...event, paused: true } : event);
  const cwd = existingPath(terminal.cwd);
  if (!cwd) return markPending();
  const binding = session.findLast(row => row.transcript_path ?? row.transcriptPath);
  const supplied = binding?.transcript_path ?? binding?.transcriptPath ?? terminal.transcriptPath;
  const path = supplied ?
    (typeof supplied === 'string' && basename(supplied) === `${id}.jsonl` && existingPath(supplied) === supplied &&
      transcriptPath('claude', cwd, terminal, { transcript_path: supplied, session_id: id }) === supplied ? supplied : undefined) :
    transcriptPath('claude', cwd, terminal, { session_id: id });
  if (!path) return markPending();
  const { turns: recorded, compactions, apiErrors } = readClaudeTranscriptSnapshot(path, id);
  const turns = hcDoneAt === undefined ? recorded : withEndTurnEdges(recorded, hcDoneAt);
  if (!turns.length && !compactions.length) return markPending();
  function decorate(stop, turn) {
    if (turn.status === 'paused') return { ...stop, paused: true };
    if (!turn.backgroundPrompts || turn.status !== 'completed') return stop;
    const ids = turn.backgroundPrompts.map(deliveryId).filter(Boolean);
    const original = starts.find(({ row }) => ids.includes(row.deliveryId ?? deliveryId(row.prompt)));
    return { ...stop, backgroundDeliveryIds: ids, backgroundPromptId: original?.key,
      backgroundReply: turn.reply, nativeTurnId: turn.id };
  }
  const decorated = events.map(row => {
    if (row.session_id !== id || row.hook_event_name !== 'Stop') return row;
    const anchor = byPrompt.get(row.prompt_id ?? row.turn_id)?.row;
    const turn = turns.findLast(turn => Date.parse(turn.startedAt) <= row.receivedAt &&
      (!anchor?.prompt || turn.prompts.some(prompt => prompt === anchor.prompt.trim() ||
        deliveryId(prompt) && deliveryId(prompt) === deliveryId(anchor.prompt))));
    if (pendingBackground(row, anchor) && !turn?.backgroundPrompts) return { ...row, paused: true };
    return turn ? decorate(row, turn) : row;
  });
  const fallbackStop = (turn, fields) => ({
    cwd: terminal.cwd, session_id: id, receivedAt: Date.parse(turn.endedAt), hook_event_name: 'Stop',
    last_assistant_message: turn.reply, transcript_path: path, source: 'claude transcript ' + (turn.boundary ?? 'turn_duration'),
    ...(provesClaudeTurnEnd(turn) && { hookGap: true }), ...fields,
  });
  const stops = starts.flatMap(({ row, key, ended }, index) => {
    if (ended) return [];
    const next = starts[index + 1]?.row.receivedAt ?? Infinity;
    const marker = row.deliveryId ?? deliveryId(row.prompt);
    const turn = turns.find(({ endedAt, prompts, status, boundary, reply, pendingTools }) =>
      (status === 'paused' || provesClaudeTurnEnd({ status, boundary, reply, pendingTools })) &&
      Date.parse(endedAt) >= row.receivedAt && Date.parse(endedAt) < next && prompts.some(prompt =>
        marker ? deliveryId(prompt) === marker : prompt === row.prompt?.trim()));
    if (!turn) return [];
    return [decorate(fallbackStop(turn, { prompt_id: key, deliveryId: marker }), turn)];
  });
  const knownInputs = new Set(starts.map(({ row }) => row.deliveryId ?? deliveryId(row.prompt)).filter(Boolean));
  const nativeEnds = session.filter(row => ['Stop', 'StopFailure', 'Interrupt'].includes(row.hook_event_name));
  const since = terminal.created_ms ?? terminal.startedAt ?? 0;
  const synthetic = [];
  for (const [index, turn] of turns.entries()) {
    const began = Date.parse(turn.startedAt);
    const ended = Date.parse(turn.endedAt);
    const next = turns[index + 1] ? Date.parse(turns[index + 1].startedAt) : Infinity;
    const withinSession = Number.isFinite(began) && began >= since;
    const promptMarkers = [...new Set(turn.prompts.map(deliveryId).filter(Boolean))];
    const missingMarkers = promptMarkers.filter(marker => !knownInputs.has(marker));
    const hasStartNear = starts.some(({ row }) => Math.abs(row.receivedAt - began) <= 5_000);
    if (withinSession) {
      for (const prompt of turn.prompts) {
        const marker = deliveryId(prompt);
        if (marker ? !knownInputs.has(marker) : !session.length && !hasStartNear) {
          synthetic.push({
            cwd: terminal.cwd, session_id: id, receivedAt: began, hook_event_name: 'UserPromptSubmit',
            prompt, ...(marker && { deliveryId: marker }), transcript_path: path, source: 'claude transcript',
          });
        }
      }
    }
    const hasNativeEnd = Number.isFinite(began) && nativeEnds.some(row =>
      row.receivedAt >= began && row.receivedAt <= (Number.isFinite(ended) ? ended + grace : Infinity) && row.receivedAt < next);
    if (provesClaudeTurnEnd(turn)) {
      if (turn.backgroundPrompts && ![...decorated, ...stops].some(stop => stop.nativeTurnId === turn.id && stop.backgroundDeliveryIds)) {
        stops.push(decorate(fallbackStop(turn), turn));
      }
      if (withinSession && !hasNativeEnd) {
        if (missingMarkers.length) {
          for (const marker of missingMarkers) stops.push(fallbackStop(turn, { deliveryId: marker }));
        } else if (!session.length && !promptMarkers.length) {
          stops.push(fallbackStop(turn));
        }
      }
    } else if (withinSession && !hasNativeEnd) {
      if (turn.status === 'paused' && (!session.length || missingMarkers.length) && Number.isFinite(ended)) {
        stops.push(decorate(fallbackStop(turn, { ...(missingMarkers[0] && { deliveryId: missingMarkers[0] }) }), turn));
      } else if (turn.status === 'interrupted' && Number.isFinite(ended) && (!session.length || missingMarkers.length)) {
        synthetic.push({
          cwd: terminal.cwd, session_id: id, receivedAt: ended, hook_event_name: 'Interrupt', is_interrupt: true,
          ...(missingMarkers[0] && { deliveryId: missingMarkers[0] }), transcript_path: path, source: 'claude transcript interrupted',
        });
      } else {
        const apiError = apiErrors.findLast(err => err.at >= began && err.at < next);
        if (apiError && (!session.length || missingMarkers.length)) {
          synthetic.push({
            cwd: terminal.cwd, session_id: id, receivedAt: apiError.at, hook_event_name: 'StopFailure', error: apiError.error,
            ...(missingMarkers[0] && { deliveryId: missingMarkers[0] }), transcript_path: path, source: 'claude transcript api_error',
          });
        }
      }
    }
  }
  for (const at of compactions) {
    if (at >= since && !session.some(row => row.hook_event_name === 'PostCompact' && Math.abs(row.receivedAt - at) <= 5_000)) {
      synthetic.push({
        cwd: terminal.cwd, session_id: id, receivedAt: at, hook_event_name: 'PostCompact',
        transcript_path: path, source: 'claude transcript compact_boundary',
      });
    }
  }
  const added = [...stops, ...synthetic];
  return added.length ? [...decorated, ...added].sort((a, b) => a.receivedAt - b.receivedAt || eventRank(a) - eventRank(b)) : decorated;
}
