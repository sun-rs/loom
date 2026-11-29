export const apiKeySources = Object.freeze({
  deepseek: 'deepseek-api',
  'kimi-open': 'kimi-open-api',
  'kimi-code': 'kimi-code-api',
});

const apiKeyFailures = new Map([
  ['no-credentials', 'not-signed-in'],
  ['invalid-region', 'error'],
  ['api-auth-failed', 'error'],
  ['api-http-error', 'error'],
  ['api-network-error', 'error'],
  ['api-timeout', 'timeout'],
  ['invalid-response', 'error'],
  ['usage-unavailable', 'unsupported'],
]);

export const apiKeyFailureStatus = reason => apiKeyFailures.get(reason);
export const maskedApiKey = value => typeof value === 'string' && /^sk-\*\*\*[a-f0-9]{12}$/.test(value) ? value : null;
export const decimalAmount = value => typeof value === 'string' && value.length <= 400 && /^-?\d+(?:\.\d+)?$/.test(value);
export const apiKeyRegion = value => value === 'cn' || value === 'intl' ? value : null;

const planLabels = new Map([
  'Adagio', 'Andante', 'Moderato', 'Allegretto', 'Allegro', 'Vivace', 'Lento', 'Plus', 'Pro', 'Max', 'Free',
].map(label => [label.toLowerCase(), label]));

export const kimiCodePlan = value => typeof value === 'string' ? planLabels.get(value.trim().toLowerCase()) ?? null : null;

export function normalizeApiKeyBalances(cli, value) {
  if (!Array.isArray(value) || !['deepseek', 'kimi-open'].includes(cli)) return null;
  const fields = cli === 'deepseek' ? ['granted', 'toppedUp'] : ['cash', 'voucher'];
  const seen = new Set();
  const balances = [];
  for (const row of value) {
    if (!['CNY', 'USD'].includes(row?.currency) || seen.has(row.currency) ||
        !decimalAmount(row.total) || !fields.every(name => decimalAmount(row[name]))) return null;
    seen.add(row.currency);
    balances.push({ currency: row.currency, total: row.total, [fields[0]]: row[fields[0]], [fields[1]]: row[fields[1]] });
  }
  return balances;
}
