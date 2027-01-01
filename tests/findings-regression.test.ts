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
  inspectBillingAndRecoveryDiscrepancies,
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
  seedInitialData();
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
        importHistoricalSmdrContent(pbxId, 'legacy-crlf.log', legacyRaw + '\r\n', {
          receivedAt: new Date('2026-12-15T10:00:00Z'),
        })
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

describe('MiCAS Review 2026-12-16 Regressions (Review Items 1–5)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    try {
      db.exec('DROP TRIGGER IF EXISTS trg_test_abort_raw_insert; DROP TRIGGER IF EXISTS trg_test_abort_line2;');
    } catch {
      // ignore cleanup
    }
  });

  it('Item 1: assigns identical billing_period_id and period-filtered totals for cross-month calls in forward and reverse orders, respects locks, and clears period when earlier month is absent', async () => {
    ensureInitialized();
    resetOperationalTables();
    const pbxId = getDefaultPbxId();

    const suffix = `${Date.now()}`;
    const adminUser = `rev1_admin_${suffix}`;
    const adminId = Number(
      db
        .prepare(
          "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Rev1 Admin', ?, 'System Administrator', NULL, ?, 1)"
        )
        .run(adminUser, `${adminUser}@example.com`, hashPassword('Pass1234!')).lastInsertRowid
    );
    const token = signToken({
      id: adminId,
      username: adminUser,
      fullName: 'Rev1 Admin',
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
    const headers = { Authorization: `Bearer ${token}` };

    const novTrunkLeg = encodeFixedWidthRecord('mivb_level2_207', {
      date: '11/30',
      start_time: '11:59:00P',
      duration: '0000:05:15',
      calling_party: '1001',
      dialed_digits: '09175550199',
      completion_status: 'A',
      called_party: 'T001',
      transfer_flag: 'T',
      call_identifier: 'A0010042',
    });
    const decInternalLeg = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/01',
      start_time: '12:01:00A',
      duration: '0000:01:30',
      calling_party: '1001',
      called_party: '1002',
      completion_status: 'T',
      transfer_flag: 'T',
      call_identifier: 'A0010042',
    });
    const novInternalLeg = encodeFixedWidthRecord('mivb_level2_207', {
      date: '11/30',
      start_time: '11:59:00P',
      duration: '0000:01:30',
      calling_party: '1001',
      called_party: '1002',
      completion_status: 'T',
      transfer_flag: 'T',
      call_identifier: 'B0010042',
    });
    const decTrunkLeg = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/01',
      start_time: '12:01:00A',
      duration: '0000:05:15',
      calling_party: '1002',
      dialed_digits: '09175550199',
      completion_status: 'A',
      called_party: 'T001',
      transfer_flag: 'T',
      call_identifier: 'B0010042',
    });

    try {
      const runPair = async (
        firstName: string,
        firstRaw: string,
        secondName: string,
        secondRaw: string,
        cid: string
      ) => {
        resetOperationalTables();
        const novId = insertPeriod('2026-11', '2026-11-01', '2026-11-30', 'open');
        const decId = insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

        expect(
          importHistoricalSmdrContent(pbxId, firstName, firstRaw, {
            importYear: 2026,
            receivedAt: new Date('2026-12-02T01:00:00Z'),
          }).imported
        ).toBe(1);
        expect(
          importHistoricalSmdrContent(pbxId, secondName, secondRaw, {
            importYear: 2026,
            receivedAt: new Date('2026-12-02T01:00:00Z'),
          }).imported
        ).toBe(1);

        const row = db
          .prepare(
            'SELECT started_at, billing_period_id, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = ?'
          )
          .get(cid) as {
          started_at: string;
          billing_period_id: number | null;
          total_duration_sec: number;
          subscriber_charge_centavos: number;
        };

        const novCalls = (await (await fetch(`${baseUrl}/calls?billingPeriodId=${novId}`, { headers })).json()) as {
          total: number;
          directionSummary: { ALL: { count: number; subscriberChargeCentavos: number } };
        };
        const decCalls = (await (await fetch(`${baseUrl}/calls?billingPeriodId=${decId}`, { headers })).json()) as {
          total: number;
          directionSummary: { ALL: { count: number; subscriberChargeCentavos: number } };
        };

        return { novId, decId, row, novCalls, decCalls };
      };

      // Non-upgrade else branch: Nov trunk -> Dec internal (forward) vs Dec internal/trunk reverse
      const forwardElse = await runPair('nov-a.log', novTrunkLeg, 'dec-a.log', decInternalLeg, 'A0010042');
      const reverseElse = await runPair('dec-a.log', decInternalLeg, 'nov-a.log', novTrunkLeg, 'A0010042');

      expect(forwardElse.row.billing_period_id).toBe(forwardElse.novId);
      expect(reverseElse.row.billing_period_id).toBe(reverseElse.novId);
      expect(reverseElse.row).toEqual({ ...forwardElse.row, billing_period_id: reverseElse.novId });
      expect(reverseElse.novCalls.directionSummary.ALL).toMatchObject({ count: 1, subscriberChargeCentavos: 4680 });
      expect(forwardElse.novCalls.directionSummary.ALL).toMatchObject({ count: 1, subscriberChargeCentavos: 4680 });
      expect(reverseElse.decCalls.directionSummary.ALL).toMatchObject({ count: 0, subscriberChargeCentavos: 0 });
      expect(forwardElse.decCalls.directionSummary.ALL).toMatchObject({ count: 0, subscriberChargeCentavos: 0 });

      // Reverse with Dec trunk arriving first, Nov internal second (specifically hits else branch with minStart moving back to Nov)
      const reverseDecTrunkFirst = await runPair('dec-b.log', decTrunkLeg, 'nov-b.log', novInternalLeg, 'B0010042');
      const forwardNovInternalFirst = await runPair('nov-b.log', novInternalLeg, 'dec-b.log', decTrunkLeg, 'B0010042');

      expect(reverseDecTrunkFirst.row.billing_period_id).toBe(reverseDecTrunkFirst.novId);
      expect(forwardNovInternalFirst.row.billing_period_id).toBe(forwardNovInternalFirst.novId);
      expect(reverseDecTrunkFirst.novCalls.directionSummary.ALL).toMatchObject({ count: 1, subscriberChargeCentavos: 4680 });
      expect(forwardNovInternalFirst.novCalls.directionSummary.ALL).toMatchObject({ count: 1, subscriberChargeCentavos: 4680 });
      expect(reverseDecTrunkFirst.decCalls.directionSummary.ALL).toMatchObject({ count: 0, subscriberChargeCentavos: 0 });
      expect(forwardNovInternalFirst.decCalls.directionSummary.ALL).toMatchObject({ count: 0, subscriberChargeCentavos: 0 });

      // Earlier period (November) absent, December present: reverse order must NOT leave billing_period_id stuck on December
      resetOperationalTables();
      const decOnlyId = insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');
      expect(
        importHistoricalSmdrContent(pbxId, 'dec-only-1.log', decTrunkLeg, {
          importYear: 2026,
          receivedAt: new Date('2026-12-02T01:00:00Z'),
        }).imported
      ).toBe(1);
      expect(
        importHistoricalSmdrContent(pbxId, 'nov-absent-2.log', novInternalLeg, {
          importYear: 2026,
          receivedAt: new Date('2026-12-02T01:00:00Z'),
        }).imported
      ).toBe(1);

      const absentRow = db
        .prepare("SELECT started_at, billing_period_id FROM logical_calls WHERE call_identifier = 'B0010042'")
        .get() as { started_at: string; billing_period_id: number | null };
      expect(absentRow).toEqual({
        started_at: '2026-11-30T23:59:00.000Z',
        billing_period_id: null,
      });
      const decOnlyRes = (await (await fetch(`${baseUrl}/calls?billingPeriodId=${decOnlyId}`, { headers })).json()) as {
        total: number;
        directionSummary: { ALL: { count: number; subscriberChargeCentavos: number } };
      };
      expect(decOnlyRes.total).toBe(0);
      expect(decOnlyRes.directionSummary.ALL.subscriberChargeCentavos).toBe(0);

      // Repeat with either month locked -> blocked/quarantined, existing call untouched
      for (const lockMonth of ['2026-11', '2026-12'] as const) {
        resetOperationalTables();
        insertPeriod('2026-11', '2026-11-01', '2026-11-30', 'open');
        insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');
        expect(
          importHistoricalSmdrContent(pbxId, 'first.log', decTrunkLeg, {
            importYear: 2026,
            receivedAt: new Date('2026-12-02T01:00:00Z'),
          }).imported
        ).toBe(1);
        db.prepare('UPDATE billing_periods SET status = ? WHERE period_code = ?').run('locked', lockMonth);
        const secondRes = importHistoricalSmdrContent(pbxId, 'second.log', novInternalLeg, {
          importYear: 2026,
          receivedAt: new Date('2026-12-02T01:00:00Z'),
        });
        expect(secondRes).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });
        const untouched = db
          .prepare("SELECT leg_count, started_at FROM logical_calls WHERE call_identifier = 'B0010042'")
          .get();
        expect(untouched).toEqual({ leg_count: 1, started_at: '2026-12-01T00:01:00.000Z' });
      }
    } finally {
      db.prepare('DELETE FROM audit_logs WHERE username = ?').run(adminUser);
      db.prepare('DELETE FROM users WHERE id = ?').run(adminId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Item 2: skips re-imports with equivalent resolved calendar dates while preserving distinct years, PBXs, repeated lines, different call IDs, audit metadata, and quarantine recovery', () => {
    ensureInitialized();
    resetOperationalTables();
    const pbx1 = getDefaultPbxId();
    const pbx2 = Number(
      db
        .prepare(
          `INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, collection_enabled, status)
           VALUES (1, 'Secondary PBX', '192.168.50.99', 1752, '012', 0, 'disabled')`
        )
        .run().lastInsertRowid
    );

    try {
      insertPeriod('2025-12', '2025-12-01', '2025-12-31', 'open');
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');
      insertPeriod('2026-10', '2026-10-01', '2026-10-31', 'locked');

      const dec14Raw = encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/14',
        start_time: '04:53:02P',
        duration: '0000:05:15',
        calling_party: '1001',
        dialed_digits: '09175550199',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'A0010042',
      });

      // Import with importYear: 2026, then same bytes with startDate..endDate resolving to Dec 14, 2026
      expect(
        importHistoricalSmdrContent(pbx1, 'dec14-year.log', dec14Raw, {
          importYear: 2026,
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      const equivRangeRes = importHistoricalSmdrContent(pbx1, 'dec14-range.log', dec14Raw, {
        startDate: '2026-12-01',
        endDate: '2026-12-15',
        receivedAt: new Date('2026-12-16T09:00:00Z'),
      });
      expect(equivRangeRes).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });

      const decCall = db
        .prepare(
          "SELECT leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'A0010042'"
        )
        .get();
      expect(decCall).toEqual({ leg_count: 1, total_duration_sec: 315, subscriber_charge_centavos: 4680 });

      // Preserves audit fields on stored raw record
      const auditRow = db
        .prepare("SELECT import_year, source_file FROM raw_smdr_records WHERE pbx_id = ? AND parse_status = 'parsed' LIMIT 1")
        .get(pbx1) as { import_year: number | null; source_file: string };
      expect(auditRow).toEqual({ import_year: 2026, source_file: 'dec14-year.log' });

      // Preserves distinct years (2025 vs 2026)
      expect(
        importHistoricalSmdrContent(pbx1, 'dec14-2025.log', dec14Raw, {
          importYear: 2025,
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      // Preserves separate PBXs
      expect(
        importHistoricalSmdrContent(pbx2, 'dec14-pbx2.log', dec14Raw, {
          importYear: 2026,
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      // Preserves valid repeated identical lines within one export
      expect(
        importHistoricalSmdrContent(pbx1, 'dec14-doubled.log', `${dec14Raw}\n${dec14Raw}`, {
          importYear: 2026,
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        }).skippedDuplicateFile
      ).toBe(false);

      // Preserves different call IDs
      const diffIdRaw = encodeFixedWidthRecord('mivb_level2_207', {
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
        importHistoricalSmdrContent(pbx1, 'dec14-diff-id.log', diffIdRaw, {
          importYear: 2026,
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      // Previously quarantined import must still have a path to correction (both reprocess and re-import after unlock)
      const octLockedRaw = encodeFixedWidthRecord('mivb_level2_207', {
        date: '10/14',
        start_time: '10:00:00A',
        duration: '0000:02:00',
        calling_party: '1001',
        dialed_digits: '09175550777',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'OCTQUAR1',
      });
      expect(
        importHistoricalSmdrContent(pbx1, 'oct-locked.log', octLockedRaw, {
          importYear: 2026,
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        })
      ).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });

      // Unlock October and re-import same content via equivalent date range -> must NOT be skipped as duplicate!
      db.prepare("UPDATE billing_periods SET status = 'open' WHERE period_code = '2026-10'").run();
      expect(
        importHistoricalSmdrContent(pbx1, 'oct-unlocked-range.log', octLockedRaw, {
          startDate: '2026-10-01',
          endDate: '2026-10-31',
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        })
      ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      // Once corrected/parsed, repeating with importYear: 2026 now skips cleanly
      expect(
        importHistoricalSmdrContent(pbx1, 'oct-repeat.log', octLockedRaw, {
          importYear: 2026,
          receivedAt: new Date('2026-12-16T08:00:00Z'),
        })
      ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });
    } finally {
      resetOperationalTables();
      db.prepare('DELETE FROM pbx_systems WHERE id = ?').run(pbx2);
    }
  });

  it('Item 3: fingerprints canonical grouped records so intact vs 80/80/47 wrapped exports skip in both orders while preserving checksums, ambiguous fragment quarantine, and pre-upgrade fingerprints', () => {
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
    const wrapped80 = `${raw.slice(0, 80)}\n${raw.slice(80, 160)}\r\n${raw.slice(160)}`;
    const checksumIntact = crypto.createHash('sha256').update(raw).digest('hex');
    const checksumWrapped = crypto.createHash('sha256').update(wrapped80).digest('hex');

    // Order A: Intact 207 first, wrapped 80/80/47 second
    expect(
      importHistoricalSmdrContent(pbxId, 'intact.log', raw, {
        importYear: 2026,
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });
    expect(
      importHistoricalSmdrContent(pbxId, 'wrapped.log', wrapped80, {
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });
    expect(
      db.prepare("SELECT source_checksum FROM raw_smdr_records WHERE source_file = 'intact.log'").get()
    ).toEqual({ source_checksum: checksumIntact });
    expect(
      db.prepare("SELECT leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'A0010042'").get()
    ).toEqual({ leg_count: 1, total_duration_sec: 315, subscriber_charge_centavos: 4680 });

    // Order B: Wrapped 80/80/47 first, intact 207 second
    resetOperationalTables();
    insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');
    expect(
      importHistoricalSmdrContent(pbxId, 'wrapped-first.log', wrapped80, {
        importYear: 2026,
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });
    expect(
      importHistoricalSmdrContent(pbxId, 'intact-second.log', raw, {
        importYear: 2026,
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });
    expect(
      db.prepare("SELECT source_checksum FROM raw_smdr_records WHERE source_file = 'wrapped-first.log'").get()
    ).toEqual({ source_checksum: checksumWrapped });
    expect(
      db.prepare("SELECT leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'A0010042'").get()
    ).toEqual({ leg_count: 1, total_duration_sec: 315, subscriber_charge_centavos: 4680 });

    // Ambiguous fragments still held for review
    const ambiguous = `${raw.slice(0, 50)}\n${raw.slice(50)}`;
    expect(
      importHistoricalSmdrContent(pbxId, 'ambig.log', ambiguous, {
        importYear: 2026,
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 1, skippedDuplicateFile: false });

    // Pre-upgrade fingerprint compatibility (old intact content_fingerprint = sha256(raw), import_year = 2026, no resolved_dates_signature)
    resetOperationalTables();
    insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');
    db.prepare(
      `INSERT INTO raw_smdr_records (
        pbx_id, received_at, source_type, source_file, source_checksum, content_fingerprint,
        import_year, source_line, raw_text, record_length, parse_status
      ) VALUES (?, '2026-12-15T10:00:00.000Z', 'import', 'preupgrade.log', ?, ?, 2026, 1, ?, ?, 'parsed')`
    ).run(pbxId, checksumIntact, checksumIntact, raw, raw.length);

    expect(
      importHistoricalSmdrContent(pbxId, 'postupgrade-wrap.log', wrapped80, {
        startDate: '2026-12-01',
        endDate: '2026-12-15',
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });

    // Pre-upgrade wrapped export (old physical-line fingerprint != canonical sha256(raw)) -> initSchema() normalizes content_fingerprint while preserving source_checksum
    resetOperationalTables();
    insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');
    const oldPhysicalWrappedFp = crypto.createHash('sha256').update(wrapped80.replace(/\r\n/g, '\n')).digest('hex');
    db.prepare(
      `INSERT INTO raw_smdr_records (
        pbx_id, received_at, source_type, source_file, source_checksum, content_fingerprint,
        import_year, source_line, raw_text, record_length, parse_status
      ) VALUES (?, '2026-12-15T10:00:00.000Z', 'import', 'preupgrade-wrapped.log', ?, ?, 2026, 1, ?, ?, 'parsed')`
    ).run(pbxId, checksumWrapped, oldPhysicalWrappedFp, raw, raw.length);

    initSchema();
    const migratedWrapped = db
      .prepare("SELECT source_checksum, content_fingerprint FROM raw_smdr_records WHERE source_file = 'preupgrade-wrapped.log'")
      .get() as { source_checksum: string; content_fingerprint: string };
    expect(migratedWrapped.source_checksum).toBe(checksumWrapped);
    expect(migratedWrapped.content_fingerprint).not.toBe(oldPhysicalWrappedFp);

    expect(
      importHistoricalSmdrContent(pbxId, 'postupgrade-intact.log', raw, {
        startDate: '2026-12-01',
        endDate: '2026-12-15',
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });
  });

  it('Item 4: tracks spool_entry_id atomically so lost acknowledgements do not duplicate committed legs while preserving pre-commit recovery and duplicate raw_text live calls', () => {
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

    // Mode ack: commit via ingestRawSmdrLine, then strip newest ack line to simulate crash before ack
    const res1 = ingestRawSmdrLine(pbxId, raw, 'tcp', {
      receivedAt: new Date('2026-12-15T10:00:00Z'),
    });
    expect(res1.parseStatus).toBe('parsed');

    const ackPath = path.join(SPOOL_DIR, `pbx_${pbxId}.acks`);
    const ackLines = fs.readFileSync(ackPath, 'utf8').trimEnd().split(/\r?\n/);
    expect(ackLines.length).toBeGreaterThanOrEqual(1);
    ackLines.pop();
    fs.writeFileSync(ackPath, ackLines.length > 0 ? ackLines.join('\n') + '\n' : '', 'utf8');
    expect(listUncommittedSpoolEntries(pbxId)).toHaveLength(1);

    // Replay must acknowledge existing committed ID WITHOUT inserting another leg or doubling duration
    const ackReplay = replayUncommittedSpoolEntries(pbxId);
    expect(ackReplay.failed).toBe(0);
    expect(ackReplay.recovered).toBe(0);
    expect(listUncommittedSpoolEntries(pbxId)).toHaveLength(0);
    expect(
      db.prepare("SELECT leg_count, total_duration_sec, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'A0010042'").get()
    ).toEqual({ leg_count: 1, total_duration_sec: 315, subscriber_charge_centavos: 4680 });

    // Repeated replay is a clean no-op
    const repeatReplay = replayUncommittedSpoolEntries(pbxId);
    expect(repeatReplay.recovered).toBe(0);
    expect(repeatReplay.failed).toBe(0);
    expect(repeatReplay.entries).toHaveLength(0);

    // Pre-commit interruption (entry only in spool, nothing in SQLite) still recovers once
    const rawPreCommit = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/14',
      start_time: '05:10:00P',
      duration: '0000:02:00',
      calling_party: '1002',
      dialed_digits: '09175550888',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'PRECOMM1',
    });
    appendToDiskSpool(pbxId, rawPreCommit, {
      sourceType: 'tcp',
      ts: '2026-12-15T11:00:00.000Z',
    });
    const preCommitReplay = replayUncommittedSpoolEntries(pbxId);
    expect(preCommitReplay.recovered).toBe(1);
    expect(preCommitReplay.failed).toBe(0);
    expect(listUncommittedSpoolEntries(pbxId)).toHaveLength(0);
    expect(
      db.prepare("SELECT leg_count, total_duration_sec FROM logical_calls WHERE call_identifier = 'PRECOMM1'").get()
    ).toEqual({ leg_count: 1, total_duration_sec: 120 });

    // Live TCP identical raw_text calls are NEVER deduplicated solely by raw text
    const liveDup1 = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/14',
      start_time: '06:00:00P',
      duration: '0000:01:00',
      calling_party: '1003',
      dialed_digits: '09175550999',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'LIVETXT1',
    });
    ingestRawSmdrLine(pbxId, liveDup1, 'tcp', { receivedAt: new Date('2026-12-15T12:00:00Z') });
    ingestRawSmdrLine(pbxId, liveDup1, 'tcp', { receivedAt: new Date('2026-12-15T12:00:05Z') });
    expect(
      db.prepare("SELECT leg_count, total_duration_sec FROM logical_calls WHERE call_identifier = 'LIVETXT1'").get()
    ).toEqual({ leg_count: 2, total_duration_sec: 120 });
  });

  it('Item 5: preserves historical import context in spool so rolled-back imports recover to the right year/period, quarantines missing legacy metadata & incomplete batches, enforces locks, and deduplicates original file retries', () => {
    ensureInitialized();
    resetOperationalTables();
    const pbxId = getDefaultPbxId();
    insertPeriod('2025-11', '2025-11-01', '2025-11-30', 'locked');
    insertPeriod('2025-12', '2025-12-01', '2025-12-31', 'open');
    insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

    const dec14Raw = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/14',
      start_time: '04:53:02P',
      duration: '0000:05:15',
      calling_party: '1001',
      dialed_digits: '09175550199',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'A0010042',
    });

    // Mode year: simulate SQLite trigger aborting insert on Dec 14, 2025 received in Dec 2026
    db.exec(`
      CREATE TRIGGER trg_test_abort_raw_insert BEFORE INSERT ON raw_smdr_records
      BEGIN
        SELECT RAISE(ABORT, 'simulated raw insert failure');
      END;
    `);
    expect(() =>
      importHistoricalSmdrContent(pbxId, 'dec-2025.log', dec14Raw, {
        importYear: 2025,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      })
    ).toThrow(/simulated raw insert failure/);
    db.exec('DROP TRIGGER IF EXISTS trg_test_abort_raw_insert;');
    expect((db.prepare('SELECT COUNT(*) as c FROM logical_calls').get() as { c: number }).c).toBe(0);

    // Replay recovers 1 call dated 2025-12-14 (NOT 2026-12-14!)
    const yearReplay = replayUncommittedSpoolEntries(pbxId);
    expect(yearReplay.failed).toBe(0);
    expect(yearReplay.recovered).toBe(1);
    const recoveredCall = db
      .prepare("SELECT started_at, billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'A0010042'")
      .get();
    expect(recoveredCall).toEqual({
      started_at: '2025-12-14T16:53:02.000Z',
      billing_status: 'UNRATED',
      subscriber_charge_centavos: 0,
    });
    expect(db.prepare("SELECT id FROM logical_calls WHERE started_at LIKE '2026%'").get()).toBeUndefined();

    // Retry of the original file afterwards MUST skip duplicate cleanly (both explicit year & equivalent range)
    expect(
      importHistoricalSmdrContent(pbxId, 'dec-2025.log', dec14Raw, {
        importYear: 2025,
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });
    expect(
      importHistoricalSmdrContent(pbxId, 'dec-2025-range.log', dec14Raw, {
        startDate: '2025-12-01',
        endDate: '2025-12-31',
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });

    // Missing legacy metadata on an import spool entry MUST quarantine instead of mis-dating into 2026
    const legacyLostMetaRaw = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/10',
      start_time: '09:00:00A',
      duration: '0000:01:30',
      calling_party: '1002',
      dialed_digits: '09175550200',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'LEGMISS1',
    });
    appendToDiskSpool(pbxId, legacyLostMetaRaw, {
      sourceType: 'import',
      ts: '2026-12-15T10:00:00.000Z',
    });
    replayUncommittedSpoolEntries(pbxId);
    expect(db.prepare("SELECT id FROM logical_calls WHERE call_identifier = 'LEGMISS1'").get()).toBeUndefined();
    expect(
      db.prepare("SELECT e.id FROM smdr_parse_errors e JOIN raw_smdr_records r ON r.id = e.raw_record_id WHERE r.raw_text = ? AND e.resolved = 0").get(legacyLostMetaRaw)
    ).toBeDefined();

    // Locked historical period during replay quarantines safely without posting calls
    const novLocked2025 = encodeFixedWidthRecord('mivb_level2_207', {
      date: '11/20',
      start_time: '09:00:00A',
      duration: '0000:01:30',
      calling_party: '1003',
      dialed_digits: '09175550300',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'NOVLOCK25',
    });
    db.exec(`
      CREATE TRIGGER trg_test_abort_raw_insert BEFORE INSERT ON raw_smdr_records
      BEGIN
        SELECT RAISE(ABORT, 'simulated lock abort');
      END;
    `);
    expect(() =>
      importHistoricalSmdrContent(pbxId, 'nov-2025-locked.log', novLocked2025, {
        importYear: 2025,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      })
    ).toThrow(/simulated lock abort/);
    db.exec('DROP TRIGGER IF EXISTS trg_test_abort_raw_insert;');
    replayUncommittedSpoolEntries(pbxId);
    expect(db.prepare("SELECT id FROM logical_calls WHERE call_identifier = 'NOVLOCK25'").get()).toBeUndefined();
    expect(
      db.prepare("SELECT id FROM smdr_parse_errors WHERE error_code = 'LOCKED_BILLING_PERIOD' AND resolved = 0").get()
    ).toBeDefined();

    // Multi-line batch failure (abort on line 2): replay either restores complete batch into 2025 or quarantines incomplete batch
    const batchLine1 = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/11',
      start_time: '10:00:00A',
      duration: '0000:01:00',
      calling_party: '1004',
      dialed_digits: '09175550401',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'BATCH25A',
    });
    const batchLine2 = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/12',
      start_time: '11:00:00A',
      duration: '0000:02:00',
      calling_party: '1004',
      dialed_digits: '09175550402',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'BATCH25B',
    });
    db.exec(`
      CREATE TRIGGER trg_test_abort_line2 BEFORE INSERT ON raw_smdr_records
      WHEN NEW.source_line = 2
      BEGIN
        SELECT RAISE(ABORT, 'simulated mid-batch abort');
      END;
    `);
    expect(() =>
      importHistoricalSmdrContent(pbxId, 'batch-2025.log', `${batchLine1}\n${batchLine2}`, {
        importYear: 2025,
        receivedAt: new Date('2026-12-15T10:00:00Z'),
      })
    ).toThrow(/simulated mid-batch abort/);
    db.exec('DROP TRIGGER IF EXISTS trg_test_abort_line2;');

    // Whole transaction rolled back -> zero calls exist before replay
    expect(db.prepare("SELECT id FROM logical_calls WHERE call_identifier IN ('BATCH25A', 'BATCH25B')").all()).toHaveLength(0);

    // Replay restores both batch entries cleanly to 2025
    replayUncommittedSpoolEntries(pbxId);
    const restoredBatch = db
      .prepare("SELECT call_identifier, started_at FROM logical_calls WHERE call_identifier IN ('BATCH25A', 'BATCH25B') ORDER BY call_identifier")
      .all();
    expect(restoredBatch).toEqual([
      { call_identifier: 'BATCH25A', started_at: '2025-12-11T10:00:00.000Z' },
      { call_identifier: 'BATCH25B', started_at: '2025-12-12T11:00:00.000Z' },
    ]);

    // Retry of original multi-line file skips duplicate
    expect(
      importHistoricalSmdrContent(pbxId, 'batch-2025.log', `${batchLine1}\n${batchLine2}`, {
        importYear: 2025,
        receivedAt: new Date('2026-12-16T08:00:00Z'),
      })
    ).toEqual({ imported: 0, quarantined: 0, skippedDuplicateFile: true });

    // Incomplete batch (truncated before completion) written directly to spool MUST hold in quarantine for review!
    const spoolPath = path.join(SPOOL_DIR, `pbx_${pbxId}.spool`);
    const incompleteEntry = JSON.stringify({
      id: crypto.randomUUID(),
      ts: '2026-12-15T10:00:00.000Z',
      sourceType: 'import',
      raw: encodeFixedWidthRecord('mivb_level2_207', {
        date: '12/13',
        start_time: '09:30:00A',
        duration: '0000:01:00',
        calling_party: '1005',
        dialed_digits: '09175550500',
        completion_status: 'A',
        called_party: 'T001',
        call_identifier: 'INCOMP25',
      }),
      meta: {
        hasImportContext: true,
        importYear: 2025,
        sourceFile: 'incomplete-2025.log',
        batchId: 'incomplete-batch-1',
        batchIndex: 0,
        batchTotal: 2,
      },
    });
    fs.appendFileSync(spoolPath, incompleteEntry + '\n', 'utf8');
    replayUncommittedSpoolEntries(pbxId);
    expect(db.prepare("SELECT id FROM logical_calls WHERE call_identifier = 'INCOMP25'").get()).toBeUndefined();
    expect(
      db.prepare("SELECT id FROM smdr_parse_errors WHERE error_code = 'INCOMPLETE_IMPORT_BATCH' AND resolved = 0").get()
    ).toBeDefined();
  });

  it('inspectBillingAndRecoveryDiscrepancies reports existing cross-month drift, duplicate historical imports, and spool findings read-only without mutating locked periods', () => {
    ensureInitialized();
    resetOperationalTables();
    const pbxId = getDefaultPbxId();
    const novId = insertPeriod('2026-11', '2026-11-01', '2026-11-30', 'locked');
    const decId = insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

    // Seed pre-upgrade cross-month drift: call started Nov 30, 2026 but billing_period_id points to Dec
    const driftedCallId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, call_identifier, calling_party, called_party,
            extension_number, direction, destination_type, outcome, billing_status,
            started_at, ended_at, total_duration_sec, billable_duration_sec, leg_count,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos, billing_period_id
          ) VALUES (?, ?, 1, 'DRIFT01', '1001', 'T001', '1001', 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '2026-11-30T23:59:00.000Z', '2026-12-01T00:04:15.000Z', 315, 315, 2, 3600, 4680, 432, ?)`
        )
        .run('drift-corr-1', pbxId, decId).lastInsertRowid
    );

    // Seed two pre-upgrade duplicate historical import records for Dec 14, 2026
    const dupRaw = encodeFixedWidthRecord('mivb_level2_207', {
      date: '12/14',
      start_time: '04:53:02P',
      duration: '0000:05:15',
      calling_party: '1001',
      dialed_digits: '09175550199',
      completion_status: 'A',
      called_party: 'T001',
      call_identifier: 'DUPHIST1',
    });
    for (const [idx, fname] of ['hist-year.log', 'hist-range.log'].entries()) {
      const rId = Number(
        db
          .prepare(
            `INSERT INTO raw_smdr_records (
              pbx_id, received_at, source_type, source_file, source_checksum,
              import_year, import_start_date, import_end_date, source_line, raw_text, record_length, parse_status
            ) VALUES (?, ?, 'import', ?, ?, ?, ?, ?, 1, ?, ?, 'parsed')`
          )
          .run(
            pbxId,
            `2026-12-15T1${idx}:00:00.000Z`,
            fname,
            `chk-${idx}`,
            idx === 0 ? 2026 : null,
            idx === 1 ? '2026-12-01' : null,
            idx === 1 ? '2026-12-15' : null,
            dupRaw,
            dupRaw.length
          ).lastInsertRowid
      );
      const lcId = Number(
        db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, call_identifier, calling_party, called_party,
              extension_number, direction, destination_type, outcome, billing_status,
              started_at, ended_at, total_duration_sec, billable_duration_sec, leg_count,
              base_cost_centavos, subscriber_charge_centavos, tax_centavos, billing_period_id
            ) VALUES (?, ?, 1, 'DUPHIST1', '1001', 'T001', '1001', 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '2026-12-14T16:53:02.000Z', '2026-12-14T16:58:17.000Z', 315, 315, 1, 3600, 4680, 432, ?)`
          )
          .run(`dup-corr-${idx}`, pbxId, decId).lastInsertRowid
      );
      db.prepare(
        `INSERT INTO call_legs (
          raw_record_id, logical_call_id, pbx_id, parser_profile, record_type, started_at, year_inferred, duration_sec,
          calling_party, called_party, completion_status, parsed_fields_json
        ) VALUES (?, ?, ?, 'mivb_level2_207', 'call', '2026-12-14T16:53:02.000Z', 0, 315, '1001', 'T001', 'A', '[]')`
      ).run(rId, lcId, pbxId);
    }

    // Seed a legacy uncommitted import spool entry
    appendToDiskSpool(pbxId, dupRaw, { sourceType: 'import', ts: '2026-12-15T10:00:00.000Z' });

    const audit = inspectBillingAndRecoveryDiscrepancies();
    expect(audit.crossMonthPeriodMismatches).toEqual([
      expect.objectContaining({
        logicalCallId: driftedCallId,
        callIdentifier: 'DRIFT01',
        storedBillingPeriodId: decId,
        storedPeriodCode: '2026-12',
        expectedBillingPeriodId: novId,
        expectedPeriodCode: '2026-11',
        expectedPeriodStatus: 'locked',
        touchesLockedPeriod: true,
      }),
    ]);
    expect(audit.duplicateHistoricalBatches).toHaveLength(1);
    expect(audit.duplicateHistoricalBatches[0].occurrences).toHaveLength(2);
    expect(audit.uncommittedSpoolFindings).toEqual([
      expect.objectContaining({
        pbxId,
        sourceType: 'import',
        issue: 'MISSING_IMPORT_METADATA',
      }),
    ]);

    // Verify strictly read-only: drifted call and locked period were NOT modified
    expect(
      db.prepare('SELECT billing_period_id FROM logical_calls WHERE id = ?').get(driftedCallId)
    ).toEqual({ billing_period_id: decId });
    expect(db.prepare('SELECT status FROM billing_periods WHERE id = ?').get(novId)).toEqual({ status: 'locked' });
  });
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


