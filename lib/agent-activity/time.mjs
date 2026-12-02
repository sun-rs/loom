export function isoMillis(value) {
  const date = /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value);
  if (!date || date[0] !== value) return null;
  const [, year, month, day] = date.map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (!(day >= 1 && day <= days)) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

export function recordedTime(value, projectBound) {
  if (!projectBound) {
    const at = typeof value === 'string' ? Date.parse(value) : value;
    return typeof at === 'number' && Number.isFinite(at) && at >= 0 ? at : null;
  }
  if (typeof value === 'string') return isoMillis(value);
  return typeof value === 'number' && Math.abs(value) <= 8.64e15 ? value : null;
}
