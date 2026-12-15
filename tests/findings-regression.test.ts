import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const isolatedDir = vi.hoisted(() => {
  const dir = `/tmp/smdr-insight-findings-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { hashPassword, signToken } from '../src/server/auth.ts';
import { db, initSchema, SPOOL_DIR } from '../src/server/db.ts';
import { previewDataRetention, runDataRetention } from '../src/server/retention.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import {
  appendToDiskSpool,
  importHistoricalSmdrContent,
  ingestRawSmdrLine,
  listSpoolSegments,
  listUncommittedSpoolEntries,
  markSpoolEntryCommitted,
  replayUncommittedSpoolEntries,
  reprocessQuarantinedRecords,
  rotateSpoolSegment,
  smdrCollector,
} from '../src/server/smdr/collector.ts';
import { parseSmdrRecord } from '../src/server/smdr/parser.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';

function ensureInitialized() {
  initSchema();
  seedInitialData({ cleanProduction: true });
}

function resetOperationalTables() {
  db.exec(`
    DELETE FROM alert_events;
    DELETE FROM call_charges;
    DELETE FROM call_legs;
    DELETE FROM logical_calls;
    DELETE FROM smdr_parse_errors;
    DELETE FROM raw_smdr_records;
    DELETE FROM billing_adjustments;
    DELETE FROM billing_periods;
    DELETE FROM extensions;
    DELETE FROM trunk_groups;
    DELETE FROM trunks;
    DELETE FROM audit_logs;
    DELETE FROM system_settings WHERE key = 'data_retention_policy';
  `);
  if (fs.existsSync(SPOOL_DIR)) {
    for (const f of fs.readdirSync(SPOOL_DIR)) {
      fs.rmSync(path.join(SPOOL_DIR, f), { force: true });
    }
  }
}

function getDefaultPbxId(): number {
  const pbx = db.prepare('SELECT id FROM pbx_systems ORDER BY id ASC LIMIT 1').get() as { id: number };
  return pbx.id;
}

function insertPeriod(code: string, start: string, end: string, status: 'open' | 'locked'): number {
  const res = db
    .prepare(
      `INSERT INTO billing_periods (period_code, start_date, end_date, status, locked_at, locked_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(code, start, end, status, status === 'locked' ? new Date().toISOString() : null, status === 'locked' ? 'test' : null);
  return Number(res.lastInsertRowid);
}

describe('MiCAS Findings Regression Suite (Findings 1–5)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  afterAll(() => {
    try {
      smdrCollector.stopAll();
    } catch {
      // ignore
    }
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(isolatedDir, { recursive: true, force: true });
  });

  describe('Finding 1: Locked billing periods reject mutations across import, TCP, transfers, and reprocess', () => {
    it('quarantines fresh imports, second legs on existing calls, cross-month transfers in both directions, and TCP records in locked periods, while allowing open-period controls', () => {
      ensureInitialized();
      resetOperationalTables();
      const pbxId = getDefaultPbxId();

      // Open call to test updates and open-period control
      const decOpenPeriod = insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');
      const leg1Dec = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '04:53:02P',
        duration: '0000:05:15',
        calling_party: '1001',
        dialed_digits: '09175550199',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'A0010042',
      });
      const openImport = importHistoricalSmdrContent(pbxId, 'dec-open.log', leg1Dec, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(openImport).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      const initialDecCall = db
        .prepare(
          `SELECT id, leg_count, total_duration_sec, base_cost_centavos, subscriber_charge_centavos, tax_centavos
           FROM logical_calls WHERE call_identifier = 'A0010042'`
        )
        .get() as {
          id: number;
          leg_count: number;
          total_duration_sec: number;
          base_cost_centavos: number;
          subscriber_charge_centavos: number;
          tax_centavos: number;
        };
      expect(initialDecCall.leg_count).toBe(1);
      expect(initialDecCall.total_duration_sec).toBe(315);
      expect(initialDecCall.subscriber_charge_centavos).toBe(4680);

      // Lock December now
      db.prepare("UPDATE billing_periods SET status = 'locked' WHERE id = ?").run(decOpenPeriod);

      // 1A. Fresh call targeting locked period is quarantined
      const freshLocked = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/15',
        start_time: '09:00:00A',
        duration: '0000:02:00',
        calling_party: '1002',
        dialed_digits: '09175550200',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'A0010099',
      });
      const freshRes = importHistoricalSmdrContent(pbxId, 'dec-fresh-locked.log', freshLocked, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(freshRes).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });
      expect(db.prepare("SELECT id FROM logical_calls WHERE call_identifier = 'A0010099'").get()).toBeUndefined();

      // 1B. Second leg on existing locked call leaves leg_count, duration, costs, and tax unchanged
      const leg2Dec = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '04:58:20P',
        duration: '0000:03:00',
        calling_party: '1003',
        dialed_digits: '09175550199',
        completion_status: 'T',
        called_party: 'T001',
        call_identifier: 'A0010042',
      });
      const secondLegRes = importHistoricalSmdrContent(pbxId, 'dec-second-leg.log', leg2Dec, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(secondLegRes).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });

      const afterLockedDecCall = db
        .prepare(
          `SELECT leg_count, total_duration_sec, base_cost_centavos, subscriber_charge_centavos, tax_centavos
           FROM logical_calls WHERE id = ?`
        )
        .get(initialDecCall.id) as typeof initialDecCall;
      expect(afterLockedDecCall).toEqual({
        leg_count: initialDecCall.leg_count,
        total_duration_sec: initialDecCall.total_duration_sec,
        base_cost_centavos: initialDecCall.base_cost_centavos,
        subscriber_charge_centavos: initialDecCall.subscriber_charge_centavos,
        tax_centavos: initialDecCall.tax_centavos,
      });

      // 1C. Month-boundary transfer: Nov locked -> Dec open (must block because matched Nov call is locked!)
      insertPeriod('2026-11', '2026-11-01', '2026-11-30', 'open');
      const novLeg = encodeFixedWidthRecord('mivb_level2_207', {
        date: '11/30',
        start_time: '11:58:00P',
        duration: '0000:02:30',
        calling_party: '1005',
        dialed_digits: '09175550333',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'XFERNOV1',
      });
      expect(
        importHistoricalSmdrContent(pbxId, 'nov-call.log', novLeg, {
          importYear: 2026,
          receivedAt: new Date('2026-12-01T00:10:00Z'),
        }).imported
      ).toBe(1);

      const novCallBefore = db
        .prepare("SELECT id, leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'XFERNOV1'")
        .get() as { id: number; leg_count: number; total_duration_sec: number; subscriber_charge_centavos: number };

      // Lock November, Unlock December
      db.prepare("UPDATE billing_periods SET status = 'locked' WHERE period_code = '2026-11'").run();
      db.prepare("UPDATE billing_periods SET status = 'open' WHERE period_code = '2026-12'").run();

      const decTransferLeg = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/01',
        start_time: '12:00:35A',
        duration: '0000:04:00',
        calling_party: '1006',
        dialed_digits: '09175550333',
        completion_status: 'T',
        called_party: 'T001',
        call_identifier: 'XFERNOV1',
      });
      const xfer1Blocked = importHistoricalSmdrContent(pbxId, 'dec-xfer-into-locked-nov.log', decTransferLeg, {
        importYear: 2026,
        receivedAt: new Date('2026-12-01T00:15:00Z'),
      });
      expect(xfer1Blocked).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });
      const novCallAfter = db
        .prepare('SELECT id, leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE id = ?')
        .get(novCallBefore.id);
      expect(novCallAfter).toEqual(novCallBefore);

      // 1D. Reverse boundary transfer: Nov open -> Dec locked (incoming Dec leg is locked!)
      db.prepare("UPDATE billing_periods SET status = 'open' WHERE period_code = '2026-11'").run();
      db.prepare("UPDATE billing_periods SET status = 'locked' WHERE period_code = '2026-12'").run();
      const novOpenLeg = encodeFixedWidthRecord('mivb_level2_207', {
        date: '11/30',
        start_time: '11:59:00P',
        duration: '0000:01:00',
        calling_party: '1007',
        dialed_digits: '09175550444',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'XFERNOV2',
      });
      expect(
        importHistoricalSmdrContent(pbxId, 'nov-open.log', novOpenLeg, {
          importYear: 2026,
          receivedAt: new Date('2026-12-01T00:10:00Z'),
        }).imported
      ).toBe(1);
      const nov2Before = db
        .prepare("SELECT id, leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'XFERNOV2'")
        .get() as { id: number; leg_count: number; total_duration_sec: number; subscriber_charge_centavos: number };

      const decLockedTransferLeg = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/01',
        start_time: '12:00:05A',
        duration: '0000:03:00',
        calling_party: '1008',
        dialed_digits: '09175550444',
        completion_status: 'T',
        called_party: 'T001',
        call_identifier: 'XFERNOV2',
      });
      const xfer2Blocked = importHistoricalSmdrContent(pbxId, 'dec-locked-xfer.log', decLockedTransferLeg, {
        importYear: 2026,
        receivedAt: new Date('2026-12-01T00:15:00Z'),
      });
      expect(xfer2Blocked).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });
      expect(
        db.prepare('SELECT id, leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE id = ?').get(nov2Before.id)
      ).toEqual(nov2Before);

      // 1E. TCP ingestion guard + Quarantine reprocess guard + Reprocess succeeds after unlock
      const tcpBlocked = ingestRawSmdrLine(pbxId, freshLocked, 'tcp', {
        receivedAt: new Date('2026-12-15T11:00:00Z'),
      });
      expect(tcpBlocked.parseStatus).toBe('quarantined');
      expect(tcpBlocked.logicalCallId).toBeNull();

      const lockedErrors = db
        .prepare("SELECT id FROM smdr_parse_errors WHERE resolved = 0 AND error_code = 'LOCKED_BILLING_PERIOD'")
        .all() as Array<{ id: number }>;
      expect(lockedErrors.length).toBeGreaterThanOrEqual(4);

      const stillLockedReprocess = reprocessQuarantinedRecords([lockedErrors[0].id]);
      expect(stillLockedReprocess).toEqual({ resolved: 0, stillFailing: 1 });

      // Control: open period posts cleanly (January open + Dec unlocked for reprocess)
      insertPeriod('2026-10', '2026-10-01', '2026-10-31', 'open');
      const octControl = encodeFixedWidthRecord('mivb_level2_207', {
        date: '10/10',
        start_time: '10:00:00A',
        duration: '0000:02:00',
        calling_party: '1009',
        dialed_digits: '09175550555',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'OCTCTRL1',
      });
      const ctrlRes = importHistoricalSmdrContent(pbxId, 'oct-open.log', octControl, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(ctrlRes).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      // Unlock December -> previously blocked TCP record now resolves via reprocess
      db.prepare("UPDATE billing_periods SET status = 'open' WHERE period_code = '2026-12'").run();
      const tcpErrorRow = db
        .prepare("SELECT e.id FROM smdr_parse_errors e JOIN raw_smdr_records r ON r.id = e.raw_record_id WHERE r.id = ? AND e.resolved = 0")
        .get(tcpBlocked.rawRecordId) as { id: number };
      expect(reprocessQuarantinedRecords([tcpErrorRow.id])).toEqual({ resolved: 1, stillFailing: 0 });
      expect(db.prepare("SELECT id FROM logical_calls WHERE call_identifier = 'A0010099'").get()).toBeDefined();
    });
  });

  describe('Finding 2: Wrapped record reconstruction vs embedded breaks', () => {
    it('reconstructs 80-col wrapped 207-char records into 1 call while quarantining embedded breaks and isolated fragments without posting charges', () => {
      ensureInitialized();
      resetOperationalTables();
      const pbxId = getDefaultPbxId();
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

      const raw = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '04:53:02P',
        duration: '0000:05:15',
        calling_party: '1001',
        dialed_digits: '09175550199',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'A0010042',
      });

      // 2A. Terminal wrap at columns 80 and 160 (80 + 80 + 47) -> 1 call, 0 quarantined
      const wrapped80 = `${raw.slice(0, 80)}\n${raw.slice(80, 160)}\r\n${raw.slice(160)}`;
      const wrapRes = importHistoricalSmdrContent(pbxId, 'wrapped-80.log', wrapped80, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(wrapRes).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      const postedCalls = db
        .prepare('SELECT call_identifier, leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls')
        .all() as Array<Record<string, unknown>>;
      expect(postedCalls).toEqual([
        {
          call_identifier: 'A0010042',
          leg_count: 1,
          total_duration_sec: 315,
          subscriber_charge_centavos: 4680,
        },
      ]);

      const blankRaw = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '04:55:00P',
        duration: '0000:05:15',
        calling_party: '1001',
        dialed_digits: '09175550199',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'A0010044',
      });
      // 2B. Embedded line breaks (non-terminal col 50, inconsistent col 73, blank line inside group)
      const embeddedCases = [
        { name: 'col50.log', body: `${raw.slice(0, 50)}\n${raw.slice(50)}` },
        { name: 'irregular.log', body: `${raw.slice(0, 80)}\n${raw.slice(80, 153)}\n${raw.slice(153)}` },
        { name: 'blank-inside.log', body: `${blankRaw.slice(0, 80)}\n\n${blankRaw.slice(80, 160)}\n${blankRaw.slice(160)}` },
      ];
      for (const item of embeddedCases) {
        const res = importHistoricalSmdrContent(pbxId, item.name, item.body, {
          importYear: 2026,
          receivedAt: new Date('2026-12-15T10:00:00Z'),
        });
        expect(res).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });
      }
      // Isolated 80-char fragment must also quarantine cleanly
      const lone80 = importHistoricalSmdrContent(pbxId, 'lone80.log', raw.slice(0, 80), {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(lone80).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });

      // Still only the original 1 valid call exists!
      expect((db.prepare('SELECT COUNT(*) as c FROM logical_calls').get() as { c: number }).c).toBe(1);
      expect(
        (db.prepare("SELECT COUNT(*) as c FROM smdr_parse_errors WHERE error_code = 'AMBIGUOUS_LINE_BREAK'").get() as { c: number }).c
      ).toBe(3);

      // 2C. Control: legitimate trailing-space-trimmed records (mivb_level2_207 with system_id & standard_90) still parse cleanly
      const trimmedLevel2 = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '05:10:00P',
        duration: '0000:01:00',
        calling_party: '1002',
        dialed_digits: '09175550888',
        completion_status: 'A',
        called_party: 'T001',
        system_id: '010',
      }).trimEnd();
      expect(trimmedLevel2.length).toBeGreaterThanOrEqual(108);
      expect(trimmedLevel2.length).toBeLessThan(207);
      const trimmedRes = importHistoricalSmdrContent(pbxId, 'trimmed-valid.log', trimmedLevel2, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(trimmedRes).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      const trimmedStd90 = encodeFixedWidthRecord('standard_90', {
        date: '12/14',
        start_time: '17:20',
        duration: '00:01:30',
        calling_party: '1003',
        dialed_digits: '09175550999',
        completion_status: 'A',
        called_party: 'T001',
        account_code: 'ACCT01',
      }).trimEnd();
      expect(trimmedStd90.length).toBeGreaterThanOrEqual(65);
      expect(trimmedStd90.length).toBeLessThan(90);
      expect(
        importHistoricalSmdrContent(pbxId, 'trimmed-std90.log', trimmedStd90, {
          importYear: 2026,
          receivedAt: new Date('2026-12-15T10:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });
    });
  });

  describe('Finding 3: Line-terminator-normalized duplicate fingerprint and legacy compatibility', () => {
    it('ignores LF/CRLF/CR/blank-line variations on open imports while preserving padding, repeated lines, different call IDs, and legacy checksum backfill', () => {
      ensureInitialized();
      resetOperationalTables();
      const pbxId = getDefaultPbxId();
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

      const raw = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '04:53:02P',
        duration: '0000:05:15',
        calling_party: '1001',
        dialed_digits: '09175550199',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'A0010042',
      });

      expect(
        importHistoricalSmdrContent(pbxId, 'base.log', raw, {
          importYear: 2026,
          receivedAt: new Date('2026-12-15T10:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      // Variant terminators must all skip duplicate without mutating duration or legs
      for (const variant of [raw + '\n', raw + '\r\n', raw + '\r', raw + '\r\n\r\n\n']) {
        expect(
          importHistoricalSmdrContent(pbxId, 'variant.log', variant, {
            importYear: 2026,
            receivedAt: new Date('2026-12-15T10:00:00Z'),
          })
        ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });
      }

      const callStats = db
        .prepare("SELECT leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'A0010042'")
        .get();
      expect(callStats).toEqual({ leg_count: 1, total_duration_sec: 315, subscriber_charge_centavos: 4680 });

      // Preserves trailing padding sensitivity (distinct line -> not skipped as duplicate)
      const trimmedSpaceVariant = raw.slice(0, 206);
      const padRes = importHistoricalSmdrContent(pbxId, 'trimmed-pad.log', trimmedSpaceVariant, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(padRes.skippedDuplicateFile).toBe(false);

      // Preserves repeated lines in fingerprint (single line vs 2 identical lines have different fingerprints)
      const repeatedRes = importHistoricalSmdrContent(pbxId, 'repeated.log', `${raw}\n${raw}`, {
        importYear: 2026,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      });
      expect(repeatedRes.skippedDuplicateFile).toBe(false);

      // Positive control: different call_identifier posts a new call cleanly
      const diffCall = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '04:53:02P',
        duration: '0000:05:15',
        calling_party: '1001',
        dialed_digits: '09175550199',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'A0010043',
      });
      expect(
        importHistoricalSmdrContent(pbxId, 'diff-call.log', diffCall, {
          importYear: 2026,
          receivedAt: new Date('2026-12-15T10:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });
      expect(db.prepare("SELECT id FROM logical_calls WHERE call_identifier = 'A0010043'").get()).toBeDefined();

      // Legacy migration backfill: pre-upgrade row has source_checksum only (content_fingerprint IS NULL)
      const legacyRaw = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/10',
        start_time: '09:00:00A',
        duration: '0000:01:15',
        calling_party: '1010',
        dialed_digits: '09175550777',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'LEGACY01',
      });
      const legacyChecksum = crypto.createHash('sha256').update(legacyRaw).digest('hex');
      db.prepare(
        `INSERT INTO raw_smdr_records (
          pbx_id, received_at, source_type, source_file, source_checksum, content_fingerprint,
          source_line, raw_text, record_length, parse_status
        ) VALUES (?, '2026-12-10T09:05:00.000Z', 'import', 'legacy.log', ?, NULL, 1, ?, ?, 'parsed')`
      ).run(pbxId, legacyChecksum, legacyRaw, legacyRaw.length);

      initSchema();
      const backfilled = db
        .prepare("SELECT source_checksum, content_fingerprint FROM raw_smdr_records WHERE source_file = 'legacy.log'")
        .get() as { source_checksum: string; content_fingerprint: string | null };
      expect(backfilled.source_checksum).toBe(legacyChecksum);
      expect(backfilled.content_fingerprint).toBeTruthy();

      expect(
        importHistoricalSmdrContent(pbxId, 'legacy-crlf.log', legacyRaw + '\r\n')
      ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });
    });
  });

  describe('Finding 4: Historical year & range resolution vs December/January live rollover', () => {
    it('prevents Dec 2026 January imports from posting into 2027, resolves explicit years & Dec-Jan ranges, isolates distinct years in duplicate checks, and persists reprocess metadata', async () => {
      ensureInitialized();
      resetOperationalTables();
      const pbxId = getDefaultPbxId();

      insertPeriod('2025-12', '2025-12-01', '2025-12-31', 'open');
      insertPeriod('2025-01', '2025-01-01', '2025-01-31', 'open');
      insertPeriod('2026-01', '2026-01-01', '2026-01-31', 'open');
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

      // Freeze system clock in December 2026
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-15T10:00:00Z'));

      const suffix = `${Date.now()}`;
      const adminUser = `hist_admin_${suffix}`;
      const adminId = Number(
        db
          .prepare(
            "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Hist Admin', ?, 'System Administrator', NULL, ?, 1)"
          )
          .run(adminUser, `${adminUser}@example.com`, hashPassword('Pass1234!')).lastInsertRowid
      );
      const token = signToken({
        id: adminId,
        username: adminUser,
        fullName: 'Hist Admin',
        email: `${adminUser}@example.com`,
        role: 'System Administrator',
        departmentId: null,
      });

      const app = express();
      app.use(express.json());
      app.use('/api/v1', apiRouter);
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const baseUrl = `http://127.0.0.1:${port}/api/v1`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      try {
        const jan14Raw = encodeFixedWidthRecord('mivb_level2_207', {
          date: '01/14',
          start_time: '04:53:02P',
          duration: '0000:05:15',
          calling_party: '1001',
          dialed_digits: '09175550199',
          completion_status: 'A',
          called_party: 'T001',
          call_identifier: 'JANHIST1',
        });

        // 4A. Unscoped historical Jan import in Dec 2026 MUST NOT roll into 2027
        const unscopedRes = await fetch(`${baseUrl}/smdr/import`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ pbxId, content: jan14Raw }),
        });
        expect(unscopedRes.status).toBe(200);
        expect(await unscopedRes.json()).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });
        expect(db.prepare("SELECT id FROM logical_calls WHERE started_at LIKE '2027%'").get()).toBeUndefined();

        const heldErr = db
          .prepare("SELECT id, error_code FROM smdr_parse_errors WHERE resolved = 0 ORDER BY id DESC LIMIT 1")
          .get() as { id: number; error_code: string };
        expect(heldErr.error_code).toBe('AMBIGUOUS_HISTORICAL_YEAR');

        // 4B. Reprocess the held record via HTTP with explicit importYear: 2026 -> resolves to 2026-01-14!
        const reprocessRes = await fetch(`${baseUrl}/smdr/reprocess`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ errorIds: [heldErr.id], importYear: 2026 }),
        });
        expect(reprocessRes.status).toBe(200);
        expect(await reprocessRes.json()).toEqual({ resolved: 1, stillFailing: 0 });
        expect(
          db.prepare("SELECT started_at FROM logical_calls WHERE call_identifier = 'JANHIST1'").get()
        ).toEqual({ started_at: '2026-01-14T16:53:02.000Z' });

        // 4C. Same MM/DD fixture in distinct years (2025 vs 2026) imports cleanly into both years without duplicate collision!
        const jan15Raw = encodeFixedWidthRecord('mivb_level2_207', {
          date: '01/15',
          start_time: '04:53:02P',
          duration: '0000:05:15',
          calling_party: '1001',
          dialed_digits: '09175550199',
          completion_status: 'A',
          called_party: 'T001',
          call_identifier: 'JANHIST2',
        });
        const imp2025 = await fetch(`${baseUrl}/smdr/import`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ pbxId, content: jan15Raw, importYear: 2025 }),
        });
        expect(imp2025.status).toBe(200);
        expect(await imp2025.json()).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

        const imp2026 = await fetch(`${baseUrl}/smdr/import`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ pbxId, content: jan15Raw, importYear: 2026 }),
        });
        expect(imp2026.status).toBe(200);
        expect(await imp2026.json()).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

        // Repeating 2025 skips as duplicate
        const imp2025Dup = await fetch(`${baseUrl}/smdr/import`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ pbxId, content: jan15Raw + '\r\n', importYear: 2025 }),
        });
        expect(await imp2025Dup.json()).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });

        const yearsFound = (
          db
            .prepare("SELECT substr(started_at, 1, 4) as yr FROM logical_calls WHERE call_identifier = 'JANHIST2' ORDER BY yr")
            .all() as Array<{ yr: string }>
        ).map((r) => r.yr);
        expect(yearsFound).toEqual(['2025', '2026']);

        // 4D. Dec-Jan cross-year range (2025-12-20..2026-01-10)
        const dec31Raw = encodeFixedWidthRecord('mivb_level2_207', {
          date: '12/31',
          start_time: '11:30:00P',
          duration: '0000:01:00',
          calling_party: '1011',
          dialed_digits: '09175550901',
          completion_status: 'A',
          called_party: 'T001',
          call_identifier: 'CROSSDEC',
        });
        const jan02Raw = encodeFixedWidthRecord('mivb_level2_207', {
          date: '01/02',
          start_time: '08:15:00A',
          duration: '0000:02:00',
          calling_party: '1011',
          dialed_digits: '09175550902',
          completion_status: 'A',
          called_party: 'T001',
          call_identifier: 'CROSSJAN',
        });
        const crossRes = await fetch(`${baseUrl}/smdr/import`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            pbxId,
            content: `${dec31Raw}\n${jan02Raw}`,
            startDate: '2025-12-20',
            endDate: '2026-01-10',
          }),
        });
        expect(crossRes.status).toBe(200);
        expect(await crossRes.json()).toEqual({ imported: 2, quarantined: 0, skippedDuplicateFile: false });
        expect(db.prepare("SELECT started_at FROM logical_calls WHERE call_identifier = 'CROSSDEC'").get()).toEqual({
          started_at: '2025-12-31T23:30:00.000Z',
        });
        expect(db.prepare("SELECT started_at FROM logical_calls WHERE call_identifier = 'CROSSJAN'").get()).toEqual({
          started_at: '2026-01-02T08:15:00.000Z',
        });

        // 4E. Future dates are held for review & invalid combinations rejected with 400
        const dec25Raw = encodeFixedWidthRecord('mivb_level2_207', {
          date: '12/25',
          start_time: '09:00:00A',
          duration: '0000:01:00',
          calling_party: '1012',
          dialed_digits: '09175550903',
          completion_status: 'A',
          called_party: 'T001',
          call_identifier: 'FUTURE01',
        });
        const futureRes = await fetch(`${baseUrl}/smdr/import`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ pbxId, content: dec25Raw, importYear: 2026 }),
        });
        expect(futureRes.status).toBe(200);
        expect(await futureRes.json()).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });
        const errFeed = (await (await fetch(`${baseUrl}/smdr/errors`, { headers })).json()) as {
          errors: Array<{ error_code: string; import_year: number | null }>;
        };
        expect(errFeed.errors[0]).toMatchObject({ error_code: 'FUTURE_RECORD_DATE', import_year: 2026 });

        const badScope = await fetch(`${baseUrl}/smdr/import`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ pbxId, content: jan14Raw, importYear: 2026, startDate: '2026-01-01', endDate: '2026-01-31' }),
        });
        expect(badScope.status).toBe(400);

        // 4F. Live TCP rollover remains separate (Dec 31 received in Jan 2026 -> 2025-12-31)
        const liveRollover = parseSmdrRecord(dec31Raw, 'auto', new Date('2026-01-01T00:05:00Z'), { mode: 'live' });
        expect(liveRollover.ok).toBe(true);
        expect(liveRollover.startedAtIso).toBe('2025-12-31T23:30:00.000Z');
      } finally {
        db.prepare('DELETE FROM audit_logs WHERE username = ?').run(adminUser);
        db.prepare('DELETE FROM users WHERE id = ?').run(adminId);
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe('Finding 5: Per-PBX spool rotation, durable commit tracking, and retention expiry', () => {
    it('rotates per PBX, preserves uncommitted entries across rotation/restart and retention runs, and expires aged committed segments', () => {
      ensureInitialized();
      resetOperationalTables();
      const pbx1 = getDefaultPbxId();
      const pbx2 = Number(
        db
          .prepare(
            `INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, collection_enabled, status)
             VALUES (1, 'Second Branch MiVB', '192.168.50.10', 1752, '011', 0, 'disabled')`
          )
          .run().lastInsertRowid
      );

      try {
        const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
        const oldIso = new Date(nowMs - 20 * 86_400_000).toISOString();
        const freshIso = new Date(nowMs - 2 * 86_400_000).toISOString();

        // Write aged committed entries on pbx1 across multiple small rotated segments
        const oldId1 = appendToDiskSpool(pbx1, 'OLD-COMMITTED-1', { ts: oldIso, maxSegmentBytes: 150 });
        markSpoolEntryCommitted(pbx1, oldId1);
        const oldId2 = appendToDiskSpool(pbx1, 'OLD-COMMITTED-2', { ts: oldIso, maxSegmentBytes: 150 });
        markSpoolEntryCommitted(pbx1, oldId2);
        const rotOld = rotateSpoolSegment(pbx1, new Date(nowMs - 20 * 86_400_000));
        expect(rotOld).not.toBeNull();

        // Segment mixing an old committed entry and an UNCOMMITTED valid SMDR capture -> must NEVER expire until committed!
        const validUncommittedLine = encodeFixedWidthRecord('mivb_level2_207', {
          date: '11/25',
          start_time: '10:00:00A',
          duration: '0000:01:00',
          calling_party: '1020',
          dialed_digits: '09175550999',
          completion_status: 'A',
          called_party: 'T001',
          call_identifier: 'SPOOLUN1',
        });
        const oldCommittedMixed = appendToDiskSpool(pbx1, 'OLD-COMMITTED-WITH-UNCOMMITTED', { ts: oldIso });
        markSpoolEntryCommitted(pbx1, oldCommittedMixed);
        const uncommittedId = appendToDiskSpool(pbx1, validUncommittedLine, { ts: oldIso, sourceType: 'tcp' });
        const rotMixed = rotateSpoolSegment(pbx1, new Date(nowMs - 19 * 86_400_000));
        expect(rotMixed).not.toBeNull();

        // Fresh committed entry in active pbx1 spool (< 7 days old) -> must survive retention
        const freshId = appendToDiskSpool(pbx1, 'RECENT-COMMITTED-ACTIVE', { ts: freshIso });
        markSpoolEntryCommitted(pbx1, freshId);

        // Separate PBX #2 old committed active spool -> must expire independently for PBX #2
        insertPeriod('2026-11', '2026-11-01', '2026-11-30', 'open');
        const pbx2OldId = appendToDiskSpool(pbx2, 'PBX2-OLD-COMMITTED', { ts: oldIso });
        markSpoolEntryCommitted(pbx2, pbx2OldId);

        // Before retention: preview should find ONLY fully-committed expired segments (rotOld's 2 segments + pbx2 active), NOT rotMixed!
        const previewBefore = previewDataRetention(
          { spoolRetentionDays: 7, rawRecordsDays: 0, callRecordsDays: 0, eventsAndAlertsDays: 0, auditLogsDays: 0, backupRetentionCount: 0 },
          nowMs
        );
        expect(previewBefore.counts.spoolSegmentsToPrune).toBe(3);

        // Run retention BEFORE committing uncommittedId -> mixed segment MUST stay on disk!
        const firstRun = runDataRetention({
          triggeredBy: 'test-spool',
          now: nowMs,
          policyOverride: {
            spoolRetentionDays: 7,
            rawRecordsDays: 0,
            callRecordsDays: 0,
            eventsAndAlertsDays: 0,
            auditLogsDays: 0,
            backupRetentionCount: 0,
          },
        });
        expect(firstRun.purged.spoolSegmentsPruned).toBe(3);
        expect(firstRun.purged.spoolBytesPruned).toBeGreaterThan(0);
        expect(fs.existsSync(rotMixed!.fullPath)).toBe(true);
        expect(fs.existsSync(rotOld!.fullPath)).toBe(false);
        expect(listSpoolSegments(pbx2)).toHaveLength(0);

        // Simulated restart check: inspect uncommitted entries strictly from disk
        const uncommittedOnDisk = listUncommittedSpoolEntries(pbx1);
        expect(uncommittedOnDisk).toHaveLength(1);
        expect(uncommittedOnDisk[0].entryId).toBe(uncommittedId);

        // Replay uncommitted entry -> posts call & marks committed
        const replay = replayUncommittedSpoolEntries(pbx1);
        expect(replay.recovered).toBe(1);
        expect(replay.failed).toBe(0);
        expect(listUncommittedSpoolEntries(pbx1)).toHaveLength(0);
        expect(db.prepare("SELECT call_identifier FROM logical_calls WHERE call_identifier = 'SPOOLUN1'").get()).toBeDefined();

        // Second retention run after commit now safely expires the old mixed segment while preserving fresh active spool
        const secondRun = runDataRetention({
          triggeredBy: 'test-spool-2',
          now: nowMs,
          policyOverride: {
            spoolRetentionDays: 7,
            rawRecordsDays: 0,
            callRecordsDays: 0,
            eventsAndAlertsDays: 0,
            auditLogsDays: 0,
            backupRetentionCount: 0,
          },
        });
        expect(secondRun.purged.spoolSegmentsPruned).toBe(1);
        expect(fs.existsSync(rotMixed!.fullPath)).toBe(false);
        const remainingPbx1 = listSpoolSegments(pbx1);
        expect(remainingPbx1).toHaveLength(1);
        expect(remainingPbx1[0].isActive).toBe(true);
      } finally {
        db.prepare('DELETE FROM pbx_systems WHERE id = ?').run(pbx2);
      }
    });

    it('exposes spoolRetentionDays over /admin/retention API and updates spool metrics', async () => {
      ensureInitialized();
      resetOperationalTables();
      const suffix = `${Date.now()}`;
      const sysUser = `spool_admin_${suffix}`;
      const sysId = Number(
        db
          .prepare(
            "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Spool Admin', ?, 'System Administrator', NULL, ?, 1)"
          )
          .run(sysUser, `${sysUser}@example.com`, hashPassword('Pass1234!')).lastInsertRowid
      );
      const token = signToken({
        id: sysId,
        username: sysUser,
        fullName: 'Spool Admin',
        email: `${sysUser}@example.com`,
        role: 'System Administrator',
        departmentId: null,
      });

      const app = express();
      app.use(express.json());
      app.use('/api/v1', apiRouter);
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const baseUrl = `http://127.0.0.1:${port}/api/v1`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      try {
        const putRes = await fetch(`${baseUrl}/admin/retention`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            enabled: true,
            rawRecordsDays: 30,
            callRecordsDays: 0,
            eventsAndAlertsDays: 30,
            auditLogsDays: 0,
            spoolRetentionDays: 5,
            backupRetentionCount: 5,
            archiveBeforePurge: true,
          }),
        });
        expect(putRes.status).toBe(200);
        const putJson = (await putRes.json()) as {
          policy: { spoolRetentionDays: number };
          preview: { counts: { spoolSegmentsToPrune: number } };
        };
        expect(putJson.policy.spoolRetentionDays).toBe(5);
        expect(putJson.preview.counts.spoolSegmentsToPrune).toBe(0);
      } finally {
        db.prepare('DELETE FROM audit_logs WHERE username = ?').run(sysUser);
        db.prepare('DELETE FROM users WHERE id = ?').run(sysId);
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
