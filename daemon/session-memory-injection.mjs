import { runtimeDirectory } from '../cli/project.mjs';
import { charterLines, projectDocument } from '../handover/organization.mjs';
import { createMemoryInjection as createInjection, sessionMemoryBinding } from '../lib/agent-memory/organizer/memory-injection.mjs';

export { sessionMemoryBinding };

export function createMemoryInjection(project, memory, include) {
  const recall = (binding, mode, options) => memory.recall(binding, { mode, ...options });
  const directory = runtimeDirectory(project);
  const access = {
    index: memory.index,
    attachments: (binding, options) => recall(binding, 'attachments', options),
    delta: (binding, options) => recall(binding, 'delta', options),
    canRetryPublications: (binding, rows) => recall(binding, 'retry-publications', { rows }),
  };

  return {
    ...createInjection(directory, access, include),
    prepare(job, card, dispatcher) {
      const binding = sessionMemoryBinding(job.row, job);
      const publicationCursor = () => recall(binding, 'publication-cursor');
      return createInjection(directory, { ...access, publicationCursor }, include).prepare(job, card, dispatcher ?? {
        role: 'leader', principal: 'leader', sessionId: job.row.addr, project: job.row.project,
      });
    },
    legacyWorkerPrompt(row, card) {
      return recall(sessionMemoryBinding(row, {}), 'legacy-startup', { card });
    },
    async legacySeniorPrompt(row) {
      const [charter, rulings] = await Promise.all(['charter', 'rulings'].map(name => projectDocument(project, name)));
      const redlines = charter.text === undefined ? undefined :
        charterLines(charter.text).find(([label]) => label.startsWith('红线'))?.[1];
      return recall(sessionMemoryBinding(row, {}), 'legacy-startup', {
        charterPath: charter.text === undefined ? undefined : charter.path, redlines,
        rulingsPath: rulings.text === undefined ? undefined : rulings.path,
      });
    },
  };
}
