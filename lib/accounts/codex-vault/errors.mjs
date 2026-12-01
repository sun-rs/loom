import { redactText } from '../../agent-accounts/lib/accounts/view.mjs';

export class CodexVaultError extends Error {
  constructor(code, message, details = null) {
    super(redactText(message));
    this.name = 'CodexVaultError';
    this.code = code;
    if (details && typeof details === 'object') {
      this.details = details;
    }
  }
}

export function isCodexVaultError(error, code) {
  return error instanceof CodexVaultError && (code === undefined || error.code === code);
}
