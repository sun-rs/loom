import { styleText } from 'node:util';
import { cleanLine, displayWidth, wrapText } from './width.mjs';

function columns(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function layout({ width, columns: ttyColumns, isTTY = false, env = {} } = {}) {
  if (width !== undefined && !columns(width)) throw new RangeError('Width must be a positive integer');
  return {
    width: width ?? (isTTY && columns(ttyColumns) ? ttyColumns : 80),
    color: isTTY && env.NO_COLOR === undefined && env.TERM !== 'dumb',
  };
}

function paint(lines, color, style) {
  return color ? lines.map(line => line ? styleText(style, line, { validateStream: false }) : line) : lines;
}

export function heading(text, frame) {
  return paint(wrapText(text, frame.width), frame.color, 'bold');
}

export function indent(text, width, count = 2) {
  const space = ' '.repeat(Math.min(count, Math.max(0, width - 2)));
  return wrapText(text, width - space.length).map(line => line ? space + line : '');
}

export function document(lines) {
  return lines.length ? lines.join('\n') + '\n' : '';
}

function pad(text, size) {
  return text + ' '.repeat(size - displayWidth(text));
}

function tableRows(labels, rows, width) {
  const minimum = labels.map(label => Math.max(10, displayWidth(label)));
  const gap = '  ';
  const gaps = (labels.length - 1) * gap.length;
  const room = width - gaps - minimum.reduce((sum, size) => sum + size, 0);
  if (width < 60 || room < 0) {
    return rows.flatMap((row, i) => [
      ...(i ? [''] : []),
      ...row.flatMap((cell, j) => {
        const inset = width > 4 ? '  ' : '';
        const lines = wrapText(labels[j] + ': ' + cell, width - inset.length);
        return [lines[0], ...lines.slice(1).map(line => line ? inset + line : '')];
      }),
    ]);
  }
  const ideal = labels.map((label, j) => rows.reduce(
    (max, row) => row[j].split('\n').reduce((lineMax, line) => Math.max(lineMax, displayWidth(line)), max), displayWidth(label)));
  const sizes = [...minimum];
  let remaining = room;
  for (const [i, size] of sizes.entries()) {
    // Share the available space with all columns that still need it.
    const waiting = sizes.slice(i).filter((item, j) => item < ideal[i + j]).length;
    const extra = Math.min(Math.max(0, ideal[i] - size), Math.floor(remaining / Math.max(1, waiting)));
    sizes[i] += extra;
    remaining -= extra;
  }
  return [labels, ...rows].flatMap(row => {
    const cells = row.map((cell, i) => wrapText(cell, sizes[i]));
    return Array.from({ length: Math.max(...cells.map(cell => cell.length)) }, (_, line) =>
      cells.map((cell, i) => pad(cell[line] ?? '', sizes[i])).join(gap).trimEnd());
  });
}

export function renderList(list, terminal) {
  const frame = layout(terminal);
  if (!Array.isArray(list.columns) || !list.columns.length || list.columns.some(label => typeof label !== 'string' || !label.trim())) {
    throw new TypeError('List requires nonempty column labels');
  }
  if (!Array.isArray(list.rows) || list.rows.some(row => !Array.isArray(row) || row.length !== list.columns.length)) {
    throw new TypeError('Each list row must match its columns');
  }
  const labels = list.columns.map(cleanLine);
  const rows = list.rows.map(row => row.map(cell => String(cell ?? '')));
  return document([
    ...(list.title ? heading(list.title, frame) : []),
    ...(rows.length ? tableRows(labels, rows, frame.width) : wrapText(list.empty ?? 'No entries.', frame.width)),
  ]);
}
