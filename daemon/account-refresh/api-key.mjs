import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import {
  apiKeyFailureStatus, apiKeyRegion, apiKeySources, decimalAmount, kimiCodePlan, normalizeApiKeyBalances,
} from '../../lib/accounts/api-key.mjs';

const envKeys = {
  deepseek: ['DEEPSEEK_API_KEY'],
  'kimi-open': ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  'kimi-code': ['KIMI_CODE_API_KEY'],
};
const endpoints = {
  deepseek: 'https://api.deepseek.com/user/balance',
  'kimi-open': 'https://api.moonshot.ai/v1/users/me/balance',
  'kimi-code': 'https://api.kimi.com/coding/v1/usages',
};
const chinaMoonshot = 'https://api.moonshot.cn/v1/users/me/balance';
const exec = promisify(execFile);
const bearer = value => typeof value === 'string' && /^[\w.~+/-]+=*$/.test(value.trim()) ? value.trim() : null;
const envKey = (cli, env) => envKeys[cli].map(name => bearer(env[name])).find(Boolean);
export const configuredApiKeyProviders = env => Object.keys(envKeys).filter(cli => envKey(cli, env));

async function readKeychain(service, { signal }) {
  if (process.platform !== 'darwin') return null;
  const { stdout } = await exec('/usr/bin/security', ['find-generic-password', '-s', service, '-a', 'loom', '-w'],
    { env: { HOME: homedir() }, timeout: 5_000, maxBuffer: 8192, signal });
  return stdout;
}

const deepSeekBalances = rows => normalizeApiKeyBalances('deepseek', rows.map(row => ({
  currency: row?.currency, total: row?.total_balance, granted: row?.granted_balance, toppedUp: row?.topped_up_balance,
})));

const decimal = value => String(value).includes('e') ?
  value.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 21 }) : String(value);

function parseBalance(cli, body, region) {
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

function parseKimiCode(body, key) {
  const windows = [];
  const plan = [body?.plan, body?.tier, body?.plan_tier].filter(value => typeof value === 'string' &&
    !value.toLowerCase().includes(key.toLowerCase())).map(kimiCodePlan).find(Boolean) ?? null;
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

export async function readApiKeyUsage(cli, {
  env, now, signal, deadline, useKeychain, resolveApiKey = readKeychain, fetchImpl = globalThis.fetch,
}) {
  const source = apiKeySources[cli];
  const info = { cli, source };
  const failure = (reason, observations = []) => ({
    outcome: { ...info, status: apiKeyFailureStatus(reason) ?? 'error', reason }, observations,
  });
  const region = cli === 'kimi-open' ? apiKeyRegion(env.MOONSHOT_API_REGION ?? 'intl') : null;
  if (cli === 'kimi-open' && !region) return failure('invalid-region');
  const controller = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const remaining = deadline - performance.now();
  const abortReason = () => signal?.aborted ? 'refresh-cancelled' : 'api-timeout';
  if (signal?.aborted || remaining <= 0) return failure(abortReason());
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    let key = envKey(cli, env);
    if (!key && useKeychain) {
      try {
        key = bearer(await resolveApiKey('loom-usage-' + cli, { signal: requestSignal }));
      } catch { /* Credential adapter failures carry no public detail. */ }
    }
    if (requestSignal.aborted) return failure(abortReason());
    if (!key) return failure('no-credentials');

    const accountRef = createHash('sha256').update(JSON.stringify([cli, region, key])).digest('hex');
    info.accountRef = accountRef;
    const endpoint = region === 'cn' ? chinaMoonshot : endpoints[cli];
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'GET', headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        redirect: 'error', signal: requestSignal,
      });
    } catch {
      return failure(requestSignal.aborted ? abortReason() : 'api-network-error');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return failure([401, 403].includes(response.status) ? 'api-auth-failed' : 'api-http-error');
    }
    let body;
    try { body = await response.json(); }
    catch { return failure(requestSignal.aborted ? abortReason() : 'invalid-response'); }
    if (requestSignal.aborted) return failure(abortReason());

    const observed_at = new Date(now()).toISOString();
    const row = { cli, source, observed_at, account_ref: accountRef, masked_account: 'sk-***' + accountRef.slice(0, 12) };
    if (cli === 'kimi-code') {
      const parsed = parseKimiCode(body, key);
      if (!parsed) return failure('invalid-response');
      const observations = parsed.windows.map(window => ({ ...row, ...window }));
      if (observations.every(window => window.used_percent == null)) return failure('usage-unavailable', observations);
      return { outcome: { ...info, status: 'ok', versionStatus: 'unverified' }, observations };
    }
    const parsed = parseBalance(cli, body, region);
    // A malformed or reflected numeric credential cannot become a balance field.
    if (!parsed || decimalAmount(key) && parsed.balances.some(balance => Object.values(balance).includes(key))) {
      return failure('invalid-response');
    }
    return { outcome: { ...info, status: 'ok' }, observations: [{ ...row, ...parsed, region }] };
  } finally {
    clearTimeout(timer);
  }
}
