import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { projectOwnsSession, runtimeDirectory } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { spawnProfile } from '../cli/policy.mjs';
import { rotatingRoles } from '../index/index.mjs';
import { deliveryFailed } from '../inbox/message.mjs';
import { firstActions } from '../handover/outstanding.mjs';
import { clip, oneLine } from '../handover/sources.mjs';
import { missingHandoverFields, rotationReasonText } from './rotation-policy.mjs';
import { readText, writeState } from './io.mjs';
import { skillModules } from '../lib/role-skill.mjs';

const timeLimit = 15 * 60_000;
const turnLimit = 3;
const receiptGrace = 120_000;
const retryExhausted = entry => (entry?.failures?.length ?? 0) >= 2;
const maxNoteBytes = 12 * 1024;
const maxNoteLines = 60;
const validText = text => typeof text === 'string' && text.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text);

export const roleRotationTarget = args => rotatingRoles.includes(args.target) &&
  !args.self && !args.prepare && !args.passive &&
  [args.reason, args.cli, args.model, args.effort].every(value => value === undefined);

export function selfRotation(project, { sessions, index, mail, notifications, now, spawn, failHandover, inFlight, report, v2, cleanBoundary, beginRotation, cancelRotation }) {
  const directory = join(runtimeDirectory(project), 'rotation-notes');
  const stateFile = join(runtimeDirectory(project), 'self-rotation.json');
  const state = JSON.parse(readText(stateFile, '{}'));
  const save = () => writeState(stateFile, JSON.stringify(state) + '\n');
  const legacySignals = Object.values(state).filter(entry =>
    ['budget', 'switch-density', 'phase-change'].includes(entry.signal?.reason) && !entry.request && !entry.completed);
  if (legacySignals.length) {
    for (const entry of legacySignals) delete entry.signal;
    save();
  }
  const notePath = row => join(directory, row.addr + '.md');
  const active = row => row?.endedAt === null && rotatingRoles.includes(row.role) &&
    sessions.jobs.has(row.addr) && !sessions.jobs.get(row.addr).stopping && !sessions.jobs.get(row.addr).handoverFailure &&
    (!sessions.jobs.get(row.addr).handoverAck || sessions.jobs.get(row.addr).handoverBound) &&
    sessions.routeParent(row.addr)?.addr === row.addr;
  const progress = addr => state[addr] ??= {};
  const pendingRotation = name => index.rotations().some(row => row.project === name && row.failedAt == null && row.verifiedAt == null);
  const ensureNotes = () => {
    mkdirSync(directory, { mode: 0o700, recursive: true });
    if (realpathSync(directory) !== directory) throw new CommandError('invalid-arguments', 'Rotation notes directory must be project-local');
  };
  const missingWork = (row, note) => {
    const listed = new Set(note.match(/[A-Za-z0-9_.-]+/g));
    return inFlight(row).filter(item => ![item.addr, item.task].some(id => id && (listed.has(id) || listed.has(id + '.'))));
  };
  const describe = row => ({ addr: row.addr, role: row.role, notePath: notePath(row),
    inFlight: inFlight(row).map(({ addr, task, wave }) => ({ addr, task, wave })) });

  function request(args, caller, external = false, automaticNote) {
    const actor = sessions.rows().find(row => row.addr === caller || row.pane === caller) ??
      (external && { addr: 'super', role: 'super', endedAt: null, project: args.project ?? project });
    const overrides = Object.fromEntries(['cli', 'model', 'effort'].filter(key => args[key] !== undefined)
      .map(key => [key, args[key]]));
    const override = Object.keys(overrides).length > 0;
    if (!actor || actor.endedAt !== null || !external && !sessions.jobs.has(actor.addr) ||
        (args.self === true) === (typeof args.target === 'string') ||
        (args.target !== undefined || override) && actor.role !== 'super') {
      throw new CommandError('invalid-arguments', 'A managed Leader or Auditor can rotate itself. Only Super may select a target or override its profile.');
    }
    const row = args.self === true ? actor : sessions.resolve(args.target, caller, { projectScoped: true });
    if (!active(row) || !projectOwnsSession(project, row)) throw new CommandError('not-ready', 'Choose an active Leader or Auditor in this project');
    if (args.reason !== undefined && (!validText(args.reason) || Buffer.byteLength(args.reason) > 512 || /[\r\n]/.test(args.reason)) ||
        Object.values(overrides).some(value => !validText(value))) throw new CommandError('invalid-arguments', 'Invalid rotation reason or runtime override');
    const version2 = v2().enabled();
    if (retryExhausted(state[row.addr]) && actor.role !== 'super') {
      throw new CommandError('rotation-retry-exhausted', 'Two handovers failed. Super must take over the rotation.');
    }
    if (args.passive && (!version2 || actor.role !== 'super' || !v2().passiveEligible(row.addr))) {
      throw new CommandError('permission-denied', 'Only Super can rotate a recorded blocked or changed senior profile with --passive');
    }
    if (version2) {
      const lock = v2().checkAttempt(row, false);
      if (lock) throw new CommandError('rotation-phase-locked', rotationReasonText(lock));
    }
    ensureNotes();
    const details = { ...describe(row), ...(version2 && { requiredFields: missingHandoverFields(''),
      repository: v2().repositoryFacts(row) }) };
    if (args.prepare) return { rotation: { ...details, status: 'write-note' },
      ...(args.self && !state[row.addr]?.signal && { guidance: skillModules(['rotation']).text }) };
    const entry = progress(row.addr);
    if (entry.request) return { rotation: { ...details, status: 'scheduled', requestId: entry.request.id,
      profile: entry.request.profile } };
    const info = !automaticNote && lstatSync(details.notePath, { throwIfNoEntry: false });
    if (!automaticNote && !info?.isFile()) {
      throw new CommandError('rotation-note-required', `Handoff document is missing. Write a regular file at ${details.notePath}`);
    }
    if (info?.size > maxNoteBytes) {
      throw new CommandError('rotation-note-required', `Handoff document exceeds the 12 KiB size limit (${info.size}/${maxNoteBytes} bytes): ${details.notePath}`);
    }
    const note = automaticNote ?? readText(details.notePath, '');
    if (!validText(note)) throw new CommandError('rotation-note-required', `Write your handoff judgment in ${details.notePath}`);
    const lines = note.trimEnd().split(/\r?\n/).length;
    if (lines > maxNoteLines) throw new CommandError('rotation-note-required',
      `Handoff document has ${lines}/${maxNoteLines} lines. Shorten ${details.notePath}`);
    const missingFields = version2 && missingHandoverFields(note);
    if (missingFields?.length) throw new CommandError('rotation-note-required', `Add these note headings: ${missingFields.join(', ')}`);
    if (version2) {
      const missingFacts = v2().missingStatus(row, note);
      if (missingFacts.length) throw new CommandError('rotation-note-required',
        `Provide current Status values for: ${missingFacts.join(', ')}`);
    }
    if (!firstActions(note).length) throw new CommandError('rotation-note-required', 'Write the first action in the handover note.');
    const missing = missingWork(row, note);
    if (missing.length) throw new CommandError('rotation-work-unlisted', `List in-flight work in ${details.notePath}: ${missing.map(item => item.task ?? item.addr).join(', ')}`);
    const profile = { cli: row.cli, model: row.model, effort: row.effort, mode: row.backend, ...overrides };
    spawnProfile(project, { ...profile, role: row.role });
    entry.request = { id: randomUUID(), at: now(), note, notePath: details.notePath, reason: args.reason ?? (args.passive ? 'passive-blocker' : entry.signal?.reason ?? 'handoff'),
      profile, ...(automaticNote && { automatic: true }), inheritFast: !override, ...(version2 && { v2: true }), ...(args.passive && { passive: true }) };
    delete entry.noteChanged;
    save();
    return { rotation: { ...details, status: 'scheduled', requestId: entry.request.id, profile } };
  }

  function propose(row, reason, { v2: version2 } = {}) {
    if (!active(row)) return;
    const entry = progress(row.addr);
    if (entry.signal || entry.request || entry.completed || retryExhausted(entry)) return;
    ensureNotes();
    entry.signal = { id: randomUUID(), at: now(), reason, ...(version2 && { v2: true }) };
    save();
    return true;
  }

  function emergency(row, note, incident) {
    if (!active(row)) return;
    const entry = progress(row.addr);
    if (entry.request?.urgent || entry.request && [...sessions.jobs.values()].some(job => job.selfRotationId === entry.request.id)) return;
    const profile = { cli: row.cli, model: row.model, effort: row.effort, mode: row.backend };
    if (entry.request) v2().closeNote(entry.request.id);
    entry.request = { id: incident.id, at: now(), note, notePath: notePath(row), reason: incident.verdict,
      profile, inheritFast: true, v2: true, urgent: true };
    save();
  }

  const noticeId = (row, type) => `self-rotation:${row.addr}:${type}`;
  function escalate(row, entry) {
    if (entry.escalated || retryExhausted(entry)) return;
    const toAuditor = row.role === 'leader';
    notifications.add({ id: noticeId(row, 'overdue'), type: 'needs-decision', project: row.project,
      addr: row.addr, reason: 'self-rotation-overdue', at: now(), ...(toAuditor && { auditor: true, batch: 'leader-self-rotation' }),
      text: `Loom ${row.role} ${row.addr} 换班需要处理（self-rotation-overdue）。` });
    entry.escalated = 'overdue';
  }

  function closeNotice(row, type, reason) {
    const id = noticeId(row, type);
    if (notifications.list(row.project, false, true).some(event => event.id === id && event.resolvedAt == null)) {
      notifications.refresh(id, { resolvedAt: now(), resolvedBy: 'loomd', resolution: reason });
    }
  }

  function requireTakeover(row, entry) {
    if (entry.takeover) return;
    closeNotice(row, 'overdue', 'rotation-retry-exhausted');
    const id = noticeId(row, 'retry-exhausted');
    const notice = { id, type: 'needs-decision', project: row.project, addr: row.addr, at: now(),
      reason: 'rotation-retry-exhausted',
      text: `Loom ${row.role} ${row.addr} 换班重试已耗尽，等待 Super 接管（${entry.failures.at(-1).reason}）。` };
    const existing = notifications.list(row.project, false, true).find(event => event.id === id);
    if (!existing) notifications.add(notice);
    else if (existing.reason !== notice.reason) notifications.refresh(id, { reason: notice.reason, text: notice.text,
      ...(existing.auditor && { auditor: false, pushBatch: undefined, pushedAt: undefined, pushRoute: undefined }) });
    entry.takeover = true;
  }

  function fail(row, entry, reason, handoverRecorded = false) {
    const { id } = entry.request;
    const detail = clip(oneLine(reason), 160) || 'handover-failed';
    const version2 = entry.request.v2;
    if (version2) v2().closeNote(id);
    if (version2 && !handoverRecorded && reason !== 'verification-cancelled') v2().attemptFailed(row, reason, id);
    delete entry.request;
    (entry.failures ??= []).push({ id, at: now(), reason: detail });
    if (retryExhausted(entry)) requireTakeover(row, entry);
    save();
  }

  async function advance() {
    for (const [addr, entry] of Object.entries(state)) {
      const row = sessions.rowFor(addr);
      if (!row || entry.completed) continue;
      const pending = entry.request;
      if (!pending) {
        if (retryExhausted(entry)) {
          if (active(row) && !entry.takeover) { requireTakeover(row, entry); save(); }
          continue;
        }
        const started = entry.failures?.at(-1)?.at ?? entry.signal?.at;
        if (!active(row) || started === undefined || entry.escalated || entry.signal?.v2) continue;
        const further = new Set(mail.messages.filter(message => message.target.addr === addr &&
          !message.startup && message.completion?.at > started).map(message => message.completion.turnId ?? message.id));
        if (further.size >= turnLimit || now() - started >= timeLimit) {
          escalate(row, entry);
          save();
        }
        continue;
      }
      const job = [...sessions.jobs.values()].find(candidate => candidate.selfRotationId === pending.id);
      const rotation = job && index.rotations().find(item => item.successor === job.row.addr);
      const deliveredAt = job && mail.messages.find(message => message.id === job.firstId && !message.received?.recovered)?.received?.at;
      const receiptExpired = deliveredAt != null && now() - deliveredAt >= timeLimit + receiptGrace;
      const deliveryExpired = job && deliveredAt == null && now() - (job.row.startedAt || pending.at) >= timeLimit + receiptGrace;
      if (pending.v2 && !pending.urgent && !job && (!active(row) || v2().noteReviewExpired(row, pending))) {
        v2().closeNote(pending.id);
        delete entry.request;
        entry.noteChanged = { id: pending.id, at: now(), reason: 'rotation-note-timeout' };
        save();
        continue;
      }
      if (pending.v2 && !job && v2().checkAttempt(row, pending.urgent)) {
        v2().closeNote(pending.id);
        delete entry.request;
        save();
        continue;
      }
      if (rotation?.failedAt != null || job?.error && !rotation?.boundAt) {
        const reason = rotation?.failure ?? job.error;
        if (pending.v2) v2().fail(row, job, reason);
        await cancelRotation(row, job);
        fail(row, entry, reason, Boolean(pending.v2 && v2().pending(job.row.addr)));
      } else if (rotation?.boundAt != null && (!pending.v2 || rotation.verifiedAt != null)) {
        notifications.add({ id: `self-rotation:${pending.id}:complete`, type: `${row.role}-rotation-completed`,
          addr: rotation.successor, project: row.project, at: now(), ...(row.role === 'leader' && { logOnly: true }),
          text: `Loom ${row.role} 换班完成：${row.addr} → ${rotation.successor}。` });
        delete entry.request;
        entry.completed = true;
        closeNotice(row, 'overdue', 'rotation-completed');
        closeNotice(row, 'retry-exhausted', 'rotation-completed');
        save();
      } else if (!pending.v2 && (receiptExpired || deliveryExpired || !job && now() - pending.at >= timeLimit)) {
        if (job) {
          const reason = receiptExpired ? 'self-rotation-overdue' : 'handover-delivery-timeout';
          await failHandover(job, reason);
          await cancelRotation(row, job);
          fail(row, entry, reason);
        } else {
          delete entry.request;
        }
        escalate(row, entry);
        save();
      } else if (!job && active(row) && !pendingRotation(row.project)) {
        if (!pending.urgent) {
          if (pending.v2 && !cleanBoundary(row.project)) continue;
          if (!pending.passive) {
            const view = await sessions.transport.inspect(sessions.targetBinding(row)).catch(() => undefined);
            if (view?.state !== 'idle' || view.active || view.userPrompt) continue;
          }
        }
        if (!pending.urgent && (missingWork(row, pending.note).length || pending.v2 && v2().missingStatus(row, pending.note).length)) {
          if (pending.v2) v2().closeNote(pending.id);
          delete entry.request;
          entry.noteChanged = { id: pending.id, at: now(), reason: 'rotation-work-changed' };
          save();
          continue;
        }
        let noteReview;
        if (pending.v2 && !pending.urgent) {
          const review = v2().stageNote(row, pending, inFlight(row));
          if (review.waiting) continue;
          if (review.reason) {
            v2().closeNote(pending.id);
            delete entry.request;
            entry.noteChanged = { id: pending.id, at: now(), reason: review.reason };
            save();
            continue;
          }
          noteReview = review.id;
        }
        try {
          const { cli, model, effort } = pending.profile;
          await beginRotation(row, { cli, model, effort }, async profile => {
            const { session } = await spawn({ ...pending.profile,
              cli: profile.cli, model: profile.model, effort: profile.effort,
              role: row.role, cwd: profile.cwd, 'handover-from': row.addr,
              'trust-workspace': sessions.jobs.get(row.addr)?.autoTrustWorkspace,
              prompt: '沿交接单执行首个动作，并在同一回合给出核对回执。' }, undefined, { ...pending, noteReview });
            return session;
          });
        } catch (error) {
          report(`Self rotation ${addr}: ${error.message}`);
          const recorded = [...sessions.jobs.values()].some(candidate => candidate.selfRotationId === pending.id);
          if (!recorded) fail(row, entry, error.code ?? 'spawn-failed');
        }
      }
    }
  }

  function decorate(message, row) {
    if (!row || !active(row) || message.startup) return [];
    const entry = state[row.addr];
    const shown = new Set(mail.messages.filter(item => item.target.addr === row.addr && !deliveryFailed(item))
      .flatMap(item => item.rotationNotices ?? []));
    const notices = [];
    if (entry && !entry.request && (!entry.signal?.v2 || !v2().checkAttempt(row, false))) {
      const failure = entry.noteChanged ?? entry.failures?.at(-1);
      const notice = failure ?? entry.signal;
      if (notice && !shown.has(notice.id)) {
        const exhausted = retryExhausted(entry);
        const action = exhausted ? '等待 Super 接管。' :
          `模式 ${entry.signal?.v2 ? 'v2' : '旧模式'}。交接路径 ${notePath(row)}。`;
        notices.push({ id: notice.id, text: failure ? `换班失败（${failure.reason}）。前任继续工作。${action}` :
          `换班提示：${rotationReasonText(notice.reason)}。${action}`,
          ...(!exhausted && { skillModule: 'rotation' }) });
      }
    }
    if (row.role === 'auditor') notices.push(...notifications.list(row.project, false, true)
      .filter(event => event.type === 'leader-rotation-completed' && event.at >= row.startedAt && !shown.has(event.id)));
    return notices;
  }

  return { request, propose, emergency, advance, decorate, holds: addr => Boolean(state[addr]?.request) };
}
