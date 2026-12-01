import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readArtifacts } from '../cli/artifacts.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { clip } from '../lib/agent-memory/lib/check-evidence.mjs';
import { writeState } from './io.mjs';
import { workerRedFacts } from './routing.mjs';

export const gateId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const summaryLimit = 16 * 1024;
const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim();
const bullet = (lines, empty) => lines.length ? lines.join('\n') : empty;
const section = (title, body) => `## ${title}\n${body}`;
const document = sections => sections.join('\n\n') + '\n';

function git(project, ...args) {
  const result = spawnSync('git', ['--no-pager', ...args], {
    cwd: project, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function commit(project, ref) {
  return git(project, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);
}

export function saveGatePacket(project, { id, gate, round, base: baseRef, candidate: candidateRef = 'HEAD', question },
  { decisions, signalSummary, signalCount, red, memoryProposals }) {
  const baseDirectory = join(project, '.project');
  const directory = join(baseDirectory, 'gates');
  if (realpathSync(baseDirectory) !== baseDirectory) throw new Error('Gate directory must be project-local');
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (realpathSync(directory) !== directory) throw new Error('Gate directory must be project-local');
  const path = join(directory, `${gate}.r${round}.${id}.md`);
  const fullPath = join(directory, `${id}.full.md`);
  const fullRelative = relative(project, fullPath);
  const full = [];
  let hasPreviews = false;
  function preview(title, text, limit, summary = text) {
    full.push(section(title, text));
    if (text === summary && Buffer.byteLength(text) <= limit) return section(title, text);
    hasPreviews = true;
    const anchor = title.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');
    return section(title, `${clip(summary, limit)}\nFull: ${fullRelative}#${anchor}`);
  }

  const candidate = commit(project, candidateRef);
  const base = candidate && commit(project, baseRef ?? `${candidate}^`);
  if (!candidate || baseRef !== undefined && !base) {
    throw new CommandError('invalid-arguments', 'Gate requires a valid candidate commit and, if supplied, a valid base commit');
  }
  const statCommand = base ? `git diff --stat ${base} ${candidate}` :
    `git diff-tree --root --no-commit-id -r --stat ${candidate}`;
  const stat = base ? git(project, 'diff', '--no-ext-diff', '--stat=64,40', base, candidate, '--') :
    git(project, 'diff-tree', '--root', '--no-commit-id', '-r', '--stat=64,40', candidate, '--');
  if (stat === null) throw new CommandError('unavailable', 'Could not calculate the gate diff stat');
  const statLines = stat.split('\n');
  const totals = clip(statLines.pop() || 'No changes.', 100);
  const diff = [clip(statLines.join('\n'), 239 - Buffer.byteLength(totals)), totals].filter(Boolean).join('\n');
  const revisions = base ? git(project, 'rev-list', `${base}..${candidate}`) : candidate;
  if (revisions === null) throw new CommandError('unavailable', 'Could not resolve the gate revision range');
  // Include exact-candidate observations even when the range is empty.
  const heads = new Set([candidate, ...revisions.split('\n').filter(Boolean)]);
  const cards = readArtifacts(project).cards()
    .filter(({ data }) => heads.has(data.git?.head))
    .sort((a, b) => (b.data.endedAt ?? 0) - (a.data.endedAt ?? 0));
  const evidencePaths = cards.map(card => `- ${relative(project, card.path)}`);
  const evidence = cards.map((card, index) => `${evidencePaths[index]} · ${oneLine(card.summary)}`);
  const redFacts = cards.flatMap(card => workerRedFacts(card.data.git));
  const redLines = [...new Set(redFacts.map(fact => `- ${fact.reason} · ${oneLine(fact.file)}`))];
  if (red) redLines.unshift(`- Leader confirmed ${red.reason} · ${oneLine(red.text)}`);
  const checks = cards.flatMap(({ data }) => (data.verification?.commands ?? []).filter(command => command.runner !== 'loom-lint'));
  const latestByWorker = new Map(cards.toReversed().map(card => [card.data.addr, card]));
  const verificationGaps = [...latestByWorker.values()].flatMap(({ path, data }) => (data.checks?.invariants?.gaps ?? [])
    .map(category => `- ${relative(project, path)} · ${category}`));
  const sample = cards.filter(({ data }) => data.git?.head === candidate && data.git.uncommitted === false)
    .flatMap(({ data, path }) => (data.verification?.commands ?? []).flatMap((check, index) =>
      check.runner !== 'loom-lint' && check.result === 'passed' && check.exitCode === 0 ?
        [`- ${oneLine(check.command)} · ${relative(project, path)}#/verification/commands/${index}`] : []))[0];
  const passed = checks.filter(check => check.result === 'passed').length;
  const failed = checks.filter(check => check.result === 'failed').length;
  const sandboxed = checks.filter(check => check.sandboxed === true).length;
  const testTotals = checks.length ?
    `${passed} passed, ${failed} failed, ${checks.length - passed - failed} inconclusive commands; ${sandboxed} ran in a sandbox.` :
    'No verified test commands.';
  const testCommands = [...new Set(checks.map(check => `- ${oneLine(check.command)} · ${oneLine(check.result)}`))];
  const questions = [question, ...decisions.map(event => event.text)]
    .filter(Boolean).map(value => '- ' + value);
  const redEvidence = red ? [
    ...redLines.slice(1), `- Leader confirmed ${red.reason}\n\n${red.text}`,
  ] : redLines;
  const header = `# Gate ${gate} · Round ${round}\n\nBase: ${base ?? '(root)'}\nCandidate: ${candidate}`;
  const cardTotals = cards.length ? `${cards.length} cards · .project/evidence/` : 'No candidate-matched cards in .project/evidence/.';
  const pointers = section('Pointers', `- \`${statCommand}\`\n- Pending decisions: \`loom notifications\``);
  const redSummary = bullet(redLines, 'None recorded.');
  const sections = [
    preview('Evidence cards', [cardTotals, ...evidence].join('\n'), 250),
    preview('Diff --stat', stat || 'No changes.', 240, diff),
    preview('Test summary', [testTotals, ...testCommands].join('\n'), 240),
    ...(verificationGaps.length ? [preview('Invariant evidence gaps', [...new Set(verificationGaps)].join('\n'), 150)] : []),
    ...(sample ? [preview('Auditor reproduction sample', sample, 140)] : []),
    preview('Open questions', bullet(questions, 'None recorded.'), 110),
    preview('Red facts', bullet(redEvidence, 'None recorded.'), 170, redSummary),
    preview('Drift and fact checks', `${signalCount} signals\n${signalSummary || 'None recorded.'}`, 165),
    ...(memoryProposals ? [preview('Memory proposals for Auditor review', memoryProposals, 8192)] : []),
  ];
  const index = section('Evidence card index', bullet(evidencePaths, 'None recorded.'));
  const fullReport = document([header, ...full, pointers, index]);
  let summary = document([header, ...sections, pointers]);
  const overLimit = Buffer.byteLength(fullReport) > summaryLimit;
  if (overLimit) {
    const essentials = [
      header,
      `Truncated: the complete gate report exceeds ${summaryLimit} bytes.\nFull: ${fullRelative}`,
      section('Evidence cards', cardTotals),
      section('Diff --stat', diff),
      section('Test summary', testTotals),
      section('Red facts', clip(redSummary, 170)),
      section('Drift and fact checks', `${signalCount} signals`),
      pointers,
    ];
    summary = document([...essentials, index]);
    if (Buffer.byteLength(summary) > summaryLimit) {
      summary = document([...essentials, section('Evidence card index', `Full: ${fullRelative}#evidence-card-index`)]);
    }
  }
  const hasFull = overLimit || hasPreviews;
  if (hasFull) writeState(fullPath, fullReport);
  writeState(path, summary);
  return { path, candidate, base, ...(hasFull && { fullPath }) };
}
