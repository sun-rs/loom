export const reminderPrefix = 'agent-reminders:';
export const addressOf = ({ runtime, nativeId }) => JSON.stringify([runtime, nativeId]);
export const coveragePause = (binding, fallback) => binding?.reason ?? (!binding?.attached ? fallback : undefined);
export function sessionAddress(handle) {
  if (typeof handle !== 'string' || !handle.startsWith('[')) return;
  try {
    const [runtime, nativeId] = JSON.parse(handle);
    if (typeof runtime === 'string' && typeof nativeId === 'string') return { runtime, nativeId };
  } catch {}
}
const keyOf = ({ type, object }) => JSON.stringify([type, object]);
export function openEpisode(store, fields, open) {
  if (store.mark(keyOf(fields))) open(fields);
}

const stages = {
  'dispatch.claimed': ['dispatch-queue', '等待派发受理', 'queueMs'],
  'dispatch.started': ['dispatch-working', '工作超时', 'workingMs'],
  'mail.queued': ['mail-queue', '等待投递受理', 'queueMs'],
  'mail.accepted': ['mail-queue', '等待回合开始', 'queueMs'],
  'turn.started': ['mail-working', '工作超时', 'workingMs'],
  'question.opened': ['question-waiting', '问题待答', 'resultMs'],
  'gate.opened': ['gate-waiting', '决策待答', 'resultMs'],
};
const faultKinds = { 'mail.stalled': 'delivery-failed', 'dispatch.failed': 'dispatch-failed', 'dispatch.circuit_broken': 'dispatch-failed' };
export const sourceTypes = [...new Set([...Object.values(stages).map(([type]) => type), ...Object.values(faultKinds)])];
const receiptTypes = new Set(['mail.received', 'turn.started', 'turn.completed']);

export function createSources({ store, core, sender, cards, coverage, ...timings }) {
  const watches = store.watches;
  const dispatchInputId = id => {
    const inputId = JSON.parse(core.getWorkerDispatch(id)?.start_options ?? 'null')?.inputId;
    if (typeof inputId === 'string') return inputId;
  };

  function ingest(event) {
    let { type, objectId, taskId, dispatchId, attemptId, generation, openId, at, from, to, reason, cursor } = event;
    if (objectId.startsWith(reminderPrefix)) {
      if (type !== 'mail.consumed' && (type.startsWith('mail.') || receiptTypes.has(type))) {
        const old = watches.get(objectId);
        const incidentId = objectId.split(':')[2];
        const notice = incidentId && store.incidents.get(incidentId)?.notices.find(notice => notice.id === objectId);
        const receipt = receiptTypes.has(type) && to && openId && attemptId && Number.isSafeInteger(at) && notice && typeof notice.recipient !== 'string' &&
          at >= notice.eligibleAt && at < notice.deliverBy && addressOf(to) === addressOf(notice.recipient) ? at : undefined;
        watches.save({ id: objectId, attemptId, openId, receipt: old?.receipt ?? receipt });
      }
      return;
    }
    if (type === 'mail.received' || type === 'dispatch.progress') return;
    const family = type.split('.')[0];
    const domain = family === 'turn' ? 'mail' : family;
    const id = JSON.stringify([domain, domain === 'dispatch' ? taskId : objectId]);
    if (['question.answered', 'question.closed', 'gate.resolved', 'mail.consumed'].includes(type)) {
      watches.remove(id);
      return;
    }
    const previous = watches.get(id);
    const dispatch = dispatchId && core.getDispatchContextById(dispatchId);
    if (domain === 'dispatch' && core.getDispatchContext(taskId)?.id !== dispatchId) return;
    const inputId = domain === 'dispatch' ? dispatchInputId(dispatchId) : undefined;
    const begins = ['dispatch.claimed', 'mail.queued', 'mail.accepted'].includes(type) ||
      (type === 'mail.stalled' && previous?.type === 'mail-queue' && !previous.attemptId);
    const attempt = [dispatchId, attemptId, generation, openId];
    const attemptKey = domain === 'dispatch' && previous?.objectId === objectId ? previous.attempt : JSON.stringify(attempt);
    if (previous?.attempt !== attemptKey && (previous && !begins || !store.mark(JSON.stringify([id, attemptKey])))) return;
    if (previous?.attempt === attemptKey && domain === 'mail' && (previous.ended ||
        begins && (previous.type === 'mail-working' || type === 'mail.queued' && previous.stage === '等待回合开始'))) return;
    if (type === 'dispatch.claimed' && event.status === 'dispatched') type = 'dispatch.started';
    const fault = faultKinds[type];
    const phase = stages[type] ?? (fault && [fault, '派发或投递失败']);
    const run = event.runId && core.getRun(event.runId);
    const runOwner = sessionAddress(run?.coordinator_handle) ??
      (run?.consumer_generation === run?.coordinator_orca_session_id_generation ? sessionAddress(run?.coordinator_orca_session_id) : undefined);
    const recipient = type === 'question.opened' && core.getMessageById(objectId)?.to_handle;
    const recipientDispatch = recipient && recipient.startsWith('dispatch:') && core.getDispatchContextById(recipient.slice(9));
    const address = to ?? sessionAddress(dispatch?.assignee_handle);
    const owner = (type === 'question.opened' && (sessionAddress(recipientDispatch?.assignee_handle) || runOwner)) ||
      from || (taskId && cards?.owner(taskId)) || runOwner || address || sender;
    if (phase) {
      const [type, stage, delay] = phase;
      watches.save({ id, attempt: attemptKey, attemptId, openId, inputId, address, owner, objectId, reason, at, cursor,
        type, stage, dueAt: at + (timings[delay] ?? 0), fault, episode: attemptKey });
    } else if (type === 'dispatch.settled' && ['failed', 'circuit_broken'].includes(event.status) && previous?.fault) {
      return;
    } else {
      watches.save({ id, attempt: attemptKey, attemptId, openId, inputId, address, objectId, ended: true });
    }
  }

  function reconcile(now, open, finish) {
    let next = Infinity;
    const pending = new Map();
    for (let watch of watches.all()) {
      const dispatch = watch.type?.startsWith('dispatch-') && core.getDispatchContextById(watch.objectId);
      if (dispatch && dispatch.process_incarnation !== watch.openId) {
        watch = { ...watch, openId: dispatch.process_incarnation, cursor: dispatch.hist_cursor };
        watches.save(watch);
      }
      const { id, type, attempt, address, owner, objectId, at, stage, dueAt, openId, inputId, reason, cursor } = watch;
      if (!type) continue;
      // Older ledgers can contain a read message with only its enqueue event.
      if (type === 'mail-queue' && !watch.attemptId && core.getMessageById(objectId)?.read) {
        watches.remove(id);
        continue;
      }
      const object = [id, attempt, ...(type === 'mail-queue' ? [stage] : [])];
      const binding = address && coverage(address);
      const sessionStage = type.startsWith('mail-') || type.startsWith('dispatch-');
      const pausedReason = sessionStage && (reason === 'history_gap' || reason === 'incarnation_replaced' ? reason :
        !binding?.attached ? coveragePause(binding, '会话未挂接') :
        binding.openId !== openId || !openId ? '等待当前会话代次' :
        binding.reason ?? (['exited', 'released'].includes(binding.current?.status) ? binding.current.status :
          type.endsWith('working') && binding.current?.status === 'blocked' ? '等待审批或答复' : undefined));
      const fields = { type, object, stage, stageStartedAt: at, dueAt, address,
        defaultOwner: owner, subject: `${stage} · ${objectId}`, cause: reason,
        ...(openId && { evidence: { openId, cursor, ...(inputId && { inputId }) } }),
        ...(type.startsWith('mail-') || type === 'delivery-failed' ? { deliveryId: objectId } : {}),
        ...(type.endsWith('working') && { escalateTo: timings.escalateTo, escalateMs: timings.escalateMs }) };
      pending.set(keyOf(fields), pausedReason || undefined);
      if (pausedReason) continue;
      if (dueAt > now) next = Math.min(next, dueAt);
      else openEpisode(store, fields, open);
    }
    for (const todo of store.todos('open')) {
      if (!sourceTypes.includes(todo.type)) continue;
      if (!pending.has(todo.key)) finish(todo, '原对象已进入下一阶段或已处置');
      else if (todo.pausedReason !== pending.get(todo.key)) store.save({ ...todo, pausedReason: pending.get(todo.key) });
    }
    return next;
  }

  return { ingest, reconcile, faults: () => watches.all().filter(watch => watch.fault),
    receipt: ({ id }) => watches.get(id)?.receipt,
    managesTurn: (address, openId, inputId) => inputId && watches.all().find(watch =>
      watch.openId === openId && (!watch.address || addressOf(watch.address) === addressOf(address)) &&
      (watch.inputId ?? watch.attemptId ?? (watch.type === 'dispatch-working' && dispatchInputId(watch.objectId))) === inputId)?.id };
}
