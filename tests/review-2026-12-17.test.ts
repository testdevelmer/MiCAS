import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const isolatedDir = vi.hoisted(() => {
  const dir = `/tmp/smdr-insight-review17-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { hashPassword, signToken } from '../src/server/auth.ts';
import { db, initSchema, SPOOL_DIR } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import {
  dismissQuarantinedOverlapRecords,
  importHistoricalSmdrContent,
  ingestRawSmdrLine,
  inspectBillingAndRecoveryDiscrepancies,
  reprocessQuarantinedRecords,
} from '../src/server/smdr/collector.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';

function ensureInitialized() {
  initSchema();
  seedInitialData();
}

function resetOperationalDataForCleanRun() {
  db.exec(`
    DELETE FROM alert_events;
    DELETE FROM call_charges;
    DELETE FROM call_legs;
    DELETE FROM logical_calls;
    DELETE FROM smdr_parse_errors;
    DELETE FROM raw_smdr_records;
    DELETE FROM billing_adjustments;
    DELETE FROM billing_periods;
    DELETE FROM audit_logs;
    UPDATE pbx_systems SET records_received = 0, error_count = 0;
  `);
  if (fs.existsSync(SPOOL_DIR)) {
    for (const f of fs.readdirSync(SPOOL_DIR)) {
      fs.rmSync(path.join(SPOOL_DIR, f), { force: true });
    }
  }
}

function insertPeriod(code: string, start: string, end: string, status: 'open' | 'locked' = 'open'): number {
  const res = db
    .prepare(
      `INSERT INTO billing_periods (period_code, start_date, end_date, status, locked_at, locked_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(code, start, end, status, status === 'locked' ? new Date().toISOString() : null, status === 'locked' ? 'test' : null);
  return Number(res.lastInsertRowid);
}

function rawCall(overrides: Record<string, string | undefined> = {}): string {
  return encodeFixedWidthRecord('mivb_level2_207', {
    date: '12/14',
    start_time: '04:53:02P',
    duration: '0000:05:15',
    calling_party: '1001',
    dialed_digits: '09175550199',
    completion_status: 'A',
    called_party: 'T001',
    call_identifier: 'A0010042',
    ...overrides,
  });
}

function seedAdminAndBillingTokens() {
  const ensureUser = (username: string, role: string) => {
    const existing = db.prepare('SELECT id, username, full_name, email, role, department_id FROM users WHERE username = ?').get(username) as
      | { id: number; username: string; full_name: string; email: string; role: string; department_id: number | null }
      | undefined;
    if (existing) return existing;
    const ins = db
      .prepare(
        `INSERT INTO users (username, full_name, email, role, password_hash, active)
         VALUES (?, ?, ?, ?, ?, 1)`
      )
      .run(username, username, `${username}@localhost`, role, hashPassword('Str0ng!Pass123'));
    return {
      id: Number(ins.lastInsertRowid),
      username,
      full_name: username,
      email: `${username}@localhost`,
      role,
      department_id: null,
    };
  };

  const sysAdmin = ensureUser('sys_review17', 'System Administrator');
  const billAdmin = ensureUser('bill_review17', 'Billing Administrator');
  const auditor = ensureUser('auditor_review17', 'Auditor');

  return {
    sysToken: signToken({
      id: sysAdmin.id,
      username: sysAdmin.username,
      fullName: sysAdmin.full_name,
      email: sysAdmin.email,
      role: 'System Administrator',
      departmentId: null,
    }),
    billToken: signToken({
      id: billAdmin.id,
      username: billAdmin.username,
      fullName: billAdmin.full_name,
      email: billAdmin.email,
      role: 'Billing Administrator',
      departmentId: null,
    }),
    auditorToken: signToken({
      id: auditor.id,
      username: auditor.username,
      fullName: auditor.full_name,
      email: auditor.email,
      role: 'Auditor',
      departmentId: null,
    }),
  };
}

function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}/api/v1`,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

describe('MiCAS Review 2026-12-17 Verification & Edge Cases', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(() => {
    if (db.open) db.close();
    fs.rmSync(isolatedDir, { recursive: true, force: true });
  });

  describe('Issue 1: Effective-date tariff selection, drafts, unrated retention, and explicit overrides', () => {
    it('keeps 2025 calls (year) and expired 2026 calls (expired) UNRATED with ₱0.00 and preserves intentional free calls', () => {
      ensureInitialized();
      resetOperationalDataForCleanRun();
      insertPeriod('2025-12', '2025-12-01', '2025-12-31', 'open');
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

      // Year mode: Dec 14, 2025 before seeded 2026-01-01 tariff
      const res2025 = importHistoricalSmdrContent(1, 'dec2025.smdr', rawCall({ date: '12/14' }), {
        importYear: 2025,
        receivedAt: new Date('2026-12-16T12:00:00Z'),
      });
      expect(res2025).toEqual({ imported: 1, quarantined: 0, skippedDuplicateFile: false });

      const call2025 = db
        .prepare("SELECT id, billing_status, subscriber_charge_centavos, base_cost_centavos, classification_reason FROM logical_calls WHERE started_at LIKE '2025-12-14%'")
        .get() as {
        id: number;
        billing_status: string;
        subscriber_charge_centavos: number;
        base_cost_centavos: number;
        classification_reason: string;
      };
      expect(call2025.billing_status).toBe('UNRATED');
      expect(call2025.subscriber_charge_centavos).toBe(0);
      expect(call2025.base_cost_centavos).toBe(0);
      expect(call2025.classification_reason).toMatch(/precedes|2026-01-01|Unrated/i);

      const trace2025 = db
        .prepare('SELECT rate_version_id, trace_json FROM call_charges WHERE logical_call_id = ? ORDER BY id DESC LIMIT 1')
        .get(call2025.id) as { rate_version_id: number | null; trace_json: string };
      expect(trace2025.rate_version_id).toBeNull();
      expect(JSON.parse(trace2025.trace_json).reason).toMatch(/2026-01-01/);

      // Intentional free calls (internal, inbound, toll-free, private tie trunk) remain FREE outside tariff validity
      const extCall = rawCall({
        date: '12/14',
        dialed_digits: '1002',
        called_party: '1002',
        call_identifier: 'INT2025',
      });
      const inbCall = rawCall({
        date: '12/14',
        calling_party: 'T001',
        called_party: '1001',
        dialed_digits: ' ',
        call_identifier: 'INB2025',
      });
      const tfCall = rawCall({
        date: '12/14',
        dialed_digits: '18001001234',
        call_identifier: 'TF2025',
      });
      importHistoricalSmdrContent(1, 'free2025.smdr', `${extCall}\n${inbCall}\n${tfCall}`, {
        importYear: 2025,
        receivedAt: new Date('2026-12-16T12:00:00Z'),
      });
      const freeStatuses = db
        .prepare("SELECT call_identifier, billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier IN ('INT2025','INB2025','TF2025') ORDER BY call_identifier")
        .all() as Array<{ call_identifier: string; billing_status: string; subscriber_charge_centavos: number }>;
      expect(freeStatuses).toEqual([
        { call_identifier: 'INB2025', billing_status: 'FREE', subscriber_charge_centavos: 0 },
        { call_identifier: 'INT2025', billing_status: 'FREE', subscriber_charge_centavos: 0 },
        { call_identifier: 'TF2025', billing_status: 'FREE', subscriber_charge_centavos: 0 },
      ]);

      // Expired mode: set rate_versions.effective_to = '2026-11-30' then import Dec 14, 2026
      const origEffective = db.prepare('SELECT id, effective_to FROM rate_versions').all() as Array<{ id: number; effective_to: string | null }>;
      db.exec("UPDATE rate_versions SET effective_to = '2026-11-30'");
      try {
        importHistoricalSmdrContent(1, 'dec2026-exp.smdr', rawCall({ date: '12/14' }), {
          importYear: 2026,
          receivedAt: new Date('2026-12-16T12:00:00Z'),
        });
        const call2026Exp = db
          .prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE started_at LIKE '2026-12-14%'")
          .get() as { billing_status: string; subscriber_charge_centavos: number };
        expect(call2026Exp).toEqual({ billing_status: 'UNRATED', subscriber_charge_centavos: 0 });
      } finally {
        const restoreStmt = db.prepare('UPDATE rate_versions SET effective_to = ? WHERE id = ?');
        for (const r of origEffective) restoreStmt.run(r.effective_to, r.id);
      }
    });

    it('honors inclusive boundaries, validity gaps, drafts vs published versions, future-only plans, historical rerating, markup, and audited overrides over HTTP', async () => {
      ensureInitialized();
      resetOperationalDataForCleanRun();
      const { billToken } = seedAdminAndBillingTokens();
      const srv = await startTestServer();
      const pbxId = 1;
      const origPlan = (db.prepare('SELECT default_tariff_plan_id FROM pbx_systems WHERE id = ?').get(pbxId) as { default_tariff_plan_id: number | null }).default_tariff_plan_id;
      const origMarkups = db.prepare('SELECT id, subscriber_markup_pct FROM digit_patterns').all() as Array<{ id: number; subscriber_markup_pct: number }>;

      try {
        // Create dedicated plan with Jan version (expired Jan 31), validity gap Feb, Draft Mar, Future-only Apr 1..
        const planRes = await fetch(`${srv.baseUrl}/tariffs/plans`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({
            name: 'Review17 Timeline Plan',
            description: 'Boundary and draft verification',
            localCallsFree: true,
            taxPercent: 0,
            seedDefaultRules: true,
            effectiveFrom: '2026-01-01',
            effectiveTo: '2026-01-31',
          }),
        });
        expect(planRes.status).toBe(201);
        const planJson = (await planRes.json()) as { id: number };
        const janVersionRow = db
          .prepare('SELECT id FROM rate_versions WHERE tariff_plan_id = ? ORDER BY id ASC LIMIT 1')
          .get(planJson.id) as { id: number };
        const janVersionId = janVersionRow.id;
        // Normalize Jan mobile rate to 600 centavos/min (0% markup, 0% tax -> 3600 centavos for 5m15s = 6 mins)
        db.prepare(
          "UPDATE digit_patterns SET initial_charge_centavos = 600, subsequent_charge_centavos = 600, subscriber_markup_pct = 0, tax_percent = 0 WHERE rate_version_id = ? AND call_type = 'MOBILE'"
        ).run(janVersionId);
        db.prepare('UPDATE pbx_systems SET default_tariff_plan_id = ? WHERE id = ?').run(planJson.id, pbxId);

        const buildMobilePatterns = (rateCentavosPerMin: number) => [
          {
            rateName: 'Timeline Mobile',
            callType: 'MOBILE' as const,
            pattern: '^09',
            priority: 30,
            initialChargeCentavos: rateCentavosPerMin,
            initialIntervalSec: 60,
            subsequentChargeCentavos: rateCentavosPerMin,
            subsequentIntervalSec: 60,
            connectionFeeCentavos: 0,
            minimumChargeCentavos: 0,
            minDurationSec: 0,
            subscriberMarkupPct: 0,
            fixedFeeCentavos: 0,
            roundingMode: 'ceil' as const,
            taxPercent: 0,
            enabled: true,
          },
        ];

        // Save Draft version covering 2026-02-01..2026-02-28 (must NOT rate calls yet!)
        const draftRes = await fetch(`${srv.baseUrl}/tariffs/versions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({
            tariffPlanId: planJson.id,
            effectiveFrom: '2026-02-01',
            effectiveTo: '2026-02-28',
            status: 'draft',
            note: 'Feb draft version',
            patterns: buildMobilePatterns(1200),
          }),
        });
        expect(draftRes.status).toBe(201);
        const draftJson = (await draftRes.json()) as { versionId: number; status: string };
        expect(draftJson.status).toBe('draft');

        // Create future-only published version starting 2099-01-01 -> must NOT set is_active = 1 today
        const futRes = await fetch(`${srv.baseUrl}/tariffs/versions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({
            tariffPlanId: planJson.id,
            effectiveFrom: '2099-01-01',
            status: 'published',
            note: 'Future 2099 schedule',
            patterns: buildMobilePatterns(1800),
          }),
        });
        expect(futRes.status).toBe(201);
        const futJson = (await futRes.json()) as { versionId: number };
        const futRow = db.prepare('SELECT is_active FROM rate_versions WHERE id = ?').get(futJson.versionId) as { is_active: number };
        expect(futRow.is_active).toBe(0);

        // Add published April+ version (2026-04-01..) keeping March as a validity gap
        const aprRes = await fetch(`${srv.baseUrl}/tariffs/versions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({
            tariffPlanId: planJson.id,
            effectiveFrom: '2026-04-01',
            status: 'published',
            note: 'April 2026 schedule',
            patterns: buildMobilePatterns(900),
          }),
        });
        expect(aprRes.status).toBe(201);
        const aprJson = (await aprRes.json()) as { versionId: number };

        insertPeriod('2026-01', '2026-01-01', '2026-01-31', 'open');
        insertPeriod('2026-02', '2026-02-01', '2026-02-28', 'open');
        insertPeriod('2026-03', '2026-03-01', '2026-03-31', 'open');
        insertPeriod('2026-04', '2026-04-01', '2026-04-30', 'open');

        // Inclusive Jan 1 & Jan 31 boundaries rated by Jan version; Feb draft & Mar gap remain UNRATED; Apr 1 boundary rated by Apr version
        const batchLines = [
          rawCall({ date: '01/01', called_party: 'T999', call_identifier: 'TJAN01' }),
          rawCall({ date: '01/31', called_party: 'T999', call_identifier: 'TJAN31' }),
          rawCall({ date: '02/15', called_party: 'T999', call_identifier: 'TFEB15' }),
          rawCall({ date: '03/15', called_party: 'T999', call_identifier: 'TMAR15' }),
          rawCall({ date: '04/01', called_party: 'T999', call_identifier: 'TAPR01' }),
        ].join('\n');
        importHistoricalSmdrContent(pbxId, 'timeline.smdr', batchLines, {
          importYear: 2026,
          receivedAt: new Date('2026-05-01T00:00:00Z'),
        });

        const callsById = Object.fromEntries(
          (
            db
              .prepare("SELECT call_identifier, billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier LIKE 'T%'")
              .all() as Array<{ call_identifier: string; billing_status: string; subscriber_charge_centavos: number }>
          ).map((r) => [r.call_identifier, r])
        );
        expect(callsById.TJAN01).toEqual({ call_identifier: 'TJAN01', billing_status: 'RATED', subscriber_charge_centavos: 3600 });
        expect(callsById.TJAN31).toEqual({ call_identifier: 'TJAN31', billing_status: 'RATED', subscriber_charge_centavos: 3600 });
        expect(callsById.TFEB15).toEqual({ call_identifier: 'TFEB15', billing_status: 'UNRATED', subscriber_charge_centavos: 0 });
        expect(callsById.TMAR15).toEqual({ call_identifier: 'TMAR15', billing_status: 'UNRATED', subscriber_charge_centavos: 0 });
        expect(callsById.TAPR01).toEqual({ call_identifier: 'TAPR01', billing_status: 'RATED', subscriber_charge_centavos: 5400 });

        // Publishing Feb draft rates TFEB15 while leaving TMAR15 gap UNRATED
        const pubRes = await fetch(`${srv.baseUrl}/tariffs/versions/${draftJson.versionId}/publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({ reRateFromDate: '2026-02-01' }),
        });
        expect(pubRes.status).toBe(200);
        expect(
          db.prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TFEB15'").get()
        ).toEqual({ billing_status: 'RATED', subscriber_charge_centavos: 7200 });
        expect(
          db.prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TMAR15'").get()
        ).toEqual({ billing_status: 'UNRATED', subscriber_charge_centavos: 0 });

        // Historical price change on Jan version followed by historical rerate preserves historical Jan lookup (NOT Apr version)
        db.prepare('UPDATE digit_patterns SET initial_charge_centavos = 1000, subsequent_charge_centavos = 1000 WHERE rate_version_id = ?').run(janVersionId);
        const rerateHistRes = await fetch(`${srv.baseUrl}/rating/rerate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({ startDate: '2026-01-01', endDate: '2026-04-30' }),
        });
        expect(rerateHistRes.status).toBe(200);
        expect(
          db.prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TJAN01'").get()
        ).toEqual({ billing_status: 'RATED', subscriber_charge_centavos: 6000 });
        expect(
          db.prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TFEB15'").get()
        ).toEqual({ billing_status: 'RATED', subscriber_charge_centavos: 7200 });
        expect(
          db.prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TMAR15'").get()
        ).toEqual({ billing_status: 'UNRATED', subscriber_charge_centavos: 0 });

        // apply-markup must evaluate each call against its own started_at date (Jan/Feb historical unaffected, Apr updated, Mar remains UNRATED)
        const markupRes = await fetch(`${srv.baseUrl}/accounting/apply-markup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({
            callType: 'MOBILE',
            newMarkupPct: 10,
          }),
        });
        expect(markupRes.status).toBe(200);
        expect(
          db.prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TJAN01'").get()
        ).toEqual({ billing_status: 'RATED', subscriber_charge_centavos: 6000 });
        expect(
          db.prepare("SELECT billing_status FROM logical_calls WHERE call_identifier = 'TMAR15'").get()
        ).toEqual({ billing_status: 'UNRATED' });
        expect(
          db.prepare("SELECT billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TAPR01'").get()
        ).toEqual({ billing_status: 'RATED', subscriber_charge_centavos: 5940 });

        // Explicit current-price override requires audit reason and applies active published version (Apr) to TMAR15
        const missingReasonRes = await fetch(`${srv.baseUrl}/rating/rerate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({ startDate: '2026-03-01', endDate: '2026-03-31', useCurrentActiveTariff: true }),
        });
        expect(missingReasonRes.status).toBe(400);

        const overrideRes = await fetch(`${srv.baseUrl}/rating/rerate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${billToken}` },
          body: JSON.stringify({
            startDate: '2026-03-01',
            endDate: '2026-03-31',
            useCurrentActiveTariff: true,
            overrideReason: 'Approved interim flat tariff billing during March transition',
          }),
        });
        expect(overrideRes.status).toBe(200);
        const marAfterOverride = db
          .prepare("SELECT id, billing_status, subscriber_charge_centavos FROM logical_calls WHERE call_identifier = 'TMAR15'")
          .get() as { id: number; billing_status: string; subscriber_charge_centavos: number };
        expect(marAfterOverride.billing_status).toBe('RATED');
        expect(marAfterOverride.subscriber_charge_centavos).toBe(5940);

        const marTrace = db
          .prepare('SELECT rate_version_id, trace_json FROM call_charges WHERE logical_call_id = ? ORDER BY id DESC LIMIT 1')
          .get(marAfterOverride.id) as { rate_version_id: number; trace_json: string };
        expect(marTrace.rate_version_id).toBe(aprJson.versionId);
        expect(JSON.parse(marTrace.trace_json).overrideUsed).toBe(true);
        expect(JSON.parse(marTrace.trace_json).overrideReason).toContain('interim flat tariff');

        const auditOverride = db
          .prepare("SELECT action, details FROM audit_logs WHERE action = 'RERATE_CALLS_OVERRIDE' ORDER BY id DESC LIMIT 1")
          .get() as { action: string; details: string } | undefined;
        expect(auditOverride?.details).toContain('Approved interim flat tariff');
      } finally {
        db.prepare('UPDATE pbx_systems SET default_tariff_plan_id = ? WHERE id = ?').run(origPlan, pbxId);
        const restoreMarkup = db.prepare('UPDATE digit_patterns SET subscriber_markup_pct = ? WHERE id = ?');
        for (const m of origMarkups) restoreMarkup.run(m.subscriber_markup_pct, m.id);
        await srv.close();
      }
    });
  });

  describe('Issue 2: Quarantine retry reconciliation, reverse order, relocks, repeated [A, A], and years', () => {
    it('reconciles retry and id modes (both action orders), preserves error counts & links superseded rows', () => {
      ensureInitialized();
      for (const mode of ['retry', 'id'] as const) {
        resetOperationalDataForCleanRun();
        insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'locked');
        const line = mode === 'id' ? rawCall() : rawCall({ call_identifier: '        ' });

        // Order 1: locked -> upload -> unlock -> reimport -> retry
        expect(importHistoricalSmdrContent(1, 'calls.txt', line, { importYear: 2026, receivedAt: new Date('2026-12-16T12:00:00Z') })).toEqual({
          imported: 0,
          quarantined: 1,
          skippedDuplicateFile: false,
        });
        const err = db.prepare('SELECT id, raw_record_id FROM smdr_parse_errors WHERE resolved = 0').get() as { id: number; raw_record_id: number };
        db.exec("UPDATE billing_periods SET status = 'open'");
        expect(importHistoricalSmdrContent(1, 'calls.txt', line, { importYear: 2026, receivedAt: new Date('2026-12-16T12:00:00Z') })).toEqual({
          imported: 1,
          quarantined: 0,
          skippedDuplicateFile: false,
        });
        expect(reprocessQuarantinedRecords([err.id])).toEqual({ resolved: 1, stillFailing: 0 });
        // Repeated retry idempotency
        expect(reprocessQuarantinedRecords([err.id])).toEqual({ resolved: 0, stillFailing: 0 });

        const metrics = db
          .prepare("SELECT count(*) calls, coalesce(sum(leg_count),0) legs, coalesce(sum(total_duration_sec),0) seconds, coalesce(sum(subscriber_charge_centavos),0) charges FROM logical_calls WHERE started_at LIKE '2026-12-14%'")
          .get();
        expect(metrics).toEqual({ calls: 1, legs: 1, seconds: 315, charges: 4680 });

        const errAfter = db
          .prepare('SELECT resolved, resolution_status, superseded_by_raw_record_id, superseded_by_logical_call_id FROM smdr_parse_errors WHERE id = ?')
          .get(err.id) as { resolved: number; resolution_status: string; superseded_by_raw_record_id: number | null; superseded_by_logical_call_id: number | null };
        expect(errAfter.resolved).toBe(1);
        expect(errAfter.resolution_status).toBe('superseded');
        expect(errAfter.superseded_by_raw_record_id).toBeGreaterThan(err.raw_record_id);
        expect(errAfter.superseded_by_logical_call_id).toBeGreaterThan(0);

        const pbxStats = db.prepare('SELECT records_received, error_count FROM pbx_systems WHERE id = 1').get();
        expect(pbxStats).toEqual({ records_received: 1, error_count: 0 });

        // Order 2: locked -> upload -> unlock -> retry -> reimport
        resetOperationalDataForCleanRun();
        insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'locked');
        importHistoricalSmdrContent(1, 'calls.txt', line, { importYear: 2026, receivedAt: new Date('2026-12-16T12:00:00Z') });
        const err2 = db.prepare('SELECT id FROM smdr_parse_errors WHERE resolved = 0').get() as { id: number };
        db.exec("UPDATE billing_periods SET status = 'open'");
        expect(reprocessQuarantinedRecords([err2.id])).toEqual({ resolved: 1, stillFailing: 0 });
        expect(importHistoricalSmdrContent(1, 'calls.txt', line, { importYear: 2026, receivedAt: new Date('2026-12-16T12:00:00Z') })).toEqual({
          imported: 0,
          quarantined: 0,
          skippedDuplicateFile: true,
        });
        expect(
          db.prepare("SELECT count(*) calls, coalesce(sum(total_duration_sec),0) seconds, coalesce(sum(subscriber_charge_centavos),0) charges FROM logical_calls WHERE started_at LIKE '2026-12-14%'").get()
        ).toEqual({ calls: 1, seconds: 315, charges: 4680 });
      }
    });

    it('handles mixed batches, distinct years, repeated legitimate lines [A, A], and relocked periods before retry', () => {
      ensureInitialized();
      resetOperationalDataForCleanRun();
      insertPeriod('2026-11', '2026-11-01', '2026-11-30', 'open');
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'locked');

      const novOk = rawCall({ date: '11/10', call_identifier: 'NOVOPEN1' });
      const decLocked = rawCall({ date: '12/14', call_identifier: 'DECLOCK1' });
      expect(importHistoricalSmdrContent(1, 'mixed.smdr', `${novOk}\n${decLocked}`, { importYear: 2026 })).toEqual({
        imported: 1,
        quarantined: 1,
        skippedDuplicateFile: false,
      });

      const lockErr = db.prepare('SELECT id FROM smdr_parse_errors WHERE resolved = 0').get() as { id: number };
      // Retry while STILL locked -> zero locked mutations, stillFailing = 1, error_count stays 1
      expect(reprocessQuarantinedRecords([lockErr.id])).toEqual({ resolved: 0, stillFailing: 1 });
      expect(db.prepare('SELECT error_count FROM pbx_systems WHERE id = 1').get()).toEqual({ error_count: 1 });

      // Unlock Dec, re-import mixed file -> novOk is overlap-held, decLocked posts! Then retry lockErr -> superseded cleanly
      db.exec("UPDATE billing_periods SET status = 'open'");
      expect(importHistoricalSmdrContent(1, 'mixed.smdr', `${novOk}\n${decLocked}`, { importYear: 2026 })).toEqual({
        imported: 1,
        quarantined: 1, // novOk overlap review
        skippedDuplicateFile: false,
      });
      expect(reprocessQuarantinedRecords([lockErr.id])).toEqual({ resolved: 1, stillFailing: 0 });
      expect((db.prepare("SELECT COUNT(*) as c FROM logical_calls WHERE call_identifier = 'DECLOCK1'").get() as { c: number }).c).toBe(1);
      expect((db.prepare("SELECT COUNT(*) as c FROM logical_calls WHERE call_identifier = 'NOVOPEN1'").get() as { c: number }).c).toBe(1);

      // Distinct years: 2025 Dec 14 must NOT reconcile against 2026 Dec 14
      insertPeriod('2025-12', '2025-12-01', '2025-12-31', 'locked');
      importHistoricalSmdrContent(1, 'dec2025.smdr', rawCall({ date: '12/14', call_identifier: 'YEARISO1' }), { importYear: 2025 });
      importHistoricalSmdrContent(1, 'dec2026.smdr', rawCall({ date: '12/14', call_identifier: 'YEARISO1' }), { importYear: 2026 });
      const err2025 = db.prepare("SELECT id FROM smdr_parse_errors WHERE resolved = 0 AND error_code = 'LOCKED_BILLING_PERIOD'").get() as { id: number };
      db.exec("UPDATE billing_periods SET status = 'open' WHERE period_code = '2025-12'");
      expect(reprocessQuarantinedRecords([err2025.id])).toEqual({ resolved: 1, stillFailing: 0 });
      expect((db.prepare("SELECT COUNT(*) as c FROM logical_calls WHERE call_identifier = 'YEARISO1'").get() as { c: number }).c).toBe(2);

      // Repeated legitimate identical lines [A, A] reconcile 1-to-1 when re-imported and retried
      resetOperationalDataForCleanRun();
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'locked');
      const dupLine = rawCall({ date: '12/14', call_identifier: '        ' });
      expect(importHistoricalSmdrContent(1, 'aa.smdr', `${dupLine}\n${dupLine}`, { importYear: 2026 })).toEqual({
        imported: 0,
        quarantined: 2,
        skippedDuplicateFile: false,
      });
      const aaErrIds = (db.prepare('SELECT id FROM smdr_parse_errors WHERE resolved = 0 ORDER BY id ASC').all() as Array<{ id: number }>).map((r) => r.id);
      db.exec("UPDATE billing_periods SET status = 'open'");
      expect(importHistoricalSmdrContent(1, 'aa.smdr', `${dupLine}\n${dupLine}`, { importYear: 2026 })).toEqual({
        imported: 2,
        quarantined: 0,
        skippedDuplicateFile: false,
      });
      expect(reprocessQuarantinedRecords(aaErrIds)).toEqual({ resolved: 2, stillFailing: 0 });
      expect((db.prepare("SELECT COUNT(*) as c FROM logical_calls WHERE started_at LIKE '2026-12-14%'").get() as { c: number }).c).toBe(2);
    });
  });

  describe('Issue 3: Overlapping historical exports, unique survival, operator accept/dismiss, and live TCP isolation', () => {
    it('quarantines overlapping A as OVERLAP_DUPLICATE_REVIEW while letting B post once, supports accept/dismiss, and leaves TCP untouched', () => {
      ensureInitialized();
      resetOperationalDataForCleanRun();
      insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

      const lineA = rawCall({ date: '12/14', call_identifier: '        ' });
      const lineB = rawCall({ date: '12/13', call_identifier: 'A0010043' });

      expect(importHistoricalSmdrContent(1, 'export1.smdr', lineA, { importYear: 2026, receivedAt: new Date('2026-12-16T12:00:00Z') })).toEqual({
        imported: 1,
        quarantined: 0,
        skippedDuplicateFile: false,
      });
      expect(importHistoricalSmdrContent(1, 'export2.smdr', `${lineA}\n${lineB}`, { importYear: 2026, receivedAt: new Date('2026-12-16T12:00:00Z') })).toEqual({
        imported: 1,
        quarantined: 1,
        skippedDuplicateFile: false,
      });

      // A singly posted, B posted once
      expect(
        db.prepare("SELECT count(*) calls, coalesce(sum(total_duration_sec),0) seconds, coalesce(sum(subscriber_charge_centavos),0) charges FROM logical_calls WHERE started_at LIKE '2026-12-14%'").get()
      ).toEqual({ calls: 1, seconds: 315, charges: 4680 });
      expect(
        db.prepare("SELECT count(*) calls, coalesce(sum(subscriber_charge_centavos),0) charges FROM logical_calls WHERE call_identifier = 'A0010043'").get()
      ).toEqual({ calls: 1, charges: 4680 });

      const ovErr = db.prepare("SELECT id, error_code, error_message FROM smdr_parse_errors WHERE resolved = 0").get() as {
        id: number;
        error_code: string;
        error_message: string;
      };
      expect(ovErr.error_code).toBe('OVERLAP_DUPLICATE_REVIEW');
      expect(ovErr.error_message).toContain('export1.smdr');

      // Reprocessing WITHOUT acceptOverlapDuplicate leaves it held for review
      expect(reprocessQuarantinedRecords([ovErr.id])).toEqual({ resolved: 0, stillFailing: 1 });

      // Operator accepts legitimate repeat -> posts 2nd occurrence
      expect(reprocessQuarantinedRecords([ovErr.id], undefined, { acceptOverlapDuplicate: true })).toEqual({
        resolved: 1,
        stillFailing: 0,
      });
      expect(
        db.prepare("SELECT count(*) calls, coalesce(sum(subscriber_charge_centavos),0) charges FROM logical_calls WHERE started_at LIKE '2026-12-14%'").get()
      ).toEqual({ calls: 2, charges: 9360 });
      expect(
        db.prepare('SELECT resolution_status FROM smdr_parse_errors WHERE id = ?').get(ovErr.id)
      ).toEqual({ resolution_status: 'accepted_repeat' });

      // Another overlap upload can be dismissed without billing
      const lineC = rawCall({ date: '12/12', call_identifier: '        ' });
      importHistoricalSmdrContent(1, 'export3a.smdr', lineC, { importYear: 2026 });
      importHistoricalSmdrContent(1, 'export3b.smdr', `${lineC}\n${rawCall({ date: '12/11', call_identifier: 'UNIQ0011' })}`, { importYear: 2026 });
      const ovErr2 = db.prepare("SELECT id FROM smdr_parse_errors WHERE error_code = 'OVERLAP_DUPLICATE_REVIEW' AND resolved = 0").get() as { id: number };
      expect(dismissQuarantinedOverlapRecords([ovErr2.id], 'Confirmed overlapping export')).toEqual({ dismissed: 1, skipped: 0 });
      expect((db.prepare("SELECT COUNT(*) as c FROM logical_calls WHERE started_at LIKE '2026-12-12%'").get() as { c: number }).c).toBe(1);

      // Live TCP ingestion stays separate and never hits OVERLAP_DUPLICATE_REVIEW
      const liveRes1 = ingestRawSmdrLine(1, rawCall({ date: '12/15', call_identifier: 'LIVETCP1' }), 'tcp', {
        receivedAt: new Date('2026-12-15T12:00:00Z'),
      });
      const liveRes2 = ingestRawSmdrLine(1, rawCall({ date: '12/15', call_identifier: 'LIVETCP2' }), 'tcp', {
        receivedAt: new Date('2026-12-15T12:05:00Z'),
      });
      expect(liveRes1.parseStatus).toBe('parsed');
      expect(liveRes2.parseStatus).toBe('parsed');
    });
  });

  describe('Read-only discrepancy audit report and HTTP endpoint', () => {
    it('reports out-of-range charges, reprocessed quarantine imports, and possible cross-file duplicates without mutating records', async () => {
      ensureInitialized();
      resetOperationalDataForCleanRun();
      const { billToken, auditorToken } = seedAdminAndBillingTokens();
      const srv = await startTestServer();

      try {
        insertPeriod('2025-12', '2025-12-01', '2025-12-31', 'locked');
        insertPeriod('2026-12', '2026-12-01', '2026-12-31', 'open');

        // Seed legacy/out-of-range charged call touching locked period 2025-12 (no override flag)
        const rawIns = db
          .prepare("INSERT INTO raw_smdr_records (pbx_id, received_at, source_type, source_file, raw_text, record_length, parse_status) VALUES (1, '2025-12-15T00:00:00Z', 'import', 'legacy2025.smdr', 'LEGACY', 6, 'parsed')")
          .run();
        const rv2026 = db.prepare('SELECT id, tariff_plan_id FROM rate_versions ORDER BY id ASC LIMIT 1').get() as { id: number; tariff_plan_id: number };
        const period2025 = db.prepare("SELECT id FROM billing_periods WHERE period_code = '2025-12'").get() as { id: number };
        const callIns = db
          .prepare(
            `INSERT INTO logical_calls (
               correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
               direction, destination_type, outcome, billing_status, calling_party, called_party,
               base_cost_centavos, subscriber_charge_centavos, billing_period_id
             ) VALUES ('legacy-oor-1', 1, 1, '2025-12-14T10:00:00.000Z', '2025-12-14T10:05:00.000Z', 300, 300, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '1001', '09175550199', 4000, 4680, ?)`
          )
          .run(period2025.id);
        const legIns = db
          .prepare(
            `INSERT INTO call_legs (
               raw_record_id, logical_call_id, pbx_id, parser_profile, record_type, started_at, duration_sec,
               calling_party, called_party, completion_status, parsed_fields_json
             ) VALUES (?, ?, 1, 'mivb_level2_207', 'call', '2025-12-14T10:00:00.000Z', 300, '1001', '09175550199', 'A', '[]')`
          )
          .run(Number(rawIns.lastInsertRowid), Number(callIns.lastInsertRowid));
        db.prepare(
          `INSERT INTO call_charges (logical_call_id, tariff_plan_id, rate_version_id, base_cost_centavos, subscriber_charge_centavos, trace_json)
           VALUES (?, ?, ?, 4000, 4680, '{"notes":["Legacy pre-fix charge"]}')`
        ).run(Number(callIns.lastInsertRowid), rv2026.tariff_plan_id, rv2026.id);

        // Create a superseded quarantine import + held overlap duplicate review
        const lineA = rawCall({ date: '12/14', call_identifier: '        ' });
        const period2026 = db.prepare("SELECT id FROM billing_periods WHERE period_code = '2026-12'").get() as { id: number };
        db.prepare("UPDATE billing_periods SET status = 'locked' WHERE id = ?").run(period2026.id);
        importHistoricalSmdrContent(1, 'locked1.smdr', lineA, { importYear: 2026 });
        const lockErr = db.prepare("SELECT id FROM smdr_parse_errors WHERE resolved = 0").get() as { id: number };
        db.prepare("UPDATE billing_periods SET status = 'open' WHERE id = ?").run(period2026.id);
        importHistoricalSmdrContent(1, 'unlocked2.smdr', lineA, { importYear: 2026 });
        reprocessQuarantinedRecords([lockErr.id]);

        const lineB = rawCall({ date: '12/13', call_identifier: 'UNIQ1213' });
        importHistoricalSmdrContent(1, 'overlap3.smdr', `${lineA}\n${lineB}`, { importYear: 2026 });

        const lockedCountBefore = (db.prepare('SELECT COUNT(*) as c FROM logical_calls WHERE billing_period_id = ?').get(period2025.id) as { c: number }).c;

        const auditRes = await fetch(`${srv.baseUrl}/smdr/discrepancies`, {
          headers: { Authorization: `Bearer ${auditorToken}` },
        });
        expect(auditRes.status).toBe(200);
        const report = (await auditRes.json()) as ReturnType<typeof inspectBillingAndRecoveryDiscrepancies>;

        expect(report.outOfRangeTariffCharges.length).toBeGreaterThanOrEqual(1);
        const oor = report.outOfRangeTariffCharges.find((x) => x.logicalCallId === Number(callIns.lastInsertRowid))!;
        expect(oor).toBeDefined();
        expect(oor.pbxId).toBe(1);
        expect(oor.rawRecordIds).toContain(Number(rawIns.lastInsertRowid));
        expect(oor.legIds).toContain(Number(legIns.lastInsertRowid));
        expect(oor.billingPeriodId).toBe(period2025.id);
        expect(oor.touchesLockedPeriod).toBe(true);

        expect(report.reprocessedQuarantineImports.some((r) => r.errorId === lockErr.id && r.resolutionStatus === 'superseded')).toBe(true);
        expect(
          report.possibleCrossFileDuplicates.some(
            (d) =>
              d.pbxId === 1 &&
              d.hasPendingReview &&
              d.occurrences.some((o) => o.kind === 'posted' && o.sourceFile === 'unlocked2.smdr') &&
              d.occurrences.some((o) => o.kind === 'quarantined_review' && o.sourceFile === 'overlap3.smdr')
          )
        ).toBe(true);

        // Confirm zero mutations occurred to locked/open records
        const lockedCountAfter = (db.prepare('SELECT COUNT(*) as c FROM logical_calls WHERE billing_period_id = ?').get(period2025.id) as { c: number }).c;
        expect(lockedCountAfter).toBe(lockedCountBefore);

        // Non-privileged role cannot access discrepancies endpoint? No, Billing Admin can
        const billRes = await fetch(`${srv.baseUrl}/smdr/discrepancies`, {
          headers: { Authorization: `Bearer ${billToken}` },
        });
        expect(billRes.status).toBe(200);
      } finally {
        await srv.close();
      }
    });
  });
});
