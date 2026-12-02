import { addressOf, codeOf, createStore, failure, keyFor, label, modelValue, noticeKeyFor, observeRoster,
  projectValue, query, recordFields, roles, sessionFields, timestamp } from './roster.mjs';
import { decideResume, defaults, planRecovery } from './policy.mjs';
import { createRoleRotator } from './role-rotation.mjs';

const settling = new Set(['idle', 'done']);
const sessionInvalid = new Set(['invalid-session-id', 'session-not-found', 'native-session-not-found']);
const ambiguousLaunch = new Set(['startup-cleanup-failed', 'session-already-open']);

function find(data, identity) {
  const { project, role, id } = identity ?? {};
  if (!projectValue(project) || !label(id) || !roles.includes(role)) throw failure('invalid-identity');
  const key = keyFor(project, role, id);
  const row = data.records[key];
  if (!row) throw failure('record-not-found');
  return { key, row };
}

function assertFree(data, key) {
  if (data.operations[key]) throw failure('pending-operation');
}

function stop(row, status, reason, now) {
  return { ...row, runtimeMs: row.runtimeMs + (row.liveSince === null ? 0 : Math.max(0, now - row.liveSince)),
    status, liveSince: null, offlineReason: reason };
}

function start(row, session, now) {
  const time = Math.max(row.lastActivityAt, now);
  return { ...stop(row, 'live', null, time), session: sessionFields(session), lastActivityAt: time, liveSince: time };
}

function runtimeProfile(cli, model) {
  if (cli === 'codex' && model !== 'gpt-6.2-sol') throw failure('unsupported-codex-model');
}

const entries = data => Object.values(data.records).map(row => ({ ...row,
  pending: data.operations[keyFor(row.project, row.role, row.id)]?.type }));

export function createLifecycle({ rosterPath, session, state, reminders, clock = Date.now, thresholds = {},
  confirmHandover, confirmPreviousExit, refreshState, atomicRename, idleMsFor, rotation, validateProfile = runtimeProfile } = {}) {
  const settings = { ...defaults, ...thresholds };
  if (typeof clock !== 'function' || !['open', 'resume', 'close', 'verifyIdentity'].every(method =>
      typeof session?.[method] === 'function') || !['snapshot', 'subscribe'].every(method => typeof state?.[method] === 'function') ||
      !['add', 'done', 'list'].every(method => typeof reminders?.[method] === 'function') ||
      !['idleMs', 'stateMaxAgeMs', 'contextMaxAgeMs', 'maxCompactions', 'sweepMs'].every(key => timestamp(settings[key])) ||
      settings.sweepMs === 0 || !Number.isFinite(settings.maxUsedPercent) ||
      settings.maxUsedPercent < 0 || settings.maxUsedPercent > 100) throw failure('invalid-lifecycle-config');
  const store = createStore(rosterPath, { rename: atomicRename });
  const disconnected = new Map();
  const active = new Map();
  let unsubscribe;
  let timer;

  function now() {
    const time = clock();
    if (!timestamp(time)) throw failure('invalid-clock');
    return time;
  }

  async function verify(record) {
    const proof = await session.verifyIdentity(record, { sessionId: record.sessionId, cwd: record.cwd });
    if (!record.sessionId || proof?.ok !== true || proof.differences?.length) throw failure('identity-mismatch');
  }

  function observe(event) {
    if (['source-error', 'stream-error', 'disconnected'].includes(event.type)) {
      disconnected.set(event.source, { at: timestamp(event.at) ? event.at : now(), online: false });
    }
    if (event.type === 'connected') disconnected.set(event.source, { at: timestamp(event.at) ? event.at : now(), online: true });
    if (event.type === 'status' && event.row) {
      const { address, observedAt, state: status } = event.row;
      if (!settling.has(status) && timestamp(observedAt)) active.set(address, Math.max(observedAt, active.get(address) ?? 0));
    }
    if (event.type === 'removed') active.set(event.address, now());
  }

  function watchState() {
    unsubscribe ??= state.subscribe(observe);
  }

  function idleEvidence(row) {
    if (row.role !== 'worker' || row.status !== 'live' || row.cardActive !== false) return 'not-an-unassigned-live-worker';
    if (!row.session.sessionId) return 'unknown-identity';
    const address = addressOf(row.session);
    let rows;
    try { rows = state.snapshot(); } catch { return 'state-unavailable'; }
    if (!Array.isArray(rows)) return 'state-unavailable';
    const matches = rows.filter(candidate => candidate?.address === address);
    if (matches.length !== 1) return 'state-missing-or-conflicting';
    const [observation] = matches;
    const { observedAt, since, source } = observation;
    const connection = disconnected.get(source);
    if (connection && (!connection.online || observedAt < connection.at)) return 'state-disconnected';
    const time = now();
    if (!label(source) || observation.cli !== row.session.cli || observation.closed ||
        (observation.sessionId && observation.sessionId !== row.session.sessionId) || !settling.has(observation.state) ||
        !timestamp(since) || !timestamp(observedAt) || since > observedAt || observedAt > time ||
        observedAt < row.liveSince || time - observedAt > settings.stateMaxAgeMs || (active.get(address) ?? -1) >= observedAt) {
      return 'state-stale-unknown-or-active';
    }
    const idleAt = Math.max(row.lastActivityAt, row.liveSince, since, active.get(address) ?? 0);
    return time - idleAt > (idleMsFor?.(row) ?? settings.idleMs) ? null : 'idle-threshold-not-exceeded';
  }

  async function register(input) {
    return store.change((data, commit) => {
      const record = recordFields(input, now());
      const key = keyFor(record.project, record.role, record.id);
      if (data.records[key]) throw failure('record-already-exists');
      if (Object.values(data.records).some(row => row.status === 'live' && record.status === 'live' &&
          (row.session.launchId === record.session.launchId || addressOf(row.session) === addressOf(record.session)))) {
        throw failure('duplicate-live-session');
      }
      data.records[key] = record;
      commit();
      return record;
    });
  }

  const observeSessions = inputs => observeRoster(store, inputs, now());

  async function update(identity, values = {}) {
    return store.change((data, commit) => {
      const { key, row } = find(data, identity);
      assertFree(data, key);
      const { cardId = row.cardId, cardActive = cardId === row.cardId ? row.cardActive : cardId == null ? false : null,
        lastActivityAt = row.lastActivityAt, resumable = row.resumable, context = row.context } = values;
      if (!timestamp(lastActivityAt) || lastActivityAt < row.lastActivityAt || lastActivityAt > now()) throw failure('invalid-activity');
      const record = recordFields({ ...row, cardId, cardActive, lastActivityAt, resumable, context }, now());
      data.records[key] = record;
      commit();
      return record;
    });
  }

  async function close(sessionRecord) {
    const result = await session.close(sessionRecord, { mode: 'graceful' });
    if (result?.closed !== true || !Array.isArray(result.remainingPids) || result.remainingPids.length) {
      throw failure('close-unconfirmed');
    }
  }

  async function closeRecord(data, commit, key, row, reason, idle = false) {
    await verify(row.session);
    if (idle) {
      const declined = idleEvidence(row);
      if (declined) return { action: 'skip', reason: declined };
    }
    data.operations[key] = { type: 'release', phase: 'pending', launchId: row.session.launchId };
    commit();
    await close(row.session);
    data.records[key] = stop(row, 'offline', reason, now());
    delete data.operations[key];
    if (!idle) {
      commit();
      return { action: 'released', record: data.records[key] };
    }
    const noticeKey = noticeKeyFor(key, row.session.launchId);
    if (data.notices[noticeKey]) {
      commit();
      return { action: 'released', notice: data.notices[noticeKey] };
    }
    data.notices[noticeKey] = { status: 'attempted' };
    commit();
    try {
      const leader = Object.values(data.records).find(other => other.project === row.project && other.role === 'leader' && other.status === 'live');
      if (!leader) throw failure('leader-address-unavailable');
      const todo = await reminders.add({ owner: addressOf(leader.session),
        subject: `闲置回收 ${row.id.slice(0, 20)} [${noticeKey.slice(0, 12)}]，会话可按卡续接`,
        type: 'lifecycle-idle', dueAt: now(), dedupeKey: noticeKey });
      if (!label(todo?.id)) throw failure('notice-unconfirmed');
      data.notices[noticeKey] = { status: 'registered', id: todo.id };
    } catch (error) {
      data.notices[noticeKey] = { status: 'failed', reason: codeOf(error) };
    }
    commit();
    return { action: 'released', notice: data.notices[noticeKey] };
  }

  async function reclaimIdle({ execute = false, targets } = {}) {
    const data = store.read();
    try { watchState(); await refreshState?.(); } catch { return [{ action: 'skip', reason: 'state-unavailable' }]; }
    const rows = targets === undefined ? entries(data) : targets.map(identity => {
      const { key, row } = find(data, identity);
      return { ...row, pending: data.operations[key]?.type };
    });
    const results = [];
    for (const row of rows.filter(row => row.role === 'worker' && row.status === 'live')) {
      const { id, project, role } = row;
      const target = { id, project, role };
      const reason = row.pending ? 'pending-operation' : idleEvidence(row);
      if (reason || execute !== true) {
        results.push({ ...target, action: reason ? 'skip' : 'would_release', reason });
        continue;
      }
      try {
        const result = await store.change((current, commit) => {
          const fresh = find(current, target);
          assertFree(current, fresh.key);
          const declined = fresh.row.session.launchId !== row.session.launchId ? 'session-changed' : idleEvidence(fresh.row);
          if (declined) return { action: 'skip', reason: declined };
          return closeRecord(current, commit, fresh.key, fresh.row, 'idle-reclaimed', true);
        });
        results.push({ ...target, ...result });
      } catch (error) { results.push({ ...target, action: 'error', reason: codeOf(error) }); }
    }
    return results;
  }

  function startIdleReclaim({ execute = false, onResult, onError } = {}) {
    if (timer) throw failure('idle-sweep-already-running');
    watchState();
    let running = false;
    timer = setInterval(async () => {
      if (running) return;
      running = true;
      try { await onResult?.(await reclaimIdle({ execute })); }
      catch (error) { onError?.(error); }
      finally { running = false; }
    }, settings.sweepMs);
    timer.unref?.();
    return dispose;
  }

  function dispose() {
    clearInterval(timer);
    timer = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
    disconnected.clear();
    active.clear();
  }

  async function release(identity, { execute = false, expectedLaunchId } = {}) {
    const data = store.read();
    const { row, key } = find(data, identity);
    assertFree(data, key);
    if (row.status !== 'live') return { action: 'skip', reason: 'not-live' };
    if (expectedLaunchId != null && expectedLaunchId !== row.session.launchId) throw failure('session-changed');
    if (execute !== true) return { action: 'would_release', identity, launchId: row.session.launchId };
    return store.change((current, commit) => {
      const fresh = find(current, identity);
      assertFree(current, key);
      if (fresh.row.status !== 'live' || fresh.row.session.launchId !== row.session.launchId) throw failure('session-changed');
      return closeRecord(current, commit, key, fresh.row, 'manual-release');
    });
  }

  function decision(card) { return decideResume(entries(store.read()), card, { ...settings, now: now() }); }

  async function resumeSession(data, commit, key, row, { placement, restart = false } = {}) {
    validateProfile(row.session.cli, row.session.model);
    if (row.status === 'live') {
      if (!restart || await confirmPreviousExit?.(row) !== true) return { action: 'blocked', reason: 'previous-exit-unconfirmed' };
      row = stop(row, 'offline', 'host-restart', row.lastActivityAt);
      data.records[key] = row;
    }
    const allowedPlacement = placement && { channel: placement.channel, space: placement.space, tab: placement.tab };
    data.operations[key] = { type: 'resume', phase: 'pending', launchId: row.session.launchId };
    commit();
    let next;
    try { next = await session.resume(row.session, { ...allowedPlacement, effort: row.effort }); }
    catch (error) {
      if (ambiguousLaunch.has(codeOf(error))) return { action: 'reconcile', reason: codeOf(error) };
      delete data.operations[key];
      const invalid = sessionInvalid.has(codeOf(error));
      if (invalid) data.records[key] = { ...row, resumable: false };
      commit();
      return { action: invalid ? 'spawn_new' : 'retry', reason: codeOf(error) };
    }
    try {
      const restored = start(row, next, now());
      data.operations[key].replacement = restored;
      commit();
      if (next.sessionId !== row.session.sessionId || next.cli !== row.session.cli || next.model !== row.session.model ||
          next.launchId === row.session.launchId || next.cwd !== row.session.cwd ||
          (next.effort ?? null) !== row.effort) throw failure('unexpected-resumed-session');
      await verify(restored.session);
      data.records[key] = restored;
      delete data.operations[key];
      commit();
      return { action: 'resumed', launchId: next.launchId };
    } catch (error) { return { action: 'reconcile', reason: codeOf(error) }; }
  }

  async function resumeCard(card, { execute = false, placement } = {}) {
    if (execute !== true) return decision(card);
    return store.change(async (data, commit) => {
      const choice = decideResume(entries(data), card, { ...settings, now: now() });
      if (choice.action !== 'resume') return choice;
      const { key, row } = find(data, { project: card.project, role: 'worker', id: choice.workerId });
      const result = await resumeSession(data, commit, key, row, { placement });
      return { workerId: row.id, ...result };
    });
  }

  async function resumeKnown(identity) {
    return store.change(async (data, commit) => {
      const { key, row } = find(data, identity);
      assertFree(data, key);
      if (row.status === 'live') return { action: 'already_resumed' };
      if (row.status !== 'offline' || !row.session.sessionId || row.resumable !== true) {
        return { action: 'blocked', reason: 'native-resume-unavailable' };
      }
      return resumeSession(data, commit, key, row);
    });
  }

  async function beginRotation(identity, { card, overrides = {} } = {}) {
    return store.change(async (data, commit) => {
      const { key, row } = find(data, identity);
      assertFree(data, key);
      if (Object.entries(data.operations).some(([other, op]) =>
        op.type === 'role-rotation' && data.records[other].project === row.project)) throw failure('rotation-in-progress');
      if (row.status !== 'live' || !row.session.sessionId) throw failure('old-session-unavailable');
      if (row.cardId !== (card?.id ?? null) || card && ![card.id, card.ref, card.revision, card.state].every(label)) {
        throw failure('invalid-handover-card');
      }
      const { cli = row.session.cli, model = row.session.model, effort = row.effort } = overrides;
      if (!label(cli) || !modelValue(model) || effort != null && !label(effort)) throw failure('invalid-profile');
      validateProfile(cli, model);
      await verify(row.session);
      const { cwd, channel, space, tab } = row.session;
      data.operations[key] = { type: 'rotation', phase: 'pending', launchId: row.session.launchId };
      commit();
      let next;
      try { next = await session.open({ cli, model: cli !== 'codex' && model === 'default' ? undefined : model,
        effort, cwd, channel, space: overrides.space ?? space, tab: overrides.tab ?? tab }); }
      catch (error) {
        if (!ambiguousLaunch.has(codeOf(error))) {
          delete data.operations[key];
          commit();
        }
        throw failure(codeOf(error));
      }
      const replacement = { ...start(row, next, now()), effort, context: null, resumable: null };
      const handover = { previousLaunchId: row.session.launchId, replacementLaunchId: replacement.session.launchId,
        identity: { project: row.project, role: row.role, id: row.id }, previousSessionId: row.session.sessionId,
        cwd, worktree: row.worktree, cli, model, effort, lastActivityAt: row.lastActivityAt,
        runtimeMs: replacement.runtimeMs, card: card ? { id: card.id, ref: card.ref, revision: card.revision, state: card.state } : null };
      const operation = data.operations[key];
      Object.assign(operation, { replacement, handover });
      commit();
      if (!next.sessionId || next.sessionId === row.session.sessionId || next.launchId === row.session.launchId ||
          addressOf(next) === addressOf(row.session) || next.cwd !== cwd || next.cli !== cli || next.model !== model ||
          (next.effort ?? null) !== effort) throw failure('replacement-profile-mismatch');
      await verify(replacement.session);
      operation.phase = 'handover';
      commit();
      return handover;
    });
  }

  function rotationHandover(identity) {
    const data = store.read();
    const { key } = find(data, identity);
    const operation = data.operations[key];
    return operation?.type === 'rotation' && ['handover', 'confirmed'].includes(operation.phase) ? operation.handover : null;
  }

  async function cancelRotation(identity, { replacementLaunchId, proof } = {}) {
    return store.change(async (data, commit) => {
      const { key } = find(data, identity);
      const operation = data.operations[key];
      if (!operation) return;
      if (operation.type !== 'rotation' || operation.phase === 'confirmed' ||
          operation.replacement?.session.launchId !== replacementLaunchId ||
          await proof?.(operation.replacement?.session) !== true) throw failure('rotation-cancel-unconfirmed');
      delete data.operations[key];
      commit();
    });
  }

  async function confirmRotation(identity, receipt) {
    return store.change(async (data, commit) => {
      const { key, row } = find(data, identity);
      const operation = data.operations[key];
      if (operation?.type !== 'rotation') {
        if (label(receipt?.receiptId) && row.session.launchId === receipt.replacementLaunchId) return { action: 'already_rotated' };
        throw failure('handover-not-pending');
      }
      if (!['handover', 'confirmed'].includes(operation.phase) || !label(receipt?.receiptId) ||
          receipt.replacementLaunchId !== operation.replacement.session.launchId ||
          receipt.cardId !== row.cardId || await confirmHandover?.(receipt, operation.handover) !== true) {
        throw failure('handover-unconfirmed');
      }
      await verify(operation.replacement.session);
      if (operation.phase === 'handover') {
        await verify(row.session);
        operation.phase = 'confirmed';
        commit();
      }
      await close(row.session);
      data.records[key] = { ...operation.replacement, runtimeMs: stop(row, 'offline', 'rotated', now()).runtimeMs };
      delete data.operations[key];
      commit();
      return { action: 'rotated', record: data.records[key] };
    });
  }

  async function reconcile(identity, { status, session: observed, launchId, proof } = {}) {
    return store.change(async (data, commit) => {
      const { key, row } = find(data, identity);
      const pending = data.operations[key];
      if (pending?.type === 'role-rotation') throw failure('pending-role-rotation');
      if (launchId !== row.session.launchId || !['offline', 'live', 'closed'].includes(status)) throw failure('invalid-reconciliation');
      if (await proof?.({ record: row, pending, observed, status }) !== true) throw failure('reconciliation-unconfirmed');
      if (status === 'live') {
        const known = sessionFields(observed);
        const replacement = pending?.type === 'rotation' && pending.phase === 'confirmed' && pending.replacement;
        const expected = replacement?.session ?? row.session;
        if (known.cli !== expected.cli || known.model !== expected.model || known.cwd !== expected.cwd ||
            known.sessionId !== expected.sessionId) throw failure('identity-mismatch');
        await verify(known);
        data.records[key] = replacement ? { ...replacement, session: known,
          runtimeMs: stop(row, 'offline', 'rotated', now()).runtimeMs } : start(row, known, now());
      } else data.records[key] = stop(row, status, 'reconciled', now());
      delete data.operations[key];
      commit();
      return data.records[key];
    });
  }

  const recoveryPlan = scope => planRecovery(entries(store.read()), scope);

  async function recover(plan, { execute = false, placementFor, activeSuper, delegatedLayer } = {}) {
    if (execute !== true) return plan;
    const ordered = { super: ['super'], senior: ['leader', 'auditor'], worker: ['worker'] };
    if (!Array.isArray(plan) || plan.map(layer => layer?.layer).join(',') !== 'super,senior,worker' ||
        plan[0].steps?.length !== 1 || plan.some(({ layer, steps }) => !Array.isArray(steps) || steps.some(step =>
          !ordered[layer].includes(step?.role) || step.identity && (step.role !== step.identity.role ||
          layer !== 'super' && step.identity.project !== step.project) ||
          !['resume', 'spawn_new', 'reconcile'].includes(step.action)))) throw failure('invalid-recovery-plan');
    const report = [];
    if (delegatedLayer !== undefined && !['senior', 'worker'].includes(delegatedLayer)) throw failure('invalid-recovery-layer');
    let superReady = delegatedLayer !== undefined;
    for (const { layer, steps } of plan) {
      if (delegatedLayer && layer !== delegatedLayer) continue;
      for (const step of steps) {
        let result = { action: step.action };
        if (layer !== 'super' && !superReady) {
          result = { action: 'blocked', reason: 'super-not-restored' };
        } else if (step.action === 'resume' || layer === 'super' && step.identity && activeSuper != null) {
          try {
            result = await store.change(async (data, commit) => {
              const { key, row } = find(data, step.identity);
              if (row.role === 'worker' && row.cardId !== step.cardId) return { action: 'blocked', reason: 'card-changed' };
              if (data.operations[key]) return { action: 'reconcile', reason: 'pending-operation' };
              if (layer === 'super' && activeSuper != null) {
                if (row.status !== 'live' || row.session.launchId !== activeSuper) return { action: 'blocked', reason: 'super-identity-changed' };
                await verify(row.session);
                return { action: 'already_resumed' };
              }
              if (row.session.launchId !== step.launchId) {
                if (row.status === 'live') {
                  await verify(row.session);
                  return { action: 'already_resumed' };
                }
                return { action: 'blocked', reason: 'session-changed' };
              }
              if (row.resumable !== true || !row.session.sessionId || row.status === 'closed') return { action: 'spawn_new' };
              return resumeSession(data, commit, key, row, { restart: true, placement: await placementFor?.(step) });
            });
          } catch (error) { result = { action: 'retry', reason: codeOf(error) }; }
        }
        if (layer === 'super') superReady = ['resumed', 'already_resumed'].includes(result.action);
        report.push({ ...step, recovery: result.action, detail: result.reason ?? step.reason });
      }
    }
    return report;
  }

  const rotateRole = createRoleRotator({ store, session, rotation, verify, close, validateProfile, start, now });

  return { register, observeSessions, update, query: options => query(store.read(), options, now()), reclaimIdle, startIdleReclaim, dispose,
    release, decideResume: decision, resumeCard, resumeKnown, beginRotation, rotationHandover, confirmRotation, cancelRotation, rotateRole, reconcile, recoveryPlan, recover };
}
