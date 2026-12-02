import { appendFileSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { projectOwnsSession } from '../cli/project.mjs';
import { createActivity, openActivityFile } from '../lib/agent-activity/index.mjs';
import { activityProjectPath, privateActivityDirectory } from '../lib/activity-paths.mjs';
import { activityError, activitySession, activityView, nativeActivitySource } from '../lib/activity-view.mjs';
import { activitySidecars } from './activity-sidecars.mjs';
import { eventPath, prepareJournal, syncDirectory, writeState } from './io.mjs';

const day = 86_400_000;
const closedPath = projectPath => join(projectPath, 'closed');
const closedMarker = 'closed\n';
const isHeadlessWorker = row => row.role === 'worker' && row.backend === 'headless';
const isClosed = path => Boolean(lstatSync(closedPath(path), { throwIfNoEntry: false }));
const closedError = () => activityError('history-closed', 'Activity history is closed for this project');
const sourcePath = (projectPath, addr) => join(projectPath, 'oar', `${addr}.jsonl`);
const privateFlags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const safeAddr = /^(?:oar|loom)-[0-9a-f-]{36}$/;

function prepareProject(projectPath) {
  privateActivityDirectory(dirname(projectPath));
  privateActivityDirectory(projectPath);
}

function openPrivateFile(path, flags) {
  const fd = openSync(path, flags | privateFlags, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1) {
      throw activityError('store-root-unsafe', 'Unsafe activity storage file');
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function openPrivateAppend(path, create = false) {
  return openPrivateFile(path, constants.O_WRONLY | constants.O_APPEND | (create ? constants.O_CREAT : 0));
}

function clearClosedMarker(projectPath) {
  if (!isClosed(projectPath)) return;
  prepareProject(projectPath);
  const path = closedPath(projectPath);
  const fd = openPrivateFile(path, constants.O_RDONLY);
  try {
    const marker = fstatSync(fd);
    const bytes = Buffer.alloc(Buffer.byteLength(closedMarker) + 1);
    const count = readSync(fd, bytes);
    if (bytes.toString('utf8', 0, count) !== closedMarker) {
      throw activityError('store-root-unsafe', 'Invalid activity history closed marker');
    }
    // Leave a replacement marker alone if another writer published it.
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (!current || current.ino !== marker.ino || current.dev !== marker.dev) return;
    unlinkSync(path);
    syncDirectory(projectPath);
  } finally {
    closeSync(fd);
  }
}

export function activityJournal(project, row, onError) {
  const projectPath = activityProjectPath(project);
  if (!isHeadlessWorker(row) || !safeAddr.test(row.addr) || isClosed(projectPath)) return;
  prepareProject(projectPath);
  privateActivityDirectory(join(projectPath, 'oar'));
  const path = sourcePath(projectPath, row.addr);
  prepareJournal(path);
  let open = true;
  const close = () => { open = false; };
  return { close, append(event) {
    if (!open || isClosed(projectPath)) return;
    let fd;
    try {
      fd = openPrivateAppend(path);
      if (!isClosed(projectPath)) appendFileSync(fd, JSON.stringify(event) + '\n', { flush: true });
    } catch {
      close();
      if (!isClosed(projectPath)) onError(activityError('activity-journal', 'Could not persist the OAR activity journal'));
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  } };
}

function sourceFor(project, projectPath, row) {
  if (isHeadlessWorker(row)) {
    const source = safeAddr.test(row.addr) && sourcePath(projectPath, row.addr);
    return source && lstatSync(source, { throwIfNoEntry: false })?.isFile() ? source : eventPath(project, row.addr);
  }
  return nativeActivitySource(project, row);
}

export function createProjectActivity(project, { now = Date.now, storeRoot, onError = () => {}, sidecars = activitySidecars } = {}) {
  const projectPath = storeRoot ? dirname(storeRoot) : activityProjectPath(project);
  const root = storeRoot ?? join(projectPath, 'store');
  const sourceVersions = new Map();
  let nextPrune = 0;
  let nextRefresh = 0;
  let closed = false;
  let writeAccess;
  let store;
  const checkOpen = () => { if (closed || isClosed(projectPath)) throw closedError(); };
  function access() {
    if (store) return store;
    if (!storeRoot) prepareProject(projectPath);
    store = createActivity({ projectId: project, storeRoot: root, openSource: openActivityFile, now, sidecars, maxRecordBytes: 8 * 1024 * 1024,
      authorizeRaw: request => request.projectId === project && request.role === writeAccess?.role &&
        request.subject === writeAccess.addr && request.sessionId === writeAccess.sessionId,
      auditRaw(event) {
        const fd = openPrivateAppend(join(projectPath, 'raw-audit.jsonl'), true);
        try { appendFileSync(fd, JSON.stringify(event) + '\n', { flush: true }); }
        finally { closeSync(fd); }
        syncDirectory(projectPath);
      },
    });
    return store;
  }
  function descriptor(row, path) {
    if (!projectOwnsSession(project, row)) throw activityError('project-mismatch', 'Activity session belongs to another project');
    return activitySession(project, row, path, isHeadlessWorker(row) ? 'oar' : row.cli);
  }
  function ingest(row, path) {
    checkOpen();
    return access().ingest(descriptor(row, path));
  }
  function prune(row) {
    checkOpen();
    return access().prune(descriptor(row), { dryRun: false });
  }
  function refresh(row) {
    checkOpen();
    try {
      const path = sourceFor(project, projectPath, row);
      const stat = statSync(path);
      const stamp = `${path}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      if (!stat.isFile() || sourceVersions.get(row.addr) === stamp) return;
      ingest(row, path);
      sourceVersions.set(row.addr, stamp);
    } catch (error) {
      if (!['ENOENT', 'not-ready', 'source-changed', 'source-unavailable'].includes(error.code)) onError(error.code ?? 'activity-ingest');
    }
  }
  return {
    ingest, prune, refresh,
    maintain(rows) {
      if (closed || isClosed(projectPath) || now() < nextRefresh) return;
      nextRefresh = now() + 1000;
      const due = now() >= nextPrune;
      nextPrune = due ? now() + day : nextPrune;
      for (const row of rows) {
        if (!projectOwnsSession(project, row) || row.role !== 'worker' && row.role !== 'super' && row.role !== 'leader' && row.role !== 'auditor') continue;
        if (due) {
          try { if (lstatSync(root, { throwIfNoEntry: false })) prune(row); }
          catch (error) { onError(error.code ?? 'activity-prune'); }
        }
        refresh(row);
        const source = safeAddr.test(row.addr) && sourcePath(projectPath, row.addr);
        if (due && source && row.endedAt != null && row.endedAt <= now() - 30 * day) {
          const stat = lstatSync(source, { throwIfNoEntry: false });
          if (stat?.isFile() && stat.mtimeMs <= now() - 30 * day) rmSync(source);
        }
      }
    },
    read(row, options, actor) {
      checkOpen();
      const session = descriptor(row);
      writeAccess = actor && { ...actor, sessionId: session.id };
      try { return activityView(access(), session, options, actor); }
      finally { writeAccess = undefined; }
    },
    summary(row) {
      checkOpen();
      const session = descriptor(row);
      const api = access();
      const overview = api.overview(session);
      if (overview.recordCount) {
        const { turnCount } = overview;
        return api.summarize(session, { from: turnCount, to: turnCount }).line;
      }
    },
    recoverOpen() {
      if (closed) return;
      try { clearClosedMarker(projectPath); }
      catch (error) {
        if (error.code !== 'ENOENT') onError(error.code ?? 'activity-reopen');
      }
    },
    close() {
      closed = true;
      if (!storeRoot) prepareProject(projectPath);
      writeState(closedPath(projectPath), closedMarker);
      const result = access().deleteProject(project);
      rmSync(join(projectPath, 'oar'), { recursive: true, force: true });
      syncDirectory(projectPath);
      sourceVersions.clear();
      return result;
    },
    get closed() { return closed || isClosed(projectPath); },
  };
}
