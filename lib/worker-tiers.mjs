import { isAbsolute } from 'node:path';

export const workerTiers = Object.freeze(['sandbox', 'integration', 'host']);
export const tierTarget = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

function tierError(code, message) {
  return Object.assign(new Error(message), { code });
}

export function requestedWorkerTier({ tier, integration }) {
  if (tier !== undefined && !workerTiers.includes(tier) ||
      integration && tier !== undefined && tier !== 'integration') {
    throw tierError('invalid-arguments', '--tier must be sandbox, integration or host. --integration is an alias for --tier integration.');
  }
  return tier ?? (integration ? 'integration' : 'sandbox');
}

export const storedWorkerTier = job => job?.workerTier ?? requestedWorkerTier({ integration: job?.integration });
export const storedHostUnconfined = job => Boolean((job?.hostGrant ?? job?.pendingHostGrant)?.unconfined);

export function durationMs(input) {
  const duration = typeof input === 'string' && /^([1-9]\d*)([smh]?)$/.exec(input);
  if (!duration) return;
  const value = Number(duration[1]) * ({ s: 1000, m: 60_000, h: 3_600_000 }[duration[2]] ?? 1000);
  return Number.isSafeInteger(value) ? value : undefined;
}

const standingKinds = new Set(['full-test', 'eval', 'proof']);
const safeText = value => typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value);
export function canGrantHost(args, role) {
  if (args.standing === true || args.revoke !== undefined) return role === 'super';
  if (args.request === true || Object.hasOwn(args, 'kind')) return role === 'leader';
  return role === 'super' || (role === 'leader' || role === 'auditor') && args.unconfined !== true;
}

export function hostGrantSpec(args) {
  const { target, tier, reason, ttl, uses = '1', write = [], wave = false, request = false, unconfined = false,
    standing = false, kinds, kind, revoke, project } = args;
  const ttlMs = durationMs(ttl);
  const count = typeof uses === 'string' && /^[1-9]\d*$/.test(uses) ? Number(uses) : NaN;
  const hasKind = Object.hasOwn(args, 'kind');
  if (tier !== 'host' ||
      ttl !== undefined && ttlMs === undefined ||
      !Number.isSafeInteger(count) || [standing, wave, request, unconfined].some(flag => typeof flag !== 'boolean') ||
      !Array.isArray(write) || write.some(path => !safeText(path) || !isAbsolute(path)) || wave && write.length ||
      project !== undefined && (!safeText(project) || !isAbsolute(project))) {
    throw tierError('invalid-arguments', 'Grant requires host, a positive use limit and duration for TTL, and absolute project and write paths.');
  }
  if (revoke !== undefined) {
    if (typeof revoke !== 'string' || !tierTarget.test(revoke) || standing || kinds !== undefined || hasKind ||
        target !== undefined || reason !== undefined || ttl !== undefined || args.uses !== undefined || wave || request || unconfined || write.length) {
      throw tierError('invalid-arguments', 'Revocation requires only a standing grant ID and optional project.');
    }
    return { revoke, project };
  }
  if (!safeText(reason) || reason.length > 512) throw tierError('invalid-arguments', 'Grant requires a reason of at most 512 characters.');
  if (standing) {
    const selected = typeof kinds === 'string' ? kinds.split(',').map(value => value.trim()) : kinds;
    if (!project || ttlMs == null || args.uses === undefined || !Array.isArray(selected) || !selected.length ||
        selected.some(value => !standingKinds.has(value)) || hasKind || target !== undefined || wave || request || unconfined || write.length) {
      throw tierError('invalid-arguments', 'Standing grant requires explicit project, kinds (full-test, eval, proof), TTL and use limit.');
    }
    return { standing, project, kinds: [...new Set(selected)], reason: reason.trim(), ttlMs, uses: count };
  }
  if (typeof target !== 'string' || !tierTarget.test(target) || kinds !== undefined) {
    throw tierError('invalid-arguments', 'Grant requires a task or wave. Use --kinds only with --standing.');
  }
  if (hasKind && (typeof kind !== 'string' || !tierTarget.test(kind) || !unconfined || request || wave || count !== 1 || write.length)) {
    throw tierError('invalid-arguments', 'Self-signing requires a card kind, --unconfined, one use and no extra write paths.');
  }
  return { target, tier, reason: reason.trim(), uses: count, ...(ttlMs != null && { ttlMs }), write: [...new Set(write)],
    wave, request, ...(unconfined && { unconfined: true }), ...(hasKind && { kind, project }) };
}
