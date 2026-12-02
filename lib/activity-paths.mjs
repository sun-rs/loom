import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function activityStorage() {
  // Native providers can override HOME and XDG_STATE_HOME. Every worker must
  // deny the same tree, including other projects run by this OS user.
  const fixture = process.env.LOOM_TEST_FIXTURE_ROOT;
  const home = fixture && dirname(homedir()) === fixture ? homedir() : userInfo().homedir;
  const canonical = join(realpathSync(home), '.loom-activity');
  return { canonical, aliases: [...new Set([canonical, join(resolve(home), '.loom-activity')])] };
}

export function activityProjectPath(project) {
  return join(activityStorage().canonical, createHash('sha256').update(project).digest('hex'));
}

export function privateActivityDirectory(path) {
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700 || realpathSync(path) !== path) {
    throw Object.assign(new Error('Unsafe activity storage directory'), { code: 'store-root-unsafe' });
  }
  return path;
}
