import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass20-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { db, initSchema, REPORTS_DIR } from '../src/server/db.ts';
import { writeReportExportFile } from '../src/server/reports.ts';
import { rateClassifiedCall, type RatingPatternRule } from '../src/server/smdr/rating.ts';
import { seedTestData } from './seed-test-data.ts';

function makeRule(overrides: Partial<RatingPatternRule>): RatingPatternRule {
  return {
    id: 1,
    rateName: 'Rule',
    callType: 'MOBILE',
    pattern: '0917',
    priority: 10,
    initialChargeCentavos: 500,
    initialIntervalSec: 60,
    subsequentChargeCentavos: 500,
    subsequentIntervalSec: 60,
    subscriberMarkupPct: 0,
    minDurationSec: 0,
    connectionFeeCentavos: 0,
    roundingMode: 'ceil',
    timeBand: 'all',
    taxPercent: 12,
    enabled: true,
    ...overrides,
  };
}

beforeAll(() => {
  initSchema();
  seedTestData();
});

afterAll(() => {
  db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Pass 20 regression tests', () => {
  it('skips blank or whitespace-only tariff patterns instead of matching every call', () => {
    const result = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'MOBILE',
      outcome: 'ANSWERED',
      durationSec: 60,
      normalizedDigits: '09175550123',
      patterns: [
        makeRule({ id: 1, rateName: 'Blank Rule', pattern: '   ' }),
      ],
    });
    expect(result.status).toBe('UNRATED');
    expect(result.matchedPatternId).toBeNull();
  });

  it('sorts equal-priority tariff patterns by trimmed length and breaks ties by lowest id', () => {
    const byTrimmed = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'MOBILE',
      outcome: 'ANSWERED',
      durationSec: 60,
      normalizedDigits: '09171234567',
      patterns: [
        makeRule({ id: 1, rateName: 'Padded Short', pattern: '   0917   ' }),
        makeRule({ id: 2, rateName: 'Real Longer', pattern: '09171' }),
      ],
    });
    expect(byTrimmed.matchedPatternId).toBe(2);
    expect(byTrimmed.matchedRateName).toBe('Real Longer');

    const byId = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'MOBILE',
      outcome: 'ANSWERED',
      durationSec: 60,
      normalizedDigits: '09171234567',
      patterns: [
        makeRule({ id: 20, rateName: 'Later ID', pattern: '0917' }),
        makeRule({ id: 5, rateName: 'Earlier ID', pattern: '0917' }),
      ],
    });
    expect(byId.matchedPatternId).toBe(5);
    expect(byId.matchedRateName).toBe('Earlier ID');
  });

  it('exports report CSV files with UTF-8 BOM, CRLF line endings, and preserved UTF-8 symbols', async () => {
    const pbx = db.prepare('SELECT id, site_id FROM pbx_systems ORDER BY id LIMIT 1').get() as {
      id: number;
      site_id: number;
    };
    const empIns = db
      .prepare('INSERT INTO employees (employee_code, full_name, site_id) VALUES (?, ?, ?)')
      .run('EMP-P20', 'Niño Dela Cruz', pbx.site_id);
    db.prepare(
      `INSERT INTO logical_calls (
        correlation_key, pbx_id, site_id, employee_id, started_at, ended_at,
        total_duration_sec, billable_duration_sec, direction, destination_type,
        outcome, billing_status, calling_party, called_party, normalized_number,
        base_cost_centavos, subscriber_charge_centavos
      ) VALUES ('p20-csv-call', ?, ?, ?, '2026-12-01T09:00:00Z', '2026-12-01T09:01:00Z',
        60, 60, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '1001', '09171234567', '09171234567', 500, 600)`
    ).run(pbx.id, pbx.site_id, Number(empIns.lastInsertRowid));

    const exported = await writeReportExportFile({
      reportType: 'detailed_calls',
      format: 'csv',
      filters: { startDate: '2026-12-01', endDate: '2026-12-01' },
      generatedBy: 'Pass 20 Test',
    });
    const fullPath = path.join(REPORTS_DIR, exported.fileName);
    const bytes = fs.readFileSync(fullPath);
    expect(Array.from(bytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain('\r\n');
    expect(text).toContain('Niño Dela Cruz');
  });
});
