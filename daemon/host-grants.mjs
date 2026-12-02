import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { inDirectory, runtimeDirectory } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { readText, writeState } from './io.mjs';
import { releaseRoot } from './release.mjs';

const defaultTtl = 30 * 60_000;
const renewalWindow = 24 * 60 * 60_000;
export const hostTrustWarning = 'Trusted host tier. Codex runs without a kernel write boundary. Best-effort hooks are not fail-closed for Codex tool paths.';
export const hostUnconfinedWarning = 'Trusted host tier (unconfined). Loom outer Seatbelt write boundary is disabled for all CLIs. Best-effort hooks are not fail-closed.';
export const hostGrantWarning = grant => grant?.unconfined ? hostUnconfinedWarning : hostTrustWarning;
export const hostGrantSelfSignedRole = grant => grant?.selfSignedByRole ?? (grant?.leaderSelfSigned ? 'leader' : undefined);
export const hostGrantRow = (row, grant) => grant?.task === undefined ? row : { ...row, task: grant.task };
// Open legacy task grants keep their authorization even if they still carry TTL and use fields.
const cardGrant = grant => !grant.wave && Boolean(hostGrantSelfSignedRole(grant));
const protectedComponents = new Set([
  'ccp', 'solars', 'solars_test', '.ssh', '.aws', '.codex', '.claude', '.gemini',
  'keychains', 'auth.json', 'credentials.json', '.credentials.json', 'oauth_creds.json', 'antigravity-oauth-token',
]);
const protectedTrees = ['/Users/sun/Code/ccp', '/Users/sun/Code/solars', '/Volumes/Data/solars_test'];

export function canonicalWritePath(path) {
  try { return realpathSync.native(path); }
  catch (error) {
    // A missing leaf is allowed. A dangling link or an unresolved traversal is not.
    const leaf = basename(path);
    if (error.code !== 'ENOENT' || lstatSync(path, { throwIfNoEntry: false }) || leaf === '.' || leaf === '..') throw error;
    return join(canonicalWritePath(dirname(path)), leaf);
  }
}

export function mainWorktrees(source) {
  try {
    const env = { ...process.env };
    for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES']) delete env[key];
    const list = execFileSync('/usr/bin/git', ['--no-optional-locks', 'worktree', 'list', '--porcelain', '-z'], {
      cwd: source, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    });
    return list.split('\0\0').flatMap(record => {
      const [name, ...fields] = record.split('\0');
      return name.startsWith('worktree ') && fields.includes('branch refs/heads/main') ? [name.slice(9)] : [];
    });
  } catch (error) {
    if (error.status === 128) return [];
    throw error;
  }
}

function releaseDirectories(root) {
  try {
    return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
      const path = join(root, entry.name);
      return entry.isDirectory() || entry.isSymbolicLink() && statSync(path, { throwIfNoEntry: false })?.isDirectory() ? [path] : [];
    });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return [];
    throw error;
  }
}

export function protectedHostWriteRoots(project, { source = releaseRoot, homes = new Set([homedir(), userInfo().homedir]) } = {}) {
  const roots = [runtimeDirectory(project), ...protectedTrees, ...mainWorktrees(source)];
  for (const home of homes) {
    roots.push(...['.codex', '.claude', '.gemini', '.ssh', '.aws', 'Library/Keychains', '.loom/accounts', '.local/state/loom/socket-auth']
      .map(entry => join(home, entry)));
    roots.push(...releaseDirectories(join(home, '.loom-cell', 'releases')));
  }
  const { LOOM_CODEX_VAULT_DIR, XDG_STATE_HOME } = process.env;
  if (isAbsolute(LOOM_CODEX_VAULT_DIR ?? '')) roots.push(LOOM_CODEX_VAULT_DIR);
  if (isAbsolute(XDG_STATE_HOME ?? '')) roots.push(join(XDG_STATE_HOME, 'loom', 'socket-auth'));
  const canonical = roots.flatMap(root => {
    try { return [canonicalWritePath(root)]; }
    catch { return []; }
  });
  return [...new Set([...roots, ...canonical])];
}

export function hostWritePaths(project, paths, options) {
  if (!paths.length) return [];
  const protectedRoots = protectedHostWriteRoots(project, options).map(root => root.toLowerCase());
  const protectedWrite = path => {
    const lower = path.toLowerCase();
    return lower.split(/[/\\]/).some(part => protectedComponents.has(part) || /^\.env(?:\.[\w-]+)?$|\.keychain(?:-db)?$/.test(part)) ||
      protectedRoots.some(root => inDirectory(root, lower) || inDirectory(lower, root));
  };
  return [...new Set(paths.map(path => {
    let target;
    try { target = canonicalWritePath(path.replace(/\/+$/, '') || '/'); }
    catch { throw new CommandError('invalid-arguments', 'Host write paths must resolve without dangling links or inaccessible components'); }
    if (protectedWrite(target) || protectedWrite(resolve(path))) {
      throw new CommandError('invalid-arguments', 'Host write paths cannot cover protected locations');
    }
    return target;
  }))];
}

const grantFile = project => join(runtimeDirectory(project), 'host-grants.json');
const readGrants = project => JSON.parse(readText(grantFile(project), '{"grants":[]}'));
const isOpen = (grant, at) => grant.closedAt == null && (cardGrant(grant) || grant.expiresAt > at);
const cardKey = ({ project, task }) => JSON.stringify([project, task]);
const has = (entries, row) => entries?.some(entry => entry.addr === row.addr && entry.task === row.task);
const receiptsFor = (state, id) => state.grants.filter(grant => grant.standingGrantId === id);
const remainingUses = (state, standing) => standing.uses - receiptsFor(state, standing.id).length;

export function cardHostToolAllowed(project, id, addr) {
  try {
    const grant = readGrants(project).grants.find(entry => entry.id === id);
    return Boolean(grant && cardGrant(grant) && grant.closedAt == null &&
      (has(grant.claims, { addr, task: grant.target }) || has(grant.reservations, { addr, task: grant.target })));
  } catch { return false; }
}

function standingDetails(state, project, at) {
  return (state.standing ?? []).filter(grant => grant.project === project).toReversed().map(grant => {
    const receipts = receiptsFor(state, grant.id);
    const remaining = grant.uses - receipts.length;
    const quotaAt = grant.uses < 2 ? grant.issuedAt : receipts[grant.uses - 2]?.issuedAt;
    const renewalAt = Math.min(Math.max(grant.issuedAt, grant.expiresAt - renewalWindow), quotaAt ?? Infinity);
    const renewalDue = isOpen(grant, at) && renewalAt <= at;
    return { ...grant, remaining, renewalAt, renewalDue, recentUses: receipts.slice(-5).reverse()
      .map(({ target, kind, id, issuedAt }) => ({ target, kind, receiptId: id, at: issuedAt })) };
  });
}

export const readStandingHostGrants = (project, at = Date.now()) => standingDetails(readGrants(project), project, at)
  .map(({ renewalAt, ...grant }) => grant);

export function hostGrants(project, { now = Date.now, notify, running = () => false }) {
  const file = grantFile(project);
  const read = () => readGrants(project);
  const save = state => writeState(file, JSON.stringify(state) + '\n');
  const matches = (grant, row) => grant.project === row.project && (grant.wave ? row.wave : row.task) === grant.target;
  const publicGrant = ({ claims, reservations, closedTasks, expiresAt, uses, ...grant }) => cardGrant(grant) ? grant :
    { ...grant, expiresAt, uses, remaining: uses - claims.length };
  const checkCard = (state, row) => {
    if (state.closedCards?.[cardKey(row)] !== undefined) throw new CommandError('host-grant-expired', 'Host grant expired or card ended');
  };
  const usable = (grant, row) => grant && matches(grant, row) && isOpen(grant, now()) &&
    !Object.hasOwn(grant.closedTasks, row.task);

  function expiry(issuedAt, ttlMs) {
    const expiresAt = issuedAt + ttlMs;
    if (!Number.isSafeInteger(expiresAt) || !Number.isFinite(new Date(expiresAt).getTime())) {
      throw new CommandError('invalid-arguments', 'Host grant expiry is outside the supported range');
    }
    return expiresAt;
  }

  function issue(state, name, { target, wave, reason, ttlMs, uses, write, unconfined, standingGrantId, kind, selfSignedByRole }, issuedBy, issuedAt = now()) {
    if (!wave) checkCard(state, { project: name, task: target });
    if (wave && selfSignedByRole) throw new CommandError('invalid-arguments', 'Self-signed host grants require a task card');
    const card = Boolean(selfSignedByRole);
    const previous = state.grants.findLast(grant => grant.project === name && grant.wave === wave &&
      grant.target === target && cardGrant(grant) === card && isOpen(grant, issuedAt));
    if (previous && !card) {
      previous.closedAt = issuedAt;
      previous.closeReason = 'replaced';
    }
    const paths = [...(card ? previous?.write ?? [] : []), ...write];
    const grant = { id: randomUUID(), project: name, target, wave, reason, tier: 'host', issuedBy, issuedAt,
      ...(standingGrantId && { standingGrantId, kind }), ...(selfSignedByRole && { selfSignedByRole }),
      ...(selfSignedByRole === 'leader' && { leaderSelfSigned: true }),
      ...(!card && { expiresAt: expiry(issuedAt, ttlMs ?? defaultTtl), uses }),
      write: hostWritePaths(project, paths), ...(unconfined && { unconfined: true }), claims: [], closedTasks: {} };
    state.grants.push(grant);
    return grant;
  }

  const scopedStanding = (state, id) => state.standing?.find(grant => grant.project === project && grant.id === id);
  const receiptFor = (state, target) => state.grants.find(grant => grant.standingGrantId && grant.target === target);
  const manualConflict = (state, name, target, at) => state.grants.some(grant => !grant.standingGrantId && !grant.wave &&
    grant.project === name && grant.target === target && isOpen(grant, at));
  const fullTestInUse = (state, at) => state.grants.find(grant => grant.standingGrantId && grant.kind === 'full-test' &&
    (isOpen(grant, at) || [...grant.claims, ...(grant.reservations ?? [])].some(({ addr }) => running(addr))));
  const available = (state, grant, kind, at) => grant && grant.project === project && grant.kinds.includes(kind) &&
    isOpen(grant, at) && remainingUses(state, grant) > 0;

  function redeem(state, standing, { name, target, kind, reason, ttlMs, issuedBy }, at) {
    return issue(state, name, { target, wave: false, reason, write: [], unconfined: true, uses: 1,
      standingGrantId: standing.id, kind, ttlMs: Math.min(ttlMs ?? defaultTtl, standing.expiresAt - at) }, issuedBy, at);
  }

  function advanceQueue(state, at) {
    const queue = state.fullTestQueue;
    if (!queue?.length || fullTestInUse(state, at)) return false;
    while (queue.length) {
      const next = queue.shift();
      const standing = scopedStanding(state, next.standingGrantId);
      if (available(state, standing, next.kind, at) &&
          state.closedCards?.[cardKey({ project: next.name, task: next.target })] === undefined &&
          !receiptFor(state, next.target) && !manualConflict(state, next.name, next.target, at)) {
        redeem(state, standing, next, at);
        break;
      }
    }
    return true;
  }

  const renew = reason => new CommandError('host-standing-unavailable', `${reason}。请向 Super 申请续签。`);

  function publish(grant) {
    const scope = `${grant.wave ? 'wave' : 'task'} ${grant.target}`;
    const label = grant.unconfined ? 'Host (unconfined)' : 'Host';
    const warning = hostGrantWarning(grant);
    const role = hostGrantSelfSignedRole(grant);
    const issuer = role ? ` · self-signed by ${role === 'auditor' ? 'Auditor' : 'Leader'} ${grant.issuedBy}` : '';
    const writes = role && grant.write.length ? ` · write ${grant.write.join(', ')}` : '';
    const card = cardGrant(grant);
    const lifetime = card ? 'until the card ends' : `${grant.uses} use(s) · expires ${new Date(grant.expiresAt).toISOString()}`;
    const event = (suffix, type, at, text, fields = {}) => ({ id: `${grant.id}:${suffix}`, type, grantId: grant.id,
      project: grant.project, at, text, ...(grant.unconfined && { unconfined: true }),
      ...(grant.standingGrantId && { standingGrantId: grant.standingGrantId, logOnly: true }), ...fields });
    notify(event('granted', 'host-tier-grant', grant.issuedAt,
      `${label} grant for ${scope}${issuer}${writes} · ${lifetime} · ${grant.reason}. ${warning}`,
      { grant: { ...publicGrant(grant), ...(!card && { remaining: grant.uses }) } }),
    ...grant.claims.map(({ addr, at, task }, i) => event(addr, 'host-tier-used', at,
      `${label} use for ${task}${card ? '' : ` · ${grant.uses - i - 1} of ${grant.uses} remaining`}`, { addr })),
    ...(grant.wave ? Object.entries(grant.closedTasks) : []).map(([task, at]) => event(`closed-${task}`, 'host-tier-expired', at,
      `${label} access expired for task ${task} · card ended`)),
    ...(grant.closedAt != null ? [event('expired', 'host-tier-expired', grant.closedAt, `${label} grant for ${scope} expired · ${grant.closeReason}`)] : []));
  }

  function unavailable(grant, row, code, reason) {
    const label = grant.unconfined ? 'Host (unconfined)' : 'Host';
    notify({ id: `${grant.id}:refused:${code}:${row.task}`, type: 'host-tier-refused', project: row.project,
      grantId: grant.id, ...(grant.unconfined && { unconfined: true }),
      ...(grant.standingGrantId && { standingGrantId: grant.standingGrantId, logOnly: true }), at: now(), text: `${label} launch refused for ${row.task} · ${reason}` });
    throw new CommandError(code, reason);
  }

  function eligible(grant, row, policyWave) {
    if (!grant || !matches(grant, row)) throw new CommandError('host-grant-required', `No host grant for ${row.task} or ${row.wave}`);
    if (grant.issuedBy === 'policy' && !policyWave) unavailable(grant, row, 'host-grant-expired', 'Host wave authorization was removed');
    if (!usable(grant, row)) {
      unavailable(grant, row, 'host-grant-expired', 'Host grant expired or card ended');
    }
    if (!cardGrant(grant) && grant.claims.length + (grant.reservations?.length ?? 0) >= grant.uses &&
        !has(grant.claims, row) && !has(grant.reservations, row)) {
      unavailable(grant, row, 'host-grant-exhausted', 'Host grant has no remaining uses');
    }
    return grant;
  }

  const binding = grant => {
    const { id, expiresAt, write, unconfined, standingGrantId, kind } = grant;
    return { id, write, ...(cardGrant(grant) ? { cardScoped: true, task: grant.target } : { expiresAt }),
      ...(unconfined && { unconfined: true }), ...(standingGrantId && { standingGrantId, kind }) };
  };
  return {
    grant(name, spec, issuedBy) {
      const state = read();
      const grant = issue(state, name, spec, issuedBy);
      save(state);
      for (const entry of state.grants) publish(entry);
      return publicGrant(grant);
    },
    standing({ project: requested, kinds, ttlMs, reason, uses }, issuedBy) {
      if (requested !== project) throw new CommandError('forbidden', 'Issue the standing grant in its own project.');
      const state = read();
      const issuedAt = now();
      const grant = { id: randomUUID(), standing: true, tier: 'host', project, kinds, uses, reason,
        issuedBy, issuedAt, expiresAt: expiry(issuedAt, ttlMs) };
      (state.standing ??= []).push(grant);
      save(state);
      return { ...grant, remaining: uses };
    },
    revoke({ project: requested, revoke: id }, revokedBy) {
      if (requested !== undefined && requested !== project) throw new CommandError('forbidden', 'Revoke the standing grant in its own project.');
      const state = read();
      const standing = scopedStanding(state, id);
      if (!standing) throw new CommandError('not-found', 'No standing grant for this project.');
      if (standing.closedAt == null) {
        const at = now();
        Object.assign(standing, { closedAt: at, revokedBy });
        const receipts = receiptsFor(state, id).filter(grant => isOpen(grant, at));
        for (const grant of receipts) Object.assign(grant, { closedAt: at, closeReason: 'standing-revoked' });
        if (state.fullTestQueue) state.fullTestQueue = state.fullTestQueue.filter(entry => entry.standingGrantId !== id);
        save(state);
        for (const grant of receipts) publish(grant);
      }
      return { id, revokedAt: standing.closedAt };
    },
    selfSign(name, { target, kind, reason, ttlMs, project: requested }, issuedBy) {
      if (requested !== undefined && requested !== project) throw renew('常设授权仅适用于本项目');
      const state = read();
      checkCard(state, { project: name, task: target });
      const at = now();
      const existing = receiptFor(state, target);
      if (existing) {
        const standing = scopedStanding(state, existing.standingGrantId);
        if (existing.kind !== kind || existing.project !== name || !standing || !isOpen(standing, at)) {
          throw renew('该卡已有不同用途或已停止的常设授权回执');
        }
        return { grant: publicGrant(existing) };
      }
      const queue = state.fullTestQueue ??= [];
      const pendingAt = queue.findIndex(entry => entry.target === target);
      const pending = queue[pendingAt];
      const booked = pending && scopedStanding(state, pending.standingGrantId);
      if (pending && (pending.kind !== kind || pending.name !== name)) {
        throw renew('该卡正在排队，不能变更用途或项目');
      }
      const keepPlace = available(state, booked, kind, at);
      const standing = keepPlace ? booked : state.standing?.findLast(grant => available(state, grant, kind, at));
      if (!standing) {
        throw renew('没有覆盖该卡用途的可用常设授权');
      }
      if (manualConflict(state, name, target, at)) throw new CommandError('host-grant-conflict', 'A separate host grant already covers this card.');
      const spec = { name, target, kind, reason, ttlMs, issuedBy, standingGrantId: standing.id };
      if (kind === 'full-test') {
        if (!keepPlace) {
          if (pending) queue.splice(pendingAt, 1);
          queue.push(spec);
        }
        if (advanceQueue(state, at) || !keepPlace) save(state);
        const grant = receiptFor(state, target);
        if (grant) {
          publish(grant);
          return { grant: publicGrant(grant) };
        }
        const active = fullTestInUse(state, at);
        const ahead = queue.slice(0, queue.findIndex(entry => entry.target === target));
        const waitMs = Math.max(1, (active?.expiresAt ?? at) - at) + ahead.reduce((wait, entry) => {
          const grant = scopedStanding(state, entry.standingGrantId);
          return available(state, grant, entry.kind, at) ? wait + Math.min(entry.ttlMs ?? defaultTtl, grant.expiresAt - at) : wait;
        }, 0);
        return { queued: { target, waitMs } };
      }
      const grant = redeem(state, standing, spec, at);
      save(state);
      publish(grant);
      return { grant: publicGrant(grant) };
    },
    standingStatus: () => readStandingHostGrants(project, now()),
    renewals: at => standingDetails(read(), project, at).filter(({ renewalAt, expiresAt, closedAt }) =>
      renewalAt <= Math.min(at, expiresAt, closedAt ?? Infinity)),
    prepare(row, policyWave, { cardOnly = false } = {}) {
      const state = read();
      checkCard(state, row);
      const matching = state.grants.filter(grant => matches(grant, row) && (!cardOnly || !grant.wave));
      let grant = matching.findLast(grant => !grant.wave) ?? matching.findLast(grant => grant.wave);
      if (!grant && policyWave && !cardOnly) {
        grant = issue(state, row.project, { target: row.wave, wave: true, reason: 'Named wave pre-authorized in project policy',
          uses: 1, write: [] }, 'policy');
        save(state);
      }
      return binding(eligible(grant, row, policyWave));
    },
    reserve(row, policyWave, id) {
      const state = read();
      const grant = eligible(state.grants.find(grant => grant.id === id), row, policyWave);
      if (has(grant.claims, row) || has(grant.reservations, row)) return;
      (grant.reservations ??= []).push({ addr: row.addr, task: row.task });
      save(state);
    },
    claim(row, policyWave, id) {
      const state = read();
      const grant = eligible(state.grants.find(grant => grant.id === id), row, policyWave);
      if (!has(grant.claims, row)) {
        if (!has(grant.reservations, row)) throw new CommandError('host-grant-required', 'Host launch has no reservation');
        grant.reservations = grant.reservations.filter(entry => entry.addr !== row.addr);
        grant.claims.push({ addr: row.addr, task: row.task, at: now() });
        save(state);
      }
      publish(grant);
      return binding(grant);
    },
    release(row, id) {
      const state = read();
      const grant = state.grants.find(grant => grant.id === id);
      if (!grant || !matches(grant, row) || !has(grant.reservations, row)) return;
      grant.reservations = grant.reservations.filter(entry => entry.addr !== row.addr);
      save(state);
    },
    permitted(row, id) {
      const grant = read().grants.find(grant => grant.id === id);
      return Boolean(usable(grant, row) && (has(grant.reservations, row) || has(grant.claims, row)));
    },
    active(row, id) {
      const grant = read().grants.find(grant => grant.id === id);
      return Boolean(usable(grant, row) && has(grant.claims, row));
    },
    resume(row, id) {
      const { grants } = read();
      const previous = grants.find(grant => grant.id === id);
      if (!usable(previous, row) || !has(previous.claims, row)) {
        throw new CommandError('host-grant-expired', `Host grant for ${row.addr} is expired or closed`);
      }
      if (!cardGrant(previous)) return;
      return binding(grants.findLast(grant => cardGrant(grant) && usable(grant, row)));
    },
    closeCards(cards) {
      if (!cards.length) return;
      const state = read();
      const closedCards = state.closedCards ??= {};
      const changed = new Set();
      let recorded = false;
      for (const { row, at, reason = 'card-ended' } of cards) {
        const key = cardKey(row);
        if (Object.hasOwn(closedCards, key)) continue;
        closedCards[key] = at;
        recorded = true;
        for (const grant of state.grants) {
          if (grant.closedAt != null || !matches(grant, row)) continue;
          Object.defineProperty(grant.closedTasks, row.task, { value: at, enumerable: true, configurable: true });
          if (!grant.wave) Object.assign(grant, { closedAt: at, closeReason: reason });
          changed.add(grant);
        }
      }
      if (!recorded) return;
      if (state.fullTestQueue) state.fullTestQueue = state.fullTestQueue.filter(entry =>
        !Object.hasOwn(closedCards, cardKey({ project: entry.name, task: entry.target })));
      save(state);
      for (const grant of changed) publish(grant);
    },
    sweep() {
      const state = read();
      const at = now();
      const expired = state.grants.filter(grant => grant.closedAt == null && !cardGrant(grant) && grant.expiresAt <= at);
      for (const grant of expired) {
        grant.closedAt = at;
        grant.closeReason = 'time-limit';
      }
      const advanced = advanceQueue(state, at);
      if (expired.length || advanced) save(state);
      for (const grant of state.grants) publish(grant);
    },
  };
}
