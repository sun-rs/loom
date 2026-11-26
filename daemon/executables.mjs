import { accessSync, constants, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

export const codexFastArgs = fast => fast === undefined ? [] : ['-c', 'service_tier="' + (fast ? 'fast' : 'default') + '"'];

const cliOverrides = new Map([
  ['codex', ['LOOM_CODEX_BIN', 'OAR_CODEX_BIN']],
  ['claude', ['LOOM_CLAUDE_BIN', 'OAR_CLAUDE_BIN']],
  ['agy', ['LOOM_AGY_BIN', 'OAR_ANTIGRAVITY_BIN']],
  ['opencode', ['LOOM_OPENCODE_BIN', 'OAR_OPENCODE_BIN']],
]);

function executable(path) {
  try {
    const resolved = realpathSync(path);
    if (/(?:^|[/\\])ccp(?:[/\\]|$)|claude-protected/i.test(resolved)) return;
    if (!statSync(resolved).isFile()) return;
    accessSync(resolved, constants.X_OK);
    return resolved;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
  }
}

export function validateCliExecutable(path) {
  const error = () => new Error('CLI must name an absolute executable file without arguments');
  if (typeof path !== 'string' || !isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path)) throw error();
  const binary = executable(path);
  if (!binary) throw error();
  return binary;
}

export function resolveCliExecutable(cli, { env = process.env } = {}) {
  const keys = cliOverrides.get(cli);
  if (!keys) throw new Error('Unsupported CLI');
  const override = keys.map(key => env[key]).find(value => value != null);
  if (override !== undefined) return validateCliExecutable(override);

  const home = typeof env.HOME === 'string' && isAbsolute(env.HOME) ? env.HOME : null;
  const candidates = [
    ...(home ? [join(home, '.local/bin', cli)] : []),
    ...['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map(dir => join(dir, cli)),
  ];
  for (const file of candidates) {
    const binary = executable(file);
    if (binary) return binary;
  }
  if (cli === 'claude' && home) {
    for (const file of installedClaude(home)) {
      const binary = executable(file);
      if (binary) return binary;
    }
  }
  throw new Error('CLI executable not found. Set ' + keys[0] + ' to an absolute path.');
}

function installedClaude(home) {
  const dir = join(home, '.local/share/claude/versions');
  let versions = [];
  try { versions = readdirSync(dir).filter(name => /^\d+\.\d+\.\d+$/.test(name)); }
  catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  return versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map(version => join(dir, version));
}

export function nativeClaude() {
  const override = process.env.LOOM_CLAUDE_BIN || process.env.OAR_CLAUDE_BIN;
  if (override) {
    const binary = isAbsolute(override) && executable(override);
    if (binary) return binary;
    throw new Error('LOOM_CLAUDE_BIN must name an absolute native Claude executable');
  }
  const candidates = [...installedClaude(homedir()),
    ...process.env.PATH?.split(delimiter).filter(isAbsolute).map(dir => join(dir, 'claude')) ?? []];
  for (const file of candidates) {
    const binary = executable(file);
    if (binary) return binary;
  }
  throw new Error('Native Claude executable not found. Set LOOM_CLAUDE_BIN to its absolute path.');
}
