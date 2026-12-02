import { createHash, randomUUID } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, fsyncSync, fchmodSync, lstatSync, realpathSync,
  linkSync, mkdirSync, readSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

export class ActivityError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const digest = value => sha256(JSON.stringify(value));
export const validId = value => typeof value === 'string' && value.length > 0;
export const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
const hex = /^[a-f0-9]{64}$/;
const uuid = /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/;
const snapshotName = new RegExp('^snapshot-' + uuid.source + '$');
const stageName = new RegExp('^\\.stage-' + uuid.source + '$');
const commitName = /^commit-([1-9][0-9]{0,15})$/;
const invalidStore = () => new ActivityError('store-corrupt', 'History store has invalid or damaged state.');
const unsafeRoot = () => new ActivityError('store-root-unsafe', 'History root must be a canonical directory owned by the current user with mode 0700.');
const busy = () => new ActivityError('store-busy', 'History changed concurrently. Retry from the latest revision.');

function io(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ActivityError) throw error;
    throw new ActivityError('store-unavailable', 'History store operation failed.');
  }
}

const mode = stat => stat.mode & 0o7777;
const owned = stat => stat.uid === process.getuid();

function directory(path, create, unsafe = invalidStore) {
  if (create) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || !owned(stat) || mode(stat) !== 0o700 || realpathSync(path) !== path) throw unsafe();
  return true;
}

function dataFile(stat) {
  return stat.isFile() && owned(stat) && mode(stat) === 0o600;
}

function read(path, maxBytes) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!dataFile(stat)) throw invalidStore();
    // The committed prefix is bounded even when stray bytes follow it.
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes));
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, size);
      if (!count) break;
      size += count;
    }
    return { bytes: buffer.subarray(0, size), size: stat.size };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.code === 'ELOOP') throw invalidStore();
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function scopedFile(root, path) {
  if (!path.startsWith(root + sep)) throw invalidStore();
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!dataFile(stat) || realpathSync(path) !== path) throw invalidStore();
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function removeFile(root, path) {
  try {
    if (!scopedFile(root, path)) return false;
    unlinkSync(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function stageFile(root, directory, data) {
  const path = join(directory, '.stage-' + randomUUID());
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    removeFile(root, path);
    throw error;
  }
  return path;
}

function publish(root, directory, name, data) {
  const staging = stageFile(root, directory, data);
  let linked = false;
  try {
    linkSync(staging, join(directory, name));
    linked = true;
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    try { removeFile(root, staging); } catch (error) {
      // Keep a successful publication readable if unlinking its staging name failed.
      if (!linked) throw error;
    }
  }
}

const empty = () => ({
  revision: 0, stamp: null, lastLoomSeq: 0, records: [], seen: {}, turns: [], turnCount: 0,
  cursor: { byteOffset: 0, line: 0 }, recognized: 0, malformedLines: 0, unrecognizedLines: 0, pruned: 0,
});

function commits(path) {
  return readdirSync(path).flatMap(name => {
    const match = commitName.exec(name);
    if (!match) return [];
    const revision = Number(match[1]);
    if (!Number.isSafeInteger(revision)) throw invalidStore();
    return [revision];
  }).sort((a, b) => a - b);
}

function readMarker(path, maxBytes) {
  const value = read(path, maxBytes);
  if (!value) return null;
  if (value.size !== value.bytes.length) throw invalidStore();
  return value.bytes.toString('utf8');
}

function marker(path, revision) {
  const name = readMarker(join(path, 'commit-' + revision), 80);
  if (!snapshotName.test(name ?? '')) throw invalidStore();
  return name;
}

function readState(path, projectKey, sessionKey, maxBytes) {
  if (!directory(path, false)) return empty();
  for (let attempt = 0; attempt < 3; attempt++) {
    const revision = commits(path).at(-1);
    if (revision === undefined) return empty();
    const payload = read(join(path, marker(path, revision)), maxBytes);
    if (!payload && commits(path).at(-1) > revision) continue;
    if (!payload) throw invalidStore();
    const { bytes, size } = payload;
    const newline = bytes.indexOf(10, 65);
    const end = newline < 0 ? bytes.length : newline;
    const checksum = bytes.subarray(0, 64).toString('ascii');
    const body = bytes.subarray(65, end);
    if (bytes[64] !== 10 || !hex.test(checksum) || sha256(body) !== checksum) throw invalidStore();
    let state;
    try { state = JSON.parse(body); } catch { throw invalidStore(); }
    if (state?.version !== 1 || state.projectKey !== projectKey || state.sessionKey !== sessionKey ||
        state.revision !== revision || !Number.isSafeInteger(state.lastLoomSeq) || !Array.isArray(state.records) ||
        !Array.isArray(state.turns) || !state.cursor || !state.seen) throw invalidStore();
    return { ...state, stamp: checksum, recoveredTail: newline < 0 || size > newline + 1 };
  }
  throw busy();
}

const projectMismatch = () => new ActivityError('project-mismatch', 'History store is bound to another project.');

export const projectKeyOf = projectId => digest(['project', projectId]);
export const sessionKeyOf = (projectKey, sessionId) => digest(['session', projectKey, sessionId]);

export function openStore(root, projectId, maxBytes) {
  if (!validId(root) || !isAbsolute(root) || !validId(projectId)) {
    throw new ActivityError('invalid-options', 'Provide an absolute history store root and a project binding.');
  }
  const normalized = resolve(root);
  if (root !== normalized && root !== normalized + sep) throw unsafeRoot();
  root = normalized;
  if (root === dirname(root)) throw unsafeRoot();
  const projectKey = projectKeyOf(projectId);
  const projectFile = join(root, 'project');

  function boundRoot(create) {
    if (!directory(root, false, unsafeRoot)) {
      const parent = dirname(root);
      if (realpathSync(parent) !== parent) throw unsafeRoot();
      if (!create) return false;
      directory(root, true, unsafeRoot);
      syncDirectory(parent);
    }
    let binding = readMarker(projectFile, 64);
    if (binding === null && create) {
      if (publish(root, root, 'project', projectKey)) syncDirectory(root);
      binding = readMarker(projectFile, 64);
    }
    if (binding === null && !create) return false;
    if (binding !== projectKey) throw projectMismatch();
    return true;
  }

  // Validate a supplied root even before the first call and recheck it during each operation.
  io(() => boundRoot(false));

  function sessionPath(session, create) {
    if (session?.projectId !== projectId) throw projectMismatch();
    if (!validId(session.id)) throw new ActivityError('invalid-session', 'Provide a session id.');
    if (!boundRoot(create)) return null;
    const key = sessionKeyOf(projectKey, session.id);
    return { path: join(root, key), key };
  }

  function obsoleteFiles(path, revision) {
    const paths = [];
    for (const old of commits(path)) {
      if (old >= revision) break;
      const file = join(path, marker(path, old));
      if (scopedFile(root, file)) paths.push(file);
    }
    return paths;
  }

  return {
    read(session) {
      return io(() => {
        const entry = sessionPath(session, false);
        return entry ? readState(entry.path, projectKey, entry.key, maxBytes) : empty();
      });
    },
    commit(session, previous, changes) {
      return io(() => {
        const { path, key } = sessionPath(session, true);
        directory(path, true);
        syncDirectory(root);
        const revision = previous.revision + 1;
        if (!Number.isSafeInteger(revision)) throw busy();
        const { recoveredTail, stamp, ...state } = { ...previous, ...changes, version: 1, projectKey, sessionKey: key, revision };
        const body = JSON.stringify(state);
        if (Buffer.byteLength(body) + 66 > maxBytes) {
          throw new ActivityError('store-full', 'History exceeds the configured session store limit.');
        }
        // Validate files that will be removed before publication, including the old payload.
        const obsolete = obsoleteFiles(path, revision);
        const name = 'snapshot-' + randomUUID();
        const snapshot = join(path, name);
        const staging = stageFile(root, path, sha256(body) + '\n' + body + '\n');
        let installed = false;
        let published = false;
        try {
          renameSync(staging, snapshot);
          installed = true;
          syncDirectory(path);
          // The permanent marker is an exclusive compare-and-set even after its payload expires.
          if (!publish(root, path, 'commit-' + revision, name)) throw busy();
          published = true;
          syncDirectory(path);
        } finally {
          if (!published) removeFile(root, installed ? snapshot : staging);
        }
        for (const old of obsolete) removeFile(root, old);
        syncDirectory(path);
        return revision;
      });
    },
    sweep(session, revision) {
      return io(() => {
        const entry = sessionPath(session, false);
        if (!entry || !directory(entry.path, false)) return;
        for (const file of obsoleteFiles(entry.path, revision)) removeFile(root, file);
        syncDirectory(entry.path);
      });
    },
    deleteProject(target) {
      if (target !== projectId) throw projectMismatch();
      return io(() => {
        if (!boundRoot(false)) return { deletedFiles: 0 };
        const sessions = [];
        const files = [];
        for (const name of readdirSync(root)) {
          const path = join(root, name);
          if (stageName.test(name)) files.push(path);
          if (!hex.test(name) || !directory(path, false)) continue;
          sessions.push(path);
          for (const entry of readdirSync(path)) {
            if (commitName.test(entry) || snapshotName.test(entry) || stageName.test(entry)) files.push(join(path, entry));
          }
        }
        // Check the full plan before deleting anything. Leave the binding until deletion is finished.
        for (const file of files) scopedFile(root, file);
        let deletedFiles = 0;
        for (const file of files) deletedFiles += Number(removeFile(root, file));
        for (const path of sessions) {
          if (!directory(path, false)) continue;
          syncDirectory(path);
          try { rmdirSync(path); } catch (error) {
            if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
          }
        }
        syncDirectory(root);
        deletedFiles += Number(removeFile(root, projectFile));
        syncDirectory(root);
        return { deletedFiles };
      });
    },
  };
}
