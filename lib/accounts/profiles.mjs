import { isAbsolute, resolve } from 'node:path';
import { CommandError } from '../../cli/sessions.mjs';
import { claudeEmailPattern, claudeIdentityPattern, validateClaudeSlotLayout } from './claude.mjs';
import { CLIS } from '../agent-session/lib/providers.mjs';

export const agyAccountName = /^[a-z0-9][a-z0-9_.+-]{0,127}(?:@[a-z0-9][a-z0-9.-]{0,127})?$/i;
const accountRefPattern = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
export const accountOperationIdPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const sha256Pattern = /^[\da-f]{64}$/;
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasText = value => typeof value === 'string' && Boolean(value.trim());

export function validateAccountProfiles(profiles) {
  if (!Array.isArray(profiles)) throw new Error('Invalid accounts.profiles');
  const refs = new Set();
  const directories = new Set();
  for (const [index, profile] of profiles.entries()) {
    const field = `accounts.profiles[${index}]`;
    if (!isObject(profile) || Object.keys(profile).some(key => !['cli', 'accountRef', 'configDir', 'models', 'alias', 'authAccount', 'expectedIdentity', 'expectedEmail', 'cellEgress', 'ccbagaImport'].includes(key))) {
      throw new Error(`Invalid ${field}`);
    }
    const { cli, accountRef, configDir, models, alias, authAccount, expectedIdentity, expectedEmail, cellEgress } = profile;
    if (!CLIS.includes(cli)) throw new Error(`Invalid ${field}.cli`);
    if (typeof accountRef !== 'string' || !accountRefPattern.test(accountRef) || cli === 'claude' && accountRef === 'default') throw new Error(`Invalid ${field}.accountRef`);
    if (typeof configDir !== 'string' || !isAbsolute(configDir) || /[\x00-\x1f\x7f]/.test(configDir)) {
      throw new Error(`Invalid ${field}.configDir`);
    }
    if (!Array.isArray(models) || !models.length || !models.every(hasText) || new Set(models).size !== models.length) {
      throw new Error(`Invalid ${field}.models`);
    }
    if (cli === 'agy' ? typeof authAccount !== 'string' || !agyAccountName.test(authAccount) : authAccount !== undefined) {
      throw new Error(`Invalid ${field}.authAccount for ${cli}:${accountRef}`);
    }
    for (const [name, value, pattern] of [
      ['expectedIdentity', expectedIdentity, claudeIdentityPattern], ['expectedEmail', expectedEmail, claudeEmailPattern],
    ]) {
      if (value !== undefined && (cli !== 'claude' || typeof value !== 'string' || !pattern.test(value) || value.length > 254)) {
        throw new Error(`Invalid ${field}.${name}`);
      }
    }
    if (cellEgress !== undefined && (cli !== 'claude' || typeof cellEgress !== 'string' || !claudeIdentityPattern.test(cellEgress))) {
      throw new Error(`Invalid ${field}.cellEgress`);
    }
    const imported = profile.ccbagaImport;
    if (imported !== undefined && (cli !== 'claude' || !isObject(imported) ||
      Object.keys(imported).some(key => !['operationId', 'sourceIdentityKey', 'requestKey', 'savedAt', 'status'].includes(key)) ||
      (imported.status !== undefined && !['stored', 'ready', 'login-required'].includes(imported.status)) ||
      ![imported.operationId, imported.sourceIdentityKey, imported.requestKey].every(value => typeof value === 'string') ||
      !accountOperationIdPattern.test(imported.operationId) || !sha256Pattern.test(imported.sourceIdentityKey) ||
      !sha256Pattern.test(imported.requestKey) || !Number.isSafeInteger(imported.savedAt) || imported.savedAt < 0 ||
      !(expectedIdentity || expectedEmail))) {
      throw new Error(`Invalid ${field}.ccbagaImport`);
    }
    if (alias !== undefined && !hasText(alias)) throw new Error(`Invalid ${field}.alias`);
    const refKey = cli + ':' + accountRef;
    const directoryKey = cli + ':' + resolve(configDir);
    if (refs.has(refKey)) throw new Error(`Duplicate ${field}.accountRef`);
    if (directories.has(directoryKey)) throw new Error(`Duplicate ${field}.configDir`);
    refs.add(refKey);
    directories.add(directoryKey);
  }
  validateClaudeSlotLayout(claudeProfiles({ profiles }));
}

export const profileKey = ({ cli, accountRef }) => `${cli}:${accountRef}`;

export function validateActiveProfiles(activeProfiles, profiles) {
  if (activeProfiles === undefined) return;
  if (!isObject(activeProfiles)) throw new Error('Invalid accounts.activeProfiles');
  for (const [cli, ref] of Object.entries(activeProfiles)) {
    if (!CLIS.includes(cli) || typeof ref !== 'string' || !accountRefPattern.test(ref) ||
        (profiles && !profiles.some(row => row.cli === cli && row.accountRef === ref))) {
      throw new Error(`Invalid accounts.activeProfiles.${cli}: expected a configured accountRef`);
    }
  }
}

export function activeAccount(accounts, cli) {
  const rows = accounts.profiles.filter(row => row.cli === cli);
  const active = accounts.activeProfiles[cli];
  if (active) return rows.find(row => row.accountRef === active);
  const candidates = rows.filter(row => !row.ccbagaImport);
  return candidates.length === 1 ? candidates[0] : undefined;
}

export const claudeProfiles = accounts => accounts.profiles.filter(row => row.cli === 'claude');

export function hasClaudeAccountSelection(accounts) {
  return Boolean(accounts.activeProfiles.claude) || claudeProfiles(accounts).some(row => !row.ccbagaImport);
}

export function selectedClaudeAccount(accounts) {
  const profile = activeAccount(accounts, 'claude');
  if (!profile && claudeProfiles(accounts).filter(row => !row.ccbagaImport).length > 1) {
    throw new CommandError('invalid-account-directory', 'Several Claude slots are registered; set accounts.activeProfiles.claude');
  }
  return profile;
}
