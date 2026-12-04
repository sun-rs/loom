import { resolveAgyEnd } from '../../packages/tui-runtime-agy/src/agy/profile.ts';
import { isRoot } from '../../packages/tui-runtime/src/session-evidence.ts';

export function recoveredTurn(batch, snapshots, baseline, frozenText) {
  if (!batch) return;
  const input = batch.entries.find(isRoot);
  if (!input || input.kind !== 'input') return;
  if (input.text !== frozenText) throw new Error('Native transcript root does not match the submitted draft');
  const newer = snapshots.filter(row => row.seq > baseline.seq && row.connection === baseline.connection);
  const started = newer.find(row => row.state === 'working' && row.turn === baseline.turn);
  const boundary = newer.find(row => row.agy?.terminal?.inputStep === input.sequence);
  if (!started || !boundary) return;
  const entries = batch.entries.filter(row => row.sequence >= input.sequence && row.sequence <= boundary.agy.terminal.finalStep);
  if (entries[0] !== input || entries.some((row, i) => i > 0 && (row.position.start !== entries[i - 1].position.end || row.parentId !== entries[i - 1].id || isRoot(row)))) return;
  const end = resolveAgyEnd({ input, entries, started, boundary });
  if (end?.outcome.kind === 'completed') return { start: input, end: boundary, offset: end.anchor.position.end };
}
