#!/usr/bin/env node
import { lstat, mkdtemp, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createDefaultLifecycle, createLifecycle } from '../index.mjs';
import { addressOf, codeOf, failure, label, pathValue } from '../lib/roster.mjs';

const confirmation = 'CLOSE-OWNED-CANARY';
const directoryConfirmation = 'DELETE-SELECTED-FIXTURE';
const model = 'gpt-6.2-sol';
const usage = `Usage: live-accept.mjs --roster ABS [--space ID --scratch ABS --terminal-reader ABS]
  [--project ID --card ID] [--orphan-provider ABS --scratch ABS]
  [--exercise-session --scratch ABS --confirm ${confirmation}]
  [--reclaim-directory ID --confirm-directory ${directoryConfirmation}]
Default: read-only roster, state reconciliation, idle dry-run, resume decision, orphan and recovery plans.`;

function parse(argv) {
  const keys = new Set(['roster', 'space', 'scratch', 'project', 'card', 'orphan-provider', 'terminal-reader',
    'confirm', 'reclaim-directory', 'confirm-directory', 'exercise-session']);
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index].slice(2);
    if (!argv[index].startsWith('--') || !keys.has(key) || Object.hasOwn(result, key)) throw failure('invalid-option');
    if (key === 'exercise-session') result[key] = true;
    else {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw failure('missing-option-value');
      result[key] = value;
    }
  }
  if (!pathValue(result.roster) || [result.scratch, result['orphan-provider'], result['terminal-reader']].some(value =>
      value != null && !pathValue(value)) || [result.space, result.project, result.card].some(value => value != null && !label(value)) ||
      Boolean(result.card) !== Boolean(result.project) || result.space && (!result.scratch || !result['terminal-reader']) ||
      result['terminal-reader'] && !result.space || result['orphan-provider'] && (!result.scratch || !result['orphan-provider'].endsWith('.mjs')) ||
      result['exercise-session'] && (!result.scratch || result.confirm !== confirmation) ||
      !result['exercise-session'] && result.confirm || result['reclaim-directory'] && (!result['orphan-provider'] ||
      !/^[a-f0-9]{64}$/.test(result['reclaim-directory']) || result['confirm-directory'] !== directoryConfirmation) ||
      !result['reclaim-directory'] && result['confirm-directory']) throw failure('scope-or-confirmation-required');
  return result;
}

const unconfigured = () => { throw failure('port-unconfigured'); };
const readOnlyReminders = { add: unconfigured, done: unconfigured, list: () => ({ items: [] }) };
const readOnlySession = { open: unconfigured, resume: unconfigured, close: unconfigured, verifyIdentity: unconfigured };
const emptyState = { subscribe: () => () => {}, snapshot: () => [] };

async function privateBase(path) {
  const real = await realpath(path);
  const info = await lstat(path);
  if (real !== resolve(path) || dirname(real) === real || !info.isDirectory() || info.uid !== process.getuid() ||
      (info.mode & 0o077) !== 0) throw failure('unsafe-scratch');
  return real;
}

async function defaultLoad(options, { exercise = false } = {}) {
  const base = options.scratch ? await privateBase(options.scratch) : undefined;
  const scratch = (exercise || options.space) ? await mkdtemp(join(base, 'lt-lifecycle-')) : undefined;
  const stateOptions = !exercise && options.space ? { directory: join(scratch, 'states'), hc: {
    label: { name: 'herdr.space', value: options.space },
    binary: options['terminal-reader'],
  } } : undefined;
  let stop;
  let bound;
  const inbox = [];
  let notifyDelivery;
  const sent = new Promise(resolveDelivery => { notifyDelivery = resolveDelivery; });
  const delivery = {
    send(message) { inbox.push(message); notifyDelivery(); return message; },
    query({ id }) { return inbox.filter(message => message.id === id); },
  };
  try {
    bound = await createDefaultLifecycle({ rosterPath: exercise ? join(scratch, 'roster.json') : options.roster,
      session: exercise ? undefined : readOnlySession, state: stateOptions ? undefined : emptyState,
      sessionOptions: exercise ? { stateDir: join(scratch, 'sessions'), closeTimeout: 30_000 } : undefined,
      stateOptions, reminders: exercise ? undefined : readOnlyReminders,
      reminderOptions: exercise ? { directory: join(scratch, 'reminders'), delivery } : undefined,
    });
    const { lifecycle, session, state, dispose } = bound;
    if (stateOptions) {
      await new Promise(resolveObservation => {
        const timer = setTimeout(() => resolveObservation(), 3500);
        stop = state.subscribe(event => {
          if (event.type === 'connected' || event.type === 'source-error') {
            clearTimeout(timer);
            resolveObservation();
          }
        });
      });
    }
    let orphan;
    if (!exercise && options['orphan-provider']) {
      const provider = await realpath(options['orphan-provider']);
      if (provider !== resolve(options['orphan-provider']) || dirname(provider) !== base) throw failure('orphan-provider-out-of-scope');
      orphan = (await import(pathToFileURL(provider).href)).orphan;
      if (typeof orphan?.list !== 'function' || typeof orphan?.reclaim !== 'function') throw failure('invalid-orphan-provider');
    }
    return { lifecycle, session, state, orphan, scratch, reminders: bound.reminders,
      async reminderDeliveries() {
        const timer = new AbortController();
        try { await Promise.race([sent, delay(5000, null, { signal: timer.signal })]); return [...inbox]; }
        finally { timer.abort(); }
      }, dispose() { try { stop?.(); } finally { dispose(); } } };
  } catch (error) {
    try { stop?.(); } finally { bound?.dispose(); }
    throw error;
  }
}

function rosterRows(lifecycle) {
  const rows = [];
  let offset = 0;
  do {
    const page = lifecycle.query({ detail: true, limit: 100, offset });
    rows.push(...page.items);
    offset = page.nextOffset;
  } while (offset !== null);
  return rows;
}

function reconcileState(rows, state) {
  const observations = state.snapshot();
  return rows.map(row => {
    const address = addressOf(row.session);
    const matches = observations.filter(observation => !observation.closed && observation.address === address);
    const seen = matches.length === 1 ? matches[0] : null;
    const result = matches.length > 1 ? 'conflict' : !seen ? 'unobserved' :
      seen.cli !== row.session.cli || seen.sessionId && seen.sessionId !== row.session.sessionId || row.status !== 'live' ?
        'conflict' : seen.sessionId ? 'native-id-observed' : 'address-and-cli-observed';
    return { project: row.project, role: row.role, id: row.id, status: row.status, result };
  });
}

async function exercise(live, write) {
  const { session, scratch, reminders, reminderDeliveries } = live;
  const handles = new Map();
  function track(record) {
    handles.set(record.launchId, record);
    write({ step: 'canary-native', sessionId: record.sessionId, launchId: record.launchId });
    return record;
  }
  const scopedSession = {
    open: async input => track(await session.open({ ...input, initialPrompt: input.initialPrompt ??
      'Reply with AGENT-SESSION-ACCEPT-ROTATION-OK only. Do not use tools.' })),
    resume: async (record, input) => track(await session.resume(record, { ...input,
      initialPrompt: 'Reply with AGENT-SESSION-ACCEPT-RESUME-OK only. Continue this session without using tools.' })),
    verifyIdentity: (record, expected) => session.verifyIdentity(record, expected),
    async close(record, input) {
      if (!handles.has(record.launchId)) throw failure('canary-ownership-unconfirmed');
      const result = await session.close(record, input);
      if (result?.closed === true && result.remainingPids?.length === 0) {
        handles.delete(record.launchId);
        const verified = await session.checkClosed?.(record);
        if (result.mode && (result.mode !== 'graceful' || result.forced !== false || verified?.ok !== true)) {
          throw failure('canary-graceful-close-unconfirmed');
        }
        write({ step: 'canary-close', launchId: record.launchId, mode: result.mode ?? input.mode,
          forced: result.forced ?? null, remainingPids: result.remainingPids.length, independentlyVerified: verified?.ok === true });
      }
      return result;
    },
  };
  let observation;
  let acceptanceReceipt;
  const idleMs = 50;
  const lifecycleOptions = { rosterPath: join(scratch, 'roster.json'), session: scopedSession,
    state: { ...emptyState, snapshot: () => observation ? [observation] : [] }, reminders, thresholds: { idleMs },
    confirmHandover: (receipt, handover) => receipt.receiptId === acceptanceReceipt?.receiptId &&
      handover.replacementLaunchId === acceptanceReceipt.replacementLaunchId && handover.card.id === acceptanceReceipt.cardId };
  const lifecycle = createLifecycle(lifecycleOptions);
  const identity = { id: 'owned-canary', project: 'lifecycle-accept', role: 'worker' };
  const cardId = 'accept-session';
  const card = { project: identity.project, cardId, workerId: identity.id };
  const leaderAddress = 'oar:canary-inbox';
  write({ step: 'canary-scope', scratch, identity, cli: 'codex', model, confirmation });
  try {
    // The real bootstrap turn completes before open returns; use its completion as the host state observation.
    const handle = await scopedSession.open({ cli: 'codex', model, channel: 'headless', cwd: scratch,
      initialPrompt: 'Reply with AGENT-SESSION-ACCEPT-INITIAL-OK only. Do not use tools.' });
    if ((await session.verifyIdentity(handle)).ok !== true) throw failure('canary-identity-unconfirmed');
    const startedAt = Date.now();
    const registered = await lifecycle.register({ ...identity, session: handle, cardId, cardActive: false, startedAt,
      resumable: true, context: { observedAt: startedAt, usedPercent: 0, compactions: 0 } });
    if (registered.status !== 'live' || registered.session.sessionId !== handle.sessionId) throw failure('canary-register-unconfirmed');
    write({ step: 'canary-register', status: registered.status, cardId });
    for (const role of ['leader', 'auditor', 'super']) {
      await lifecycle.register({ project: identity.project, id: `canary-${role}`, role, resumable: true, session: {
        cli: 'codex', model, channel: 'headless', cwd: scratch, launchId: `test-${role}`,
        sessionId: `fixture-${role}`, oarId: role === 'leader' ? 'canary-inbox' : `test-${role}`,
      } });
    }
    await delay(idleMs + 1);
    observation = { address: addressOf(handle), cli: handle.cli, sessionId: handle.sessionId, source: 'canary-bootstrap',
      state: 'done', since: startedAt, observedAt: Date.now() };
    const targets = [identity];
    const [preview] = await lifecycle.reclaimIdle({ targets });
    if (preview?.action !== 'would_release') throw failure(preview?.reason ?? 'canary-idle-preview-unconfirmed');
    const [released] = await lifecycle.reclaimIdle({ execute: true, targets });
    if (released?.action !== 'released' || released.notice?.status !== 'registered') {
      throw failure(released?.reason ?? released?.notice?.reason ?? 'canary-idle-release-unconfirmed');
    }
    await lifecycle.reclaimIdle({ execute: true, targets });
    const deliveries = await reminderDeliveries();
    if (deliveries.length !== 1 || deliveries[0].target !== leaderAddress) throw failure('canary-reminder-unconfirmed');
    write({ step: 'canary-idle', thresholdMs: idleMs, action: released.action, deliveries: deliveries.length,
      recipient: 'isolated-inbox' });
    const resumed = await lifecycle.resumeCard(card, { execute: true });
    if (resumed.action !== 'resumed') throw failure(resumed.reason ?? 'canary-resume-unconfirmed');
    const restored = rosterRows(lifecycle).find(row => row.id === identity.id);
    if (restored?.session.sessionId !== handle.sessionId || restored.session.launchId === handle.launchId) {
      throw failure('canary-native-id-changed');
    }
    write({ step: 'canary-resume', sameNativeId: true, newLaunchId: true, turnCompleted: true });
    const handover = await lifecycle.beginRotation(identity, { card: { id: cardId, ref: 'fixture-card', revision: '1', state: 'open' } });
    const persisted = lifecycle.rotationHandover(identity);
    if (persisted?.previousSessionId !== handle.sessionId || persisted.card.id !== cardId ||
        persisted.replacementLaunchId !== handover.replacementLaunchId) throw failure('canary-handover-unconfirmed');
    acceptanceReceipt = { receiptId: 'canary-handover-receipt', replacementLaunchId: persisted.replacementLaunchId, cardId };
    const rotation = await lifecycle.confirmRotation(identity, acceptanceReceipt);
    if (rotation.action !== 'rotated' || rotation.record.session.sessionId === handle.sessionId) throw failure('canary-rotation-unconfirmed');
    write({ step: 'canary-rotation', handover: true, newNativeId: true, action: rotation.action });
    await lifecycle.update(identity, { cardActive: true, resumable: true });
    const restarted = createLifecycle(lifecycleOptions);
    try {
      const plan = restarted.recoveryPlan({ projects: [identity.project], openCards: [card] });
      const layers = plan.map(layer => layer.layer);
      const roles = plan.map(layer => layer.steps.map(step => step.role));
      if (layers.join(',') !== 'super,senior,worker' || roles.map(group => group.join('+')).join(',') !== 'super,leader+auditor,worker' ||
          plan.some(layer => layer.steps.some(step => step.action !== 'resume')) ||
          plan[2].steps[0].launchId !== rotation.record.session.launchId) throw failure('canary-recovery-order-unconfirmed');
      write({ step: 'canary-recovery', layers, roles, persisted: true });
    } finally { restarted.dispose(); }
    if ((await lifecycle.release(identity, { execute: true })).action !== 'released') throw failure('canary-cleanup-unconfirmed');
    write({ step: 'canary', result: 'released-resumed-rotated-released', sameNativeId: true });
  } finally {
    lifecycle.dispose();
    for (const handle of handles.values()) {
      try {
        const proof = await session.verifyIdentity(handle);
        if (proof.ok !== true || proof.differences?.length) throw failure('canary-cleanup-identity-unconfirmed');
        const result = await scopedSession.close(handle, { mode: 'graceful' });
        if (!result.closed || result.remainingPids?.length !== 0) throw failure('canary-cleanup-unconfirmed');
      } catch (error) {
        if (error.code !== 'session-closed') write({ step: 'canary-cleanup', reason: codeOf(error), scratch });
      }
    }
  }
}

export async function runAcceptance(argv, { load = defaultLoad, write = value => console.log(JSON.stringify(value)) } = {}) {
  if (!argv.length || argv.length === 1 && argv[0] === '--help') {
    write({ usage });
    return;
  }
  const options = parse(argv);
  write({ step: 'scope', roster: options.roster, space: options.space ?? null, scratch: options.scratch ?? null,
    orphanProvider: options['orphan-provider'] ?? null, directorySelection: options['reclaim-directory'] ?? null,
    exerciseSession: options['exercise-session'] === true });
  const live = await load(options);
  try {
    const { lifecycle, state, orphan } = live;
    const rows = rosterRows(lifecycle);
    write({ step: 'reconcile', items: reconcileState(rows, state) });
    write({ step: 'idle-dry-run', items: await lifecycle.reclaimIdle() });
    const candidate = rows.find(row => row.role === 'worker' && row.cardId);
    const card = options.card ? { project: options.project, cardId: options.card } :
      candidate && { project: candidate.project, cardId: candidate.cardId };
    write({ step: 'resume-decision', result: card ? lifecycle.decideResume(card) : { action: 'spawn_new', reason: 'no-card' } });
    const orphans = orphan ? await orphan.list() : { status: 'inventory-unconfigured', candidates: [] };
    write({ step: 'orphan-plan', ...orphans });
    write({ step: 'recovery-plan', layers: lifecycle.recoveryPlan() });
    if (options['reclaim-directory']) {
      const id = options['reclaim-directory'];
      const selected = orphans.candidates.find(row => row.id === id && row.kind === 'directory');
      if (!selected) throw failure('directory-selection-unproven');
      write({ step: 'confirmed-directory', selection: selected, confirmation: directoryConfirmation });
      const results = await orphan.reclaim([id], { execute: true });
      write({ step: 'directory-result', results });
      if (results[0]?.action !== 'reclaimed') throw failure('directory-reclaim-unconfirmed');
    }
  } finally { await live.dispose(); }
  if (options['exercise-session']) {
    const canary = await load(options, { exercise: true });
    try { await exercise(canary, write); } finally { await canary.dispose(); }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { await runAcceptance(process.argv.slice(2)); }
  catch (error) { console.error(JSON.stringify({ error: codeOf(error) })); process.exitCode = 1; }
}
