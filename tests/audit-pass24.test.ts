import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-audit24-${process.pid}-${Date.now()}`;
  process.env.SMDR_SECRETS_KEY = 'audit-pass24-secrets-key-32-bytes';
  return process.env.SMDR_DATA_DIR;
});

import { db, initSchema } from '../src/server/db.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { parseMoneyToCentavos } from '../src/server/carrier-reconciliation.ts';
import { compareReportPeriods } from '../src/server/reports.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('audit pass 24 regression tests', () => {
  it('parses signed currency-prefixed invoice amounts and rejects conflicting double signs', () => {
    expect(parseMoneyToCentavos('-₱12.34')).toBe(-1234);
    expect(parseMoneyToCentavos('-PHP 1,250.75')).toBe(-125075);
    expect(parseMoneyToCentavos('+₱5.00')).toBe(500);
    expect(parseMoneyToCentavos('PHP -45.20')).toBe(-4520);
    expect(Object.is(parseMoneyToCentavos('-₱0.00'), 0)).toBe(true);

    expect(parseMoneyToCentavos('--12.34')).toBeNull();
    expect(parseMoneyToCentavos('-+12.34')).toBeNull();
    expect(parseMoneyToCentavos('-₱-12.34')).toBeNull();
    expect(parseMoneyToCentavos('(-12.34)')).toBeNull();
    expect(parseMoneyToCentavos('(+12.34)')).toBeNull();
  });

  it('rejects impossible calendar dates and non-ISO timestamps in compareReportPeriods', () => {
    expect(() =>
      compareReportPeriods('detailed_calls', { startDate: '2026-02-30', endDate: '2026-03-01' })
    ).toThrowError(/Invalid report comparison date range/);
    expect(() =>
      compareReportPeriods('detailed_calls', { startDate: '2026-04-01', endDate: '2026-04-31' })
    ).toThrowError(/Invalid report comparison date range/);
    expect(() =>
      compareReportPeriods('detailed_calls', { startDate: '2026-12-10T00:00:00Z', endDate: '2026-12-12' })
    ).toThrowError(/Invalid report comparison date range/);

    const leap = compareReportPeriods('detailed_calls', { startDate: '2024-02-29', endDate: '2024-03-01' });
    expect(leap.current.startDate).toBe('2024-02-29');
    expect(leap.previous).toMatchObject({ startDate: '2024-02-27', endDate: '2024-02-28' });
  });
});
