import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-audit22-${process.pid}-${Date.now()}`;
  process.env.SMDR_SECRETS_KEY = 'audit-pass22-secrets-key-32-bytes';
  return process.env.SMDR_DATA_DIR;
});

import { db, initSchema } from '../src/server/db.ts';
import { compareReportPeriods } from '../src/server/reports.ts';
import { seedInitialData } from '../src/server/seed.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('audit pass 22 report comparison bounds', () => {
  it('returns preceding window cleanly for valid date ranges', () => {
    const result = compareReportPeriods('detailed_calls', {
      startDate: '2026-12-10',
      endDate: '2026-12-12',
    });
    expect(result.current.startDate).toBe('2026-12-10');
    expect(result.current.endDate).toBe('2026-12-12');
    expect(result.previous.startDate).toBe('2026-12-07');
    expect(result.previous.endDate).toBe('2026-12-09');
    const historical = compareReportPeriods('detailed_calls', {
      startDate: '1900-01-05',
      endDate: '1900-01-07',
    });
    expect(historical.previous).toMatchObject({ startDate: '1900-01-02', endDate: '1900-01-04' });
  });

  it('rejects reversed ranges and dates whose preceding period falls before year 0001', () => {
    expect(() =>
      compareReportPeriods('detailed_calls', { startDate: '2026-12-15', endDate: '2026-12-10' })
    ).toThrowError(/Invalid report comparison date range/);
    expect(() =>
      compareReportPeriods('detailed_calls', { startDate: '0001-01-01', endDate: '0001-01-05' })
    ).toThrowError(/no valid preceding comparison period/);
    expect(() =>
      compareReportPeriods('detailed_calls', { startDate: 'not-a-date', endDate: '2026-12-10' })
    ).toThrowError(/Invalid report comparison date range/);
  });
});
