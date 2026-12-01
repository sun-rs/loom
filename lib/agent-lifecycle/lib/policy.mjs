import { failure, keyFor, label, projectValue, timestamp } from './roster.mjs';

export const defaults = Object.freeze({
  idleMs: 30 * 60_000,
  stateMaxAgeMs: 60_000,
  contextMaxAgeMs: 24 * 60 * 60_000,
  maxUsedPercent: 85,
  maxCompactions: 1,
  sweepMs: 60_000,
  orphanMinAgeMs: 60 * 60_000,
});

export function decideResume(records, { project, cardId, workerId } = {}, settings = {}) {
  const { now, contextMaxAgeMs, maxUsedPercent, maxCompactions } = { ...defaults, ...settings };
  if (!projectValue(project) || !label(cardId) || workerId != null && !label(workerId) || !timestamp(now)) {
    throw failure('invalid-resume-request');
  }
  const candidates = records.filter(row => row.role === 'worker' && row.project === project &&
    row.cardId === cardId && (!workerId || workerId === row.id));
  const rejected = [];
  for (const row of candidates.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id))) {
    const context = row.context;
    let reason;
    if (row.pending) reason = '生命周期操作待对账';
    else if (row.status !== 'offline') reason = '会话当前并非可续接的离线实例';
    else if (row.resumable !== true || !row.session.sessionId) reason = '缺少已确认的原生续接能力';
    else if (!context || context.observedAt > now) reason = '缺少有效的上下文观测';
    else if (now - context.observedAt > contextMaxAgeMs || (context.expiresAt ?? Infinity) <= now) reason = '上下文已过期';
    else if (context.usedPercent > maxUsedPercent || context.compactions > maxCompactions) reason = '上下文用量或压缩次数超限';
    else return { action: 'resume', reason: '同卡原生会话可续接，且上下文仍在阈值内', workerId: row.id };
    rejected.push({ workerId: row.id, reason });
  }
  return { action: 'spawn_new', reason: rejected[0]?.reason ?? '名册中没有同项目同卡 worker', rejected };
}

export function planRecovery(records, { projects = [...new Set(records.filter(row => row.role !== 'super').map(row => row.project))],
  openCards = records.filter(row => row.role === 'worker' && row.cardActive === true).map(({ project, cardId, id }) =>
    ({ project, cardId, workerId: id })) } = {}) {
  if (!Array.isArray(projects) || !Array.isArray(openCards) || !projects.every(projectValue) ||
      !openCards.every(card => projectValue(card?.project) && label(card.cardId) && (card.workerId == null || label(card.workerId)))) {
    throw failure('invalid-recovery-scope');
  }
  const rows = [...records].sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id));
  function step(target, match) {
    const row = rows.find(row => match(row) && row.status !== 'closed') ?? rows.find(match);
    const eligible = row?.resumable === true && row.session.sessionId && row.status !== 'closed';
    const identity = row ? { project: row.project, role: row.role, id: row.id } : null;
    const action = row?.pending ? 'reconcile' : eligible ? 'resume' : 'spawn_new';
    return { ...target, identity, launchId: row?.session.launchId ?? null, action,
      reason: { reconcile: '上次生命周期操作待对账', resume: '名册已记录原生会话', spawn_new: row ?
        '会话缺失、已主动关闭或原生续接无效' : '名册缺少该角色或在途卡的 worker' }[action] };
  }
  const senior = [...new Set([...projects, ...openCards.map(card => card.project)])].sort().flatMap(project =>
    ['leader', 'auditor'].map(role => step({ project, role }, row => row.project === project && row.role === role)));
  const byCard = new Map(openCards.map(card => [keyFor(card.project, 'worker', card.cardId), card]));
  const worker = [...byCard.values()].sort((a, b) => a.project.localeCompare(b.project) || a.cardId.localeCompare(b.cardId))
    .map(({ project, cardId, workerId }) => step({ project, role: 'worker', cardId }, row =>
      row.project === project && row.role === 'worker' && row.cardId === cardId && (!workerId || row.id === workerId)));
  return [
    { layer: 'super', steps: [step({ role: 'super' }, row => row.role === 'super')] },
    { layer: 'senior', steps: senior },
    { layer: 'worker', steps: worker },
  ];
}
