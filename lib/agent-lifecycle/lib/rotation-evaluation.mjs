import { failure, label, noticeKeyFor, timestamp } from './roster.mjs';

export const rotationDefaults = Object.freeze({
  claude: Object.freeze({ softTokens: 650_000, hardTokens: 850_000 }),
  agy: Object.freeze({ softCompactions: 3, hardCompactions: 5, sessionBytes: 6_000_000, businessTurns: 150,
    unknownSessionBytes: 12_000_000, unknownBusinessTurns: 250 }),
  codex: Object.freeze({ softCompactions: 3, hardCompactions: 5, sessionBytes: 10_000_000, businessTurns: 150 }),
  cooldownMs: 15 * 60_000,
});

export const rotatingRoles = ['leader', 'auditor', 'super'];

export function rotationWindow(record, evidence = {}) {
  const { activity, reviewingCards, reviewingGates, blockingHandovers } = evidence ?? {};
  const blockers = [];
  if (record.status !== 'live') blockers.push('role-not-live');
  if (activity !== 'idle') blockers.push(activity === 'busy' ? 'role-busy' : 'activity-unknown');
  if (reviewingCards !== 0) blockers.push(timestamp(reviewingCards) ? 'cards-under-review' : 'card-review-unknown');
  if (reviewingGates !== 0) blockers.push(timestamp(reviewingGates) ? 'gates-under-review' : 'gate-review-unknown');
  if (blockingHandovers !== 0) blockers.push(timestamp(blockingHandovers) ? 'blocking-handovers' : 'handover-state-unknown');
  return { status: blockers.length ? 'deferred' : 'ready', blockers };
}

const registration = record => ({ generation: record.generation ?? record.session?.launchId ?? null,
  sessionId: record.sessionId ?? record.session?.sessionId ?? null });
const matches = (identity, signal) => Boolean(identity.generation != null || identity.sessionId != null) &&
  Object.entries(identity).every(([key, value]) => value == null || signal?.[key] === value);
const scopeOf = record => noticeKeyFor([record.project, record.role, record.id ?? null], registration(record));
const reading = value => timestamp(value) ? value : 'unknown';
const reaches = (value, threshold) => typeof value === 'number' && value >= threshold;
const meetsBoth = (readings, bytes, turns) => reaches(readings.sessionBytes, bytes) && reaches(readings.businessTurns, turns);

function claudeReadings(current, previous, thresholds) {
  const turn = current.turn;
  if (!timestamp(turn) || turn <= (previous?.turn ?? -1)) return previous ?? { turn: null, tokens: 'unknown', streak: 0 };
  const tokens = reading(current.tokens);
  const consecutive = previous?.turn != null && turn === previous.turn + 1 && reaches(previous.tokens, thresholds.hardTokens);
  const streak = reaches(tokens, thresholds.hardTokens) ? consecutive ? Math.min(2, previous.streak + 1) : 1 : 0;
  return { turn, tokens, streak };
}

export function evaluateRotation(record, signals = {}, opts = {}) {
  const { mode = 'shadow', now = 0, thresholds = {} } = opts;
  const { cooldownMs = rotationDefaults.cooldownMs } = thresholds;
  if (!timestamp(now) || !timestamp(cooldownMs) || !['shadow', 'advisory'].includes(mode)) throw failure('invalid-rotation-evaluation');
  const identity = registration(record);
  const scope = scopeOf(record);
  const previous = opts.previous?.scope === scope ? opts.previous : {};
  const cli = record.cli ?? record.session?.cli;
  const defaults = Object.hasOwn(rotationDefaults, cli) && cli !== 'cooldownMs' ? rotationDefaults[cli] : null;
  const limits = defaults && Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, thresholds[cli]?.[key] ?? value]));
  if (limits && (!Object.values(limits).every(value => timestamp(value) && value > 0) ||
      limits.softTokens > limits.hardTokens || limits.softCompactions > limits.hardCompactions)) throw failure('invalid-rotation-thresholds');

  const current = matches(identity, signals) ? signals : {};
  const readings = {};
  const reasons = [];
  const flag = (code, status) => reasons.push({ code, status });
  let claude = null;
  let facts = [];
  if (rotatingRoles.includes(record.role) && record.status === 'live') {
    if (cli === 'claude') {
      const prior = previous.claude?.hardTokens === limits.hardTokens ? previous.claude : null;
      claude = { ...claudeReadings(current, prior, limits), hardTokens: limits.hardTokens };
      Object.assign(readings, { tokens: claude.tokens, turn: claude.turn, consecutiveHardTurns: claude.streak });
      if (claude.streak === 2) flag('claude-context', 'candidate');
      else if (reaches(claude.tokens, limits.softTokens)) flag('claude-context', 'warning');
    } else if (cli === 'agy' || cli === 'codex') {
      for (const key of ['compactions', 'sessionBytes', 'businessTurns']) readings[key] = reading(current[key]);
      if (reaches(readings.compactions, limits.hardCompactions) && meetsBoth(readings, limits.sessionBytes, limits.businessTurns)) {
        flag('compaction-pressure', 'candidate');
      } else if (reaches(readings.compactions, limits.softCompactions)) {
        flag('compaction-pressure', 'warning');
      } else if (cli === 'agy' && readings.compactions === 'unknown' &&
          meetsBoth(readings, limits.unknownSessionBytes, limits.unknownBusinessTurns)) {
        flag('unobserved-compaction-pressure', 'candidate');
      }
    }
    const errors = Array.isArray(signals?.factualErrors) ? signals.factualErrors : [];
    const confirmed = errors.filter(event => label(event?.id) && matches(identity, event) &&
      event.verified === true && event.independent === true).map(event => event.id);
    facts = [...new Set([...(previous.facts ?? []), ...confirmed])].slice(0, 2);
    if (facts.length) flag('verified-factual-errors', facts.length === 2 ? 'candidate' : 'warning');
  }
  readings.verifiedFactualErrors = facts.length;
  const window = rotationWindow(record, current.window);
  const status = reasons.some(reason => reason.status === 'candidate') ? 'candidate' : reasons.length ? 'warning' : 'clear';
  const suggestedAction = status === 'candidate' ? window.status === 'ready' ? 'propose-rotation' : 'wait-for-window' :
    status === 'warning' ? 'observe' : 'none';
  const seen = { ...previous.seen };
  const proposals = [];
  for (const reason of reasons.filter(reason => reason.status === status)) {
    const state = status === 'warning' ? status : window.status;
    const key = `${reason.code}:${state}`;
    const rateLimited = state === 'ready' && now - (seen[`${reason.code}:deferred`] ?? -Infinity) < cooldownMs;
    if (Object.hasOwn(seen, key) || rateLimited) continue;
    seen[key] = now;
    proposals.push({ ...reason, key: noticeKeyFor(scope, key) });
  }
  return { mode, identity, status, window, suggestedAction, readings,
    thresholds: { ...limits, verifiedFactualErrors: 2, cooldownMs, ...(cli === 'claude' && { consecutiveHardTurns: 2 }) },
    reasons, proposals, state: { scope, claude, facts, seen } };
}

export function evaluateRotations(entries, { previous = [], ...opts } = {}) {
  const states = new Map(previous.map(state => [state.scope, state]));
  return entries.map(({ record, signals }) => {
    const scope = scopeOf(record);
    const result = evaluateRotation(record, signals, { ...opts, previous: states.get(scope) });
    states.set(scope, result.state);
    return result;
  });
}
