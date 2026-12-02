import { createHash } from 'node:crypto';
import { displayEmail, maskEmail, redactText } from '../../agent-accounts/lib/accounts/view.mjs';
import { CodexVaultError } from './errors.mjs';

const OPENAI_AUTH_CLAIM = 'https://api.openai.com/auth';
const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;

function decodeJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function normalizeIso(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function normalizePlan(value) {
  if (typeof value !== 'string') return null;
  const trimmed = redactText(value).trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return null;
  return trimmed;
}

/**
 * Parse Codex auth JSON in memory. Plaintext email is opt-in for local display.
 */
export function parseCodexAuth(raw, { includeEmail = false } = {}) {
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ''), 'utf8');
  if (!bytes.length) {
    throw new CodexVaultError('invalid-auth-payload', 'Codex 凭据内容为空');
  }
  const authSha256 = createHash('sha256').update(bytes).digest('hex');

  let doc;
  try {
    doc = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new CodexVaultError('invalid-auth-payload', 'Codex 凭据文件不是合法 JSON');
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new CodexVaultError('invalid-auth-payload', 'Codex 凭据格式无效');
  }
  if (doc.auth_mode === 'apikey') throw new CodexVaultError('invalid-auth-payload', '仅支持 ChatGPT OAuth 类型的 Codex 凭据');

  const tokens = doc.tokens && typeof doc.tokens === 'object' && !Array.isArray(doc.tokens) ? doc.tokens : null;
  if (!tokens) {
    throw new CodexVaultError('invalid-auth-payload', '仅支持 ChatGPT OAuth 类型的 Codex 凭据（缺少 tokens 字段）');
  }

  const idPayload = decodeJwtPayload(tokens.id_token);
  const accessPayload = decodeJwtPayload(tokens.access_token);
  const idAuthClaim = idPayload?.[OPENAI_AUTH_CLAIM] && typeof idPayload[OPENAI_AUTH_CLAIM] === 'object'
    ? idPayload[OPENAI_AUTH_CLAIM]
    : null;
  const accessAuthClaim = accessPayload?.[OPENAI_AUTH_CLAIM] && typeof accessPayload[OPENAI_AUTH_CLAIM] === 'object'
    ? accessPayload[OPENAI_AUTH_CLAIM]
    : null;

  const rawAccountId = firstNonEmpty(
    tokens.account_id,
    idAuthClaim?.chatgpt_account_id,
    accessAuthClaim?.chatgpt_account_id,
    idPayload?.sub,
    accessPayload?.sub,
  );
  if (!rawAccountId) {
    throw new CodexVaultError('invalid-auth-payload', '无法从 Codex 凭据解析稳定 account_id');
  }

  const accountId = SAFE_ID_PATTERN.test(rawAccountId)
    ? rawAccountId
    : `acct_${createHash('sha256').update(rawAccountId).digest('hex').slice(0, 24)}`;

  const rawEmail = firstNonEmpty(
    idPayload?.email,
    accessPayload?.email,
    idAuthClaim?.email,
    accessAuthClaim?.email,
  );
  const emailMasked = rawEmail ? maskEmail(rawEmail) : null;
  const plan = normalizePlan(firstNonEmpty(
    idAuthClaim?.chatgpt_plan_type,
    accessAuthClaim?.chatgpt_plan_type,
    doc.plan_type,
  ));
  const lastRefresh = normalizeIso(doc.last_refresh);
  const hasRefreshToken = typeof tokens.refresh_token === 'string' && tokens.refresh_token.trim().length > 0;

  return {
    accountId,
    emailMasked,
    ...(includeEmail && { accountEmail: displayEmail(rawEmail) }),
    plan,
    lastRefresh,
    authSha256,
    hasRefreshToken,
  };
}
