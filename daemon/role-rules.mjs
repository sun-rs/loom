import { dirname, join } from 'node:path';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { historyReader } from '../cli/history.mjs';
import { timestamp } from '../cli/turns.mjs';
import { numberedRulings } from '../lib/agent-memory/lib/rulings.mjs';
import { deliveryFailed, payloadDigest } from '../inbox/message.mjs';
import { roleCore, roleSkillVersion } from '../lib/role-skill.mjs';
import { clipTokens } from '../lib/agent-memory/lib/token-budget.mjs';
import { ledgerRulings } from '../lib/agent-memory/memory/ledger.mjs';
import { readText } from './io.mjs';
import { nativeCompaction } from './worker-retention.mjs';

const maxInputSinceReceipt = 150_000;
const ruleFormat = 1;
const version = parts => payloadDigest(JSON.stringify(parts)).slice(0, 16);
const eventTime = event => event.at ?? event.receivedAt;
const compactionKey = event => event.eventId ?? String(eventTime(event));

function ledgerMetadata(source) {
  const metadata = new Map();
  let current;
  for (const line of source.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(?:(?:裁决\s*|ruling\s+|R))?(\d+)(?=\W|$)/i.exec(line);
    if (heading) {
      current = { scope: [], supersedes: [] };
      metadata.set(heading[1], current);
    } else if (/^#/.test(line)) current = undefined;
    if (!current) continue;
    const scope = /^\s*[-*]?\s*(?:scope|作用域)\s*[:：]\s*(.*)$/i.exec(line);
    const supersedes = /^\s*[-*]?\s*(?:supersedes|取代)\s*[:：]?\s*(.*)$/i.exec(line);
    if (scope) current.scope.push(...scope[1].split(/[\s,，]+/).filter(Boolean));
    if (supersedes) current.supersedes.push(...Array.from(supersedes[1].matchAll(/\bR?(\d+)\b/gi), match => match[1]));
  }
  return metadata;
}

function scopedRulings(source, metadata, context, role) {
  const inScope = numberedRulings(source, { continuations: true }).flatMap(entry => {
    const { scope = [], supersedes = [] } = metadata.get(entry.number) ?? {};
    const active = { phase: context.phase, goal: context.goal, role };
    return scope.every(part => {
      const [key, value] = part.split('=');
      return part === '*' || part === 'project' || Boolean(value && active[key] === value);
    }) ? [{ ...entry, scope, supersedes }] : [];
  });
  const replaced = new Set(inScope.flatMap(entry => entry.supersedes));
  return inScope.filter(entry => !replaced.has(entry.number));
}

function fileStamp(path) {
  const file = path && statSync(path, { throwIfNoEntry: false });
  return file && `${path}:${file.mtimeMs}:${file.size}`;
}

export function createRoleRules(project, { deliveries, scope, events, report }) {
  const ledger = join(project, '.project', 'rulings.md');
  const inputCache = new Map();
  let parsed;
  function rulingLedger() {
    const stamp = fileStamp(ledger);
    if (parsed?.stamp !== stamp || !parsed) {
      let source = '';
      if (stamp && lstatSync(ledger, { throwIfNoEntry: false })?.isFile() &&
          realpathSync(dirname(ledger)) === dirname(ledger)) source = readText(ledger, '');
      const metadata = ledgerMetadata(source);
      const scopedIds = new Set(ledgerRulings(project, source).filter(entry => {
        const number = /^R(\d+)\b/i.exec(entry.title)?.[1];
        const fields = metadata.get(number);
        return fields?.scope.length || fields?.supersedes.length;
      }).map(entry => entry.id));
      parsed = { stamp, source, metadata, scopedIds, contexts: new Map() };
    }
    return parsed;
  }

  function rules(row) {
    const context = scope(row.project);
    const parsed = rulingLedger();
    const scopeKey = JSON.stringify([context.phase, context.goal, row.role]);
    if (!parsed.contexts.has(scopeKey)) parsed.contexts.set(scopeKey, scopedRulings(parsed.source, parsed.metadata, context, row.role));
    const entries = parsed.contexts.get(scopeKey);
    const core = roleCore(row.role);
    return { core, entries, ruleVersion: version([ruleFormat, roleSkillVersion, row.role, core]),
      rulingsVersion: version([ruleFormat, entries]) };
  }

  function inputSince(row, native, at) {
    const stamp = fileStamp(row.transcriptPath);
    let evidence = inputCache.get(row.addr);
    if (!evidence || evidence.stamp !== stamp || evidence.last !== native.at(-1)?.eventId) {
      const samples = [];
      try {
        const { items } = historyReader(project).sessionHistory(row);
        for (const { turn } of items.filter(item => !item.journalOnly)) {
          if (turn.calls?.length) {
            samples.push(...turn.calls.map(call => [timestamp(call.timestamp ?? turn.startedAt), call.inputTokens]));
          } else samples.push([timestamp(turn.startedAt), turn.usage?.inputTokens]);
        }
      } catch (error) { report(`Rule usage ${row.addr}: ${error.message}`); }
      // Provider transcripts take precedence over the same usage in the journal.
      evidence = { stamp, last: native.at(-1)?.eventId, samples: samples.some(([, input]) => Number.isFinite(input)) ?
        samples : native.filter(event => event.type === 'usage').map(event => [eventTime(event), event.usage?.inputTokens]) };
      inputCache.set(row.addr, evidence);
    }
    return evidence.samples.reduce((total, [time, input]) =>
      total + (time > at && Number.isFinite(input) && input > 0 ? input : 0), 0);
  }

  function inspect(row, job) {
    const current = rules(row);
    const receipt = deliveries(row.addr).findLast(message => {
      const rule = message.roleRules;
      return rule?.addr === row.addr && message.received && !message.received.recovered && !deliveryFailed(message) &&
        (!rule.sessionId || rule.sessionId === message.received.sessionId) &&
        (!row.sessionId || row.sessionId === message.received.sessionId);
    });
    const native = events(row);
    const compact = native.findLast(event => nativeCompaction(event) &&
      !event.agent_id && !event.isSidechain && (!event.sessionId || event.sessionId === row.sessionId));
    const compaction = compact && compactionKey(compact);
    const compacted = receipt && compact && compaction !== receipt.roleRules.compaction &&
      eventTime(compact) >= receipt.received.at;
    const expired = receipt && !compacted && inputSince(row, native, receipt.received.at) > maxInputSinceReceipt;
    const refreshCore = !receipt || receipt.roleRules.ruleVersion !== current.ruleVersion || Boolean(compacted || expired);
    const refreshRulings = !receipt || receipt.roleRules.rulingsVersion !== current.rulingsVersion || Boolean(compacted || expired);
    return { current, compaction, refreshCore, refreshRulings, receipt,
      state: refreshCore || refreshRulings ? receipt || job.firstId ? 'stale' : 'unknown' : 'sent' };
  }

  function status(row, job) {
    const { state, current: { ruleVersion, rulingsVersion }, receipt } = inspect(row, job);
    return { state, ruleVersion, rulingsVersion, ...(receipt && { deliveryId: receipt.id }) };
  }

  function decorate(row, job, message) {
    const { current, compaction, refreshCore, refreshRulings } = inspect(row, job);
    if (!message.startup && !refreshCore && !refreshRulings) return {};
    const { entries, core, ruleVersion, rulingsVersion } = current;
    const relevant = entries.filter(({ number, scope }) => scope.length ||
      new RegExp('(?:^|[^A-Za-z0-9])R' + number + '(?![0-9])', 'i').test(message.text));
    const rulings = refreshRulings && relevant.length ? clipTokens(relevant
      .map(({ number, quote }) => `R${number}\n${quote.join('\n')}`).join('\n\n'), 180) : '';
    const text = [!message.startup && refreshCore && core, rulings].filter(Boolean).join('\n\n');
    return { text, roleRules: { addr: row.addr, sessionId: row.sessionId ?? null, ruleVersion, rulingsVersion, compaction } };
  }

  const ownsRuling = entry => entry.kind === 'ruling' && rulingLedger().scopedIds.has(entry.id);

  return { status, decorate, ownsRuling };
}
