import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, copyFileSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const roles = ['super', 'leader', 'auditor', 'worker'];
export const lives = ['live', 'offline', 'closed'];
export const timestamp = value => Number.isSafeInteger(value) && value >= 0;
export const label = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_.+/@-]{0,255}$/.test(value);
export const modelValue = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/() +@-]{0,127}$/.test(value);
export const pathValue = value => typeof value === 'string' && value.length <= 4096 &&
  isAbsolute(value) && !/[\u0000-\u001f\u007f]/.test(value);
export const projectValue = value => label(value) || pathValue(value);
export const keyFor = (project, role, id) => JSON.stringify([project, role, id]);
export const noticeKeyFor = (key, launchId) => createHash('sha256').update(JSON.stringify([key, launchId])).digest('hex');
export const addressOf = session => session.hcAddress ?? (session.oarId && `oar:${session.oarId}`);
export const rotationKeyFor = row => noticeKeyFor(keyFor(row.project, row.role, row.id), row.session.launchId);
export const failure = code => Object.assign(new Error(code), { code });
export const codeOf = error => typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(error.code) ?
  error.code : 'operation-failed';

function nullable(value, validate) {
  return value == null || validate(value);
}

export function sessionFields(raw) {
  const { cli, model, cwd, channel, sessionId, hcAddress, oarId, launchId, space, tab, agyDataDir } = raw ?? {};
  if (![cli, launchId].every(label) || !modelValue(model) || !pathValue(cwd) || !nullable(sessionId, label) ||
      !['tui', 'headless'].includes(channel) ||
      (channel === 'tui' ? !label(hcAddress) || oarId != null || !label(space) : !label(oarId) || hcAddress != null) ||
      !nullable(tab, label) || !nullable(agyDataDir, pathValue)) throw failure('invalid-session');
  return { cli, model, cwd, channel, sessionId: sessionId ?? null, launchId,
    ...(channel === 'tui' ? { hcAddress, space, ...(tab != null && { tab }) } : { oarId }),
    ...(agyDataDir != null && { agyDataDir }) };
}

export function contextFields(context) {
  if (context == null) return null;
  const { observedAt, usedPercent, compactions, expiresAt } = context;
  if (!timestamp(observedAt) || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100 ||
      !timestamp(compactions) || !nullable(expiresAt, timestamp)) throw failure('invalid-context');
  return { observedAt, usedPercent, compactions, expiresAt: expiresAt ?? null };
}

export function recordFields(input, now) {
  const { id, project, role, session: raw, worktree = null, effort = null, cardId = null,
    cardActive = cardId == null ? false : null, startedAt = now, lastActivityAt = startedAt,
    runtimeMs = 0, status = 'live', liveSince = status === 'live' ? startedAt : null,
    offlineReason = null, resumable = null, context = null } = input;
  if (!label(id) || !projectValue(project) || !roles.includes(role) || !nullable(worktree, pathValue) ||
      !nullable(effort, label) || !nullable(cardId, label) || !nullable(cardActive, x => typeof x === 'boolean') ||
      (cardActive === true && !cardId) || ![startedAt, lastActivityAt, runtimeMs].every(timestamp) ||
      lastActivityAt < startedAt || !lives.includes(status) || !nullable(offlineReason, label) ||
      (status === 'live' ? !timestamp(liveSince) || liveSince < startedAt : liveSince !== null) ||
      !nullable(resumable, x => typeof x === 'boolean')) throw failure('invalid-record');
  return { id, project, role, session: sessionFields(raw), worktree, effort, cardId, cardActive, startedAt,
    lastActivityAt, runtimeMs, status, liveSince, offlineReason, resumable, context: contextFields(context) };
}

function read(path) {
  let source;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) throw failure('invalid-roster-file');
      source = readFileSync(fd, 'utf8');
    } finally { closeSync(fd); }
  } catch (error) {
    if (error.code === 'ENOENT') return { schema: 1, records: {}, operations: {}, notices: {} };
    throw error;
  }
  try {
    const data = JSON.parse(source);
    if (data.schema !== 1 || ![data.records, data.operations, data.notices, data.roleRotations ?? {}].every(
      item => item && Object.getPrototypeOf(item) === Object.prototype)) throw failure('invalid-schema');
    for (const [key, row] of Object.entries(data.records)) {
      if (key !== keyFor(row.project, row.role, row.id) ||
          JSON.stringify(recordFields(row, NaN)) !== JSON.stringify(row)) throw failure('invalid-record');
    }
    for (const [key, operation] of Object.entries(data.operations)) {
      if (operation?.type === 'role-rotation') {
        const plan = data.roleRotations?.[operation.planId];
        if (plan && key === keyFor(plan.previous.project, plan.previous.role, plan.previous.id) &&
            ['launching', 'handover', 'cleanup', 'retiring'].includes(plan.phase)) continue;
        throw failure('invalid-operation');
      }
      if (!data.records[key] || !['release', 'resume', 'rotation'].includes(operation?.type) ||
          !['pending', 'handover', 'confirmed'].includes(operation.phase) ||
          operation.launchId !== data.records[key].session.launchId ||
          operation.phase !== 'pending' && (operation.type !== 'rotation' || !operation.replacement ||
            operation.handover?.replacementLaunchId !== operation.replacement.session?.launchId)) {
        throw failure('invalid-operation');
      }
      if (operation.replacement && JSON.stringify(recordFields(operation.replacement, NaN)) !== JSON.stringify(operation.replacement)) {
        throw failure('invalid-replacement');
      }
    }
    for (const [planId, plan] of Object.entries(data.roleRotations ?? {})) {
      const { phase, previous, replacement, attempt, brief, code } = plan;
      const key = keyFor(previous.project, previous.role, previous.id);
      const pending = !['retry', 'complete'].includes(phase);
      const switched = ['retiring', 'complete'].includes(phase);
      if (planId !== rotationKeyFor(previous) || JSON.stringify(recordFields(previous, NaN)) !== JSON.stringify(previous) ||
          previous.role === 'worker' || previous.status !== 'live' || !previous.session.sessionId ||
          !data.records[key] || !timestamp(attempt) || attempt === 0 || typeof brief !== 'string' ||
          Buffer.byteLength(brief) > 4096 || !['launching', 'handover', 'cleanup', 'retiring', 'retry', 'complete'].includes(phase) ||
          ['handover', 'cleanup', 'retiring', 'complete'].includes(phase) !== Boolean(replacement) ||
          switched && !replacement?.sessionId ||
          replacement && (JSON.stringify(sessionFields(replacement)) !== JSON.stringify(replacement) ||
            replacement.launchId === previous.session.launchId || addressOf(replacement) === addressOf(previous.session) ||
            replacement.sessionId && replacement.sessionId === previous.session.sessionId) ||
          (code != null || phase === 'cleanup') && !label(code) ||
          pending && (data.operations[key]?.planId !== planId || data.records[key].status !== 'live' ||
            JSON.stringify(data.records[key].session) !== JSON.stringify(switched ? replacement : previous.session))) {
        throw failure('invalid-role-rotation');
      }
    }
    for (const [key, notice] of Object.entries(data.notices)) {
      if (!/^[a-f0-9]{64}$/.test(key) || !['attempted', 'registered', 'failed'].includes(notice?.status) ||
          (notice.status === 'attempted' ? Object.keys(notice).length !== 1 : Object.keys(notice).length !== 2) ||
          notice.status === 'registered' && !label(notice.id) || notice.status === 'failed' && !label(notice.reason)) {
        throw failure('invalid-notice');
      }
    }
    return data;
  } catch (cause) {
    throw Object.assign(failure('roster-corrupt'), { cause, path });
  }
}

function writeAtomically(path, data, rename) {
  const parent = dirname(path);
  const temporary = join(parent, `.roster-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(data)}\n`, { mode: 0o600, flag: 'wx', flush: true });
    rename(temporary, path);
    const fd = openSync(parent, constants.O_RDONLY);
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export function createStore(path, { rename = renameSync } = {}) {
  if (!pathValue(path)) throw failure('invalid-roster-path');
  let tail = Promise.resolve();
  async function locked(lock, action, occupied) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try { if (!lstatSync(lock).isFile()) throw failure('invalid-lock-path'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const db = new DatabaseSync(lock);
    try {
      try { db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE'); }
      catch (error) {
        if (occupied && error.errcode === 5) throw failure(occupied);
        throw error;
      }
      const result = await action();
      db.exec('COMMIT');
      return result;
    } finally { db.close(); }
  }
  function transaction(action) {
    return locked(`${path}.lock.sqlite`, () => {
      let data;
      try { data = read(path); }
      catch (error) {
        if (error.code === 'roster-corrupt') {
          try { copyFileSync(path, `${path}.corrupt`, constants.COPYFILE_EXCL); }
          catch (copyError) { if (copyError.code !== 'EEXIST') throw copyError; }
        }
        throw error;
      }
      return action(data, () => writeAtomically(path, data, rename));
    });
  }
  return {
    read: () => read(path),
    rotate(project, action) {
      return locked(`${path}.rotate-${noticeKeyFor('project', project)}.sqlite`, action, 'rotation-in-progress');
    },
    change(action) {
      const run = tail.then(() => transaction(action));
      tail = run.catch(() => {});
      return run;
    },
  };
}

const shorten = value => value?.length > 20 ? `${value.slice(0, 17)}...` : value;

export function query(data, { project, role, offset = 0, limit = 10, detail = false } = {}, now = Date.now()) {
  if (!timestamp(offset) || !timestamp(limit) || limit > (detail ? 100 : 10)) throw failure('invalid-pagination');
  const rows = Object.values(data.records).filter(row => (!project || row.project === project) && (!role || row.role === role));
  rows.sort((a, b) => roles.indexOf(a.role) - roles.indexOf(b.role) ||
    a.project.localeCompare(b.project) || a.id.localeCompare(b.id));
  const items = rows.slice(offset, offset + limit).map(row => {
    if (!detail) return { id: shorten(row.id), project: shorten(row.project), role: row.role, status: row.status, card: shorten(row.cardId) };
    const key = keyFor(row.project, row.role, row.id);
    return { ...row, elapsedRuntimeMs: row.runtimeMs + (row.liveSince === null ? 0 : Math.max(0, now - row.liveSince)),
      pending: data.operations[key]?.type ?? null, idleNotice: data.notices[noticeKeyFor(key, row.session.launchId)] ?? null };
  });
  return { total: rows.length, nextOffset: offset + items.length < rows.length && items.length ? offset + items.length : null, items };
}

export function formatRoster({ items, total, nextOffset }) {
  return [`${total} role(s)${nextOffset === null ? '' : ` · next offset ${nextOffset}`}`,
    ...items.map(row => `${shorten(row.project)} ${row.role} ${shorten(row.id)} ${row.status} ${shorten(row.card ?? row.cardId) ?? '-'}`),
  ].join('\n');
}

export const readRoster = (path, options, now = Date.now()) => query(read(path), options, now);

export function observeRoster(store, inputs, now = Date.now()) {
  return store.change((data, commit) => {
    let changed = false;
    for (const input of inputs) {
      const record = recordFields(input, now);
      const key = keyFor(record.project, record.role, record.id);
      const prior = data.records[key];
      if (data.operations[key]) continue;
      if (Object.values(data.roleRotations ?? {}).some(plan => plan.phase === 'complete' &&
          key === keyFor(plan.previous.project, plan.previous.role, plan.previous.id) &&
          record.session.launchId === plan.previous.session.launchId)) continue;
      if (prior) {
        const boundary = Math.max(prior.liveSince ?? 0, record.liveSince ?? 0, input.endedAt ?? 0);
        const restarted = prior.session.launchId !== record.session.launchId;
        record.runtimeMs = prior.runtimeMs + (prior.liveSince !== null && (record.liveSince === null || restarted)
          ? boundary - prior.liveSince : 0);
        record.lastActivityAt = Math.max(prior.lastActivityAt, record.lastActivityAt);
        if (!restarted && record.liveSince !== null) record.liveSince = prior.liveSince ?? record.liveSince;
        if (!restarted && record.status === prior.status) record.offlineReason = prior.offlineReason ?? record.offlineReason;
      }
      if (JSON.stringify(prior) === JSON.stringify(record)) continue;
      data.records[key] = record;
      changed = true;
    }
    if (changed) commit();
  });
}

export const writeRosterObservations = (path, inputs, now) => observeRoster(createStore(path), inputs, now);
