import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { classifySensitive } from './lib/classifier.mjs';
import { MemoryError, validateMemoryCommand } from './lib/commands.mjs';
import { readText, writeState } from './lib/state-file.mjs';
import { createIndexQuery } from './memory/index-query.mjs';
import { createProjectLibrary } from './memory/project.mjs';
import { deliveryMemoryReminder, memoryStartupPrompt } from './memory/prompts.mjs';
import { createMemoryStore } from './memory/store.mjs';
import { sanitizeEntry } from './memory/sanitize.mjs';
import { collectMemoryEvents } from './organizer/memory-events.mjs';
import { createMemoryExtractor } from './organizer/memory-extractor.mjs';
import { extractorMetrics } from './organizer/memory-extractor-state.mjs';
import { proposalEvidencePath } from './organizer/memory-proposals.mjs';

const hasText = value => typeof value === 'string' && value.trim() !== '';
const roles = new Set(['super', 'auditor', 'leader', 'worker', 'reviewer']);
const invalid = () => new MemoryError('invalid-arguments', 'Invalid memory arguments');
const forbidden = () => new MemoryError('forbidden', 'Memory access is forbidden');
const unavailable = () => new MemoryError('unavailable', 'Memory storage is unavailable');

function identity(binding) {
  if (!hasText(binding?.sessionId) || !hasText(binding.principal) || !roles.has(binding.role)) throw forbidden();
  const { project, dependencies, attachments, ancestors } = binding;
  if (project != null && !hasText(project) || [dependencies, attachments, ancestors].some(
    value => value !== undefined && !Array.isArray(value))) throw invalid();
  try { return structuredClone(binding); } catch { throw invalid(); }
}

function assertDirectory(path) {
  const location = lstatSync(path, { throwIfNoEntry: false });
  if (location && !location.isDirectory()) throw new MemoryError('invalid-storage', 'Expected a real storage directory');
  return path;
}

function assertOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw invalid();
  return options;
}

export function createMemory(options) {
  const {
    storageDir, legacyStorageDir, project, now = Date.now, evidence = {}, permissions = {}, extractors = {},
    sensitive, replacement, getObservations, readRaw, report = () => {},
    enqueueReview, receiptTtlMs, staleDays, allocateId = () => 'memory-' + randomUUID(),
  } = assertOptions(options);
  if (!hasText(storageDir) || !isAbsolute(storageDir) || !hasText(project) ||
      legacyStorageDir !== undefined && (!hasText(legacyStorageDir) || !isAbsolute(legacyStorageDir)) ||
      typeof now !== 'function' || typeof report !== 'function' ||
      [permissions, extractors, evidence].some(value => !value || typeof value !== 'object' || Array.isArray(value)) ||
      [enqueueReview, getObservations, readRaw, permissions.canRead, permissions.canWrite, extractors.turn, extractors.stage,
        evidence.realpath, evidence.hasCommit, evidence.hasHist, evidence.hasObject, evidence.hasName, evidence.hasSource]
        .some(value => value !== undefined && typeof value !== 'function') ||
      typeof allocateId !== 'function' || sensitive != null && typeof sensitive !== 'function' ||
      replacement !== undefined && typeof replacement !== 'string' ||
      evidence.root !== undefined && (!hasText(evidence.root) || !isAbsolute(evidence.root))) throw invalid();
  const classifier = sensitive == null ? (sensitive === null ? null : classifySensitive) : text => {
    const extra = sensitive(text);
    if (extra?.reliable !== true || !Array.isArray(extra.spans)) return extra;
    return { reliable: true, spans: [...classifySensitive(text).spans, ...extra.spans] };
  };

  const directory = assertDirectory(resolve(storageDir));
  const legacyDir = assertDirectory(legacyStorageDir ?? join(directory, 'legacy'));
  const statePath = join(directory, 'memory-v1.json');
  const proofPaths = new Set(Object.values(proposalEvidencePath));
  const projectLibrary = createProjectLibrary({
    storageDir: legacyDir, now, classifySensitive: classifier, replacement,
    evidence: { ...evidence, hasSource: path => proofPaths.has(path) || evidence.hasSource?.(path) === true },
  });
  function readState() {
    assertDirectory(directory);
    try {
      const state = JSON.parse(readText(statePath, 'null'));
      if (state !== null && (typeof state !== 'object' || Array.isArray(state))) throw unavailable();
      return state;
    } catch { throw unavailable(); }
  }

  const store = createMemoryStore({
    now, classifySensitive: classifier, replacement, eventProject: project, receiptTtlMs, staleDays,
    canRead: permissions.canRead, canWrite: permissions.canWrite, readRaw, getObservations, evidence: { realpath, ...evidence },
    allocateId, readState,
    commitState(state) {
      assertDirectory(directory);
      try { writeState(statePath, JSON.stringify(state) + '\n'); } catch { throw unavailable(); }
    },
  });
  const query = createIndexQuery({ access: store.access });
  const organizer = createMemoryExtractor({ project, storageDir: directory, store, projectLibrary,
    evidenceRoot: evidence.root, now, report, enqueueReview, extractors, canWrite: permissions.canWrite,
    classifySensitive: classifier ?? undefined });
  let importing = Promise.resolve();

  async function guard(action, binding, args) {
    const actor = identity(binding);
    if (actor.role === 'worker' && action !== 'show') throw forbidden();
    const request = { ...assertOptions(args), action };
    validateMemoryCommand(request);
    if (action === 'show') return store.access.show(actor, request.target, { project: args.project });
    if (action === 'search') return store.access.search(actor, { ...args, query: request.target });
    const entry = request.entry && { ...request.entry,
      project: Object.hasOwn(request.entry, 'project') ? request.entry.project : actor.project };
    const result = await store.write(actor, { op: action === 'invalidate' ? 'forget' : 'put', id: request.target,
      requestId: request.requestId, expectedRevision: request.expectedRevision, entry });
    const message = result.code === 'forbidden' && actor.role === 'auditor' &&
      entry?.project === actor.project && entry.layer === 'shared' && entry.kind === 'lesson'
      ? 'Auditor 可写本项目裁决和偏好。项目经验由 Leader 写入，请通过证据卡或交接提交。'
      : result.error;
    verifyResult(result, message);
    return { item: result.item, receipt: result.receipt };
  }

  function verifyResult(result, message = result.error) {
    if (result.ok) return result;
    const error = new MemoryError(result.code, message);
    if (Object.hasOwn(result, 'currentRevision')) error.currentRevision = result.currentRevision;
    throw error;
  }

  async function write(binding, options) {
    const { op = 'put', ...request } = assertOptions(options);
    if (op === 'put') return guard('write', binding, { expectedRevision: null, ...request });
    const actor = identity(binding);
    if (['grant', 'revoke'].includes(op)) {
      if (actor.role !== 'super' || permissions.canWrite?.(actor, { op, ...request }) === false) throw forbidden();
      if (op === 'revoke') return verifyResult(await store.access.revoke(actor, request.id));
      if (!classifier) throw new MemoryError('classifier-missing', 'Memory sensitivity classifier is required');
      const sanitized = verifyResult(sanitizeEntry({ reason: request.reason }, { classifySensitive: classifier, replacement }));
      return verifyResult(await store.access.grant(actor, { ...request, ...sanitized.entry }));
    }
    if (!['propose', 'promote', 'merge', 'reject', 'return', 'import_rulings'].includes(op)) throw invalid();
    return verifyResult(await store.write(actor, { ...request, op }));
  }

  async function index(binding, options = {}) {
    const actor = identity(binding);
    const { startup = false, ...filters } = assertOptions(options);
    return startup ? query.index(actor, filters) : store.access.index(actor, filters);
  }

  async function rebuild(binding, options = {}) {
    const actor = identity(binding);
    assertOptions(options);
    if (actor.project !== project || !['auditor', 'leader', 'super'].includes(actor.role) ||
        permissions.canWrite?.(actor, { op: 'rebuild' }) === false) throw forbidden();
    await store.rebuildIndex();
    projectLibrary.syncMemoryIndex();
    return index(actor, options);
  }

  async function recall(binding, request = {}) {
    const actor = identity(binding);
    const { mode = 'search', id, ...filters } = assertOptions(request);
    switch (mode) {
      case 'search':
        return guard('search', actor, { ...filters, target: filters.query });
      case 'show':
        return guard('show', actor, { target: id, project: filters.project });
      case 'startup': {
        const { launchOnly = false, ...indexFilters } = filters;
        const result = await (launchOnly ? launchQuery : query).index(actor, indexFilters);
        return { ...result, prompt: memoryStartupPrompt(actor.role, result.rows.length ? result.text : '') };
      }
      case 'publication-cursor':
        return store.access.publicationCursor();
      case 'retry-publications':
        return store.access.canRetryPublications(actor, filters.rows);
      case 'legacy-startup':
        if (actor.project !== project) return '';
        if (actor.role === 'worker') return projectLibrary.workerMemoryPrompt(filters.card ?? '');
        if (['leader', 'auditor'].includes(actor.role)) return projectLibrary.projectMemoryPrompt(filters);
        return '';
      case 'reminder':
        return deliveryMemoryReminder({ ...filters, role: actor.role });
      case 'attachments':
        return store.access.attachments(actor, filters);
      case 'delta':
        return store.access.delta(actor, filters);
      case 'history':
        return store.access.hist(actor, filters);
      default:
        throw invalid();
    }
  }

  const launchQuery = createIndexQuery({ access: store.access, maxTokens: Infinity });

  function extract(input = {}) {
    const { rows = [], messages = [], events = [], initialBoundaries = [], readTurns = () => [], ledger,
      config = { model: 'memory-extractor' } } = assertOptions(input);
    if (![rows, messages, events, initialBoundaries].every(Array.isArray) || typeof readTurns !== 'function' ||
        ledger !== undefined && typeof ledger !== 'string' || config !== null && !hasText(config?.model)) {
      throw invalid();
    }
    const run = importing.then(async () => {
      assertDirectory(directory);
      assertDirectory(legacyDir);
      if (config && (extractors.turn || extractors.stage) && !classifier) {
        throw new MemoryError('classifier-missing', 'Memory sensitivity classifier is required');
      }
      await store.maintain();
      if (ledger !== undefined) verifyResult(await store.syncLedger(ledger));
      const explicit = collectMemoryEvents(project, { rows, readTurns, report, now, classifySensitive: classifier, replacement });
      await explicit.collect(row => identity({ ...row.binding, sessionId: row.addr, role: row.role, project: row.project }),
        store.recordEvent);
      await organizer.tick({ config, rows, messages, events, readTurns, initialBoundaries });
      return extractorMetrics(directory, now());
    });
    importing = run.catch(() => {});
    return run;
  }

  return Object.freeze({
    write,
    update: (binding, id, options) => guard('update', binding, { ...assertOptions(options), target: id }),
    invalidate: (binding, id, options) => guard('invalidate', binding, { ...assertOptions(options), target: id }),
    get: (binding, id) => guard('show', binding, { target: id }),
    list: (binding, options) => index(binding, options),
    search: (binding, query, options) => guard('search', binding, { ...options, target: query }),
    recall,
    index,
    rebuild,
    extract,
    async shutdown() {
      await organizer.shutdown();
      await importing;
    },
    proposals(binding, options) {
      const { strictScope = false, ...args } = assertOptions(options);
      return organizer.handle(strictScope ? 'memory-review' : 'memory-proposals', args, identity(binding));
    },
  });
}
