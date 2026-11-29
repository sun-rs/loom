import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { runtimeDirectory } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { auditCodexSwitch, manualAuditActor, manualCodexAction, opaqueTarget } from '../lib/accounts/codex-manual.mjs';
import { consumeCodexResetCard, previewCodexResetConsume, readCodexResetInput } from '../lib/accounts/codex-reset-consume.mjs';
import { listResetsUsed, noteResetUsed } from '../lib/accounts/codex-resets-used.mjs';
import { withFileLock } from '../lib/accounts/file-lock.mjs';

const supplied = value => typeof value === 'string' && value.trim();
const invalid = message => { throw new CommandError('invalid-arguments', message); };

export function createManualCodexRpc(project, { makeVault, switchAccount, checkActiveSessions, env, lockDir, fetchImpl, now }) {
  const auditOptions = { env, now };
  const auditPath = action => join(runtimeDirectory(project), action === 'switch' ? 'codex-switch-audit.jsonl' : 'codex-vault-audit.jsonl');

  function resetReceipt(args, actor, code) {
    return noteResetUsed({ why: 'hand', requestId: randomUUID(), cardId: opaqueTarget(args.cardId), code,
      ...manualAuditActor(actor) }, auditOptions);
  }

  async function denied(command, args, actor) {
    const action = manualCodexAction(command);
    if (!action) return;
    if (action === 'reset') {
      if (args.confirm === true) await resetReceipt(args, actor, 'denied');
    } else {
      await auditCodexSwitch({ path: auditPath(action), mode: action === 'switch' ? 'daemon-restart' : action,
        ...manualAuditActor(actor), target: args.targetAccount ?? args.account ?? args.alias, now });
    }
  }

  async function reset(args, actor) {
    const confirm = args.confirm === true;
    if (args.history === true && !confirm) return { history: await listResetsUsed(auditOptions) };
    const run = async () => {
      let input;
      try {
        if (args.offline) invalid('Offline Codex reset is unavailable');
        if (confirm && !supplied(args.cardId)) invalid('Supply --card ID with --confirm');
        if (args.account !== undefined && !supplied(args.account)) invalid('Supply an active account selector');
        input = await readCodexResetInput({ vault: makeVault(args.codexHome), account: args.account,
          env, fetchImpl, now, actor });
      } catch (error) {
        if (confirm) await resetReceipt(args, actor, 'failure');
        throw error;
      }
      if (!confirm) return previewCodexResetConsume({ ...input, cardId: args.cardId });
      return consumeCodexResetCard(input, { env, fetchImpl, now, cardId: args.cardId, confirm: true, actor: manualAuditActor(actor) });
    };
    return confirm ? withFileLock('refresh-codex', { env, lockDir, deadline: performance.now() + 15_000 }, run) : run();
  }

  async function handle(command, args, actor) {
    const action = manualCodexAction(command);
    if (actor?.role !== 'super') {
      await denied(command, args, actor);
      throw new CommandError('forbidden', 'Codex account operations require an authenticated Super capability');
    }
    if (action === 'reset') return reset(args, actor);
    const target = args.targetAccount ?? args.account;
    const mode = action === 'switch' ? 'daemon-restart' : action;
    const result = await auditCodexSwitch({ path: auditPath(action), mode, ...manualAuditActor(actor),
      target: target ?? args.alias, now }, async () => {
      if (args.offline) invalid('Offline Codex mutations are unavailable');
      if (action === 'switch') {
        if (!supplied(target) || target.trim().toLowerCase() === 'next') invalid('Supply an explicit Codex account');
        return switchAccount({ codexHome: args.codexHome, targetAccount: target, drainTimeoutMs: args.drainTimeoutMs });
      }
      const vault = makeVault(args.codexHome);
      if (action === 'add') {
        if (!supplied(args.sourceHome)) invalid('Supply --from-home DIR for a prepared Codex login');
        return vault.addAccount({ alias: args.alias, sourceHome: args.sourceHome, checkActiveSessions });
      }
      return vault.removeAccount(target, { checkActiveSessions });
    });
    if (result?.verifiedAccount) {
      return { ...result, verifiedAccount: { verified: true, accountMasked: result.to?.accountMasked ?? null } };
    }
    return result;
  }

  return { handle, denied };
}
