import crypto from 'node:crypto';
import fs from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-audit23-${process.pid}-${Date.now()}`;
  process.env.SMDR_SECRETS_KEY = 'audit-pass23-secrets-key-32-bytes';
  return process.env.SMDR_DATA_DIR;
});

import { db, initSchema } from '../src/server/db.ts';
import { seedInitialData } from '../src/server/seed.ts';
import {
  importHistoricalSmdrContent,
  reprocessQuarantinedRecords,
} from '../src/server/smdr/collector.ts';
import { processAndCorrelateParsedLeg } from '../src/server/smdr/correlator.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';
import { parseSmdrRecord } from '../src/server/smdr/parser.ts';

function smdrCall(date: string, id: string, time = '10:00:00A', calling = '1234', dialed = '09175550199') {
  return encodeFixedWidthRecord('mivb_level2_207', {
    date,
    start_time: time,
    duration: '0000:01:00',
    calling_party: calling,
    called_party: 'T001',
    completion_status: 'A',
    dialed_digits: dialed,
    call_identifier: id,
  });
}

function hashTokens(tokens: string[]) {
  return crypto.createHash('sha256').update(JSON.stringify(tokens), 'utf8').digest('hex');
}

beforeEach(() => {
  initSchema();
  seedInitialData();
  db.exec(`
    DELETE FROM alert_events;
    DELETE FROM call_charges;
    DELETE FROM call_legs;
    DELETE FROM logical_calls;
    DELETE FROM smdr_parse_errors;
    DELETE FROM raw_smdr_records;
    DELETE FROM billing_periods;
    UPDATE pbx_systems SET records_received = 0, error_count = 0, last_record_at = NULL;
  `);
});

afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('audit pass 23 regression tests', () => {
  it('seeds the after_hours rule description matching >= 20:00 evaluation', () => {
    const row = db
      .prepare("SELECT description FROM alert_rules WHERE rule_type = 'after_hours'")
      .get() as { description: string };
    expect(row.description).toContain('from 20:00 onward');
    expect(row.description).not.toContain('after 20:00');
  });

  it('does not mutate stored import metadata when reprocessing fails against a locked billing period', () => {
    db.prepare(
      "INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2025-12', '2025-12-01', '2025-12-31', 'locked')"
    ).run();
    const line = smdrCall('12/14', 'LOCKMETA1');
    const receivedAt = new Date('2026-12-18T00:00:00Z');
    const imported = importHistoricalSmdrContent(1, 'locked.log', line, {
      importYear: 2026,
      receivedAt,
    });
    expect(imported.imported).toBe(1);

    // Put the row back into quarantine with a 2026 import_year, then try reprocessing with 2025 (locked).
    const raw = db.prepare('SELECT id, import_year, import_start_date, import_end_date FROM raw_smdr_records LIMIT 1').get() as {
      id: number;
      import_year: number | null;
      import_start_date: string | null;
      import_end_date: string | null;
    };
    db.prepare("UPDATE raw_smdr_records SET parse_status = 'quarantined', import_year = 2026 WHERE id = ?").run(raw.id);
    const errRes = db
      .prepare(
        "INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length, resolved) VALUES (?, 1, 'PARSE_ERROR', 'retry test', ?, ?, 0)"
      )
      .run(raw.id, line, line.length);

    const retry = reprocessQuarantinedRecords([Number(errRes.lastInsertRowid)], 'auto', { importYear: 2025 });
    expect(retry).toEqual({ resolved: 0, stillFailing: 1 });

    const after = db
      .prepare('SELECT import_year, import_start_date, import_end_date FROM raw_smdr_records WHERE id = ?')
      .get(raw.id) as {
      import_year: number | null;
      import_start_date: string | null;
      import_end_date: string | null;
    };
    expect(after).toEqual({ import_year: 2026, import_start_date: null, import_end_date: null });
  });

  it('computes resolved_dates_signature using a superseded sibling actual leg date in multi-day imports', () => {
    const day1Line = smdrCall('05/01', 'MDAY0001', '09:00:00A');
    const day2Line = smdrCall('05/02', 'MDAY0002', '10:00:00A');
    const receivedAt = new Date('2026-05-03T00:00:00Z');

    // First import Day 1 so it is already posted on 2026-05-01.
    const prior = importHistoricalSmdrContent(1, 'day1.log', day1Line, {
      importYear: 2026,
      receivedAt: new Date('2026-05-02T00:00:00Z'),
    });
    expect(prior.imported).toBe(1);

    // Lock 2025-05 so both lines in the mixed batch quarantine together with a wrong year.
    db.prepare(
      "INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2025-05', '2025-05-01', '2025-05-31', 'locked')"
    ).run();
    const batch = `${day1Line}\n${day2Line}`;
    const quarantinedImport = importHistoricalSmdrContent(1, 'mixed.log', batch, { importYear: 2025, receivedAt });
    expect(quarantinedImport.quarantined).toBe(2);

    const errors = db
      .prepare(
        `SELECT e.id, e.raw_record_id, r.source_line
         FROM smdr_parse_errors e
         JOIN raw_smdr_records r ON r.id = e.raw_record_id
         ORDER BY r.source_line ASC`
      )
      .all() as Array<{ id: number; raw_record_id: number; source_line: number }>;
    expect(errors).toHaveLength(2);

    // Reprocess Day 1 first -> resolves as superseded by the prior posted leg on 2026-05-01.
    expect(reprocessQuarantinedRecords([errors[0].id], 'auto', { importYear: 2026 })).toEqual({
      resolved: 1,
      stillFailing: 0,
    });
    // Reprocess Day 2 -> resolves as parsed on 2026-05-02; batch signature must be ['2026-05-01', '2026-05-02'].
    expect(reprocessQuarantinedRecords([errors[1].id], 'auto', { importYear: 2026 })).toEqual({
      resolved: 1,
      stillFailing: 0,
    });

    const sigs = db
      .prepare('SELECT parse_status, resolved_dates_signature, import_year FROM raw_smdr_records WHERE id IN (?, ?) ORDER BY source_line ASC')
      .all(errors[0].raw_record_id, errors[1].raw_record_id) as Array<{
      parse_status: string;
      resolved_dates_signature: string | null;
      import_year: number | null;
    }>;

    const expectedSig = hashTokens(['2026-05-01', '2026-05-02']);
    expect(sigs).toEqual([
      { parse_status: 'superseded', resolved_dates_signature: expectedSig, import_year: 2026 },
      { parse_status: 'parsed', resolved_dates_signature: expectedSig, import_year: 2026 },
    ]);
  });

  it('recomputes resolved_dates_signature when the last unresolved sibling resolves via superseded', () => {
    const day1Line = smdrCall('05/01', 'SUPFINAL1', '09:00:00A');
    const day2Line = smdrCall('05/02', 'SUPFINAL2', '10:00:00A');
    const receivedAt = new Date('2026-05-03T00:00:00Z');

    importHistoricalSmdrContent(1, 'day1.log', day1Line, {
      importYear: 2026,
      receivedAt: new Date('2026-05-02T00:00:00Z'),
    });

    db.prepare(
      "INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2025-05', '2025-05-01', '2025-05-31', 'locked')"
    ).run();
    const quarantinedImport = importHistoricalSmdrContent(1, 'mixed.log', `${day1Line}\n${day2Line}`, {
      importYear: 2025,
      receivedAt,
    });
    expect(quarantinedImport.quarantined).toBe(2);
    const errors = db
      .prepare(
        `SELECT e.id, e.raw_record_id
         FROM smdr_parse_errors e
         JOIN raw_smdr_records r ON r.id = e.raw_record_id
         ORDER BY r.source_line ASC`
      )
      .all() as Array<{ id: number; raw_record_id: number }>;

    // Resolve Day 2 (parsed) first, then Day 1 (superseded) last.
    expect(reprocessQuarantinedRecords([errors[1].id], 'auto', { importYear: 2026 }).resolved).toBe(1);
    expect(reprocessQuarantinedRecords([errors[0].id], 'auto', { importYear: 2026 }).resolved).toBe(1);

    const sigs = db
      .prepare('SELECT resolved_dates_signature FROM raw_smdr_records WHERE id IN (?, ?) ORDER BY source_line ASC')
      .all(errors[0].raw_record_id, errors[1].raw_record_id) as Array<{
      resolved_dates_signature: string | null;
    }>;
    const expectedSig = hashTokens(['2026-05-01', '2026-05-02']);
    expect(sigs.map((s) => s.resolved_dates_signature)).toEqual([expectedSig, expectedSig]);
  });

  it('clears stale unrated tariff-coverage note when a late leg moves the call back to a covered date', () => {
    const plan = db.prepare('SELECT id FROM tariff_plans ORDER BY id ASC LIMIT 1').get() as { id: number };
    db.prepare("UPDATE rate_versions SET effective_from = '2026-06-01', effective_to = '2026-06-04' WHERE tariff_plan_id = ?").run(plan.id);

    const afterExpiryLine = smdrCall('06/05', 'LATECOV2', '12:00:30A', '1234', '09175550199');
    const coveredEarlyLeg = encodeFixedWidthRecord('mivb_level2_207', {
      date: '06/04',
      start_time: '11:59:50P',
      duration: '0000:01:00',
      calling_party: '1234',
      called_party: '1235',
      completion_status: 'A',
      call_identifier: 'LATECOV2',
    });

    const raw1 = Number(
      db
        .prepare("INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, parse_status) VALUES (1, 'tcp', ?, ?, 'parsed')")
        .run(afterExpiryLine, afterExpiryLine.length).lastInsertRowid
    );
    const raw2 = Number(
      db
        .prepare("INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, parse_status) VALUES (1, 'tcp', ?, ?, 'parsed')")
        .run(coveredEarlyLeg, coveredEarlyLeg.length).lastInsertRowid
    );

    const parsedLate = parseSmdrRecord(afterExpiryLine, 'mivb_level2_207', new Date('2026-06-05T00:01:00Z'), {
      mode: 'live',
    });
    expect(parsedLate.ok).toBe(true);
    const pbx = db.prepare('SELECT id, site_id, home_area_code, trunk_access_code, digit_input_mode FROM pbx_systems WHERE id = 1').get() as {
      id: number;
      site_id: number;
      home_area_code: string;
      trunk_access_code: string;
      digit_input_mode: 'user' | 'smdr';
    };

    const res1 = processAndCorrelateParsedLeg({
      rawRecordId: raw1,
      pbxId: pbx.id,
      siteId: pbx.site_id,
      homeAreaCode: pbx.home_area_code,
      trunkAccessCode: pbx.trunk_access_code,
      digitInputMode: pbx.digit_input_mode,
      parsed: parsedLate,
    });
    const before = db
      .prepare('SELECT billing_status, classification_reason FROM logical_calls WHERE id = ?')
      .get(res1.logicalCallId) as { billing_status: string; classification_reason: string };
    expect(before.billing_status).toBe('UNRATED');
    expect(before.classification_reason).toContain('Marked Unrated with ₱0.00 charge.');

    const parsedEarlier = parseSmdrRecord(coveredEarlyLeg, 'mivb_level2_207', new Date('2026-06-05T00:01:00Z'), {
      mode: 'live',
    });
    expect(parsedEarlier.ok).toBe(true);

    const res2 = processAndCorrelateParsedLeg({
      rawRecordId: raw2,
      pbxId: pbx.id,
      siteId: pbx.site_id,
      homeAreaCode: pbx.home_area_code,
      trunkAccessCode: pbx.trunk_access_code,
      digitInputMode: pbx.digit_input_mode,
      parsed: parsedEarlier,
    });
    expect(res2.logicalCallId).toBe(res1.logicalCallId);

    const after = db
      .prepare('SELECT billing_status, classification_reason FROM logical_calls WHERE id = ?')
      .get(res1.logicalCallId) as { billing_status: string; classification_reason: string };
    expect(after.billing_status).not.toBe('UNRATED');
    expect(after.classification_reason).not.toContain('Marked Unrated with ₱0.00 charge.');
  });
});
