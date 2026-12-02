import { confirmedAttempt } from '../agent-delivery/index.mjs';

const ready = row => row.state === 'idle' || row.state === 'done';
const sameSession = (a, b) => ['source', 'sessionId', 'streamId']
  .every(key => a[key] == null || b[key] == null || a[key] === b[key]);
const quotaOrAuth = row => row.state === 'error' && row.kind === 'quota' ||
  row.state === 'blocked' && row.kind === 'auth';
const counterpart = (roles, address) => address === roles.leader ? roles.auditor : roles.leader;
const label = (roles, address) => address === roles.leader ? 'Leader' : address === roles.auditor ? 'Auditor' : address;
const isSenior = (group, address) => address === group.leader || address === group.auditor;
const errorAt = row => row.since ?? row.observedAt;
const errorKey = row => [row.address, row.sessionId ?? row.streamId, errorAt(row)];
const recoveryTicket = row => ({ address: row.address, sessionId: row.sessionId, since: errorAt(row) });
const waitingKey = watch => ['monitor-working', watch.id];

export const monitorTypes = ['monitor-error', 'monitor-short-error', 'monitor-short-silent', 'monitor-auth-quota',
  'monitor-working', 'monitor-joint', 'monitor-provider', 'monitor-held-queue'];
const issueText = {
  'monitor-error': '运行出错',
  'monitor-short-error': '收到投递后短回合出错',
  'monitor-short-silent': '收到投递后短回合结束且未取得回复',
  'monitor-auth-quota': '额度耗尽或鉴权阻塞',
};

export function createDeliveryMonitor(store, delivery, {
  shortMs, replyWaitMs, workingMs, escalateMs, queuedErrorMs, errorMs, queueCheckMs, roles, isEnded, stalls,
}) {
  const live = new Map();
  const retired = new Set();

  function observe({ type, row, address, source }) {
    if (type === 'status' && row.project && !row.closed) {
      retired.delete(row.address);
      live.set(row.address, row);
    }
    if (type === 'removed' || type === 'status' && row.closed) {
      const key = address ?? row.address;
      live.delete(key);
      retired.add(key);
    }
    if (type === 'disconnected' || type === 'source-error') {
      for (const row of live.values()) if (row.source === source) live.delete(row.address);
    }
  }

  function delivered(record, eventAt) {
    const attempt = confirmedAttempt(record);
    const advance = attempt?.advance ?? record.proof?.after;
    if (!advance || attempt?.steering) return;
    const row = live.get(record.target);
    const basis = advance.state === 'working' ? advance :
      row?.state === 'working' && row.turn === advance.turn && sameSession(row, advance) ? row : undefined;
    const project = basis?.project ?? row?.project;
    if (!basis || !project || !Number.isSafeInteger(basis.turn)) return;
    const id = attempt?.inputId ?? record.id;
    const records = attempt?.batchIds ?? [record.id];
    if (!store.mark(JSON.stringify(['monitor-delivered', id]))) return;
    store.monitor.save({ id, project, target: record.target, basis, records,
      startedAt: basis.since ?? basis.observedAt ?? eventAt });
  }

  function alertStall({ id, project, target, sender, senders = [sender], since, reason, role }, now, open) {
    const group = roles(project) ?? {};
    const peer = role === 'leader' || target === group.leader ? 'auditor' : 'leader';
    const owners = [...senders, group.recipients?.[peer] ?? group[peer], group.recipients?.super ?? group.super];
    for (const owner of new Set(owners.filter(Boolean))) {
      const object = [id, target, since, owner];
      if (!store.mark(JSON.stringify(['delivery-stall', object]))) continue;
      open({ type: 'monitor-held-queue', object, deliveryId: id, address: target, project, defaultOwner: owner,
        subject: `T0 投递 ${id} 至 ${role ?? label(group, target)} 滞留（${reason}）`,
        stage: '投递滞留升级', stageStartedAt: since, dueAt: now, oneShot: true });
    }
  }

  function heldQueue({ record, project, state, at }, open) {
    if (stalls || !project || !record) return;
    alertStall({ ...record, project, since: record.queuedAt, reason: state ?? 'agent-state-unreported' }, at, open);
  }

  function reconcile(now, open, finish) {
    let next = Infinity;
    const faults = new Map();
    const projects = new Map();
    function incidents(row, kind, at, key, text = issueText[kind]) {
      const entries = faults.get(row.project) ?? new Map();
      entries.set(row.address, { row, kind, at, key, text });
      faults.set(row.project, entries);
    }

    const pendingStalls = stalls?.();
    const stallKeys = pendingStalls && new Set(pendingStalls.map(({ id, target, since }) => JSON.stringify([id, target, since])));
    for (const todo of store.todos('open')) {
      if (todo.type === 'monitor-held-queue') {
        const { address, deliveryId, stageStartedAt, object } = todo;
        const record = !stallKeys && delivery.query({ id: deliveryId })[0];
        const active = stallKeys ? stallKeys.has(JSON.stringify([deliveryId, address, stageStartedAt])) :
          record?.target === address && ['queued', 'pending', 'undelivered'].includes(record.status) &&
          !retired.has(address) && !isEnded?.(address);
        if (!active || object.length !== 4) finish(todo, '原投递已处理、重新入队或开始按新规则提醒');
      }
      if (todo.recovery?.some(({ address, sessionId, since }) => {
        const row = live.get(address);
        return retired.has(address) || isEnded?.(address) || row && (ready(row) ||
          sessionId && row.sessionId && row.sessionId !== sessionId ||
          row.state === 'error' && errorAt(row) > since);
      })) finish(todo, '故障角色已恢复、退出或进入新的故障');
    }
    for (const stall of pendingStalls ?? []) alertStall(stall, now, open);

    for (const row of live.values()) {
      const rows = projects.get(row.project) ?? [];
      rows.push(row);
      projects.set(row.project, rows);
      if (quotaOrAuth(row)) incidents(row, 'monitor-auth-quota', row.since, [row.address, row.kind, row.since]);
    }

    for (const watch of store.monitor.all()) {
      const { target, project, basis, startedAt, id } = watch;
      const row = live.get(target);
      const group = roles(project) ?? {};
      if (!row) {
        if (retired.has(target)) {
          const waiting = store.find(JSON.stringify(waitingKey(watch)));
          if (waiting) finish(waiting, '原会话已关闭');
          store.monitor.remove(id);
        }
        continue;
      }
      const stillBound = sameSession(basis, row) && row.turn === basis.turn;
      const waiting = store.find(JSON.stringify(waitingKey(watch)));
      if (!stillBound || row.state !== 'working') {
        if (waiting) finish(waiting, '原工作回合已结束或会话已切换');
        if (!stillBound) {
          store.monitor.remove(id);
          continue;
        }
        const at = row.since ?? row.observedAt;
        if (at >= startedAt && at - startedAt <= shortMs && row.observedAt >= basis.observedAt) {
          if (row.state === 'error' && !quotaOrAuth(row)) {
            if (isSenior(group, target)) incidents(row, 'monitor-error', at, errorKey(row), issueText['monitor-short-error']);
            else incidents(row, 'monitor-short-error', at, [target, id]);
            continue;
          }
          if (row.state === 'blocked' && quotaOrAuth(row)) continue;
          if (ready(row)) {
            const answered = watch.records.some(deliveryId => delivery.query({ id: deliveryId })[0]?.reply?.text);
            if (!answered && at + replyWaitMs > now) {
              next = Math.min(next, at + replyWaitMs);
              continue;
            }
            if (!answered) {
              incidents(row, 'monitor-short-silent', at, [target, id]);
              continue;
            }
          }
        }
        store.monitor.remove(id);
        continue;
      }
      const dueAt = startedAt + workingMs;
      if (dueAt > now) {
        next = Math.min(next, dueAt);
        continue;
      }
      incidents(row, 'monitor-working', dueAt, [target, id]);
      if (store.mark(JSON.stringify(waitingKey(watch)))) {
        open({ type: 'monitor-working', object: id, defaultOwner: target, address: target, project,
          subject: `${label(group, target)} 工作回合超时`, stage: '工作超时',
          stageStartedAt: startedAt, dueAt, escalateTo: counterpart(group, target) ?? group.super, escalateMs });
      }
    }

    const alertKey = (type, project, object, owner) => JSON.stringify([type, project, object, owner]);
    const superTarget = group => group.recipients?.super ?? group.super;
    function recipientsFor(group, row, kind) {
      if (kind === 'monitor-error') {
        const role = row.address === group.leader ? 'auditor' : 'leader';
        return [group.recipients?.[role] ?? group[role], superTarget(group)].filter(Boolean);
      }
      return [counterpart(group, row.address) ?? group.super, kind === 'monitor-auth-quota' && group.super].filter(Boolean);
    }
    function emit(type, object, recipients, project, subject, startedAt, recovery) {
      for (const owner of new Set(recipients.filter(Boolean))) {
        if (!store.mark(alertKey(type, project, object, owner))) continue;
        open({ type, object: [object, owner], defaultOwner: owner, project, stage: '送达后状态',
          subject, stageStartedAt: startedAt, dueAt: now, oneShot: true, recovery });
      }
    }

    for (const [project, rows] of projects) {
      const group = roles(project) ?? {};
      for (const row of rows) {
        if (row.state !== 'error' || faults.get(project)?.has(row.address) || !isSenior(group, row.address)) continue;
        const at = errorAt(row);
        const sustainedAt = at + errorMs;
        const queuedAt = Math.min(at + queuedErrorMs, sustainedAt);
        const hasQueue = now >= queuedAt && now < sustainedAt &&
          delivery.query({ target: row.address, status: 'queued' }).some(record => !record.id.startsWith('agent-reminders:'));
        const due = now >= sustainedAt || hasQueue;
        incidents(row, due ? 'monitor-error' : 'error', at, errorKey(row));
        if (!due) {
          next = Math.min(next, now < queuedAt ? queuedAt : Math.min(sustainedAt, now + queueCheckMs));
        }
      }
      const issues = faults.get(project) ?? new Map();
      const joint = [issues.get(group.leader), issues.get(group.auditor)].filter(Boolean);
      if (joint.length === 2 && superTarget(group)) {
        const recovery = joint.filter(({ row }) => row.state === 'error' && !quotaOrAuth(row))
          .map(({ row }) => recoveryTicket(row));
        emit('monitor-joint', joint.map(({ key }) => key).sort(), [superTarget(group)], project,
          'Leader 与 Auditor 同时异常', now, recovery);
        for (const { row, kind, key } of joint) {
          if (kind === 'monitor-working') {
            const todo = store.find(JSON.stringify(['monitor-working', key[1]]));
            if (todo?.status === 'open' && todo.escalateTo) {
              todo.escalateTo = null;
              if (todo.reminders > 0) todo.nextReminderAt = null;
              store.save(todo);
            }
          } else if (issueText[kind]) {
            for (const owner of recipientsFor(group, row, kind)) store.mark(alertKey(kind, project, key, owner));
          }
        }
        continue;
      }
      for (const issue of issues.values()) {
        const { row, kind, at, key, text } = issue;
        if (!text) continue;
        emit(kind, key, recipientsFor(group, row, kind), project,
          `${label(group, row.address)} ${text}`, at ?? now,
          kind === 'monitor-error' ? [recoveryTicket(row)] : undefined);
      }
      for (const [provider, providerRows] of Map.groupBy(rows, row => row.cli)) {
        if (provider && providerRows.length > 1 && providerRows.every(row => row.state === 'error' || quotaOrAuth(row))) {
          emit('monitor-provider', [provider, providerRows.map(row => [row.address, row.since]).sort()], [group.super], project,
            `${provider} 在该项目的角色均不可用`, now);
        }
      }
    }
    return next;
  }

  return { observe, delivered, heldQueue, reconcile };
}
