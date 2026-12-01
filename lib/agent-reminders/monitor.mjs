const ready = row => row.state === 'idle' || row.state === 'done';
const sameSession = (a, b) => ['source', 'sessionId', 'streamId']
  .every(key => a[key] == null || b[key] == null || a[key] === b[key]);
const quotaOrAuth = row => row.state === 'error' && row.kind === 'quota' ||
  row.state === 'blocked' && row.kind === 'auth';
const counterpart = (roles, address) => address === roles.leader ? roles.auditor : roles.leader;
const label = (roles, address) => address === roles.leader ? 'Leader' : address === roles.auditor ? 'Auditor' : address;
const waitingKey = watch => ['monitor-working', watch.id];

export const monitorTypes = ['monitor-short-error', 'monitor-short-silent', 'monitor-auth-quota',
  'monitor-working', 'monitor-joint', 'monitor-provider'];

export function createDeliveryMonitor(store, delivery, { shortMs, replyWaitMs, workingMs, escalateMs, roles }) {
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
    const attempt = record.attempts?.at(-1);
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

  function reconcile(now, open, finish) {
    let next = Infinity;
    const faults = new Map();
    const projects = new Map();
    function incidents(row, kind, at, key) {
      const entries = faults.get(row.project) ?? [];
      entries.push({ row, kind, at, key });
      faults.set(row.project, entries);
    }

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
            incidents(row, 'monitor-short-error', at, [target, id]);
            continue;
          }
          if (row.state === 'blocked' && quotaOrAuth(row)) continue;
          if (ready(row)) {
            const answered = watch.records.some(deliveryId => delivery.query({ id: deliveryId })[0]?.reply?.text);
            if (!answered && at + replyWaitMs > now) {
              next = Math.min(next, at + replyWaitMs);
              continue;
            }
            if (!answered) incidents(row, 'monitor-short-silent', at, [target, id]);
          }
        }
        store.monitor.remove(id);
        continue;
      }
      const dueAt = startedAt + workingMs;
      if (dueAt > now) next = Math.min(next, dueAt);
      else if (store.mark(JSON.stringify(waitingKey(watch)))) {
        open({ type: 'monitor-working', object: id, defaultOwner: target, address: target, project,
          subject: `${label(group, target)} 工作回合超时`, stage: '工作超时',
          stageStartedAt: startedAt, dueAt, escalateTo: counterpart(group, target) ?? group.super, escalateMs });
      }
    }

    const issueText = {
      'monitor-short-error': '收到投递后短回合出错',
      'monitor-short-silent': '收到投递后短回合结束且未取得回复',
      'monitor-auth-quota': '额度耗尽或鉴权阻塞',
    };
    function emit(type, object, recipients, project, subject, startedAt) {
      for (const owner of new Set(recipients.filter(Boolean))) {
        if (!store.mark(JSON.stringify([type, project, object, owner]))) continue;
        open({ type, object: [object, owner], defaultOwner: owner, project, stage: '送达后状态',
          subject, stageStartedAt: startedAt, dueAt: now, oneShot: true });
      }
    }

    for (const [project, issues] of faults) {
      const group = roles(project) ?? {};
      const affected = new Set(issues.map(issue => issue.row.address));
      const joint = group.leader && group.auditor && affected.has(group.leader) && affected.has(group.auditor);
      if (joint) {
        emit('monitor-joint', issues.map(({ key }) => key).sort(), [group.super], project,
          'Leader 与 Auditor 同时异常', now);
        for (const issue of issues) if (issue.kind === 'monitor-short-error') store.monitor.remove(issue.key[1]);
        continue;
      }
      for (const issue of issues) {
        const { row, kind, at, key } = issue;
        const peer = counterpart(group, row.address);
        emit(kind, key, [peer ?? group.super, kind === 'monitor-auth-quota' && group.super], project,
          `${label(group, row.address)} ${issueText[kind]}`, at ?? now);
      }
      for (const [provider, rows] of Map.groupBy(projects.get(project) ?? [], row => row.cli)) {
        if (provider && rows.length > 1 && rows.every(row => row.state === 'error' || quotaOrAuth(row))) {
          emit('monitor-provider', [provider, rows.map(row => [row.address, row.since]).sort()], [group.super], project,
            `${provider} 在该项目的角色均不可用`, now);
        }
      }
    }
    return next;
  }

  return { observe, delivered, reconcile };
}
