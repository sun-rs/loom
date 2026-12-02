import { realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { transcriptFor } from '../cli/sessions.mjs';
import { createActivity, openActivityFile } from './agent-activity/index.mjs';

export const activityViews = ['overview', 'query', 'timeline', 'tail', 'grep', 'detail', 'summarize'];
export const activityError = (code, message) => Object.assign(new Error(message), { code });
export const seniorActivityRole = role => ['super', 'auditor', 'leader'].includes(role);

export function nativeActivitySource(project, row) {
  const path = transcriptFor(row);
  if (row.cli !== 'opencode') return path;
  const native = join(project, '.project', 'relay', 'events', `${row.addr}.jsonl.native.json`);
  if (path + '.native.json' !== native || realpathSync(native) !== native) {
    throw activityError('source-unavailable', 'No bound OpenCode export');
  }
  return native;
}

export function activitySession(project, row, path, format = row.cli) {
  return { projectId: project, id: row.addr, format, ...(format === 'oar' && { mode: 'worker', provider: row.cli }),
    ...(path && { path, logicalFile: basename(path) }) };
}

export function activityView(api, session, options, actor) {
  const { view, raw = false, maxBytes, seq, turn, from, to, since, until, kind, cursor, limit, grep, tail,
    field, lineOffset, lineLimit, columnOffset, turnOffset, caseSensitive } = options;
  if (!activityViews.includes(view) || typeof raw !== 'boolean') throw activityError('invalid-arguments', 'Invalid activity view');
  if (raw && (!seniorActivityRole(actor?.role) || !actor.addr || view === 'summarize')) {
    throw activityError('raw-forbidden', 'Raw history requires explicit authorization for a senior caller');
  }
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 65_536)) {
    throw activityError('invalid-arguments', 'Activity byte budget must be between 1 and 65536');
  }
  const common = { raw, role: actor?.role, subject: actor?.addr, maxBytes };
  if (view === 'overview') return api.overview(session, { ...common, turnOffset });
  if (view === 'detail') return api.detail(session, seq, { ...common, field, lineOffset, lineLimit, columnOffset, tailLines: tail });
  const range = from === undefined && to === undefined ? undefined : { from, to };
  if (view === 'summarize') return api.summarize(session, turn === undefined ? range : { from: turn, to: turn });
  if (view === 'grep' && (typeof grep !== 'string' || !grep.trim())) throw activityError('invalid-arguments', 'Activity grep requires a keyword');
  const filters = { ...common, turn, range, since, until, cursor, limit, grep, caseSensitive,
    tail: tail ?? (view === 'tail' ? 20 : undefined) };
  return view === 'timeline' ? api.timeline(session, filters) : api.query(session, { ...filters, kind, compact: true });
}

export function transientActivity(project) {
  return createActivity({ projectId: project, openSource: openActivityFile });
}
