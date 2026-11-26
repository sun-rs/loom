const reasonOrder = ['auth-expired', 'quota-wait', 'threshold', 'reset-near', 'no-account'];
const priority = reason => reasonOrder.indexOf(reason);

function laterBlock(current, incoming) {
  if (!current) return incoming;
  // An indefinite blocker must be cleared before this account can be used.
  const currentAt = current.resetsAt ?? Infinity;
  const incomingAt = incoming.resetsAt ?? Infinity;
  return incomingAt > currentAt || incomingAt === currentAt && priority(incoming.reason) < priority(current.reason)
    ? incoming : current;
}

function scoreAccount(account, model, snapshots, incidents, now, maxUsedPercent, nearResetMs) {
  let block;
  for (const incident of incidents) {
    if (incident.status === 'auth-expired') {
      block = laterBlock(block, { reason: incident.status, resetsAt: null });
    } else if (incident.status === 'quota-wait') {
      const resetsAt = Number.isFinite(incident.resetsAt) ? incident.resetsAt : null;
      if (resetsAt === null || resetsAt > now) block = laterBlock(block, { reason: incident.status, resetsAt });
    }
  }

  let score = -Infinity;
  for (const { windows } of snapshots) {
    for (const window of windows) {
      if (window.stale || window.model != null && window.model !== model) continue;
      const { usedPercent } = window;
      const resetsAt = Number.isFinite(window.resetsAt) ? window.resetsAt : null;
      if (resetsAt !== null && resetsAt <= now) continue;
      if (usedPercent === 100 || usedPercent > maxUsedPercent) {
        block = laterBlock(block, { reason: 'threshold', resetsAt });
      } else if (resetsAt !== null && resetsAt - now <= nearResetMs) {
        block = laterBlock(block, { reason: 'reset-near', resetsAt });
      }
      if (Number.isFinite(usedPercent)) {
        const remaining = 100 - usedPercent;
        score = score === -Infinity ? remaining : Math.min(score, remaining);
      }
    }
  }
  return { account, score, block };
}

export function selectAccount({ cli, model, profiles, snapshots, incidents, now,
  maxUsedPercent = 85, nearResetMs = 300_000 }) {
  const matching = profiles.filter(account => account.cli === cli && account.models.includes(model));
  const snapshotsByRef = Map.groupBy(snapshots.filter(row => row.cli === cli), row => row.accountRef);
  const incidentsByRef = Map.groupBy(incidents.filter(row => row.cli === cli), row => row.accountRef);
  let best;
  let blocked;
  for (const account of matching) {
    const candidate = scoreAccount(account, model, snapshotsByRef.get(account.accountRef) ?? [],
      incidentsByRef.get(account.accountRef) ?? [], now, maxUsedPercent, nearResetMs);
    if (!candidate.block) {
      if (!best || candidate.score > best.score ||
          candidate.score === best.score && account.accountRef < best.account.accountRef) best = candidate;
      continue;
    }
    const at = candidate.block.resetsAt ?? Infinity;
    const bestAt = blocked?.resetsAt ?? Infinity;
    if (!blocked || at < bestAt || at === bestAt && priority(candidate.block.reason) < priority(blocked.reason)) {
      blocked = candidate.block;
    }
  }
  if (best) return { kind: 'select', account: best.account };
  const { reason, resetsAt } = blocked ?? { reason: 'no-account', resetsAt: null };
  return { kind: resetsAt === null ? 'notify-super' : 'queue', reason, resetsAt, notifySuper: true };
}
