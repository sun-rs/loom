import { kimiCodePlan, normalizeApiKeyBalances } from '../../lib/accounts/api-key.mjs';

const deepSeekBalances = rows => normalizeApiKeyBalances('deepseek', rows.map(row => ({
  currency: row?.currency, total: row?.total_balance, granted: row?.granted_balance, toppedUp: row?.topped_up_balance,
})));

const decimal = value => String(value).includes('e') ?
  value.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 21 }) : String(value);

export function parseBalance(cli, body, region) {
  if (cli === 'deepseek') {
    if (typeof body?.is_available !== 'boolean' || !Array.isArray(body.balance_infos)) return null;
    const balances = deepSeekBalances(body.balance_infos);
    return balances && (balances.length || !body.is_available) ? { available: body.is_available, balances } : null;
  }
  const { available_balance: total, cash_balance: cash, voucher_balance: voucher } = body?.data ?? {};
  if (body?.code !== 0 || body.status === false || ![total, cash, voucher].every(Number.isFinite)) return null;
  return {
    available: total > 0,
    balances: [{ currency: region === 'cn' ? 'CNY' : 'USD', total: decimal(total), cash: decimal(cash), voucher: decimal(voucher) }],
  };
}

export function parseKimiCode(body) {
  const windows = [];
  const plan = [body?.plan, body?.tier, body?.plan_tier].map(kimiCodePlan).find(Boolean) ?? null;
  for (const [bucket, minutes] of [['limit_5h', 300], ['limit_7d', 10080]]) {
    const entry = body?.usages?.[bucket];
    if (entry == null) continue;
    const { used_ratio: ratio, reset_time: reset } = entry;
    const resetMs = typeof reset === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(reset) ? Date.parse(reset) : NaN;
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1 || !Number.isFinite(resetMs)) return null;
    // The cloud endpoint can return a zero ratio for an exhausted window.
    windows.push({
      limit_id: 'kimi-code', bucket, scope: 'account', window_minutes: minutes,
      used_percent: ratio === 0 ? null : Math.round(ratio * 10_000) / 100,
      resets_at: new Date(resetMs).toISOString(), plan, version_status: 'unverified',
    });
  }
  return windows.length ? { windows } : null;
}

