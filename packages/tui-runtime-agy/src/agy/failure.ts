import {
  ANTIGRAVITY_QUOTA_WORDS,
  EXECUTOR_API_ERROR,
  isAntigravityProviderFailureNotice,
  isAntigravityQuotaNotice,
} from './orca/failure-notice.ts';

export type AgyFailureKind = 'account_disabled' | 'forbidden' | 'quota' | 'rate_limited'
  | 'connection' | 'auth' | 'exit' | 'provider' | 'unknown';

export interface AgyFailure {
  readonly kind: AgyFailureKind;
  readonly status?: number;
  readonly exitCode?: number | null;
}

// Use only in a trusted provider failure field or a recognized, standalone agy notice.
const ACCOUNT_DISABLED = /\b(?:account|access to (?:the )?(?:google )?antigravity|antigravity (?:account|access))\b[^.\n]{0,160}\b(?:disabled|suspended|terminated)\b|\b(?:disabled|suspended)\b[^.\n]{0,160}\b(?:terms of service|terms of use|policy violation)\b/i;
const CONNECTION = /\b(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EPIPE|EHOSTUNREACH|UNAVAILABLE|DEADLINE_EXCEEDED)\b|\b(?:connection (?:reset|refused|closed|lost)|network (?:error|unreachable)|socket hang up|i\/o timeout)\b/i;
const HTTP_CODE = /\b(?:Error |(?:code |status )|HTTP\s+)([45]\d{2})\b/i;

export function classifyAgyFailure(message: string, status?: number): AgyFailure {
  const code = status ?? Number(HTTP_CODE.exec(message)?.[1]);
  const http = Number.isInteger(code) && code >= 400 && code <= 599 ? { status: code } : {};
  if (code === 403 || /\bPERMISSION_DENIED\b/.test(message)) {
    return { kind: ACCOUNT_DISABLED.test(message) ? 'account_disabled' : 'forbidden', ...http };
  }
  if (isAntigravityQuotaNotice(message) || ANTIGRAVITY_QUOTA_WORDS.test(message)) {
    // RESOURCE_EXHAUSTED alone (especially with a 429) can be transient throttling.
    if (ANTIGRAVITY_QUOTA_WORDS.test(message.replace(/\bRESOURCE_EXHAUSTED\b/g, ''))) {
      return { kind: 'quota', ...http };
    }
    return { kind: 'rate_limited', ...http };
  }
  if (code === 429) return { kind: 'rate_limited', ...http };
  if (code === 401 || /\b(?:UNAUTHENTICATED|API_KEY_INVALID|API_KEY_EXPIRED)\b/.test(message)) {
    return { kind: 'auth', ...http };
  }
  if (CONNECTION.test(message)) return { kind: 'connection', ...http };
  return { kind: http.status === undefined ? 'unknown' : 'provider', ...http };
}

export function classifyAgyNotice(text: string): AgyFailure | null {
  if (!isAntigravityQuotaNotice(text) && !isAntigravityProviderFailureNotice(text)) return null;
  const code = EXECUTOR_API_ERROR.exec(text.trim())?.[2];
  return classifyAgyFailure(text, code === undefined ? undefined : Number(code));
}
