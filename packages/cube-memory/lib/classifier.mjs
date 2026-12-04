export function classifySensitive(text) {
  // Recognize explicit secret assignments and common credential formats locally.
  const patterns = [
    /\b(?:api[-_]?key|access[-_]?token|auth[-_]?token|client[-_]?secret|password)\s*["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/giu,
    /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g,
    /\bBearer[ \t]+[\w.~+/=-]{8,}/gi,
    /\b(?:sk-(?:proj-)?[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16})\b/g,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]+@/gi,
  ];
  return { reliable: true, spans: patterns.flatMap(pattern => [...text.matchAll(pattern)].map(match => ({
    start: match.index, end: match.index + match[0].length,
  }))) };
}
