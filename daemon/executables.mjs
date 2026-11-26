import { accessSync, constants, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

export const codexFastArgs = fast => fast === undefined ? [] : ['-c', 'service_tier="' + (fast ? 'fast' : 'default') + '"'];

const cliOverrides = new Map([
  ['codex', ['LOOM_CODEX_BIN', 'OAR_CODEX_BIN']],
  ['claude', ['LOOM_CLAUDE_BIN', 'OAR_CLAUDE_BIN']],
  ['agy', ['LOOM_AGY_BIN', 'OAR_ANTIGRAVITY_BIN']],
  ['opencode', ['LOOM_OPENCODE_BIN', 'OAR_OPENCODE_BIN']],
]);

const protectedPath = /(?:^|[/\\])ccp(?:[/\\]|$)|claude-protected/i;
const outsideClaudeVersions = 'Refusing a Claude symlink outside the native versions directory. Set LOOM_CLAUDE_BIN to an absolute native executable.';

function allowRefreshPath(path, detail = '') {
  if (protectedPath.test(path)) {
    throw Object.assign(new Error('Protected CLI executable.' + detail), { code: 'rejected' });
  }
  return true;
}

function realPath(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
  }
}

function executable(path, accept = resolved => !protectedPath.test(resolved)) {
  try {
    const resolved = realPath(path);
    if (!resolved || !accept(resolved)) return;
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
  const binary = executable(path, allowRefreshPath);
  if (!binary) throw error();
  return binary;
}

export function resolveCliExecutable(cli, { env = process.env, home = env.HOME } = {}) {
  const keys = cliOverrides.get(cli);
  if (!keys) throw new Error('Unsupported CLI');
  const override = keys.map(key => env[key]).find(value => value != null);
  if (override !== undefined) return validateCliExecutable(override);

  const isClaude = cli === 'claude';
  const validHome = typeof home === 'string' && isAbsolute(home) ? home : null;
  const defaultHome = isClaude && validHome ? realPath(validHome) ?? validHome : validHome;
  const versionsDir = isClaude && defaultHome ? claudeVersionsDir(defaultHome) : null;
  const resolvedVersions = versionsDir && realPath(versionsDir);
  if (resolvedVersions) allowRefreshPath(resolvedVersions, resolvedVersions !== versionsDir ? ' ' + outsideClaudeVersions : '');
  let rejectedLink = Boolean(resolvedVersions && resolvedVersions !== versionsDir);

  const candidates = [
    ...(resolvedVersions && !rejectedLink ? installedClaude(versionsDir) : []),
    ...(defaultHome ? [join(defaultHome, '.local/bin', cli)] : []),
    ...['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map(dir => join(dir, cli)),
  ];
  for (const file of candidates) {
    const binary = executable(file, resolved => {
      const outsideVersions = isClaude && resolved !== file && dirname(resolved) !== versionsDir;
      allowRefreshPath(resolved, outsideVersions ? ' ' + outsideClaudeVersions : '');
      if (!outsideVersions) return true;
      rejectedLink = true;
      return false;
    });
    if (binary) return binary;
  }
  if (rejectedLink) {
    throw Object.assign(new Error(outsideClaudeVersions), { code: 'rejected' });
  }
  throw Object.assign(new Error('CLI executable not found. Set ' + keys[0] + ' to an absolute path.'), { code: 'not-found' });
}

const claudeVersionsDir = home => join(home, '.local/share/claude/versions');

function installedClaude(dir) {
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
  const candidates = [...installedClaude(claudeVersionsDir(homedir())),
    ...process.env.PATH?.split(delimiter).filter(isAbsolute).map(dir => join(dir, 'claude')) ?? []];
  for (const file of candidates) {
    const binary = executable(file);
    if (binary) return binary;
  }
  throw new Error('Native Claude executable not found. Set LOOM_CLAUDE_BIN to its absolute path.');
}
