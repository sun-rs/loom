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

export function hostGrantSpec({ target, tier, reason, ttl, uses = '1', write = [], wave = false, request = false, unconfined = false }) {
  const ttlMs = durationMs(ttl);
  const count = typeof uses === 'string' && /^[1-9]\d*$/.test(uses) ? Number(uses) : NaN;
  const safeText = value => typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value);
  if (tier !== 'host' || typeof target !== 'string' || !tierTarget.test(target) || !safeText(reason) || reason.length > 512 ||
      ttl !== undefined && (typeof ttl !== 'string' || !Number.isSafeInteger(ttlMs)) ||
      !Number.isSafeInteger(count) || typeof wave !== 'boolean' || typeof request !== 'boolean' || typeof unconfined !== 'boolean' ||
      !Array.isArray(write) || write.some(path => !safeText(path) || !isAbsolute(path)) || wave && write.length) {
    throw tierError('invalid-arguments', 'Grant requires a task or wave, host, a reason, a positive use limit and duration for TTL, and absolute task write paths.');
  }
  return { target, tier, reason: reason.trim(), uses: count, ...(ttlMs != null && { ttlMs }), write: [...new Set(write)],
    wave, request, ...(unconfined && { unconfined: true }) };
}
