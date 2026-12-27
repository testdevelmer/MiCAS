import { describe, expect, it } from 'vitest';
import {
  formatServerTime,
  localIsoDate,
  localYear,
  localYearMonth,
  parseServerUtcDate,
} from '../src/lib/date.ts';

describe('local calendar helpers', () => {
  it('uses the requested local timezone rather than UTC across midnight and year boundaries', () => {
    const instant = new Date('2026-12-31T23:00:00Z');
    expect(localIsoDate(instant, 'Asia/Manila')).toBe('2027-01-01');
    expect(localYearMonth(instant, 'Asia/Manila')).toBe('2027-01');
    expect(localYear(instant, 'Asia/Manila')).toBe(2027);
    expect(localIsoDate(instant, 'UTC')).toBe('2026-12-31');
    expect(localYear(instant, 'UTC')).toBe(2026);
  });
});

describe('server UTC timestamp formatting', () => {
  it('parses naive SQLite UTC timestamps as UTC instants', () => {
    const parsed = parseServerUtcDate('2026-12-24 08:15:30');
    expect(parsed?.toISOString()).toBe('2026-12-24T08:15:30.000Z');
    expect(parseServerUtcDate('')).toBeNull();
    expect(parseServerUtcDate(null)).toBeNull();
  });

  it('formats server timestamps in local time with a zone label', () => {
    const formattedManila = formatServerTime('2026-12-24 16:30:00', 'Asia/Manila');
    expect(formattedManila).toContain('2026-12-25 00:30:00');
    expect(formattedManila).toMatch(/GMT\+8|PST|PHT/);

    const formattedUtc = formatServerTime('2026-12-24T16:30:00Z', 'UTC');
    expect(formattedUtc).toContain('2026-12-24 16:30:00');
    expect(formattedUtc).toContain('UTC');

    expect(formatServerTime(null)).toBe('—');
  });
});
