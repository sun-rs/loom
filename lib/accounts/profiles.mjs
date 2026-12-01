import { isAbsolute, resolve } from 'node:path';
import { CLIS } from '../agent-session/lib/providers.mjs';

export const agyAccountName = /^[a-z0-9][a-z0-9_.+-]{0,127}(?:@[a-z0-9][a-z0-9.-]{0,127})?$/i;
const accountRefPattern = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasText = value => typeof value === 'string' && Boolean(value.trim());

export function validateAccountProfiles(profiles) {
  if (!Array.isArray(profiles)) throw new Error('Invalid accounts.profiles');
  const refs = new Set();
  const directories = new Set();
  for (const [index, profile] of profiles.entries()) {
    const field = `accounts.profiles[${index}]`;
    if (!isObject(profile) || Object.keys(profile).some(key => !['cli', 'accountRef', 'configDir', 'models', 'alias', 'authAccount'].includes(key))) {
      throw new Error(`Invalid ${field}`);
    }
    const { cli, accountRef, configDir, models, alias, authAccount } = profile;
    if (!CLIS.includes(cli)) throw new Error(`Invalid ${field}.cli`);
    if (typeof accountRef !== 'string' || !accountRefPattern.test(accountRef)) throw new Error(`Invalid ${field}.accountRef`);
    if (typeof configDir !== 'string' || !isAbsolute(configDir) || /[\x00-\x1f\x7f]/.test(configDir)) {
      throw new Error(`Invalid ${field}.configDir`);
    }
    if (!Array.isArray(models) || !models.length || !models.every(hasText) || new Set(models).size !== models.length) {
      throw new Error(`Invalid ${field}.models`);
    }
    if (cli === 'agy' ? typeof authAccount !== 'string' || !agyAccountName.test(authAccount) : authAccount !== undefined) {
      throw new Error(`Invalid ${field}.authAccount for ${cli}:${accountRef}`);
    }
    if (alias !== undefined && !hasText(alias)) throw new Error(`Invalid ${field}.alias`);
    const refKey = cli + ':' + accountRef;
    const directoryKey = cli + ':' + resolve(configDir);
    if (refs.has(refKey)) throw new Error(`Duplicate ${field}.accountRef`);
    if (directories.has(directoryKey)) throw new Error(`Duplicate ${field}.configDir`);
    refs.add(refKey);
    directories.add(directoryKey);
  }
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
  return active ? rows.find(row => row.accountRef === active) : rows.length === 1 ? rows[0] : undefined;
}
