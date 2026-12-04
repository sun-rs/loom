import { existsSync, lstatSync, mkdirSync, readlinkSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { integration } from './config.mjs';

// Recreate only package links. Third-party modules and identical holder builds
// are reused from the checked-out integration worktree.
const worktree = fileURLToPath(new URL('../../', import.meta.url));
const packages = join(integration, 'packages');
const revision = execFileSync('/usr/bin/git', ['--no-optional-locks', '-C', integration, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
if (revision !== '706c22cf852101af08b354990503ca5994d05761') throw new Error('Integration dependencies must match the approved baseline');
function link(source, destination) {
  if (existsSync(destination)) return;
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(source, destination);
}
function deps(source, destination) {
  for (const entry of readdirSync(source)) {
    const path = join(source, entry), next = join(destination, entry);
    if (entry.startsWith('@') && lstatSync(path).isDirectory()) {
      deps(path, next);
      continue;
    }
    const linked = lstatSync(path).isSymbolicLink() ? resolve(dirname(path), readlinkSync(path)) : path;
    const localPackage = dirname(linked) === packages && existsSync(join(linked, 'package.json'));
    link(localPackage ? join(worktree, relative(integration, linked)) : realpathSync(path), next);
  }
}
for (const pkg of readdirSync(packages)) {
  const source = join(packages, pkg), local = join(worktree, 'packages', pkg);
  if (!existsSync(local)) continue;
  if (existsSync(join(source, 'node_modules'))) deps(join(source, 'node_modules'), join(local, 'node_modules'));
  if (!['app-roles', 'app-memory', 'cube'].includes(pkg) && existsSync(join(source, 'dist'))) {
    for (const entry of readdirSync(join(source, 'dist'))) link(join(source, 'dist', entry), join(local, 'dist', entry));
  }
}
