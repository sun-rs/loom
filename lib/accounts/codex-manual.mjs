import { randomUUID } from 'node:crypto';
import { appendFileSync, constants, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { CodexVaultError } from './codex-vault/errors.mjs';
import { maskEmail } from './view.mjs';

export function requireManualCodexCaller(env, action) {
  const role = env.LOOM_ROLE;
  const managed = env.LOOM_ADDR || env.OAR_SESSION_ID || env.LOOM_HOST_ADDR || env.LOOM_CAPABILITY !== undefined;
  if (role === 'super') return 'super';
  if (!role && !managed) return 'operator';
  throw new CodexVaultError('forbidden', `${action} requires a local operator shell or a Super session`);
}

function maskedAccount(account) {
  if (account == null) return null;
  return maskEmail(typeof account === 'string' ? account : account.accountMasked) ?? '[account]';
}

export async function auditCodexSwitch({ path, callerRole, mode, target, now = Date.now }, operation) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const id = randomUUID();
  function record(result, response) {
    const row = { id, at: new Date(now()).toISOString(), callerRole, mode, result,
      fromAccount: maskedAccount(response?.from ?? response?.fromAccount),
      toAccount: maskedAccount(response?.to ?? response?.toAccount ?? target),
      switched: Boolean(response?.switched ?? response?.changed),
      daemonRestarted: response?.daemonRestarted === true };
    appendFileSync(path, JSON.stringify(row) + '\n', { mode: 0o600, flush: true,
      flag: constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK });
  }
  record('pending');
  let response;
  try {
    response = await operation();
  } catch (error) {
    record('failure');
    throw error;
  }
  record(response?.ok === false ? 'failure' : 'success', response);
  return response;
}
