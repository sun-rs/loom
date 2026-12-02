import { addressOf, codeOf, failure, keyFor, label, noticeKeyFor, projectValue, rotationKeyFor, sessionFields, timestamp } from './roster.mjs';
import { acknowledges, buildHandoverBrief, digestBrief, timedReceipt } from './rotation-handover.mjs';
import { rotatingRoles, rotationWindow } from './rotation-evaluation.mjs';

const phaseActive = phase => !['retry', 'complete'].includes(phase);
const startupUncertain = new Set(['startup-cleanup-failed', 'session-already-open']);
const temporaryReceiptFaults = new Set(['ETIMEDOUT', 'receipt-timeout', 'receipt-unavailable']);

function activeRole(data, target) {
  const rows = Object.values(data.records).filter(row =>
    row.project === target.project && row.role === target.role && row.status === 'live');
  if (rows.length !== 1 || !rows[0].session.sessionId) {
    throw failure(rows.length > 1 ? 'active-role-ambiguous' : 'active-role-unavailable');
  }
  return rows[0];
}

function requireWindow(rotation, row) {
  const window = rotationWindow(row, rotation.readWindow(row));
  if (window.status !== 'ready') throw Object.assign(failure('unsafe-window'), { blockers: window.blockers });
}

function successorOf(next, previous) {
  const replacement = sessionFields(next);
  if (replacement.launchId === previous.launchId || addressOf(replacement) === addressOf(previous) ||
      replacement.sessionId && replacement.sessionId === previous.sessionId) throw failure('replacement-identity-unsafe');
  return replacement;
}

export function createRoleRotator({ store, session, rotation, verify, close, validateProfile, start, now }) {
  return async function rotateRole(target, opts = {}) {
    let planId;
    let plan;
    const report = (action, code, extra) => ({ action, ...(planId && { planId }), ...(code && { code }), ...extra });
    const { project, role } = target ?? {};
    const { planId: requested, receiptTimeoutMs = 60_000, graceMs = 120_000, receiptAttempts = 3 } = opts;
    try {
      if (!projectValue(project) || !rotatingRoles.includes(role) || requested !== undefined && !/^[a-f0-9]{64}$/.test(requested) ||
          ![receiptTimeoutMs, graceMs, receiptAttempts].every(timestamp) || receiptTimeoutMs === 0 ||
          receiptTimeoutMs + graceMs > 2_147_483_647 || receiptAttempts < 1 || receiptAttempts > 10) throw failure('invalid-role-rotation');
      const initial = store.read();
      const row = requested === undefined ? activeRole(initial, { project, role }) : initial.roleRotations?.[requested]?.previous;
      if (!row || row.project !== project || row.role !== role) throw failure('rotation-plan-not-found');
      const key = keyFor(project, role, row.id);
      const pending = initial.operations[key];
      planId = requested ?? (pending?.type === 'role-rotation' ? pending.planId : rotationKeyFor(row));

      return await store.rotate(project, async () => {
        const readPlan = () => store.read().roleRotations?.[planId];
        plan = readPlan();
        if (plan?.phase === 'complete') return report('already_rotated', null, { state: 'complete', launchId: plan.replacement.launchId });

        async function persist(next, { expected = next.previous.session.launchId, active, check } = {}) {
          await store.change((data, commit) => {
            const current = data.records[key];
            const operation = data.operations[key];
            if (current?.status !== 'live' || current.session.launchId !== expected) throw failure('active-role-changed');
            if (operation && (operation.type !== 'role-rotation' || operation.planId !== planId)) throw failure('pending-operation');
            check?.(data, current);
            data.roleRotations ??= {};
            data.roleRotations[planId] = next;
            if (active) data.records[key] = active;
            if (phaseActive(next.phase)) data.operations[key] = { type: 'role-rotation', planId };
            else delete data.operations[key];
            commit();
          });
          plan = next;
        }

        async function retry(code, extra) {
          const { replacement, ...rest } = plan;
          await persist({ ...rest, phase: 'retry', code });
          return report(code === 'unsafe-window' ? 'deferred' : 'retry', code, { state: 'retry', ...extra });
        }

        async function clean(code, replacement = plan.replacement, extra) {
          let checkpointError;
          try {
            await persist({ ...plan, phase: 'cleanup', replacement, code });
          } catch (error) {
            checkpointError = error;
          }
          try {
            if (checkpointError) {
              const latest = store.read();
              if (latest.records[key]?.session.launchId !== plan.previous.session.launchId ||
                  latest.operations[key]?.planId !== planId) throw checkpointError;
            }
            await close(replacement);
            return await retry(code, extra);
          } catch (error) {
            return report('reconcile', code, { state: readPlan()?.phase ?? plan.phase, recoveryCode: codeOf(error), ...extra });
          }
        }

        async function retire() {
          const { previous, replacement } = plan;
          try { await close(previous.session); }
          catch (error) {
            const code = codeOf(error);
            try {
              await verify(previous.session);
              await persist({ ...plan, phase: 'cleanup', code }, { expected: replacement.launchId, active: previous });
            } catch (recovery) {
              if (readPlan()?.phase === 'cleanup') return clean(code);
              return report('reconcile', code, { state: 'retiring', launchId: replacement.launchId, recoveryCode: codeOf(recovery) });
            }
            return clean(code);
          }
          await persist({ ...plan, phase: 'complete' }, { expected: replacement.launchId });
          return report('rotated', null, { state: 'complete', launchId: replacement.launchId });
        }

        if (plan?.phase === 'retiring') return retire();
        if (plan?.phase === 'cleanup') return clean(plan.code);
        if (!['readWindow', 'summarize', 'deliver', 'waitForReceipt'].every(name => typeof rotation?.[name] === 'function')) {
          throw failure('rotation-ports-unconfigured');
        }
        if (rotation.timers && !['setTimeout', 'clearTimeout'].every(name => typeof rotation.timers[name] === 'function')) {
          throw failure('rotation-ports-unconfigured');
        }

        let replacement = plan?.replacement;
        let newLaunch = false;
        if (!plan || plan.phase === 'retry') {
          const fresh = activeRole(store.read(), { project, role });
          if (rotationKeyFor(fresh) !== planId) throw failure('active-role-changed');
          const { cli, model } = fresh.session;
          validateProfile(cli, model);
          requireWindow(rotation, fresh);
          await verify(fresh.session);
          const brief = buildHandoverBrief(fresh, await rotation.summarize(fresh));
          await persist({ phase: 'launching', previous: fresh, attempt: (plan?.attempt ?? 0) + 1, brief }, {
            check(data, current) {
              if (activeRole(data, { project, role }).id !== current.id) throw failure('active-role-changed');
              if (JSON.stringify(current) !== JSON.stringify(fresh)) throw failure('rotation-facts-changed');
              if (Object.entries(data.operations).some(([other, op]) => other !== key &&
                  data.records[other].project === project && ['rotation', 'role-rotation'].includes(op.type))) {
                throw failure('rotation-in-progress');
              }
              requireWindow(rotation, current);
            },
          });
          newLaunch = true;
        }

        const { previous, brief, attempt } = plan;
        const { cli, model, cwd, channel, space, tab } = previous.session;
        const { effort } = previous;
        const attemptId = noticeKeyFor(planId, attempt);
        try {
          if (plan.phase === 'launching') {
            let next;
            if (newLaunch) {
              try {
                next = await session.open({ cli, model: cli !== 'codex' && model === 'default' ? undefined : model, effort,
                  cwd, channel, ...(channel === 'tui' && { space, tab }), rotationAttemptId: attemptId });
              } catch (error) {
                const code = codeOf(error);
                return startupUncertain.has(code) ? report('reconcile', code, { state: 'launching' }) : retry(code);
              }
            } else {
              const resolved = await rotation.resolveLaunch?.({ planId, attemptId, previous });
              if (resolved?.status === 'absent') return retry('launch-absent');
              if (resolved?.status !== 'found') return report('reconcile', 'launch-outcome-unknown', { state: 'launching' });
              next = resolved.session;
            }
            replacement = successorOf(next, previous.session);
            if ((next.effort ?? null) !== effort) throw failure('replacement-profile-mismatch');
            await persist({ ...plan, replacement, phase: 'handover' });
          }
          if (!replacement.sessionId || replacement.cwd !== cwd || replacement.cli !== cli || replacement.model !== model) {
            throw failure('replacement-profile-mismatch');
          }
          await verify(replacement);
          const current = store.read().records[key];
          requireWindow(rotation, current);

          const briefDigest = digestBrief(brief);
          const acknowledgement = `HANDOVER-ACK ${noticeKeyFor(attemptId, briefDigest)}`;
          const envelope = { planId, attemptId, successor: replacement, brief, briefDigest, acknowledgement };
          const delivery = await rotation.deliver(envelope);
          if (delivery?.delivered !== true || !label(delivery.deliveryId)) throw failure('handover-delivery-unconfirmed');

          const input = { ...envelope, deliveryId: delivery.deliveryId };
          let confirmed = false;
          for (let index = 0; index < receiptAttempts && !confirmed; index++) {
            const timeoutMs = index === 0 ? receiptTimeoutMs : Math.ceil(graceMs / (receiptAttempts - 1));
            try {
              const receipt = await timedReceipt(args => rotation.waitForReceipt(args), { ...input, attempt: index + 1 },
                timeoutMs, rotation.timers);
              confirmed = acknowledges(receipt, input);
            } catch (error) {
              if (!temporaryReceiptFaults.has(codeOf(error))) throw error;
            }
          }
          if (!confirmed) throw failure('first-turn-unconfirmed');

          await verify(replacement);
          await verify(previous.session);
          await persist({ ...plan, phase: 'retiring' }, {
            active: { ...start(previous, replacement, now()), context: null, resumable: null },
            check(data, current) {
              if (activeRole(data, { project, role }).id !== current.id) throw failure('active-role-changed');
              requireWindow(rotation, current);
            },
          });
        } catch (error) {
          const code = codeOf(error);
          const persisted = readPlan();
          if (persisted?.phase === 'retiring') return report('reconcile', code, { state: 'retiring', launchId: persisted.replacement.launchId });
          if (!replacement) return report('reconcile', code, { state: 'launching' });
          return clean(code, replacement, error.blockers && { blockers: error.blockers });
        }
        return retire();
      });
    } catch (error) {
      const code = codeOf(error);
      return report(code === 'unsafe-window' ? 'deferred' : plan && phaseActive(plan.phase) ? 'reconcile' : 'blocked',
        code, { state: plan?.phase ?? 'unchanged', ...(error.blockers && { blockers: error.blockers }) });
    }
  };
}
