import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, constants, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { CodexVaultError } from './codex-vault/errors.mjs';
import { maskEmail } from '../agent-accounts/lib/accounts/view.mjs';

const manualCommands = new Map([
  ['accounts.codexHotswap', 'switch'], ['accounts-codex-hotswap', 'switch'],
  ['accounts.codexMagpieImport', 'magpie-import'], ['accounts.codexMagpieReconcile', 'magpie-reconcile'],
  ['accounts.codexMagpieExport', 'magpie-export'], ['accounts.codexMagpieAck', 'magpie-ack'],
  ['accounts.codexAdd', 'add'], ['accounts.codexRemove', 'remove'], ['accounts.codexReset', 'reset'],
]);
export const manualCodexAction = command => manualCommands.get(command);
export const isMagpieAction = action => action?.startsWith('magpie-') === true;

export function manualAuditActor(actor) {
  if (actor?.external) return { initiator: 'external-super', callerRole: 'operator' };
  return { initiator: actor?.addr ?? 'unauthenticated', callerRole: actor?.role ?? 'unauthenticated' };
}

export const opaqueTarget = value => typeof value === 'string' && value.length
  ? `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 24)}` : null;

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

export async function auditCodexSwitch({ path, callerRole, initiator, mode = 'daemon-restart', target, now = Date.now }, operation) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const id = randomUUID();
  function record(result, response) {
    const row = { id, at: new Date(now()).toISOString(), callerRole, initiator, mode, result,
      target: maskEmail(target) ?? opaqueTarget(target),
      fromAccount: maskedAccount(response?.from ?? response?.fromAccount),
      toAccount: maskedAccount(response?.to ?? response?.account ?? response?.removed ?? response?.toAccount ?? target),
      switched: Boolean(response?.switched ?? response?.changed),
      daemonRestarted: response?.daemonRestarted === true };
    appendFileSync(path, JSON.stringify(row) + '\n', { mode: 0o600, flush: true,
      flag: constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK });
  }
  if (!operation) { record('denied'); return; }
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
