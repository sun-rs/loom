import { realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inDirectory, runtimeDirectory } from '../cli/project.mjs';
import { toolGuardEnabled } from '../cli/policy.mjs';
import { jsonRows, readText } from './io.mjs';
import { appendSeniorToolEvent, overrideCommandTargets, rotationToolDenial, seniorShellCategory } from '../lib/senior-tool-guard.mjs';
import { legacySeniorCommandKey, parseOverrideFile, parseOverrideLines, seniorCommandKey, seniorOverrideReason,
  seniorWorkdirKey } from '../lib/senior-command.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { hasSeniorRedlines, seniorRedline, seniorRedlines } from '../lib/senior-redlines.mjs';

export const seniorToolLog = (project, addr) => join(runtimeDirectory(project), 'sessions', `${addr}.tool-guard.jsonl`);
export const seniorToolEvents = (project, addr) => project ? jsonRows(readText(seniorToolLog(project, addr))) : [];

export function seniorToolEnvironment(project, row) {
  return hasSeniorRedlines(row.cli, row.role) || toolGuardEnabled(project, row.role) ? {
    LOOM_SENIOR_TOOL_LOG: seniorToolLog(project, row.addr), LOOM_SENIOR_TOOL_PROJECT: project,
  } : {};
}

export function seniorToolSummary(project, rows) {
  return rows.filter(row => ['leader', 'auditor'].includes(row.role)).flatMap(row => {
    const events = seniorToolEvents(project, row.addr);
    if (!events.length) return [];
    return Object.entries(Object.groupBy(events, event => event.type)).map(([type, items]) => ({
      type, role: row.role, addr: row.addr, count: items.length, at: items.at(-1).at,
      categories: Object.fromEntries(Object.entries(Object.groupBy(items, event => event.category))
        .map(([category, entries]) => [category, entries.length])),
      ...(type === 'senior-override' && { reasons: items.slice(-6).map(({ reason, category, file, lines, at }) => ({
        reason, category, ...(file && { file }), ...(lines && { lines }), at,
      })) }),
    }));
  });
}

export function authorizeSeniorTool(project, row, { command, retryId, reason, file, lines, workdir, workerUnavailable, since, at }) {
  const reasonText = seniorOverrideReason(reason);
  if (reason !== undefined && !reasonText) {
    throw new CommandError('senior-override-required', 'Explain why you need this command in a short sentence.');
  }
  const log = seniorToolLog(project, row.addr);
  const events = seniorToolEvents(project, row.addr);
  const consumed = new Set(events.filter(event => event.type === 'senior-override').map(event =>
    event.denyId ?? JSON.stringify([event.denialAt, event.denialKey, event.category])));
  const available = event => !consumed.has(event.denyId ?? JSON.stringify([event.at, event.key, event.category]));
  const denials = events.filter(event => event.type === 'senior-tool-denied' && event.at >= since);
  const key = seniorCommandKey(command);
  const oldKey = command === undefined ? undefined : legacySeniorCommandKey(command);
  const requestedCwd = workdir === undefined ? row.cwd : resolve(row.cwd, workdir);
  const matchesKey = event => event.key && (event.key === key || event.key === oldKey);
  const previous = retryId ? denials.find(event => event.denyId === retryId) :
    denials.findLast(event => matchesKey(event) && (!event.workdirKey || event.workdirKey === seniorWorkdirKey(requestedCwd)));
  if (retryId && (!previous || !available(previous))) {
    throw new CommandError('senior-override-needs-denial', 'Use an unused denial ID from this session and gate.');
  }
  if (retryId && !command) {
    throw new CommandError('senior-override-needs-denial', 'Supply the original command after -- to retry this denial.');
  }
  if (retryId && !matchesKey(previous)) {
    throw new CommandError('senior-override-needs-denial', 'Supply the command that matches this denial ID.');
  }
  const cwd = workdir === undefined ? previous?.cwd ?? requestedCwd : requestedCwd;
  if (workdir !== undefined || previous?.cwd || previous?.workdirKey) {
    try {
      if (!previous || previous.cwd && previous.cwd !== cwd ||
          previous.workdirKey && previous.workdirKey !== seniorWorkdirKey(cwd) ||
          realpathSync(cwd) !== cwd || !inDirectory(project, cwd) || !statSync(cwd).isDirectory()) throw new Error();
    } catch {
      throw new CommandError('senior-override-needs-denial', 'Use the original work directory for this denial.');
    }
  }
  if (hasSeniorRedlines(row.cli, row.role)) {
    const redline = seniorRedline(project, cwd, 'Bash', { command });
    if (redline) throw new CommandError('permission-denied', seniorRedlines[redline]);
  }
  const targetFile = parseOverrideFile(project, cwd, file);
  if (!targetFile.ok) throw new CommandError(targetFile.code, targetFile.message);
  const targetLines = parseOverrideLines(lines);
  if (!targetLines.ok) throw new CommandError(targetLines.code, targetLines.message);
  const rotation = rotationToolDenial(log, project, cwd, 'Bash', { command });
  if (rotation) throw new CommandError('permission-denied', rotation);
  const category = seniorShellCategory(command, cwd, project);
  if (!category && !retryId) return { cwd, command, file: targetFile.relative, lines: targetLines.range, lineCount: targetLines.count };
  if (category !== previous?.category && retryId) {
    throw new CommandError('senior-override-needs-denial', 'The denial no longer matches this command. Get a fresh denial to retry it.');
  }
  const inspected = overrideCommandTargets(command, cwd, project);
  if (inspected.exceedsLimit) {
    throw new CommandError('senior-override-range-exceeded', 'Command requests more than 200 lines.');
  }
  if (inspected.files.length > 1) {
    throw new CommandError('senior-override-target-required', 'Override may target only one unique file.');
  }
  if (inspected.files.length === 1) {
    const cmdFile = parseOverrideFile(project, cwd, inspected.files[0]);
    if (!cmdFile.ok || cmdFile.relative !== targetFile.relative) {
      throw new CommandError('senior-override-target-required', 'Command target file must match --file.');
    }
  }
  if (!workerUnavailable && !reasonText) {
    throw new CommandError('senior-override-required', 'Provide a short sentence with --reason to retry the denied tool.');
  }
  if (previous ? !available(previous) : !workerUnavailable) {
    throw new CommandError('senior-override-needs-denial', 'An override must retry an unused recent denial of this tool.');
  }
  const writtenReason = workerUnavailable && !reasonText ? 'worker-unavailable' : reasonText;
  appendSeniorToolEvent(log, { at, type: 'senior-override', category, reason: writtenReason,
    file: targetFile.relative, lines: targetLines.range, lineCount: targetLines.count,
    ...(previous && { denyId: previous.denyId, denialAt: previous.at, denialKey: previous.key }) });
  return { cwd, command, category, reason: writtenReason, file: targetFile.relative, lines: targetLines.range, lineCount: targetLines.count };
}
