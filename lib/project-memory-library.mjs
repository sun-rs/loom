import { join } from 'node:path';
import { checkFacts } from '../evidence/facts.mjs';
import { createProjectLibrary } from './agent-memory/memory/project.mjs';

export const legacyMemoryDirectory = project => join(project, '.project', 'memory');

export function legacyMemoryEvidence(project) {
  function verified(text) {
    const result = checkFacts(text, project, project, undefined, { pathBoundary: project });
    return result.checked > 0 && !result.misses.length;
  }
  return {
    root: project,
    hasObject: sha => verified('sha: ' + sha),
    hasName: name => verified('test: ' + JSON.stringify(name)),
  };
}

export const legacyMemoryLibrary = project =>
  createProjectLibrary({ storageDir: legacyMemoryDirectory(project), evidence: legacyMemoryEvidence(project) });
