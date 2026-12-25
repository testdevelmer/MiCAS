function formatDateParts(d: Date, timeZone?: string): { year: string; month: string; day: string } {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(d);
      const year = parts.find((p) => p.type === 'year')?.value;
      const month = parts.find((p) => p.type === 'month')?.value;
      const day = parts.find((p) => p.type === 'day')?.value;
      if (year && month && day) {
        return { year, month, day };
      }
    } catch {
      // Fall back to the runtime's local calendar if the time zone identifier is invalid.
    }
  }
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    year: String(d.getFullYear()),
    month: p(d.getMonth() + 1),
    day: p(d.getDate()),
  };
}

/**
 * Returns YYYY-MM-DD in the browser's local time zone (or the specified IANA time zone).
 */
export function localIsoDate(d: Date = new Date(), timeZone?: string): string {
  const { year, month, day } = formatDateParts(d, timeZone);
  return `${year}-${month}-${day}`;
}

/**
 * Returns YYYY-MM in the browser's local time zone (or the specified IANA time zone).
 */
export function localYearMonth(d: Date = new Date(), timeZone?: string): string {
  const { year, month } = formatDateParts(d, timeZone);
  return `${year}-${month}`;
}

/**
 * Returns the 4-digit calendar year in the browser's local time zone (or the specified IANA time zone).
 */
export function localYear(d: Date = new Date(), timeZone?: string): number {
  return Number(formatDateParts(d, timeZone).year);
}

/**
 * Parses a server UTC timestamp string (SQLite `YYYY-MM-DD HH:MM:SS` or ISO-8601).
 */
export function parseServerUtcDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  // Normalize naive SQLite/ISO timestamps (without trailing Z or offset) as UTC.
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized = hasZone
    ? trimmed
    : trimmed.includes(' ')
      ? `${trimmed.replace(' ', 'T')}Z`
      : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)
        ? `${trimmed}Z`
        : trimmed;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Formats a real UTC server event timestamp in the browser's local time zone
 * (or the explicit IANA time zone), appending a short zone label when available.
 * Do NOT use this for PBX wall-clock call timestamps (`started_at`); use `formatTimestamp`.
 */
export function formatServerTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '—';
  const parsed = parseServerUtcDate(iso);
  if (!parsed) return `${iso.replace('T', ' ').slice(0, 19)} UTC`;
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    });
    const parts = formatter.formatToParts(parsed);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
    const datePart = `${get('year')}-${get('month')}-${get('day')}`;
    const timePart = `${get('hour')}:${get('minute')}:${get('second')}`;
    const tzPart = get('timeZoneName');
    return tzPart ? `${datePart} ${timePart} ${tzPart}` : `${datePart} ${timePart}`;
  } catch {
    return `${iso.replace('T', ' ').slice(0, 19)} UTC`;
  }
}
