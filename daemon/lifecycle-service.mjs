import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runtimeDirectory } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { createLifecycle, readRoster } from '../lib/agent-lifecycle/index.mjs';
import { createAgentReminders } from '../lib/agent-reminders/index.mjs';
import { globalDir } from './global-registry.mjs';
import { superRosterPath } from './super-lifecycle.mjs';
import { inspectProcess } from './processes.mjs';
import { idleForRelease, isReleased } from './worker-retention.mjs';

const roles = new Set(['super', 'leader', 'auditor', 'worker']);
const pathFor = project => join(runtimeDirectory(project), 'lifecycle-roster.json');
const addrFor = session => session.launchId.split(':', 1)[0];
const addressOf = session => session.hcAddress ?? 'oar:' + session.oarId;
const identity = row => ({ id: row.addr, role: row.role, project: row.project });

export function projectRoster(project, options) {
  return readRoster(project === globalDir() ? superRosterPath() : pathFor(project), options);
}

export function rosterRows(project, indexRows) {
  const records = [];
  for (let offset = 0; offset !== null;) {
    const page = projectRoster(project, { detail: true, limit: 100, offset });
    records.push(...page.items);
    offset = page.nextOffset;
  }
  const byAddress = new Map(indexRows.map(row => [row.addr, row]));
  const represented = new Set(records.flatMap(record => [record.id, addrFor(record.session)]));
  const rows = records.flatMap(record => {
    const row = byAddress.get(addrFor(record.session));
    if (!row) return [];
    return [{ ...row, role: record.role, project: record.project, cli: record.session.cli, model: record.session.model,
      cwd: record.session.cwd, effort: record.effort, sessionId: record.session.sessionId,
      lifecycle: record.status, lifecycleRuntimeMs: record.elapsedRuntimeMs }];
  });
  return [...rows, ...indexRows.filter(row => !represented.has(row.addr))]
    .sort((a, b) => a.startedAt - b.startedAt || a.addr.localeCompare(b.addr));
}

function sessionRecord(row, job) {
  const generation = [job.host?.incarnation, job.paneBinding?.createdAt, job.paneBinding?.pid,
    job.revivals?.length, job.resumes?.length, job.hotswaps?.length];
  const launchId = row.addr + ':' + createHash('sha256').update(JSON.stringify(generation)).digest('hex').slice(0, 16);
  return { cli: row.cli, model: row.model ?? 'default', effort: row.effort ?? null, cwd: row.cwd,
    sessionId: row.sessionId, launchId, channel: row.backend,
    ...(row.backend === 'headless' ? { oarId: row.addr } : { hcAddress: row.pane ?? row.addr, space: 'loom' }) };
}

export function lifecycleService(project, { sessions, delivery, now, report, idleMs, fixtureProfile,
  workerFacts, retentionClose, resumeReleased, resumeInterrupted }) {
  const idle = new Map();
  let rotationLaunch, manualRelease, resumed;
  const reminder = createAgentReminders({
    directory: join(runtimeDirectory(project), 'lifecycle-reminders'),
    state: { subscribe: () => () => {} }, sender: 'loom', repeatMs: [], escalation: {}, monitor: undefined,
    delivery: {
      query: delivery.query,
      send(input) {
        const row = sessions.rows().find(row => row.addr === input.target || row.pane === input.target || sessions.deliveryAddress(row) === input.target);
        const target = row && sessions.routeParent(row.addr);
        if (!target || target.endedAt !== null) throw new CommandError('reminder-owner-offline', 'Leader 暂未上线');
        return delivery.sendRaw({ ...input, target: sessions.deliveryAddress(target) });
      },
    },
    onError: error => report('生命周期提醒 · ' + (error.code ?? error.message)),
  });
  const lifecycle = createLifecycle({
    rosterPath: pathFor(project), clock: now, idleMsFor: record => idleMs(sessions.rowFor(addrFor(record.session))),
    ...(fixtureProfile && { validateProfile() {} }),
    state: { subscribe: () => () => {}, snapshot: () => [...idle.values()].map(item => item.observation) },
    reminders: { ...reminder, add: input => reminder.add({ ...input, dueAt: Date.now() }) },
    async confirmPreviousExit(record) {
      const row = sessions.rowFor(addrFor(record.session));
      if (!row || sessions.lifecycleAttached(row)) return false;
      const job = sessions.jobs.get(row.addr);
      if (row.endedAt != null || isReleased(job)) return true;
      const prior = job?.host?.identity ?? job?.paneBinding;
      return prior?.pid > 1 && await inspectProcess(prior) === 'dead';
    },
    confirmHandover(receipt, handover) {
      const job = sessions.jobs.get(addrFor({ launchId: handover.replacementLaunchId }));
      return Boolean(job?.handoverBound && job.handoverReportId === receipt.receiptId &&
        (!job.rotationV2 || job.rotationV2Finalized) && job.handoverFrom === addrFor({ launchId: handover.previousLaunchId }));
    },
    session: {
      async verifyIdentity(record) {
        const row = sessions.rowFor(addrFor(record));
        const job = row && sessions.jobs.get(row.addr);
        if (!job || !sessions.lifecycleAttached(row) || row.sessionId !== record.sessionId || row.cwd !== record.cwd ||
            sessionRecord(row, job).launchId !== record.launchId || !await sessions.verifyLifecycleSession(row)) return { ok: false };
        const cached = idle.get(addressOf(record));
        if (cached) {
          const view = await sessions.transport.inspect(sessions.targetBinding(row));
          cached.view = view;
          cached.observation.state = idleForRelease(view) ? 'idle' : 'unknown';
          cached.observation.observedAt = now();
        }
        return { ok: true };
      },
      async close(record) {
        const row = sessions.rowFor(addrFor(record));
        const idleView = idle.get(addressOf(record));
        const release = manualRelease ?? idleView;
        if (release) await retentionClose(row, release.view, release.at, release.by, release.context);
        else await sessions.stop(row);
        return { closed: true, remainingPids: [] };
      },
      async resume(record, spec) {
        const row = sessions.rowFor(addrFor(record));
        if (!row || (row.effort ?? null) !== (spec.effort ?? null)) throw new CommandError('resume-mismatch', '运行配置已经变化');
        resumed = isReleased(sessions.jobs.get(row.addr)) ? { session: await resumeReleased(row) } : await resumeInterrupted(row);
        return sessionRecord(resumed.session, sessions.jobs.get(row.addr));
      },
      async open(spec) {
        const row = await rotationLaunch(spec);
        return sessionRecord(row, sessions.jobs.get(row.addr));
      },
    },
  });

  const all = () => {
    const records = [];
    for (let offset = 0; offset !== null;) {
      const page = lifecycle.query({ detail: true, limit: 100, offset });
      records.push(...page.items);
      offset = page.nextOffset;
    }
    return records;
  };
  const identityFor = row => all().find(record => addrFor(record.session) === row.addr) ?? identity(row);

  async function sync(rows = sessions.rows()) {
    const records = all();
    const factsFor = workerFacts();
    const prior = new Map(records.map(record => [addrFor(record.session), record]));
    const moved = new Set(records.filter(record => record.id !== addrFor(record.session)).map(record => record.id));
    const inputs = rows.flatMap(row => {
      const job = sessions.jobs.get(row.addr);
      if (!job || moved.has(row.addr) || !roles.has(row.role) || job.schedulePlaceholder ||
          job.selfRotationId && !job.handoverBound && !job.handoverFailure) return [];
      const old = prior.get(row.addr);
      if (job.handoverBound && job.selfRotationId && !old) return [];
      const facts = row.role === 'worker' ? factsFor(row, job) : {};
      const attached = sessions.lifecycleAttached(row);
      const released = isReleased(job);
      const closed = Boolean(job.closed || job.stopping && !job.exit || job.handoverFailure || sessions.successorOf(row.addr));
      const status = closed ? 'closed' : attached ? 'live' : 'offline';
      const endedAt = row.endedAt ?? job.retention?.releasedAt;
      const lastActivityAt = Math.max(row.startedAt, facts.lastActivityAt ?? sessions.lastActivity(row), old?.lastActivityAt ?? 0);
      const newlyBoundTui = row.backend === 'tui' && old?.session.sessionId == null;
      const resumable = Boolean(row.sessionId && !closed &&
        (newlyBoundTui || old?.resumable !== false) && facts.resumable !== false);
      // Attachment is the only live evidence. Preserve an unverified prior
      // generation so recovery still has to prove its exit.
      if (!attached && !closed && !released && !endedAt && old?.status === 'live') return [];
      const session = sessionRecord(row, job);
      const measured = row.backend === 'tui' && idle.get(addressOf(session))?.context;
      const liveContext = Number.isFinite(measured?.contextPercent) ?
        { observedAt: lastActivityAt, usedPercent: measured.contextPercent, compactions: measured.compactions } : facts.context;
      const context = status === 'live' ? liveContext : old?.context ?? facts.context;
      return [{ ...identity(row), ...(old && { id: old.id }), session, worktree: row.cwd,
        effort: row.effort, startedAt: old?.startedAt ?? row.startedAt, lastActivityAt,
        status, endedAt, liveSince: status === 'live' ? Math.max(row.startedAt, old?.liveSince ?? 0) : null,
        offlineReason: status === 'live' ? null : closed ? 'closed' : released ? 'released' : 'not-attached',
        cardId: facts.cardId, cardActive: facts.cardActive, context, resumable }];
    });
    if (inputs.length) await lifecycle.observeSessions(inputs);
  }

  function observeIdle(row, view, at, since, context) {
    const record = sessionRecord(row, sessions.jobs.get(row.addr));
    const address = addressOf(record);
    idle.set(address, { view, at, by: 'ttl', context,
      observation: { address, state: 'idle', cli: row.cli, sessionId: row.sessionId, since, observedAt: at, source: 'loomd' } });
  }

  async function reclaim() {
    try {
      await sync();
      if (!idle.size) return;
      const results = await lifecycle.reclaimIdle({ execute: true });
      for (const result of results) {
        if (result.action === 'error') report(result.id + ' 闲置回收 · ' + result.reason);
      }
    } finally { idle.clear(); }
  }

  async function release(row, view, at, by, context) {
    await sync([row]);
    manualRelease = { view, at, by, context };
    try { return await lifecycle.release(identityFor(row), { execute: true }); }
    finally { manualRelease = undefined; }
  }

  async function resume(row, card) {
    if (!isReleased(sessions.jobs.get(row.addr))) return row;
    await sync([row]);
    resumed = undefined;
    const result = card ? await lifecycle.resumeCard(card, { execute: true }) : await lifecycle.resumeKnown(identityFor(row));
    if (result.action === 'spawn_new' && card) return;
    if (result.action !== 'resumed' || !resumed?.session) {
      throw new CommandError('not-ready', '生命周期续接未完成 · ' + (result.reason ?? result.action));
    }
    return resumed.session;
  }

  async function beginRotation(row, overrides, launch) {
    await sync([row]);
    const id = identityFor(row);
    rotationLaunch = launch;
    try {
      return lifecycle.rotationHandover(id) ?? await lifecycle.beginRotation(id, { overrides });
    } finally { rotationLaunch = undefined; }
  }

  async function cancelRotation(row, job) {
    const id = identityFor(row);
    const handover = lifecycle.rotationHandover(id);
    const replacement = sessions.rowFor(job.row.addr);
    if (!handover || replacement?.endedAt == null || job.handoverBound) return;
    await lifecycle.cancelRotation(id, { replacementLaunchId: handover.replacementLaunchId,
      proof: session => addrFor(session) === replacement.addr });
  }

  async function retireRotation(old, job) {
    const id = identityFor(old);
    const next = sessions.rowFor(job.row.addr);
    const replacement = sessionRecord(next, job);
    return lifecycle.confirmRotation(id, { receiptId: job.handoverReportId,
      replacementLaunchId: replacement.launchId, cardId: null });
  }

  async function recover(rows, layer) {
    await sync();
    const records = new Map(all().map(record => [record.id, record]));
    const factsFor = workerFacts();
    const projects = [...new Set(rows.map(row => row.project))];
    if (layer === 'senior' && !projects.length) return [];
    const wanted = new Set(rows.map(row => row.addr));
    const openCards = rows.flatMap(row => row.role === 'worker' ? [{
      project: row.project, cardId: factsFor(row, sessions.jobs.get(row.addr)).cardId, workerId: identityFor(row).id,
    }] : []);
    const plan = lifecycle.recoveryPlan({ projects, openCards });
    for (const group of plan) {
      if (group.layer !== layer) continue;
      group.steps = group.steps.filter(step => {
        const record = step.identity && records.get(step.identity.id);
        return record && wanted.has(addrFor(record.session)) &&
          !sessions.lifecycleAttached(sessions.rowFor(addrFor(record.session)));
      });
    }
    return lifecycle.recover(plan, { execute: true, delegatedLayer: layer });
  }

  return { sync, observeIdle, reclaim, release, resume, beginRotation, cancelRotation, retireRotation, recover,
    decide: card => lifecycle.decideResume(card),
    close() { lifecycle.dispose(); reminder.close(); } };
}
