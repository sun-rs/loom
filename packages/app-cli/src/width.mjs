import { stripVTControlCharacters } from 'node:util';
import { isWide } from './east-asian-width.mjs';

const graphemes = new Intl.Segmenter('en');
const words = new Intl.Segmenter('en', { granularity: 'word' });
const ignorable = /[\p{Default_Ignorable_Code_Point}\p{Mark}\p{Cc}\p{Cf}\p{Surrogate}]/u;
const fullEmoji = /^\p{RGI_Emoji}$/v;
const emojiPresentation = /\p{Emoji_Presentation}/u;
const emojiVariation = /\p{Emoji}\ufe0f/u;
const control = /[\x00-\x1f\x7f-\x9f]/g;

function glyphWidth(segment) {
  if (fullEmoji.test(segment) || emojiPresentation.test(segment) || emojiVariation.test(segment)) return 2;
  for (const char of segment) {
    if (!ignorable.test(char)) return isWide(char.codePointAt(0)) ? 2 : 1;
  }
  return 0;
}

export function displayWidth(text) {
  const raw = stripVTControlCharacters(String(text ?? ''));
  let width = 0;
  for (const { segment } of graphemes.segment(raw)) width += glyphWidth(segment);
  return width;
}

export function cleanLine(text) {
  return stripVTControlCharacters(text).replace(control, ' ');
}

// Word-first, grapheme-safe wrapping adapted from Loom status-layout.mjs.
// See THIRD-PARTY-NOTICES.md for the pinned lineage and upstream license.
export function wrapText(text, width) {
  if (!Number.isSafeInteger(width) || width < 1) throw new RangeError('Width must be a positive integer');
  return String(text ?? '').split(/\r?\n/).flatMap(input => {
    const line = cleanLine(input);
    if (displayWidth(line) <= width) return [line];
    const lines = [];
    let current = '';
    let used = 0;
    function append(token) {
      const size = displayWidth(token);
      if (used + size > width && current) {
        lines.push(current.trimEnd());
        current = '';
        used = 0;
      }
      if (!current && !token.trim()) return;
      current += size > width ? '…' : token;
      used += Math.min(size, width);
    }
    for (const token of line.trimEnd().match(/\s+|\S+/gu) ?? []) {
      if (displayWidth(token) <= width) append(token);
      else if (!token.trim()) append(' ');
      else for (const { segment } of words.segment(token)) {
        if (displayWidth(segment) <= width) append(segment);
        else for (const { segment: glyph } of graphemes.segment(segment)) append(glyph);
      }
    }
    return [...lines, current.trimEnd()];
  });
}
