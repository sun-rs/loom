import { join } from 'node:path';
import { readText } from '../lib/state-file.mjs';
import { substantiveIndexRow } from '../memory/index-row.mjs';

export const extractorDay = now => new Date(now).toISOString().slice(0, 10);
export const extractorStatePath = storageDir => join(storageDir, 'memory-extractor.json');
export function readExtractorState(storageDir) {
  const state = JSON.parse(readText(extractorStatePath(storageDir), 'null')) ?? {
    turns: {}, boundaries: {}, proposals: {}, days: {},
  };
  state.diagnostics ??= { emptyResults: 0, filteredCandidates: 0, queuedProposals: 0, filterReasons: {} };
  return state;
}

export function extractorMetrics(storageDir, now = Date.now()) {
  const { days, proposals, diagnostics } = readExtractorState(storageDir);
  const totals = Object.values(days).reduce((sum, day) => ({
    calls: sum.calls + day.calls, tokens: sum.tokens + day.tokens,
    stageCalls: sum.stageCalls + day.stageCalls, stageTokens: sum.stageTokens + day.stageTokens,
  }), { calls: 0, tokens: 0, stageCalls: 0, stageTokens: 0 });
  const entries = Object.values(proposals);
  const approved = entries.filter(item => item.status === 'approved').length;
  const rejected = entries.filter(item => item.status === 'rejected').length;
  const { charged, calls, stageCalls, stopReason } = days[extractorDay(now)] ?? {};
  return { ...totals, diagnostics, today: { calls: (calls ?? 0) + (stageCalls ?? 0), chargedTokens: charged ?? 0 },
    stopReason: stopReason ?? null, pendingProposals: entries.length - approved - rejected,
    approvedProposals: approved, rejectedProposals: rejected,
    proposalPassRate: approved + rejected ? approved / (approved + rejected) : null };
}

export function memoryMetrics(storageDir, project, now) {
  const extractor = extractorMetrics(storageDir, now);
  const state = JSON.parse(readText(join(storageDir, 'memory-v1.json'), 'null'));
  const indexEntries = (state?.entries ?? []).filter(entry => entry.status === 'active' &&
    (entry.layer === 'shared' && entry.project === project ||
      entry.layer === 'user' && entry.project === null && ['preference', 'ruling'].includes(entry.kind)));
  return { extractor, indexSubstantiveRatio: indexEntries.length ?
    indexEntries.filter(substantiveIndexRow).length / indexEntries.length : null };
}
