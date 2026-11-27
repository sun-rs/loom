import { selectAccount } from '../lib/cell/scheduler.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';

const DEFAULT_THRESHOLD_PERCENT = 85;
const DEFAULT_COOLDOWN_MS = 300_000;
const FALLBACK_MODEL = 'codex-default';
export const ROOM_MARGIN = 1;
export const SPENT_SHARE = 98;

// Ported from magpie internal/provider/codex_switch.go@3b7a657:isResetPassed
export function isResetPassed(window, now = Date.now()) { return Number.isFinite(window?.resetsAt) && window.resetsAt <= now; }
// Ported from magpie internal/provider/codex_switch.go@3b7a657:isUsedPast
export function isUsedPast(snapshot, spentShare = SPENT_SHARE, now = Date.now()) { return (snapshot?.windows || []).some(w => !w.aside && !w.model && !isResetPassed(w, now) && Number(w.usedPercent) >= spentShare); }
// Ported from magpie internal/provider/codex_switch.go@3b7a657:isQuotaUsedUp
export function isQuotaUsedUp(snapshot, now = Date.now()) { return isUsedPast(snapshot, 100, now); }
// Ported from magpie internal/provider/claude_usage_weekly.go@3b7a657:BackAt
export function quotaBackAt(snapshot, now = Date.now()) { const blocking = (snapshot?.windows || []).filter(w => !w.aside && !w.model && !w.unlimited && !isResetPassed(w, now) && Number(w.usedPercent) >= 100); if (!blocking.length) return null; const vals = blocking.map(w => Number.isFinite(w.resetsAt) ? w.resetsAt : Number.isFinite(w.resetAfterSeconds) ? now + w.resetAfterSeconds * 1000 : null); return vals.every(Number.isFinite) ? Math.max(...vals) : null; }
// Ported from magpie internal/provider/switch_next.go@3b7a657:computeRoomLeft
export function computeRoomLeft(snapshot, threshold = SPENT_SHARE, now = Date.now(), caps = {}) { const rooms = (snapshot?.windows || []).filter(w => !w.aside && !w.unlimited && !w.model && !isResetPassed(w, now)).map(w => Math.min(threshold, Number.isFinite(caps[w.name]) ? caps[w.name] : threshold) - Number(w.usedPercent)); return rooms.length ? Math.min(...rooms) : 0; }

function toEpochMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeObservations(observations = [], activeAccountId = null) {
  const byAccount = new Map();
  for (const row of observations ?? []) {
    if (!row || row.cli !== 'codex') continue;
    const accountRef = row.account_ref ?? row.accountRef ?? (row.active === true ? activeAccountId : null);
    if (!accountRef) continue;
    const usedPercent = Number.isFinite(row.used_percent)
      ? row.used_percent
      : Number.isFinite(row.usedPercent)
        ? row.usedPercent
        : null;
    if (usedPercent === null) continue;
    const resetsAt = toEpochMs(row.resets_at ?? row.resetsAt);
    const list = byAccount.get(accountRef) ?? [];
    list.push({
      model: row.model ?? null,
      usedPercent,
      resetsAt,
      stale: row.stale === true,
      held: row.held === true,
    });
    byAccount.set(accountRef, list);
  }
  return [...byAccount.entries()].map(([accountRef, windows]) => ({
    cli: 'codex',
    accountRef,
    windows,
  }));
}

function normalizeIncidents(incidents = [], activeAccountId = null) {
  const list = [];
  for (const item of incidents ?? []) {
    if (!item || (item.cli && item.cli !== 'codex')) continue;
    const accountRef = item.account_ref ?? item.accountRef ?? activeAccountId;
    if (!accountRef) continue;
    if (item.cleared_at || item.clearedAt) continue;
    const status = item.status;
    if (status !== 'quota-wait' && status !== 'auth-expired') continue;
    list.push({
      cli: 'codex',
      accountRef,
      status,
      resetsAt: toEpochMs(item.resetsAt ?? item.resets_at ?? item.retryAt),
    });
  }
  return list;
}

function earliestResetsAt(values, nowMs) {
  let earliest = null;
  for (const val of values) {
    if (typeof val === 'number' && Number.isFinite(val) && val > nowMs) {
      if (earliest === null || val < earliest) earliest = val;
    }
  }
  return earliest;
}

/**
 * Quota-triggered automatic same-model Codex account switching (Goal 5 §3).
 *
 * Invariants:
 * - Default OFF: when config.enabled !== true, produces 0 switches.
 * - C5 red line: ONLY switches Codex account; NEVER changes model or crosses CLI.
 * - Cooldown debounce prevents oscillation loops.
 * - When all vaulted Codex accounts are exhausted/unavailable, does not switch
 *   and notifies Super with reason and earliest resetsAt.
 */
export function createCodexAutoSwitch({
  readConfig,
  listVaultAccounts,
  switchCodexAccount,
  notifySuper,
  now = Date.now,
  env = process.env,
  report = () => {},
} = {}) {
  const lastSwitchByHome = new Map();
  const lastExhaustedNoticeByHome = new Map();

  async function evaluate({
    observations = [],
    incidents = [],
    model = null,
    codexHome: explicitCodexHome,
  } = {}) {
    const config = typeof readConfig === 'function' ? readConfig() : null;
    if (config?.enabled !== true) {
      return { action: 'disabled', switched: false, reason: 'auto-switch-disabled' };
    }

    const thresholdPercent = Number.isFinite(config.thresholdPercent)
      ? config.thresholdPercent
      : DEFAULT_THRESHOLD_PERCENT;
    const cooldownMs = Number.isSafeInteger(config.cooldownMs) && config.cooldownMs >= 0
      ? config.cooldownMs
      : DEFAULT_COOLDOWN_MS;
    const targetCodexHome = assertNotSharedCodexHome(
      resolveCodexHome({ codexHome: explicitCodexHome ?? config.codexHome, env }),
      { env },
    );

    const currentNow = Number(now());
    const vaultAccounts = (await listVaultAccounts?.({ codexHome: targetCodexHome })) ?? [];
    if (!vaultAccounts.length) {
      return { action: 'noop', switched: false, reason: 'no-vault-accounts' };
    }

    const activeAccount = vaultAccounts.find(acc => acc.active && (!acc.boundCodexHome || acc.boundCodexHome === targetCodexHome))
      ?? vaultAccounts.find(acc => acc.active)
      ?? null;
    if (!activeAccount) {
      return { action: 'noop', switched: false, reason: 'no-active-account' };
    }

    const snapshots = normalizeObservations(observations, activeAccount.id);
    const normalizedIncidents = normalizeIncidents(incidents, activeAccount.id);
    const effectiveModel = typeof model === 'string' && model.trim() ? model.trim() : FALLBACK_MODEL;
    // Scheduler blocks when usedPercent > maxUsedPercent; subtract epsilon so usedPercent >= thresholdPercent triggers.
    const schedulerMaxUsedPercent = thresholdPercent <= 0 ? 0 : Math.max(0, thresholdPercent - 1e-9);

    // Check whether active account itself is triggered (threshold reached or quota-wait/auth-expired)
    const activeDecision = selectAccount({
      cli: 'codex',
      model: effectiveModel,
      profiles: [{ cli: 'codex', accountRef: activeAccount.id, models: [effectiveModel] }],
      snapshots,
      incidents: normalizedIncidents,
      now: currentNow,
      maxUsedPercent: schedulerMaxUsedPercent,
      nearResetMs: 0,
    });

    const activeSnapshot = snapshots.find(s => s.accountRef === activeAccount.id);
    if (activeSnapshot?.windows?.some(w => w.held)) activeDecision.kind = 'switch';

    if (activeDecision.kind === 'select') {
      return { action: 'healthy', switched: false, reason: 'active-account-healthy' };
    }

    // Cooldown debounce guard
    const lastSwitchAt = lastSwitchByHome.get(targetCodexHome);
    if (lastSwitchAt != null && currentNow - lastSwitchAt < cooldownMs) {
      return {
        action: 'cooldown',
        switched: false,
        reason: 'cooldown-active',
        nextAllowedAt: lastSwitchAt + cooldownMs,
      };
    }

    // Evaluate other vaulted Codex accounts (never change model, never cross CLI)
    const candidateAccounts = vaultAccounts.filter(acc =>
      acc.id !== activeAccount.id && (!acc.boundCodexHome || acc.boundCodexHome === targetCodexHome),
    );
    const candidateProfiles = candidateAccounts.map(acc => ({
      cli: 'codex',
      accountRef: acc.id,
      models: [effectiveModel],
      alias: acc.alias ?? null,
    }));

    const candidateDecision = selectAccount({
      cli: 'codex',
      model: effectiveModel,
      profiles: candidateProfiles,
      snapshots,
      incidents: normalizedIncidents,
      now: currentNow,
      maxUsedPercent: schedulerMaxUsedPercent,
      nearResetMs: 0,
    });

    if (candidateDecision.kind !== 'select') {
      const resetCandidates = [
        activeDecision.resetsAt,
        candidateDecision.resetsAt,
        ...snapshots.flatMap(s => s.windows.map(w => w.resetsAt)),
        ...normalizedIncidents.map(i => i.resetsAt),
      ];
      const nextResetsAt = earliestResetsAt(resetCandidates, currentNow);
      const reason = candidateDecision.reason ?? activeDecision.reason ?? 'all-accounts-exhausted';
      const resetText = nextResetsAt != null
        ? `预计最早恢复时间 ${new Date(nextResetsAt).toISOString()}`
        : '暂无预计恢复时间';
      const noticeKey = `${reason}:${nextResetsAt ?? 'none'}`;
      if (lastExhaustedNoticeByHome.get(targetCodexHome) !== noticeKey) {
        lastExhaustedNoticeByHome.set(targetCodexHome, noticeKey);
        notifySuper?.({
          id: `codex-autoswitch-exhausted:${targetCodexHome}:${nextResetsAt ?? currentNow}`,
          type: 'account-exhausted',
          cli: 'codex',
          codexHome: targetCodexHome,
          reason,
          resetsAt: nextResetsAt,
          at: currentNow,
          text: `Codex 自动切号暂停：所有已存档 Codex 账号均已达阈值或耗尽（原因：${reason}，${resetText}），未执行切换且保持当前模型不变`,
        });
      }
      return {
        action: 'exhausted',
        switched: false,
        notifiedSuper: true,
        reason,
        resetsAt: nextResetsAt,
        cli: 'codex',
        model: model ?? null,
        modelChanged: false,
      };
    }

    const roomCandidates = candidateAccounts
      .filter(acc => !snapshots.find(s => s.accountRef === acc.id)?.windows?.some(w => w.held))
      .map(acc => ({ acc, room: computeRoomLeft(snapshots.find(s => s.accountRef === acc.id) || {}, thresholdPercent, currentNow) }));
    const chosen = (roomCandidates.filter(x => Number.isFinite(x.room)).sort((a, b) => b.room - a.room)[0]?.acc) ?? candidateDecision.account;
    // C5 red line: only pass codexHome + targetAccount; never alter model or CLI.
    try {
      const result = await switchCodexAccount({
        codexHome: targetCodexHome,
        targetAccount: chosen.id ?? chosen.accountRef,
      });
      if (result?.ok === false || result?.switched === false) {
        return {
          action: 'switch-failed',
          switched: false,
          reason: result?.error?.code ?? 'hotswap-failed',
          result,
        };
      }
      lastSwitchByHome.set(targetCodexHome, currentNow);
      lastExhaustedNoticeByHome.delete(targetCodexHome);
      return {
        action: 'switched',
        switched: true,
        cli: 'codex',
        model: model ?? null,
        modelChanged: false,
        fromAccount: result?.fromAccount ?? activeAccount.alias ?? activeAccount.id,
        toAccount: result?.toAccount ?? chosen.alias ?? chosen.id ?? chosen.accountRef,
        codexHome: targetCodexHome,
        result,
      };
    } catch (error) {
      report(`Codex auto-switch failed: ${error?.message ?? error}`);
      return {
        action: 'switch-failed',
        switched: false,
        reason: error?.code ?? 'hotswap-error',
        error: error?.message ?? String(error),
      };
    }
  }

  return {
    evaluate,
    lastSwitchAt: codexHome => lastSwitchByHome.get(resolveCodexHome({ codexHome, env })) ?? null,
  };
}
