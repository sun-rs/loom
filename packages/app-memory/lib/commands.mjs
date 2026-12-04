export class MemoryError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.code = code;
  }
}

const nonempty = value => typeof value === 'string' && value.trim() !== '';
const invalid = () => new MemoryError('invalid-arguments', 'Invalid memory arguments.');

export function validateProposalCommand({ decision, id, reason }) {
  if (decision === 'list' && id === undefined && reason === undefined) return;
  if (!['approve', 'reject'].includes(decision) || typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/u.test(id) ||
      (reason !== undefined && (decision !== 'reject' || !nonempty(reason) || reason.includes('\0')))) throw invalid();
}

export function validateMemoryCommand(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid();
  const { action, target, entry, requestId, expectedRevision } = args;
  if (['search', 'show'].includes(action)) {
    if (!nonempty(target) || [entry, requestId, expectedRevision].some(value => value !== undefined)) throw invalid();
    return;
  }
  if (!['write', 'update', 'invalidate'].includes(action) || !nonempty(requestId) ||
      (action === 'write' ? target !== undefined || expectedRevision !== null :
        !nonempty(target) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) ||
      (action === 'invalidate' ? entry !== undefined : !entry || typeof entry !== 'object' || Array.isArray(entry))) {
    throw invalid();
  }
}
