import assert from 'node:assert/strict';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = /^(?:scripts\/|packages\/(?:cube|orch|app|codex-hosted|pty-holder|tui-runtime)[^/]*\/).+\.(?:[cm]?[jt]sx?|sh|py|rb|rs)$/;
const excluded = new Set(['node_modules', 'dist', 'build', 'coverage']);
const rules = {
  'credential file': /\bauth\.json\b|\.credentials[\w.*-]*|\bcredentials\.json\b|\b(?:oauth[\w.-]*|(?:access[-_]|refresh[-_])?tokens?)(?:\.jsonl?|\.toml|\.db|\.sqlite|\.txt|\.pem|\.ya?ml)\b|(?:\/|['"`])(?:\.oauth|oauth[-_]token|access[-_]token|refresh[-_]token)(?=[/'"`])/gi,
  'keychain read': /\b(?:find-(?:generic|internet)-password|dump-keychain|SecItemCopyMatching|SecKeychainFind\w*|get_password|getPassword)\b/g,
  'account command': /\b(?:codex|claude|agy|antigravity-cli)["'`]?\s+(?:\/)?(?:login|logout|auth)\b|\b(?:codex|claude|agy|antigravity-cli)["'`]\s*,\s*(?:\[\s*)?["'`](?:login|logout|auth)["'`]|\b(?:execFile(?:Sync)?|execSync|spawn(?:Sync)?|execa|system)\s*\([^;]{0,180}?,\s*\[\s*["'`](?:login|logout|auth)["'`]/gi,
};
const evidencePatterns = "  '**/memories*', '**/memories*/**', '**/auth.json', '**/credentials.json', '**/.credentials.json',";
const memoryLookup = /await exec\('\/usr\/bin\/security', \['find-generic-password', '-s', service, '-a', 'loom', '-w'\],\s*\{ timeout: 5000, maxBuffer: 8192 \}\)/g;

function* files(directory) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory() && !excluded.has(entry.name)) yield* files(path);
    else if ((entry.isFile() || entry.isSymbolicLink()) && source.test(path)) yield { path, link: entry.isSymbolicLink() };
  }
}

test('Cube, Orch, App and launch source never access credential files or run account commands', () => {
  const packages = readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && source.test(`packages/${entry.name}/source.ts`));
  const paths = [...files('scripts'), ...packages.flatMap(entry => [...files(`packages/${entry.name}`)])];
  assert.ok(paths.length > 100);
  const violations = [];
  for (const { path, link } of paths) {
    if (path === 'scripts/credential-boundary.test.mjs') continue;
    let code = link ? readlinkSync(join(root, path)) : readFileSync(join(root, path), 'utf8');
    if (path === 'packages/app-memory/lib/evidence-path.mjs') code = code.replace(evidencePatterns, '');
    if (path === 'scripts/pilot/memory-provider.mjs') {
      assert.match(code, /^const service = 'loom-memory-extractor-deepseek';$/m);
      assert.equal([...code.matchAll(memoryLookup)].length, 1);
      code = code.replace(memoryLookup, match => match.replace(/[^\n]/g, ' '));
    }
    for (const [rule, pattern] of Object.entries(rules)) {
      for (const match of code.matchAll(pattern)) violations.push(`${path}:${code.slice(0, match.index).split('\n').length} ${rule}`);
    }
  }
  assert.deepEqual(violations, []);
});
