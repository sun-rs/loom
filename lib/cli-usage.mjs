import { join } from 'node:path';
import { readText, writeState } from '../daemon/io.mjs';
import { runtimeDirectory } from '../cli/project.mjs';

const usageFile = project => join(runtimeDirectory(project), 'cli-alias-usage.json');

export function cliAliasUsage(project) {
  return JSON.parse(readText(usageFile(project), '{}'));
}

export function recordCliAlias(project, alias) {
  const counts = cliAliasUsage(project);
  counts[alias] = (counts[alias] ?? 0) + 1;
  writeState(usageFile(project), JSON.stringify(counts) + '\n');
}
