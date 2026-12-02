import { createHash } from 'node:crypto';
import { accessSync, constants, lstatSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { CommandError } from '../../cli/sessions.mjs';

export const claudeEmailPattern = /^[a-z\d.!#$%&'+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i;
export const claudeIdentityPattern = /^[a-z\d][a-z\d_.:-]{0,127}$/i;
const slotKeychainSuffix = dir => createHash('sha256').update(dir.normalize('NFC')).digest('hex').slice(0, 8);
export const claudeSlotKeychainService = dir => 'Claude Code-credentials-' + slotKeychainSuffix(dir);

function inspect(path) {
  try { return lstatSync(path); }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }
}

function slotLayout(dir) {
  const components = [];
  for (let path = dir; path !== dirname(path); path = dirname(path)) components.unshift(path);
  let node;
  for (const path of components) {
    node = inspect(path);
    if (node?.isSymbolicLink()) throw new Error('Claude configDir must have no symlink components');
    if (!node?.isDirectory()) return {};
  }
  const projects = inspect(join(dir, 'projects'));
  if (projects?.isSymbolicLink()) throw new Error('Claude configDir projects must not be a symlink');
  return { node, projects };
}

export function validateClaudeSlotLayout(profiles) {
  const known = [];
  const suffixes = new Set();
  const inode = node => node?.isDirectory() ? `${node.dev}:${node.ino}` : undefined;
  for (const { configDir } of profiles) {
    if (configDir !== resolve(configDir) || configDir === sep) {
      throw new Error('Claude configDir must be a normalized absolute slot directory');
    }
    const { node, projects } = slotLayout(configDir);
    const dir = configDir.normalize('NFC').toLowerCase();
    const ids = [inode(node), inode(projects)].filter(Boolean);
    if (known.some(slot => dir === slot.dir || dir.startsWith(slot.dir + sep) || slot.dir.startsWith(dir + sep) ||
        ids.some(id => slot.ids.includes(id)))) {
      throw new Error('Claude configDir slots overlap or share a directory');
    }
    // The native macOS service distinguisher hashes the exact NFC path spelling.
    const suffix = slotKeychainSuffix(configDir);
    if (suffixes.has(suffix)) throw new Error(`Claude Keychain service suffix collision (${suffix})`);
    suffixes.add(suffix);
    known.push({ dir, ids });
  }
}

export function requireClaudeSlotDirectory(dir) {
  try {
    const { node, projects } = slotLayout(dir);
    if (!node?.isDirectory() || projects && !projects.isDirectory()) throw new Error();
    accessSync(dir, constants.R_OK | constants.X_OK);
    return `${node.dev}:${node.ino}`;
  } catch {
    throw new CommandError('invalid-account-directory', 'Claude slot requires an accessible directory and independent projects directory');
  }
}

export function claudeSlotEnvironment(configDir) {
  const dir = configDir || null;
  return { CLAUDE_CONFIG_DIR: dir, CLAUDE_SECURESTORAGE_CONFIG_DIR: dir };
}
