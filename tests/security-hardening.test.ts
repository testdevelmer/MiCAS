import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import zlib from 'zlib';
import { afterAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/smdr-insight-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import {
  checkLoginRateLimit,
  clearLoginFailures,
  hashPassword,
  recordLoginFailure,
  signToken,
  verifyCookieCsrf,
  verifyPassword,
} from '../src/server/auth.ts';
import { ARCHIVES_DIR, BACKUPS_DIR, db, initSchema, openVerifiedDatabase, REPORTS_DIR } from '../src/server/db.ts';
import { buildReportDataset, escapeCsvCell, writeReportExportFile } from '../src/server/reports.ts';
import { apiRouter, isSafeRegexPattern, isValidIsoDate, parsePositiveInt } from '../src/server/routes.ts';
import { seedTestData } from './seed-test-data.ts';
import { processAndCorrelateParsedLeg } from '../src/server/smdr/correlator.ts';
import { reprocessQuarantinedRecords, smdrCollector } from '../src/server/smdr/collector.ts';
import { parseSmdrRecord } from '../src/server/smdr/parser.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';

initSchema();

afterAll(() => {
  try {
    smdrCollector.stopAll();
  } catch {
    // Ignore stop errors during teardown
  }
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('CSV Formula Neutralization', () => {
  it('preserves numeric credits and placeholders while keeping formula-like strings and plus-prefixed numbers as text', () => {
    for (const value of [-5, -12.5, '-5', '-12.50', '-']) {
      expect(escapeCsvCell(value)).toBe(String(value));
    }
    for (const value of ['=1+1', '+639171234567', '@cmd', '-1+2', '-12.50+1']) {
      expect(escapeCsvCell(value)).toBe("'" + value);
    }
  });

  it('prefixes formula-triggering leading characters with a single quote', () => {
    expect(escapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(escapeCsvCell('-1+1')).toBe("'-1+1");
    expect(escapeCsvCell('@SUM(1,2)')).toBe('"\'@SUM(1,2)"');
    expect(escapeCsvCell('\tcmd')).toBe("'\tcmd");
    expect(escapeCsvCell('\rcmd')).toBe('"\'\rcmd"');
  });

  it('properly quotes commas, quotes, and newlines while leaving plain values intact', () => {
    expect(escapeCsvCell('Manila "HQ", PH')).toBe('"Manila ""HQ"", PH"');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvCell(1250)).toBe('1250');
    expect(escapeCsvCell('09175550199')).toBe('09175550199');
  });
});

describe('Input & Regex Safety Helpers', () => {
  it('validates positive integers strictly', () => {
    expect(parsePositiveInt(1)).toBe(1);
    expect(parsePositiveInt('42')).toBe(42);
    expect(parsePositiveInt(' 7 ')).toBe(7);

    expect(parsePositiveInt(0)).toBeNull();
    expect(parsePositiveInt(-5)).toBeNull();
    expect(parsePositiveInt('0')).toBeNull();
    expect(parsePositiveInt('-1')).toBeNull();
    expect(parsePositiveInt('1.5')).toBeNull();
    expect(parsePositiveInt('12abc')).toBeNull();
    expect(parsePositiveInt('')).toBeNull();
    expect(parsePositiveInt(null)).toBeNull();
    expect(parsePositiveInt(undefined)).toBeNull();
  });

  it('allows valid tariff regexes and rejects malformed or nested-quantifier patterns', () => {
    expect(isSafeRegexPattern('*').ok).toBe(true);
    expect(isSafeRegexPattern('^09').ok).toBe(true);
    expect(isSafeRegexPattern('^0[2-8]').ok).toBe(true);
    expect(isSafeRegexPattern('^(?:02|03)').ok).toBe(true);
    expect(isSafeRegexPattern('^0(?:63)?').ok).toBe(true);
    expect(isSafeRegexPattern('^0(2|32)').ok).toBe(true);
    expect(isSafeRegexPattern('^(0(?:2|3))').ok).toBe(true);

    expect(isSafeRegexPattern('').ok).toBe(false);
    expect(isSafeRegexPattern('^' + '9'.repeat(65)).ok).toBe(false);
    expect(isSafeRegexPattern('[').ok).toBe(false);
    expect(isSafeRegexPattern('(a+)+').ok).toBe(false);
    expect(isSafeRegexPattern('([0-9]*)*').ok).toBe(false);
    expect(isSafeRegexPattern('((0)+)+').ok).toBe(false);
    expect(isSafeRegexPattern('(0{1,5})+').ok).toBe(false);
    expect(isSafeRegexPattern('(0|00)+').ok).toBe(false);
    expect(isSafeRegexPattern('((0|00))+').ok).toBe(false);
    expect(isSafeRegexPattern('(?:(?:a|b))+').ok).toBe(false);
    expect(isSafeRegexPattern('(((0|00)))+').ok).toBe(false);
    expect(isSafeRegexPattern('(a|a?)+').ok).toBe(false);
    expect(isSafeRegexPattern('(0)\\1+').ok).toBe(false);
    expect(isSafeRegexPattern('(?=09)09').ok).toBe(false);
    expect(isSafeRegexPattern('a++').ok).toBe(false);
  });
});

describe('Password Hashing & Login Rate Limiting', () => {
  it('verifies valid scrypt hashes and safely rejects malformed hashes', () => {
    const hashed = hashPassword('Smdr!Pass2026');
    expect(verifyPassword('Smdr!Pass2026', hashed)).toBe(true);
    expect(verifyPassword('wrong-password', hashed)).toBe(false);
    expect(verifyPassword('anything', '')).toBe(false);
    expect(verifyPassword('anything', 'invalid-no-colon')).toBe(false);
    expect(verifyPassword('anything', 'salt:not-hex-zzz')).toBe(false);
    expect(verifyPassword('anything', 'salt:0011')).toBe(false);
  });

  it('blocks login attempts after 10 failures within 15 minutes and resets on success or expiry', () => {
    const ip = '10.10.20.5';
    const baseTime = 1_700_000_000_000;
    clearLoginFailures(ip, 'admin');

    for (let i = 0; i < 9; i++) {
      recordLoginFailure(ip, 'admin', baseTime + i * 1000);
      expect(checkLoginRateLimit(ip, 'admin', baseTime + i * 1000).allowed).toBe(true);
    }

    recordLoginFailure(ip, 'ADMIN', baseTime + 10_000);
    const blocked = checkLoginRateLimit(ip, 'admin', baseTime + 11_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    // Expired outside 15-minute window
    const afterWindow = checkLoginRateLimit(ip, 'admin', baseTime + 16 * 60 * 1000);
    expect(afterWindow.allowed).toBe(true);

    // Immediate reset via clearLoginFailures
    for (let i = 0; i < 10; i++) {
      recordLoginFailure(ip, 'operator', baseTime + i * 100);
    }
    expect(checkLoginRateLimit(ip, 'operator', baseTime + 2000).allowed).toBe(false);
    clearLoginFailures(ip, 'operator');
    expect(checkLoginRateLimit(ip, 'operator', baseTime + 2000).allowed).toBe(true);
  });

  it('trusts X-Forwarded-Host in verifyCookieCsrf only from loopback peers', () => {
    const makeReq = (remoteAddress: string, headers: Record<string, string>) => {
      const normalized = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
      return {
        socket: { remoteAddress },
        get: (name: string) => normalized[name.toLowerCase()],
      } as unknown as express.Request;
    };

    // Loopback reverse proxy forwarding matching origin is allowed
    expect(
      verifyCookieCsrf(
        makeReq('127.0.0.1', {
          host: '127.0.0.1:3000',
          'x-forwarded-host': 'micas.example.com',
          origin: 'https://micas.example.com',
        })
      )
    ).toBe(true);

    // Non-loopback peer spoofing X-Forwarded-Host is rejected
    expect(
      verifyCookieCsrf(
        makeReq('203.0.113.9', {
          host: 'micas.internal:3000',
          'x-forwarded-host': 'attacker.example.com',
          origin: 'https://attacker.example.com',
        })
      )
    ).toBe(false);

    // Direct Host match from non-loopback peer still succeeds
    expect(
      verifyCookieCsrf(
        makeReq('203.0.113.9', {
          host: 'micas.internal:3000',
          origin: 'https://micas.internal:3000',
        })
      )
    ).toBe(true);
  });

  it('caps login failure tracking even when >5000 distinct usernames and IPs fail within the active window', () => {
    const now = Date.now();
    for (let i = 0; i < 5100; i++) {
      const ip = `10.99.${Math.floor(i / 250)}.${i % 250}`;
      recordLoginFailure(ip, `flood_${i}`, now);
    }
    // Latest entry remains under threshold; unrelated user still blocks after 10 failures
    expect(checkLoginRateLimit('10.99.20.99', 'flood_5099', now + 100).allowed).toBe(true);
    for (let j = 0; j < 10; j++) {
      recordLoginFailure('198.51.100.201', 'cap_user', now + j);
    }
    expect(checkLoginRateLimit('198.51.100.201', 'cap_user', now + 100).allowed).toBe(false);
    clearLoginFailures('198.51.100.201', 'cap_user');
  });
});

describe('ISO Date Validation, Correlation Isolation & Route Alignment', () => {
  it('validates YYYY-MM-DD dates strictly', () => {
    expect(isValidIsoDate('2026-12-06')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('12/06/2026')).toBe(false);
    expect(isValidIsoDate('not-a-date')).toBe(false);
  });

  it('isolates SMDR call correlation per PBX controller and triggers alerts on transfer-leg promotion', () => {
    initSchema();
    seedTestData();

    const site = db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').get() as { id: number };
    const pbx2Id = Number(
      db
        .prepare(
          `INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, software_version, parser_profile, home_area_code, collection_enabled, status)
           VALUES (?, 'Branch-2 MiVB', '192.168.50.10', 1752, '002', '10.6', 'level2_207', '032', 0, 'disabled')`
        )
        .run(site.id).lastInsertRowid
    );

    const insertRaw = (pbxId: number, raw: string) =>
      Number(
        db
          .prepare(
            "INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, source_checksum, parse_status) VALUES (?, 'import', ?, ?, ?, 'parsed')"
          )
          .run(pbxId, raw, raw.length, `${pbxId}:${Date.now()}:${Math.random()}`).lastInsertRowid
      );

    // Same Call ID 'X9900001' on PBX #1 vs PBX #2 must remain separate logical calls
    const raw1 = encodeFixedWidthRecord('level2_207', {
      date: '12/06',
      start_time: '09:00:00',
      duration: '00:00:30',
      calling_party: '2001',
      called_party: '2002',
      completion_status: 'A',
      call_identifier: 'X9900001',
    });
    const raw2 = encodeFixedWidthRecord('level2_207', {
      date: '12/06',
      start_time: '09:00:05',
      duration: '00:01:00',
      calling_party: '3001',
      called_party: '3002',
      completion_status: 'A',
      call_identifier: 'X9900001',
    });

    const corr1 = processAndCorrelateParsedLeg({
      rawRecordId: insertRaw(1, raw1),
      pbxId: 1,
      siteId: site.id,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      parsed: parseSmdrRecord(raw1, 'level2_207', new Date('2026-12-06T10:00:00Z')),
    });
    const corr2 = processAndCorrelateParsedLeg({
      rawRecordId: insertRaw(pbx2Id, raw2),
      pbxId: pbx2Id,
      siteId: site.id,
      homeAreaCode: '032',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      parsed: parseSmdrRecord(raw2, 'level2_207', new Date('2026-12-06T10:00:00Z')),
    });

    expect(corr1.logicalCallId).not.toBeNull();
    expect(corr2.logicalCallId).not.toBeNull();
    expect(corr2.logicalCallId).not.toBe(corr1.logicalCallId);

    // Transfer leg on PBX #1 replacing zero-cost internal leg with IDD leg should evaluate IDD alert idempotently
    const rawIddLeg = encodeFixedWidthRecord('level2_207', {
      date: '12/06',
      start_time: '09:00:30',
      duration: '00:02:00',
      calling_party: '2002',
      called_party: 'T001',
      dialed_digits: '0012125550199',
      completion_status: 'A',
      transfer_flag: 'T',
      call_identifier: 'X9900002',
      associated_call_id: 'X9900001',
    });
    const corrTransfer = processAndCorrelateParsedLeg({
      rawRecordId: insertRaw(1, rawIddLeg),
      pbxId: 1,
      siteId: site.id,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      parsed: parseSmdrRecord(rawIddLeg, 'level2_207', new Date('2026-12-06T10:00:00Z')),
    });

    expect(corrTransfer.logicalCallId).toBe(corr1.logicalCallId);
    const updatedCall = db
      .prepare('SELECT destination_type, billing_status, leg_count FROM logical_calls WHERE id = ?')
      .get(corr1.logicalCallId) as { destination_type: string; billing_status: string; leg_count: number };
    expect(updatedCall.destination_type).toBe('IDD');
    expect(updatedCall.billing_status).toBe('RATED');
    expect(updatedCall.leg_count).toBe(2);

    const iddAlerts = db
      .prepare("SELECT ae.id FROM alert_events ae JOIN alert_rules ar ON ar.id = ae.alert_rule_id WHERE ae.logical_call_id = ? AND ar.rule_type = 'idd_call'")
      .all(corr1.logicalCallId);
    expect(iddAlerts.length).toBe(1);
  });

  it('enforces fail-closed RBAC scoping, pagination validation, and 0% VAT tariff operations over HTTP', async () => {
    initSchema();
    seedTestData();
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    try {
      const adminId = Number(
        db
          .prepare(
            "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES ('sec_admin', 'Security Admin', 'admin@example.com', 'Super Administrator', NULL, ?, 1)"
          )
          .run(hashPassword('AdminPass123!')).lastInsertRowid
      );
      const mgrId = Number(
        db
          .prepare(
            "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES ('unassigned_mgr', 'Unassigned Mgr', 'mgr@example.com', 'Department Manager', NULL, ?, 1)"
          )
          .run(hashPassword('MgrPass123!')).lastInsertRowid
      );

      let adminToken = signToken({
        id: adminId,
        username: 'sec_admin',
        fullName: 'Security Admin',
        email: 'admin@example.com',
        role: 'Super Administrator',
        departmentId: null,
      });
      const unassignedMgrToken = signToken({
        id: mgrId,
        username: 'unassigned_mgr',
        fullName: 'Unassigned Mgr',
        email: 'mgr@example.com',
        role: 'Department Manager',
        departmentId: null,
      });

      // NaN pagination returns 400 rather than passing NaN to SQL LIMIT
      const badPage = await fetch(`${baseUrl}/calls?page=abc`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(badPage.status).toBe(400);

      // Invalid dashboard date returns 400
      const badDate = await fetch(`${baseUrl}/dashboard/summary?startDate=2026-02-30`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(badDate.status).toBe(400);

      // Unassigned Department Manager fails closed with 0 calls / 0 KPI calls and 403 on single call read
      const mgrCallsRes = await fetch(`${baseUrl}/calls`, {
        headers: { Authorization: `Bearer ${unassignedMgrToken}` },
      });
      expect(mgrCallsRes.status).toBe(200);
      const mgrCallsJson = (await mgrCallsRes.json()) as { total: number; items: unknown[] };
      expect(mgrCallsJson.total).toBe(0);
      expect(mgrCallsJson.items).toHaveLength(0);

      const firstCall = db.prepare('SELECT id FROM logical_calls ORDER BY id LIMIT 1').get() as { id: number } | undefined;
      if (firstCall) {
        const singleRes = await fetch(`${baseUrl}/calls/${firstCall.id}`, {
          headers: { Authorization: `Bearer ${unassignedMgrToken}` },
        });
        expect(singleRes.status).toBe(403);
      }

      // Creating a Department Manager without departmentId is rejected with 400
      const badMgrUser = await fetch(`${baseUrl}/admin/users`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          username: 'mgr_missing_dept',
          fullName: 'Missing Dept',
          email: 'missing@example.com',
          role: 'Department Manager',
          departmentId: null,
          password: 'ValidPassword123',
        }),
      });
      expect(badMgrUser.status).toBe(400);

      // Creating a 0% VAT tariff plan preserves 0% and renaming to duplicate yields 409 (not 500)
      const createPlan = await fetch(`${baseUrl}/tariffs/plans`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Tax Exempt Diplomatic Plan',
          description: 'Zero VAT test plan',
          taxPercent: 0,
          localCallsFree: true,
          isDefault: false,
          seedDefaultRules: false,
        }),
      });
      expect(createPlan.status).toBe(201);
      const createdPlanJson = (await createPlan.json()) as { id: number };
      const storedPlan = db.prepare('SELECT tax_percent FROM tariff_plans WHERE id = ?').get(createdPlanJson.id) as {
        tax_percent: number;
      };
      expect(storedPlan.tax_percent).toBe(0);

      const dupPlanUpdate = await fetch(`${baseUrl}/tariffs/plans/${createdPlanJson.id}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Standard Corporate Outbound Plan',
        }),
      });
      expect(dupPlanUpdate.status).toBe(409);

      // Tariff Plans unified payload, batch classifier (16/16), simulator trace, impact preview & versioning
      const tariffDataRes = await fetch(`${baseUrl}/tariffs`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(tariffDataRes.status).toBe(200);
      const tariffData = (await tariffDataRes.json()) as {
        plans: Array<{ id: number }>;
        versions: Array<{ id: number; tariff_plan_id: number; is_active: number }>;
        patterns: Array<{
          rate_version_id: number;
          rate_name: string;
          call_type: 'LOCAL' | 'NDD' | 'MOBILE' | 'IDD' | 'TOLL_FREE';
          pattern: string;
          priority: number;
          initial_charge_centavos: number;
          initial_interval_sec: number;
          subsequent_charge_centavos: number;
          subsequent_interval_sec: number;
          connection_fee_centavos: number;
          minimum_charge_centavos?: number;
          min_duration_sec: number;
          subscriber_markup_pct: number;
          fixed_fee_centavos?: number;
          rounding_mode: 'ceil' | 'proportional';
          tax_percent: number;
          enabled: number;
        }>;
        areaCodes: Array<{ area_code: string }>;
        pbxDefaults: { home_area_code: string };
        ratedCallCounts: Record<string, number>;
      };
      expect(tariffData.areaCodes.length).toBeGreaterThanOrEqual(37);
      expect(tariffData.pbxDefaults.home_area_code).toBe('02');

      const batchClsRes = await fetch(`${baseUrl}/classification/batch-test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(batchClsRes.status).toBe(200);
      const batchClsJson = (await batchClsRes.json()) as { passed: number; total: number };
      expect(batchClsJson.total).toBe(16);
      expect(batchClsJson.passed).toBe(16);

      const simPreviewRes = await fetch(`${baseUrl}/rating/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          durationSec: 135,
          initialChargePhp: 6.5,
          initialIntervalSec: 60,
          subsequentChargePhp: 6.5,
          subsequentIntervalSec: 60,
          connectionFeePhp: 0,
          minimumChargePhp: 0,
          minDurationSec: 0,
          roundingMode: 'ceil',
          subscriberMarkupPct: 20,
          fixedFeePhp: 1,
          taxPercent: 12,
        }),
      });
      expect(simPreviewRes.status).toBe(200);
      const simPreviewJson = (await simPreviewRes.json()) as {
        baseCostCentavos: number;
        subscriberChargeCentavos: number;
        taxCentavos: number;
        traceSteps: Array<[string, string]>;
      };
      expect(simPreviewJson.baseCostCentavos).toBe(1950);
      expect(simPreviewJson.subscriberChargeCentavos).toBe(2440); // 19.50 * 1.2 + 1.00 = 24.40
      expect(simPreviewJson.traceSteps.length).toBeGreaterThanOrEqual(4);

      const targetPlanId = tariffData.plans[0].id;
      const activeVer = tariffData.versions.find((v) => v.tariff_plan_id === targetPlanId && v.is_active)!;
      const basePats = tariffData.patterns.filter((p) => p.rate_version_id === activeVer.id);
      const todayIso = new Date().toISOString().slice(0, 10);

      const impactRes = await fetch(`${baseUrl}/tariffs/impact-preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tariffPlanId: targetPlanId,
          effectiveFrom: todayIso,
          patterns: basePats.map((p) => ({
            rateName: p.rate_name,
            callType: p.call_type,
            pattern: p.pattern,
            priority: p.priority,
            initialChargeCentavos: p.initial_charge_centavos,
            initialIntervalSec: p.initial_interval_sec,
            subsequentChargeCentavos: p.subsequent_charge_centavos,
            subsequentIntervalSec: p.subsequent_interval_sec,
            connectionFeeCentavos: p.connection_fee_centavos,
            minimumChargeCentavos: p.minimum_charge_centavos ?? 0,
            minDurationSec: p.min_duration_sec,
            subscriberMarkupPct: p.subscriber_markup_pct + 5,
            fixedFeeCentavos: 100,
            roundingMode: p.rounding_mode,
            taxPercent: p.tax_percent,
            enabled: Boolean(p.enabled),
          })),
        }),
      });
      expect(impactRes.status).toBe(200);

      const saveVerRes = await fetch(`${baseUrl}/tariffs/versions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tariffPlanId: targetPlanId,
          effectiveFrom: todayIso,
          note: 'Vitest version persistence test',
          patterns: basePats.map((p) => ({
            rateName: p.rate_name,
            callType: p.call_type,
            pattern: p.pattern,
            priority: p.priority,
            initialChargeCentavos: p.initial_charge_centavos,
            initialIntervalSec: p.initial_interval_sec,
            subsequentChargeCentavos: p.subsequent_charge_centavos,
            subsequentIntervalSec: p.subsequent_interval_sec,
            connectionFeeCentavos: p.connection_fee_centavos,
            minimumChargeCentavos: 250,
            minDurationSec: p.min_duration_sec,
            subscriberMarkupPct: p.subscriber_markup_pct + 5,
            fixedFeeCentavos: 100,
            roundingMode: p.rounding_mode,
            taxPercent: p.tax_percent,
            enabled: Boolean(p.enabled),
          })),
        }),
      });
      expect(saveVerRes.status).toBe(201);
      const saveVerJson = (await saveVerRes.json()) as { ok: boolean; versionId: number; versionName: string };
      expect(saveVerJson.ok).toBe(true);
      const savedPats = db
        .prepare('SELECT minimum_charge_centavos, fixed_fee_centavos FROM digit_patterns WHERE rate_version_id = ?')
        .all(saveVerJson.versionId) as Array<{ minimum_charge_centavos: number; fixed_fee_centavos: number }>;
      expect(savedPats.length).toBe(basePats.length);
      expect(savedPats[0].minimum_charge_centavos).toBe(250);
      expect(savedPats[0].fixed_fee_centavos).toBe(100);

      // PBX Systems endpoints: GET /pbx (site_timezone & 3-state coverage), POST /pbx/sites, PUT /pbx/:id
      const createPbxSiteRes = await fetch(`${baseUrl}/pbx/sites`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          siteName: 'Cebu Branch',
          siteCode: 'CEB',
          pbxName: 'MiVB-CEB',
          ipAddress: '192.168.20.10',
          smdrPort: 1752,
          systemId: '003',
          softwareVersion: '10.6',
          parserProfile: 'level2_207',
          timezone: 'Asia/Manila',
          homeAreaCode: '032',
          trunkAccessCode: '9',
          digitInputMode: 'smdr',
        }),
      });
      expect(createPbxSiteRes.status).toBe(201);
      const createdPbxSite = (await createPbxSiteRes.json()) as { siteId: number; pbxId: number };
      expect(createdPbxSite.siteId).toBeGreaterThan(0);
      expect(createdPbxSite.pbxId).toBeGreaterThan(0);

      const updatePbxRes = await fetch(`${baseUrl}/pbx/${createdPbxSite.pbxId}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'MiVB-CEB-Updated',
          siteName: 'Cebu South Branch',
          ipAddress: '192.168.20.11',
          smdrPort: 1753,
          systemId: '003',
          softwareVersion: '10.7',
          parserProfile: 'auto',
          timezone: 'Asia/Manila',
          homeAreaCode: '032',
          trunkAccessCode: '9',
          digitInputMode: 'user',
          initialReconnectSec: 8,
          maxReconnectSec: 120,
          collectionEnabled: false,
        }),
      });
      expect(updatePbxRes.status).toBe(200);

      const pbxListRes = await fetch(`${baseUrl}/pbx`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(pbxListRes.status).toBe(200);
      const pbxListJson = (await pbxListRes.json()) as {
        controllers: Array<{
          id: number;
          name: string;
          site_name: string;
          site_timezone: string;
          parser_profile: string;
          initial_reconnect_sec: number;
          max_reconnect_sec: number;
          collection_enabled: number;
        }>;
        profiles: Array<{ code: string; name: string; recordLength: number }>;
        coverage: Record<number, Array<{ date: string; hours: Array<{ hour: number; count: number; state: string }> }>>;
      };
      expect(pbxListJson.profiles[0]?.code).toBe('auto');
      const updatedController = pbxListJson.controllers.find((c) => c.id === createdPbxSite.pbxId);
      expect(updatedController?.name).toBe('MiVB-CEB-Updated');
      expect(updatedController?.site_name).toBe('Cebu South Branch');
      expect(updatedController?.site_timezone).toBe('Asia/Manila');
      expect(updatedController?.parser_profile).toBe('auto');
      expect(updatedController?.initial_reconnect_sec).toBe(8);
      expect(updatedController?.max_reconnect_sec).toBe(120);
      expect(updatedController?.collection_enabled).toBe(0);
      expect(pbxListJson.coverage[createdPbxSite.pbxId]?.length).toBe(7);
      expect(pbxListJson.coverage[createdPbxSite.pbxId]?.[0]?.hours.length).toBe(24);

      // Verify auto-detection on mixed 90, 101, 169, and 207-char SMDR import lines
      const mixedLines = [
        encodeFixedWidthRecord('standard_90', {
          date: '12/06', start_time: '08:10', duration: '00:01:30', calling_party: '3001',
          time_to_answer: '002', called_party: 'T001', completion_status: 'A', dialed_digits: '09175551001',
          system_id: '003',
        }),
        encodeFixedWidthRecord('extended_101', {
          date: '12/06', start_time: '08:12', duration: '00:02:00', calling_party: '3002',
          time_to_answer: '0003', called_party: 'T001', completion_status: 'A', dialed_digits: '09175551002',
          system_id: '003',
        }),
        encodeFixedWidthRecord('level1_169', {
          date: '12/06', start_time: '08:15:10', duration: '00:01:45', calling_party: '3003',
          time_to_answer: '0004', called_party: 'T001', completion_status: 'A', dialed_digits: '09175551003',
          system_id: '003', call_identifier: 'CEB10001',
        }),
        encodeFixedWidthRecord('level2_207', {
          date: '12/06', start_time: '08:18:20', duration: '00:03:00', calling_party: '3004',
          time_to_answer: '0002', called_party: 'T001', completion_status: 'A', dialed_digits: '09175551004',
          system_id: '003', call_identifier: 'CEB10002', calling_location: 'CEB-FL1',
        }),
      ].join('\n');

      const mixedImportRes = await fetch(`${baseUrl}/smdr/import`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pbxId: createdPbxSite.pbxId, importYear: 2026, content: mixedLines }),
      });
      expect(mixedImportRes.status).toBe(200);
      const mixedImportJson = (await mixedImportRes.json()) as { imported: number; quarantined: number };
      expect(mixedImportJson.imported).toBe(4);
      expect(mixedImportJson.quarantined).toBe(0);
      const detectedProfiles = (
        db
          .prepare('SELECT detected_profile FROM raw_smdr_records WHERE pbx_id = ? ORDER BY id ASC')
          .all(createdPbxSite.pbxId) as Array<{ detected_profile: string }>
      ).map((r) => r.detected_profile);
      expect(detectedProfiles).toEqual(['standard_90', 'extended_101', 'level1_169', 'level2_207']);

      // Reports endpoints: 25-report catalog, dynamic groupBy preview/export, and report schedule persistence
      const repCatalogRes = await fetch(`${baseUrl}/reports/catalog`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(repCatalogRes.status).toBe(200);
      const repCatalogJson = (await repCatalogRes.json()) as {
        catalog: Array<{ id: string; tierLabel: string }>;
        groupOptions: Array<{ id: string; label: string }>;
        schedules: Array<{ id: number; enabled: number }>;
      };
      expect(repCatalogJson.catalog.length).toBe(26);
      expect(repCatalogJson.catalog.map(r => r.id)).toContain('private_trunk_detail');
      expect(repCatalogJson.groupOptions.length).toBe(12);

      const repPreviewGrouped = await fetch(`${baseUrl}/reports/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'department_summary',
          groupBy: 'dest',
        }),
      });
      expect(repPreviewGrouped.status).toBe(200);
      const repGroupedJson = (await repPreviewGrouped.json()) as {
        groupBy: string;
        columns: string[];
        footer: Array<string | number> | null;
      };
      expect(repGroupedJson.groupBy).toBe('dest');
      expect(repGroupedJson.columns).toContain('Margin');
      expect(repGroupedJson.footer?.[0]).toBe('Total');

      const badGroupPreview = await fetch(`${baseUrl}/reports/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportType: 'department_summary', groupBy: 'DROP_TABLE' }),
      });
      expect(badGroupPreview.status).toBe(400);

      const repExportRes = await fetch(`${baseUrl}/reports/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'cost_by_destination',
          format: 'csv',
          groupBy: 'dept',
        }),
      });
      expect(repExportRes.status).toBe(200);
      const repExportJson = (await repExportRes.json()) as { jobId: number; fileName: string };
      expect(repExportJson.fileName.endsWith('.csv')).toBe(true);

      const addSchedRes = await fetch(`${baseUrl}/reports/schedules`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Monthly Billing Rollup',
          reportType: 'monthly_accounting',
          frequency: '1st of month, 06:00',
          format: 'pdf',
          recipients: 'billing@example.com',
        }),
      });
      expect(addSchedRes.status).toBe(201);
      const addSchedJson = (await addSchedRes.json()) as { id: number };

      const toggleSchedRes = await fetch(`${baseUrl}/reports/schedules/${addSchedJson.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      expect(toggleSchedRes.status).toBe(200);
      const toggleSchedJson = (await toggleSchedRes.json()) as { ok: boolean; enabled: boolean };
      expect(toggleSchedJson.enabled).toBe(false);

      // Alerts endpoints: unified rules (incl. after_hours, repeated_destination, dept_spend_limit), siteId scoping, threshold edit, acknowledge-all, & afterHours call filter
      const alertsRes = await fetch(`${baseUrl}/alerts?siteId=${createdPbxSite.siteId}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(alertsRes.status).toBe(200);
      const alertsJson = (await alertsRes.json()) as {
        rules: Array<{ id: number; rule_type: string; threshold_value: number; matchingCount: number }>;
        events: Array<{ id: number; acknowledged: number }>;
        departmentSpend: Array<{ departmentId: number }>;
      };
      const ruleTypes = alertsJson.rules.map((r) => r.rule_type);
      expect(ruleTypes).toContain('high_cost_centavos');
      expect(ruleTypes).toContain('long_duration_sec');
      expect(ruleTypes).toContain('idd_call');
      expect(ruleTypes).toContain('after_hours');
      expect(ruleTypes).toContain('repeated_destination');
      expect(ruleTypes).toContain('dept_spend_limit');

      const deptRule = alertsJson.rules.find((r) => r.rule_type === 'dept_spend_limit')!;
      const updateRuleRes = await fetch(`${baseUrl}/alerts/rules/${deptRule.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, thresholdValue: 5000000 }),
      });
      expect(updateRuleRes.status).toBe(200);
      const updateRuleJson = (await updateRuleRes.json()) as { ok: boolean; thresholdValue: number };
      expect(updateRuleJson.thresholdValue).toBe(5000000);

      const afterHoursCallsRes = await fetch(`${baseUrl}/calls?afterHours=1`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(afterHoursCallsRes.status).toBe(200);

      const ackAllRes = await fetch(`${baseUrl}/alerts/acknowledge-all`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId: createdPbxSite.siteId }),
      });
      expect(ackAllRes.status).toBe(200);
      const ackAllJson = (await ackAllRes.json()) as { ok: boolean; updated: number };
      expect(ackAllJson.ok).toBe(true);

      // SMDR Collector Stream endpoint
      const streamRes = await fetch(`${baseUrl}/smdr/stream?limit=25`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(streamRes.status).toBe(200);
      const streamJson = (await streamRes.json()) as {
        lines: Array<{ id: number; pbx_name: string; raw_text: string }>;
        latestId: number;
        collectorSummary: { total: number; enabled: number; connected: number };
      };
      expect(Array.isArray(streamJson.lines)).toBe(true);
      expect(streamJson.lines.length).toBeGreaterThan(0);
      expect(streamJson.latestId).toBeGreaterThan(0);

      // Admin overview services + backup download & restore upload
      const adminOverviewRes = await fetch(`${baseUrl}/admin/overview`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(adminOverviewRes.status).toBe(200);
      const overviewJson = (await adminOverviewRes.json()) as {
        services: Array<{ unit: string; fn: string; state: string; detail: string }>;
      };
      expect(overviewJson.services.length).toBeGreaterThanOrEqual(5);
      expect(overviewJson.services.some((s) => s.unit === 'smdr-insight-collector')).toBe(true);

      const beforeSnapshots = fs.readdirSync(BACKUPS_DIR);
      const cookieHeaders = { Cookie: `smdr_session=${adminToken}` };
      const legacyUrl = `${baseUrl}/admin/backup/download`;
      expect((await fetch(legacyUrl, { method: 'HEAD', headers: { Authorization: `Bearer ${adminToken}` } })).status).toBe(405);
      expect((await fetch(legacyUrl, { headers: cookieHeaders })).status).toBe(403);
      expect((await fetch(`${baseUrl}/admin/backup`, { method: 'POST', headers: cookieHeaders })).status).toBe(403);
      expect(fs.readdirSync(BACKUPS_DIR)).toEqual(beforeSnapshots);
      const created = await fetch(`${baseUrl}/admin/backup`, {
        method: 'POST', headers: { ...cookieHeaders, 'X-Requested-With': 'MiCAS' },
      });
      expect(created.status).toBe(200);
      const { fileName } = await created.json() as { fileName: string };
      for (let attempt = 0; attempt < 2; attempt++) {
        const file = await fetch(`${baseUrl}/admin/backups/${fileName}`, { headers: cookieHeaders });
        expect(file.status).toBe(200);
        expect(file.headers.get('content-disposition')).toContain(fileName);
        expect(Buffer.from(await file.arrayBuffer()).equals(fs.readFileSync(path.join(BACKUPS_DIR, fileName)))).toBe(true);
      }
      expect(fs.readdirSync(BACKUPS_DIR)).toHaveLength(beforeSnapshots.length + 1);

      const dlBackupRes = await fetch(`${baseUrl}/admin/backup/download`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(dlBackupRes.status).toBe(200);
      const dlBuffer = Buffer.from(await dlBackupRes.arrayBuffer());
      expect(dlBuffer.subarray(0, 16).toString('utf8')).toBe('SQLite format 3\0');

      const badRestoreFd = new FormData();
      badRestoreFd.append('backup', new Blob(['NOT_A_DB_FILE'], { type: 'application/octet-stream' }), 'bad-backup.db');
      const badRestoreRes = await fetch(`${baseUrl}/admin/backups/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: badRestoreFd,
      });
      expect(badRestoreRes.status).toBe(400);

      const validRestoreFd = new FormData();
      validRestoreFd.append(
        'backup',
        new Blob([dlBuffer], { type: 'application/octet-stream' }),
        'downloaded-snapshot.db'
      );
      const validRestoreRes = await fetch(`${baseUrl}/admin/backups/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: validRestoreFd,
      });
      expect(validRestoreRes.status).toBe(200);
      const validRestoreJson = (await validRestoreRes.json()) as {
        ok: boolean;
        preRestoreFileName: string;
        counts: { calls: number; pbxSystems: number; users: number };
      };
      expect(validRestoreJson.ok).toBe(true);
      const audit = db.prepare("SELECT details FROM audit_logs WHERE action = 'RESTORE_BACKUP' AND entity_id = ?")
        .pluck().all('downloaded-snapshot.db');
      expect(audit).toEqual([expect.stringContaining(validRestoreJson.preRestoreFileName)]);
      expect(fs.existsSync(path.join(BACKUPS_DIR, validRestoreJson.preRestoreFileName))).toBe(true);
      expect(validRestoreJson.preRestoreFileName.endsWith('.db')).toBe(true);
      expect(validRestoreJson.counts.pbxSystems).toBeGreaterThanOrEqual(1);
      expect(validRestoreJson.counts.users).toBeGreaterThanOrEqual(1);

      expect((await fetch(baseUrl + '/auth/me', {
        headers: { Authorization: 'Bearer ' + adminToken },
      })).status).toBe(401);
      expect(validRestoreRes.headers.get('set-cookie')).toContain('Max-Age=0');
      const login = await fetch(baseUrl + '/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'sec_admin', password: 'AdminPass123!' }),
      });
      expect(login.status).toBe(200);
      adminToken = (await login.json()).token;

      // Call outcome filter supports TOLL_DENIED and DND without 400 rejection
      for (const outcome of ['TOLL_DENIED', 'DND']) {
        const res = await fetch(`${baseUrl}/calls?outcome=${outcome}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        expect(res.status).toBe(200);
      }

      // Saved private-network filters follow the renamed destination only.
      const privateReport = buildReportDataset('detailed_calls', { destinationType: 'PRIVATE_TRUNK' });
      expect(buildReportDataset('detailed_calls', { destinationType: 'PRIVATE_NETWORK' }).totalCalls)
        .toBe(privateReport.totalCalls);
      expect(buildReportDataset('detailed_calls', { destinationType: 'INTERNAL' }).totalCalls)
        .toBeGreaterThanOrEqual(1);

      // Accounting markup-preview & apply-markup both scope to the same open billing period
      const openPeriod = db
        .prepare("SELECT id FROM billing_periods WHERE status = 'open' ORDER BY period_code DESC LIMIT 1")
        .get() as { id: number } | undefined;
      if (openPeriod) {
        const previewRes = await fetch(`${baseUrl}/accounting/markup-preview`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ periodId: openPeriod.id, callType: 'MOBILE', newMarkupPct: 22 }),
        });
        expect(previewRes.status).toBe(200);
        const previewJson = (await previewRes.json()) as { callCount: number };

        const applyRes = await fetch(`${baseUrl}/accounting/apply-markup`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ periodId: openPeriod.id, callType: 'MOBILE', newMarkupPct: 22 }),
        });
        expect(applyRes.status).toBe(200);
        const applyJson = (await applyRes.json()) as { ok: boolean; rerated: number };
        expect(applyJson.ok).toBe(true);
        expect(applyJson.rerated).toBe(previewJson.callCount);
      }

      // Billing Administrator can assign PBX default tariff plan via PUT /pbx/:id/tariff-plan
      const billingId = Number(
        db
          .prepare(
            "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES ('bill_admin', 'Billing Admin', 'billing@example.com', 'Billing Administrator', NULL, ?, 1)"
          )
          .run(hashPassword('BillingPass123!')).lastInsertRowid
      );
      const billingToken = signToken({
        id: billingId,
        username: 'bill_admin',
        fullName: 'Billing Admin',
        email: 'billing@example.com',
        role: 'Billing Administrator',
        departmentId: null,
      });
      const assignPlanRes = await fetch(`${baseUrl}/pbx/${createdPbxSite.pbxId}/tariff-plan`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${billingToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tariffPlanId: targetPlanId }),
      });
      expect(assignPlanRes.status).toBe(200);

      // Foreign-key-safe deletion of PBX controller (with trunk group, trunk, extension) and Site (with department, cost center, employee, user reference)
      const tgId = Number(
        db
          .prepare("INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type) VALUES (?, '99', 'Cebu SIP', 'public')")
          .run(createdPbxSite.pbxId).lastInsertRowid
      );
      db.prepare("INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, 'T99', 'Channel 99')").run(
        createdPbxSite.pbxId,
        tgId
      );
      const deptId = Number(
        db
          .prepare("INSERT INTO departments (site_id, name, division) VALUES (?, 'Cebu Support', 'Operations')")
          .run(createdPbxSite.siteId).lastInsertRowid
      );
      const ccId = Number(
        db.prepare("INSERT INTO cost_centers (code, name, department_id) VALUES ('CC-CEB-99', 'Cebu CC', ?)").run(deptId)
          .lastInsertRowid
      );
      db.prepare(
        "INSERT INTO employees (employee_code, full_name, email, department_id, cost_center_id, site_id) VALUES ('EMP-CEB-99', 'Cebu Staff', 'ceb@example.com', ?, ?, ?)"
      ).run(deptId, ccId, createdPbxSite.siteId);

      const delPbxRes = await fetch(`${baseUrl}/pbx/${createdPbxSite.pbxId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(delPbxRes.status).toBe(200);

      const delSiteRes = await fetch(`${baseUrl}/organization/sites/${createdPbxSite.siteId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(delSiteRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('leaves database paths in place after a non-corruption open failure', () => {
    const dbPath = path.join(testDataDir, 'database-path-is-a-directory');
    const backupRoot = path.join(testDataDir, 'unexpected-quarantine');
    fs.mkdirSync(dbPath);
    expect(() => openVerifiedDatabase(dbPath, backupRoot)).toThrow();
    expect(fs.statSync(dbPath).isDirectory()).toBe(true);
    expect(fs.existsSync(backupRoot)).toBe(false);
  });

  it('auto-quarantines malformed SQLite database files and opens a healthy replacement', () => {
    const corruptDir = path.join(testDataDir, 'corrupt-recovery-test');
    const corruptDbPath = path.join(corruptDir, 'test.db');
    const backupRoot = path.join(corruptDir, 'backups');
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(corruptDbPath, 'NOT_A_VALID_SQLITE_DATABASE_HEADER');
    fs.writeFileSync(`${corruptDbPath}-wal`, 'STALE_WAL_BYTES');

    const recovered = openVerifiedDatabase(corruptDbPath, backupRoot);
    try {
      expect(recovered.pragma('quick_check', { simple: true })).toBe('ok');
      const quarantineFolders = fs.readdirSync(backupRoot).filter((d) => d.startsWith('corrupted-'));
      expect(quarantineFolders.length).toBe(1);
      expect(fs.existsSync(path.join(backupRoot, quarantineFolders[0], 'test.db'))).toBe(true);
      recovered.exec('CREATE TABLE IF NOT EXISTS health_check (id INTEGER PRIMARY KEY)');
      recovered.prepare('INSERT INTO health_check (id) VALUES (1)').run();
      expect((recovered.prepare('SELECT id FROM health_check').get() as { id: number }).id).toBe(1);
    } finally {
      recovered.close();
    }
  });

  it('configures SIP trunk groups, SMDR trunk mappings, and account codes with RBAC and open-call synchronization', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP port');
      const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

      const getOrCreateTestUser = (
        username: string,
        fullName: string,
        email: string,
        role: 'System Administrator' | 'Billing Administrator' | 'Report Viewer'
      ) => {
        const existing = db
          .prepare(
            'SELECT id, username, full_name as fullName, email, role, department_id as departmentId FROM users WHERE role = ? AND active = 1 LIMIT 1'
          )
          .get(role) as
          | {
              id: number;
              username: string;
              fullName: string;
              email: string;
              role: 'System Administrator' | 'Billing Administrator' | 'Report Viewer';
              departmentId: number | null;
            }
          | undefined;
        if (existing) return existing;
        const id = Number(
          db
            .prepare(
              'INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, ?, ?, ?, NULL, ?, 1)'
            )
            .run(username, fullName, email, role, hashPassword('TestPass123!')).lastInsertRowid
        );
        return { id, username, fullName, email, role, departmentId: null };
      };

      const adminToken = signToken(
        getOrCreateTestUser('sys_admin_test', 'System Admin Test', 'sysadmin@example.com', 'System Administrator')
      );
      const billingToken = signToken(
        getOrCreateTestUser('bill_admin_test', 'Billing Admin Test', 'billing@example.com', 'Billing Administrator')
      );
      const viewerToken = signToken(
        getOrCreateTestUser('viewer_ro_test', 'Viewer User', 'viewer@example.com', 'Report Viewer')
      );

      const pbxRow = db.prepare('SELECT id FROM pbx_systems ORDER BY id ASC LIMIT 1').get() as { id: number };
      const planRow = db.prepare('SELECT id FROM tariff_plans ORDER BY id ASC LIMIT 1').get() as { id: number };
      const ccRow = db.prepare('SELECT id FROM cost_centers ORDER BY id ASC LIMIT 1').get() as { id: number };

      // 1. RBAC checks: viewer cannot create trunk groups, trunks, or account codes; billing cannot mutate trunk topology
      const viewerTgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pbxId: pbxRow.id, groupCode: 'TG50', name: 'Blocked SIP', trunkType: 'public' }),
      });
      expect(viewerTgRes.status).toBe(403);

      const billingTgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${billingToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pbxId: pbxRow.id, groupCode: 'TG50', name: 'Blocked SIP', trunkType: 'public' }),
      });
      expect(billingTgRes.status).toBe(403);

      // 2. Create & Update SIP Trunk Group with carrier SBC metadata
      const createTgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pbxId: pbxRow.id,
          groupCode: 'tg88',
          name: 'Carrier SIP Primary Route',
          trunkType: 'public',
          tariffPlanId: planRow.id,
          sipHost: '10.88.1.5:5061',
          pilotDid: '0288881000',
          channelCount: 60,
          transport: 'TLS',
          notes: 'Primary TLS SIP Trunk',
        }),
      });
      expect(createTgRes.status).toBe(201);
      const createdTg = (await createTgRes.json()) as { id: number };

      // Duplicate group code returns 409
      const dupTgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pbxId: pbxRow.id,
          groupCode: 'TG88',
          name: 'Duplicate SIP',
          trunkType: 'public',
        }),
      });
      expect(dupTgRes.status).toBe(409);

      // 3. Detect unmapped SMDR trunk identifier in open-period call and map it cleanly
      const openCallId = Number(
        db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
              direction, destination_type, outcome, billing_status, calling_party, called_party,
              dialed_digits, normalized_number, trunk_identifier, trunk_group_id, account_code
            ) VALUES ('TEST-SIP-SYNC-1', ?, 1, '2026-12-10T10:00:00Z', '2026-12-10T10:02:00Z', 120, 120,
              'OUTBOUND', 'NDD', 'ANSWERED', 'RATED', '2001', 'T088', '0325551234', '0325551234', 'T088', NULL, 'AC-900')`
          )
          .run(pbxRow.id).lastInsertRowid
      );

      const orgBeforeMap = await fetch(`${baseUrl}/organization`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(orgBeforeMap.status).toBe(200);
      const orgBeforeJson = (await orgBeforeMap.json()) as {
        unmappedTrunks: Array<{ trunk_identifier: string; call_count: number }>;
      };
      expect(orgBeforeJson.unmappedTrunks.some((u) => u.trunk_identifier === 'T088')).toBe(true);

      const createTrunkRes = await fetch(`${baseUrl}/organization/trunks`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pbxId: pbxRow.id,
          trunkGroupId: createdTg.id,
          trunkIdentifier: 't088',
          description: 'SIP SBC Channel 88',
        }),
      });
      expect(createTrunkRes.status).toBe(201);
      const createdTrunk = (await createTrunkRes.json()) as { id: number; syncedCalls: number };
      expect(createdTrunk.syncedCalls).toBe(1);

      const linkedCall = db.prepare('SELECT trunk_group_id FROM logical_calls WHERE id = ?').get(openCallId) as {
        trunk_group_id: number | null;
      };
      expect(linkedCall.trunk_group_id).toBe(createdTg.id);

      // Verify update to trunk group (SIP host / transport) persists and updates org listing
      const updateTgRes = await fetch(`${baseUrl}/organization/trunk-groups/${createdTg.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pbxId: pbxRow.id,
          groupCode: 'TG88',
          name: 'Carrier SIP Primary Updated',
          trunkType: 'public',
          tariffPlanId: planRow.id,
          sipHost: '10.88.1.99:5060',
          pilotDid: '0288881999',
          channelCount: 120,
          transport: 'UDP',
          notes: 'Updated SIP trunk config',
        }),
      });
      expect(updateTgRes.status).toBe(200);

      // 4. Billing Administrator can create/edit/delete Project & Account Codes
      const createAcRes = await fetch(`${baseUrl}/organization/account-codes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${billingToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'AC-900',
          description: 'SIP Migration Rollout',
          costCenterId: ccRow.id,
          billable: true,
        }),
      });
      expect(createAcRes.status).toBe(201);
      const createdAc = (await createAcRes.json()) as { id: number };

      const updateAcRes = await fetch(`${baseUrl}/organization/account-codes/${createdAc.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${billingToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'AC-900',
          description: 'SIP Migration Rollout Phase 2',
          costCenterId: ccRow.id,
          billable: false,
        }),
      });
      expect(updateAcRes.status).toBe(200);

      const orgAfterRes = await fetch(`${baseUrl}/organization`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const orgAfterJson = (await orgAfterRes.json()) as {
        trunkGroups: Array<{ id: number; group_code: string; sip_host: string; channel_count: number; trunk_count: number }>;
        trunks: Array<{ id: number; trunk_identifier: string; trunk_group_id: number | null }>;
        unmappedTrunks: Array<{ trunk_identifier: string }>;
        accountCodes: Array<{ id: number; code: string; description: string; billable: number }>;
      };

      const tgItem = orgAfterJson.trunkGroups.find((g) => g.id === createdTg.id);
      expect(tgItem?.sip_host).toBe('10.88.1.99:5060');
      expect(tgItem?.channel_count).toBe(120);
      expect(tgItem?.trunk_count).toBe(1);
      expect(orgAfterJson.trunks.some((t) => t.id === createdTrunk.id && t.trunk_identifier === 'T088')).toBe(true);
      expect(orgAfterJson.unmappedTrunks.some((u) => u.trunk_identifier === 'T088')).toBe(false);
      const acItem = orgAfterJson.accountCodes.find((a) => a.id === createdAc.id);
      expect(acItem?.description).toBe('SIP Migration Rollout Phase 2');
      expect(acItem?.billable).toBe(0);

      // 5. Clean up / verify foreign-key-safe deletions
      const delAcRes = await fetch(`${baseUrl}/organization/account-codes/${createdAc.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${billingToken}` },
      });
      expect(delAcRes.status).toBe(200);

      const delTrunkRes = await fetch(`${baseUrl}/organization/trunks/${createdTrunk.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(delTrunkRes.status).toBe(200);

      const delTgRes = await fetch(`${baseUrl}/organization/trunk-groups/${createdTg.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(delTgRes.status).toBe(200);

      const callAfterDel = db.prepare('SELECT trunk_group_id FROM logical_calls WHERE id = ?').get(openCallId) as {
        trunk_group_id: number | null;
      };
      expect(callAfterDel.trunk_group_id).toBeNull();
      db.prepare('DELETE FROM logical_calls WHERE id = ?').run(openCallId);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('detects unmapped SMDR account codes from captured calls, syncs cost center assignments, and supports Super Admin + Dept/Cost Center/Ext CRUD', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    try {
      const getOrCreateRoleUser = (
        username: string,
        fullName: string,
        email: string,
        role: 'Super Administrator' | 'System Administrator'
      ) => {
        const existing = db
          .prepare('SELECT id, username, full_name as fullName, email, role, department_id as departmentId FROM users WHERE username = ?')
          .get(username) as
          | {
              id: number;
              username: string;
              fullName: string;
              email: string;
              role: 'Super Administrator' | 'System Administrator';
              departmentId: number | null;
            }
          | undefined;
        if (existing) return existing;
        const id = Number(
          db
            .prepare(
              'INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, ?, ?, ?, NULL, ?, 1)'
            )
            .run(username, fullName, email, role, hashPassword('TestPass123!')).lastInsertRowid
        );
        return { id, username, fullName, email, role, departmentId: null };
      };

      const superUser = getOrCreateRoleUser('sec_superadmin', 'Primary Super Admin', 'super1@smdr.local', 'Super Administrator');
      const sysUser = getOrCreateRoleUser('sec_sysadmin', 'System Admin Operator', 'sys@smdr.local', 'System Administrator');
      const superToken = signToken(superUser);
      const sysToken = signToken(sysUser);

      // 1. Super Administrator can create another Super Administrator; System Administrator cannot
      const nonSuperCreate = await fetch(`${baseUrl}/admin/users`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'blocked_super',
          fullName: 'Blocked Super',
          email: 'blocked@smdr.local',
          role: 'Super Administrator',
          password: 'SuperUser!123',
        }),
      });
      expect(nonSuperCreate.status).toBe(403);

      const uniqueSuffix = Date.now().toString().slice(-6);
      const createdSuperRes = await fetch(`${baseUrl}/admin/users`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${superToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: `co_super_${uniqueSuffix}`,
          fullName: 'Co Super Administrator',
          email: `cosuper_${uniqueSuffix}@smdr.local`,
          role: 'Super Administrator',
          password: 'CoSuperAdmin!123',
        }),
      });
      expect(createdSuperRes.status).toBe(201);
      const createdSuper = (await createdSuperRes.json()) as { id: number };
      const createdRow = db.prepare('SELECT role, active FROM users WHERE id = ?').get(createdSuper.id) as {
        role: string;
        active: number;
      };
      expect(createdRow.role).toBe('Super Administrator');
      expect(createdRow.active).toBe(1);

      // Self-deactivation and last active Super Admin deactivation protection
      const selfToggleRes = await fetch(`${baseUrl}/admin/users/${superUser.id}/toggle`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${superToken}` },
      });
      expect(selfToggleRes.status).toBe(409);

      // 2. Department & Cost Center full CRUD + Extension assignment history
      const siteRow = db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').get() as { id: number };
      const pbxRow = db.prepare('SELECT id FROM pbx_systems ORDER BY id LIMIT 1').get() as { id: number };

      const createDeptRes = await fetch(`${baseUrl}/organization/departments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: siteRow.id,
          name: `Legal Ops ${uniqueSuffix}`,
          division: 'Corporate',
          costCenterCode: `CC-${uniqueSuffix}`,
        }),
      });
      expect(createDeptRes.status).toBe(201);
      const { id: deptId } = (await createDeptRes.json()) as { id: number };

      const updateDeptRes = await fetch(`${baseUrl}/organization/departments/${deptId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: siteRow.id,
          name: `Legal & Compliance ${uniqueSuffix}`,
          division: 'Governance',
          costCenterCode: `CC-${uniqueSuffix}`,
        }),
      });
      expect(updateDeptRes.status).toBe(200);

      const createCcRes = await fetch(`${baseUrl}/organization/cost-centers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: `CC-PROJ-${uniqueSuffix}`,
          name: 'Special Project Center',
          departmentId: deptId,
        }),
      });
      expect(createCcRes.status).toBe(201);
      const { id: customCcId } = (await createCcRes.json()) as { id: number };

      const empRes = await fetch(`${baseUrl}/organization/employees`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeCode: `EMP-${uniqueSuffix}`,
          fullName: 'Rafael Mendoza',
          email: `rafael_${uniqueSuffix}@company.ph`,
          departmentId: deptId,
          siteId: siteRow.id,
        }),
      });
      expect(empRes.status).toBe(201);
      const { id: empId } = (await empRes.json()) as { id: number };

      const extRes = await fetch(`${baseUrl}/organization/extensions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pbxId: pbxRow.id,
          extensionNumber: `8${uniqueSuffix.slice(-3)}`,
          label: 'Legal Desk',
          extensionType: 'station',
        }),
      });
      expect(extRes.status).toBe(201);
      const { id: extId } = (await extRes.json()) as { id: number };

      const assignExtRes = await fetch(`${baseUrl}/organization/extensions/${extId}/assign`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: empId }),
      });
      expect(assignExtRes.status).toBe(200);

      const unassignExtRes = await fetch(`${baseUrl}/organization/extensions/${extId}/unassign`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      expect(unassignExtRes.status).toBe(200);

      // 3. Unmapped Account Code detection from open-period call -> configure -> syncs cost_center_id
      const detectedAc = `AC-DET-${uniqueSuffix}`;
      const callId = Number(
        db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
              direction, destination_type, outcome, billing_status, calling_party, called_party,
              dialed_digits, normalized_number, account_code, cost_center_id
            ) VALUES (?, ?, ?, '2026-12-10T11:00:00Z', '2026-12-10T11:01:00Z', 60, 60,
              'OUTBOUND', 'LOCAL', 'ANSWERED', 'RATED', '2001', '988881111', '88881111', '88881111', ?, NULL)`
          )
          .run(`DET-AC-${uniqueSuffix}`, pbxRow.id, siteRow.id, detectedAc).lastInsertRowid
      );

      const orgBefore = (await (
        await fetch(`${baseUrl}/organization`, { headers: { Authorization: `Bearer ${sysToken}` } })
      ).json()) as {
        unmappedAccountCodes: Array<{ code: string; call_count: number }>;
      };
      expect(orgBefore.unmappedAccountCodes.some((u) => u.code === detectedAc && u.call_count >= 1)).toBe(true);

      const mapAcRes = await fetch(`${baseUrl}/organization/account-codes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: detectedAc,
          description: 'Detected Client Code',
          costCenterId: customCcId,
          billable: true,
        }),
      });
      expect(mapAcRes.status).toBe(201);
      const mapAcJson = (await mapAcRes.json()) as { id: number; syncedCalls: number };
      expect(mapAcJson.syncedCalls).toBe(1);

      const updatedCall = db.prepare('SELECT cost_center_id FROM logical_calls WHERE id = ?').get(callId) as {
        cost_center_id: number | null;
      };
      expect(updatedCall.cost_center_id).toBe(customCcId);

      const orgAfter = (await (
        await fetch(`${baseUrl}/organization`, { headers: { Authorization: `Bearer ${sysToken}` } })
      ).json()) as {
        unmappedAccountCodes: Array<{ code: string }>;
      };
      expect(orgAfter.unmappedAccountCodes.some((u) => u.code === detectedAc)).toBe(false);

      // Clearing cost center back to null syncs open calls back to NULL
      const unassignAcRes = await fetch(`${baseUrl}/organization/account-codes/${mapAcJson.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: detectedAc,
          description: 'Detected Client Code',
          costCenterId: null,
          billable: true,
        }),
      });
      expect(unassignAcRes.status).toBe(200);
      const unassignAcJson = (await unassignAcRes.json()) as { ok: boolean; syncedCalls: number };
      expect(unassignAcJson.syncedCalls).toBe(1);
      const clearedCall = db.prepare('SELECT cost_center_id FROM logical_calls WHERE id = ?').get(callId) as {
        cost_center_id: number | null;
      };
      expect(clearedCall.cost_center_id).toBeNull();

      // Linking an unlinked standalone cost center during department edit succeeds
      const standaloneCcRes = await fetch(`${baseUrl}/organization/cost-centers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: `CC-UNL-${uniqueSuffix}`,
          name: 'Unlinked Pool',
          departmentId: null,
        }),
      });
      expect(standaloneCcRes.status).toBe(201);
      const { id: standaloneCcId } = (await standaloneCcRes.json()) as { id: number };

      const relinkDeptRes = await fetch(`${baseUrl}/organization/departments/${deptId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: siteRow.id,
          name: `Legal & Compliance ${uniqueSuffix}`,
          division: 'Governance',
          costCenterCode: `CC-UNL-${uniqueSuffix}`,
        }),
      });
      expect(relinkDeptRes.status).toBe(200);
      const linkedCcRow = db.prepare('SELECT department_id FROM cost_centers WHERE id = ?').get(standaloneCcId) as {
        department_id: number | null;
      };
      expect(linkedCcRow.department_id).toBe(deptId);

      // Cleanup temporary test rows
      db.prepare('DELETE FROM logical_calls WHERE id = ?').run(callId);
      await fetch(`${baseUrl}/organization/account-codes/${mapAcJson.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      await fetch(`${baseUrl}/organization/cost-centers/${customCcId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      await fetch(`${baseUrl}/organization/cost-centers/${standaloneCcId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      await fetch(`${baseUrl}/organization/departments/${deptId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      db.prepare('DELETE FROM extension_assignments WHERE extension_id = ?').run(extId);
      db.prepare('DELETE FROM extensions WHERE id = ?').run(extId);
      db.prepare('DELETE FROM employees WHERE id = ?').run(empId);
      db.prepare('DELETE FROM users WHERE id = ?').run(createdSuper.id);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('preserves dialed_digits, account_code, and cost_center on transfer upgrade, unlinks cleared dept cost centers, and exports WinAnsi-safe PDFs', async () => {
    initSchema();
    seedTestData();

    const uniqueSuffix = String(Date.now()).slice(-6);
    const existingSys = db
      .prepare('SELECT id, username, full_name as fullName, email, role, department_id as departmentId FROM users WHERE username = ?')
      .get('sec_sysadmin') as
      | { id: number; username: string; fullName: string; email: string; role: 'System Administrator'; departmentId: number | null }
      | undefined;
    const sysUser =
      existingSys ??
      (() => {
        const id = Number(
          db
            .prepare(
              "INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES ('sec_sysadmin', 'System Tester', 'sys2@smdr.local', 'System Administrator', NULL, ?, 1)"
            )
            .run(hashPassword('TestPass123!')).lastInsertRowid
        );
        return {
          id,
          username: 'sec_sysadmin',
          fullName: 'System Tester',
          email: 'sys2@smdr.local',
          role: 'System Administrator' as const,
          departmentId: null,
        };
      })();
    const sysToken = signToken(sysUser);

    const siteRow = db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').get() as { id: number };
    const pbxRow = db.prepare('SELECT id FROM pbx_systems ORDER BY id LIMIT 1').get() as { id: number };

    const ccRes = db
      .prepare('INSERT INTO cost_centers (code, name, department_id) VALUES (?, ?, NULL)')
      .run(`CC-XFER-${uniqueSuffix}`, 'Transfer Cost Center');
    const acCostCenterId = Number(ccRes.lastInsertRowid);
    const acCodeUpper = `ACX${uniqueSuffix}`;
    const acRes = db
      .prepare('INSERT INTO account_codes (code, description, cost_center_id, billable) VALUES (?, ?, ?, 1)')
      .run(acCodeUpper, 'Transfer Client Matter', acCostCenterId);
    const acId = Number(acRes.lastInsertRowid);

    const insertRaw = (raw: string) =>
      Number(
        db
          .prepare(
            "INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, source_checksum, parse_status) VALUES (?, 'import', ?, ?, ?, 'parsed')"
          )
          .run(pbxRow.id, raw, raw.length, `xfer:${Date.now()}:${Math.random()}`).lastInsertRowid
      );

    // Leg 1: zero-cost internal transfer setup leg (no dialed_digits, no account_code)
    const leg1Raw = encodeFixedWidthRecord('level2_207', {
      date: '12/11',
      start_time: '10:00:00',
      duration: '00:00:20',
      calling_party: '2001',
      called_party: '2002',
      completion_status: 'A',
      call_identifier: `X${uniqueSuffix}01`,
    });
    const leg1Res = processAndCorrelateParsedLeg({
      rawRecordId: insertRaw(leg1Raw),
      pbxId: pbxRow.id,
      siteId: siteRow.id,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      parsed: parseSmdrRecord(leg1Raw, 'level2_207', new Date('2026-12-11T10:00:00Z')),
    });

    // Leg 2: rated NDD transfer leg carrying lowercase account_code and dialed_digits
    const leg2Raw = encodeFixedWidthRecord('level2_207', {
      date: '12/11',
      start_time: '10:00:20',
      duration: '00:02:00',
      calling_party: '2002',
      called_party: 'T001',
      dialed_digits: '0321234567',
      account_code: acCodeUpper.toLowerCase(),
      completion_status: 'A',
      transfer_flag: 'T',
      call_identifier: `X${uniqueSuffix}02`,
      associated_call_id: `X${uniqueSuffix}01`,
    });
    const leg2Res = processAndCorrelateParsedLeg({
      rawRecordId: insertRaw(leg2Raw),
      pbxId: pbxRow.id,
      siteId: siteRow.id,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      parsed: parseSmdrRecord(leg2Raw, 'level2_207', new Date('2026-12-11T10:00:20Z')),
    });

    expect(leg2Res.logicalCallId).toBe(leg1Res.logicalCallId);
    const promoted = db
      .prepare('SELECT dialed_digits, account_code, cost_center_id FROM logical_calls WHERE id = ?')
      .get(leg1Res.logicalCallId) as {
      dialed_digits: string | null;
      account_code: string | null;
      cost_center_id: number | null;
    };
    expect(promoted.dialed_digits).toBe('0321234567');
    expect(promoted.account_code).toBe(acCodeUpper.toLowerCase());
    expect(promoted.cost_center_id).toBe(acCostCenterId);

    // Case-insensitive account code join works in report datasets and PDF generation substitutes PHP for U+20B1
    const acctReport = buildReportDataset('account_code_accounting', {});
    const matchingRow = acctReport.rows.find((r) => String(r[0]).includes('Transfer Client Matter'));
    expect(matchingRow).toBeDefined();

    const pdfExport = await writeReportExportFile({
      reportType: 'account_code_accounting',
      format: 'pdf',
      filters: {},
      generatedBy: 'sys_reg_test',
    });
    const pdfBuffer = fs.readFileSync(path.join(REPORTS_DIR, pdfExport.fileName));
    expect(pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    try {
      // Verify /calls also resolves case-insensitive account_code_description
      const callRes = await fetch(`${baseUrl}/calls/${leg1Res.logicalCallId}`, {
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      expect(callRes.status).toBe(200);
      const callJson = (await callRes.json()) as { call: { account_code_description: string | null } };
      expect(callJson.call.account_code_description).toBe('Transfer Client Matter');

      // Clearing costCenterCode during department edit unlinks existing primary cost center
      const deptCreateRes = await fetch(`${baseUrl}/organization/departments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: siteRow.id,
          name: `Temp Dept ${uniqueSuffix}`,
          division: 'Ops',
          costCenterCode: `CC-TMP-${uniqueSuffix}`,
        }),
      });
      expect(deptCreateRes.status).toBe(201);
      const { id: tmpDeptId } = (await deptCreateRes.json()) as { id: number };

      const deptClearRes = await fetch(`${baseUrl}/organization/departments/${tmpDeptId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: siteRow.id,
          name: `Temp Dept ${uniqueSuffix}`,
          division: 'Ops',
          costCenterCode: '',
        }),
      });
      expect(deptClearRes.status).toBe(200);
      const linkedCcs = db.prepare('SELECT id FROM cost_centers WHERE department_id = ?').all(tmpDeptId);
      expect(linkedCcs).toHaveLength(0);

      // Cleanup temporary test rows
      db.prepare('DELETE FROM cost_centers WHERE code = ?').run(`CC-TMP-${uniqueSuffix}`);
      db.prepare('DELETE FROM departments WHERE id = ?').run(tmpDeptId);
      db.prepare('DELETE FROM alert_events WHERE logical_call_id = ?').run(leg1Res.logicalCallId);
      db.prepare('DELETE FROM call_charges WHERE logical_call_id = ?').run(leg1Res.logicalCallId);
      db.prepare('DELETE FROM call_legs WHERE logical_call_id = ?').run(leg1Res.logicalCallId);
      db.prepare('DELETE FROM logical_calls WHERE id = ?').run(leg1Res.logicalCallId);
      db.prepare('DELETE FROM account_codes WHERE id = ?').run(acId);
      db.prepare('DELETE FROM cost_centers WHERE id = ?').run(acCostCenterId);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps private tie-trunk calls FREE across tariff previews, version publishes, and markup updates', async () => {
    const siteRow = db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').get() as { id: number };
    const pbxRow = db.prepare('SELECT id, default_tariff_plan_id FROM pbx_systems ORDER BY id LIMIT 1').get() as {
      id: number;
      default_tariff_plan_id: number | null;
    };
    const defaultPlan = db.prepare('SELECT id FROM tariff_plans WHERE is_default = 1 LIMIT 1').get() as { id: number };
    const planId = pbxRow.default_tariff_plan_id ?? defaultPlan.id;

    const privGroupId = Number(
      db
        .prepare(
          "INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, tariff_plan_id, notes) VALUES (?, 'TIE-REG', 'Private Tie Regression', 'private', NULL, 'Private tie regression')"
        )
        .run(pbxRow.id).lastInsertRowid
    );
    const privTrunkId = Number(
      db
        .prepare(
          "INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, 'T099', 'Inter-Office Tie')"
        )
        .run(pbxRow.id, privGroupId).lastInsertRowid
    );

    const todayUtc = new Date();
    const todayIso = todayUtc.toISOString().slice(0, 10);
    const todayMmDd = `${todayIso.slice(5, 7)}/${todayIso.slice(8, 10)}`;

    const rawTie = encodeFixedWidthRecord('level2_207', {
      date: todayMmDd,
      start_time: '00:05:00',
      duration: '00:05:00',
      calling_party: '2001',
      time_to_answer: '002',
      called_party: 'T099',
      completion_status: 'A',
      dialed_digits: '09175550999',
      system_id: '001',
      call_identifier: 'T0990001',
    });
    const rawRecordId = Number(
      db
        .prepare(
          "INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, source_checksum, parse_status) VALUES (?, 'import', ?, ?, ?, 'parsed')"
        )
        .run(pbxRow.id, rawTie, rawTie.length, `tie:${Date.now()}:${Math.random()}`).lastInsertRowid
    );

    const parsedTie = parseSmdrRecord(rawTie, 'level2_207', todayUtc);
    expect(parsedTie.ok).toBe(true);
    const correlatedTie = processAndCorrelateParsedLeg({
      rawRecordId,
      pbxId: pbxRow.id,
      siteId: siteRow.id,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      parsed: parsedTie,
    });
    expect(correlatedTie.logicalCallId).toBeGreaterThan(0);

    // Ensure initial rating marks private tie-trunk as FREE with 0 cost
    const initialCall = db
      .prepare('SELECT billing_status, base_cost_centavos, subscriber_charge_centavos, tax_centavos FROM logical_calls WHERE id = ?')
      .get(correlatedTie.logicalCallId) as {
      billing_status: string;
      base_cost_centavos: number;
      subscriber_charge_centavos: number;
      tax_centavos: number;
    };
    expect(initialCall.billing_status).toBe('FREE');
    expect(initialCall.subscriber_charge_centavos).toBe(0);

    const sysUser = db.prepare("SELECT id FROM users WHERE username = 'sec_admin' LIMIT 1").get() as { id: number } | undefined;
    const token = signToken({
      id: sysUser?.id ?? 1,
      username: 'sec_admin',
      fullName: 'Security Admin',
      email: 'admin@example.com',
      role: 'Super Administrator',
      departmentId: null,
    });

    const prevPasscode = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'Passcode!Check#2026';

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    let rawLegacyId: number | null = null;
    let legacyLogicalCallId: number | null = null;
    let legacyTrunkId: number | null = null;

    try {
      // Constant-time ADMIN_PASSCODE check accepts exact passcode and rejects mismatch
      const goodLogin = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'Passcode!Check#2026' }),
      });
      expect(goodLogin.status).toBe(200);

      const badLogin = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'Passcode!Check#2027' }),
      });
      expect(badLogin.status).toBe(401);

      const patternsPayload = [
        {
          rateName: 'Mobile Rate',
          callType: 'MOBILE',
          pattern: '^09',
          priority: 10,
          initialChargeCentavos: 650,
          initialIntervalSec: 60,
          subsequentChargeCentavos: 650,
          subsequentIntervalSec: 60,
          connectionFeeCentavos: 0,
          minimumChargeCentavos: 0,
          minDurationSec: 0,
          subscriberMarkupPct: 20,
          fixedFeeCentavos: 0,
          roundingMode: 'ceil',
          taxPercent: 12,
          enabled: true,
        },
      ];

      const baselineRes = await fetch(`${baseUrl}/tariffs/impact-preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tariffPlanId: planId,
          effectiveFrom: todayIso,
          patterns: patternsPayload,
        }),
      });
      expect(baselineRes.status).toBe(200);
      const baselineJson = (await baselineRes.json()) as { changedCalls: number };

      // 1. Ingest a second call on unmapped trunk 'T098' first (rated as RATED MOBILE), then map 'T098' to the private tie-trunk group
      const rawLegacyTie = encodeFixedWidthRecord('level2_207', {
        date: todayMmDd,
        start_time: '00:10:00',
        duration: '00:05:00',
        calling_party: '2001',
        time_to_answer: '002',
        called_party: 'T098',
        completion_status: 'A',
        dialed_digits: '09175550998',
        system_id: '001',
        call_identifier: 'T0980001',
      });
      rawLegacyId = Number(
        db
          .prepare(
            "INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, source_checksum, parse_status) VALUES (?, 'import', ?, ?, ?, 'parsed')"
          )
          .run(pbxRow.id, rawLegacyTie, rawLegacyTie.length, `tie98:${Date.now()}:${Math.random()}`).lastInsertRowid
      );
      const parsedLegacyTie = parseSmdrRecord(rawLegacyTie, 'level2_207', todayUtc);
      expect(parsedLegacyTie.ok).toBe(true);
      const correlatedLegacyTie = processAndCorrelateParsedLeg({
        rawRecordId: rawLegacyId,
        pbxId: pbxRow.id,
        siteId: siteRow.id,
        homeAreaCode: '02',
        trunkAccessCode: '9',
        digitInputMode: 'smdr',
        parsed: parsedLegacyTie,
      });
      expect(correlatedLegacyTie.logicalCallId).toBeGreaterThan(0);
      legacyLogicalCallId = correlatedLegacyTie.logicalCallId;

      // Map T098 to private tie-trunk group after ingestion
      legacyTrunkId = Number(
        db
          .prepare(
            "INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier, description) VALUES (?, ?, 'T098', 'Inter-Office Tie 98')"
          )
          .run(pbxRow.id, privGroupId).lastInsertRowid
      );

      // impact-preview must exclude both T099 and newly-mapped private T098 even though T098 still has billing_status = 'RATED'
      const previewRes = await fetch(`${baseUrl}/tariffs/impact-preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tariffPlanId: planId,
          effectiveFrom: todayIso,
          patterns: patternsPayload,
        }),
      });
      expect(previewRes.status).toBe(200);
      const previewJson = (await previewRes.json()) as { changedCalls: number };
      expect(previewJson.changedCalls).toBe(baselineJson.changedCalls);

      // 2. Applying markup resets newly-mapped RATED MOBILE private tie-trunk T098 to FREE (0) and keeps T099 FREE (0)
      const markupRes = await fetch(`${baseUrl}/accounting/apply-markup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callType: 'MOBILE',
          newMarkupPct: 25,
        }),
      });
      expect(markupRes.status).toBe(200);

      for (const callId of [correlatedTie.logicalCallId!, legacyLogicalCallId!]) {
        const afterMarkupCall = db
          .prepare('SELECT billing_status, base_cost_centavos, subscriber_charge_centavos, tax_centavos FROM logical_calls WHERE id = ?')
          .get(callId) as {
          billing_status: string;
          base_cost_centavos: number;
          subscriber_charge_centavos: number;
          tax_centavos: number;
        };
        expect(afterMarkupCall.billing_status).toBe('FREE');
        expect(afterMarkupCall.base_cost_centavos).toBe(0);
        expect(afterMarkupCall.subscriber_charge_centavos).toBe(0);
        expect(afterMarkupCall.tax_centavos).toBe(0);
      }

      // 3. Re-mark T098 as RATED and verify publishing an in-force tariff version also enforces FREE (0) on private tie-trunks
      db.prepare(
        "UPDATE logical_calls SET billing_status = 'RATED', base_cost_centavos = 500, subscriber_charge_centavos = 550, tax_centavos = 66 WHERE id = ?"
      ).run(legacyLogicalCallId);

      const versionRes = await fetch(`${baseUrl}/tariffs/versions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tariffPlanId: planId,
          effectiveFrom: todayIso,
          note: 'Private tie-trunk exclusion regression',
          patterns: patternsPayload,
        }),
      });
      expect(versionRes.status).toBe(201);

      for (const callId of [correlatedTie.logicalCallId!, legacyLogicalCallId!]) {
        const afterVersionCall = db
          .prepare('SELECT billing_status, base_cost_centavos, subscriber_charge_centavos, tax_centavos FROM logical_calls WHERE id = ?')
          .get(callId) as {
          billing_status: string;
          base_cost_centavos: number;
          subscriber_charge_centavos: number;
          tax_centavos: number;
        };
        expect(afterVersionCall.billing_status).toBe('FREE');
        expect(afterVersionCall.base_cost_centavos).toBe(0);
        expect(afterVersionCall.subscriber_charge_centavos).toBe(0);
        expect(afterVersionCall.tax_centavos).toBe(0);
      }
    } finally {
      if (prevPasscode === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = prevPasscode;
      }
      for (const callId of [correlatedTie.logicalCallId, legacyLogicalCallId]) {
        if (!callId) continue;
        db.prepare('DELETE FROM alert_events WHERE logical_call_id = ?').run(callId);
        db.prepare('DELETE FROM call_charges WHERE logical_call_id = ?').run(callId);
        db.prepare('DELETE FROM call_legs WHERE logical_call_id = ?').run(callId);
        db.prepare('DELETE FROM logical_calls WHERE id = ?').run(callId);
      }
      if (rawLegacyId !== null) db.prepare('DELETE FROM raw_smdr_records WHERE id = ?').run(rawLegacyId);
      db.prepare('DELETE FROM raw_smdr_records WHERE id = ?').run(rawRecordId);
      if (legacyTrunkId !== null) db.prepare('DELETE FROM trunks WHERE id = ?').run(legacyTrunkId);
      db.prepare('DELETE FROM trunks WHERE id = ?').run(privTrunkId);
      db.prepare('UPDATE logical_calls SET trunk_group_id = NULL WHERE trunk_group_id = ?').run(privGroupId);
      db.prepare('DELETE FROM trunks WHERE trunk_group_id = ?').run(privGroupId);
      db.prepare('DELETE FROM trunk_groups WHERE id = ?').run(privGroupId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('returns Inbound/Outbound/Internal directionSummary in /calls and enforces Audit Logs RBAC, other-user filtering, and CSV export', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    const suffix = Date.now();
    const siteRow = db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').get() as { id: number };
    const pbxRow = db.prepare('SELECT id FROM pbx_systems ORDER BY id LIMIT 1').get() as { id: number };

    const insertTestUser = (username: string, fullName: string, role: 'Super Administrator' | 'Auditor' | 'Billing Administrator') => {
      const id = Number(
        db
          .prepare(
            'INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, ?, ?, ?, NULL, ?, 1)'
          )
          .run(username, fullName, `${username}@example.com`, role, hashPassword('AuditPass123!')).lastInsertRowid
      );
      return {
        id,
        token: signToken({
          id,
          username,
          fullName,
          email: `${username}@example.com`,
          role,
          departmentId: null,
        }),
      };
    };

    const superAdmin = insertTestUser(`audit_admin_${suffix}`, 'Primary Audit Admin', 'Super Administrator');
    const peerAdmin = insertTestUser(`audit_peer_${suffix}`, 'Peer Operator', 'Super Administrator');
    const auditor = insertTestUser(`audit_auditor_${suffix}`, 'External Auditor', 'Auditor');
    const billingUser = insertTestUser(`audit_billing_${suffix}`, 'Billing User', 'Billing Administrator');

    const insertedCallIds: number[] = [];
    const insertedAuditIds: number[] = [];

    try {
      // Insert controlled INBOUND, OUTBOUND, and INTERNAL calls with a unique search marker
      const tag = `DIRTAG${suffix}`;
      const callRows = [
        {
          dir: 'INBOUND',
          dest: 'LOCAL',
          outcome: 'ANSWERED',
          dur: 90,
          base: 0,
          charge: 0,
          calling: '09171112222',
          called: '2101',
        },
        {
          dir: 'OUTBOUND',
          dest: 'MOBILE',
          outcome: 'ANSWERED',
          dur: 120,
          base: 650,
          charge: 780,
          calling: '2101',
          called: '09173334444',
        },
        {
          dir: 'INTERNAL',
          dest: 'INTERNAL',
          outcome: 'UNANSWERED',
          dur: 15,
          base: 0,
          charge: 0,
          calling: '2101',
          called: '2102',
        },
      ];

      for (let i = 0; i < callRows.length; i++) {
        const r = callRows[i];
        const ins = db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, started_at, ended_at,
              total_duration_sec, billable_duration_sec, direction, destination_type, outcome,
              billing_status, calling_party, called_party, dialed_digits, normalized_number,
              base_cost_centavos, subscriber_charge_centavos, tax_centavos, call_identifier
            ) VALUES (?, ?, ?, '2026-12-10T10:00:00Z', '2026-12-10T10:02:00Z', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            `dir-test-${suffix}-${i}`,
            pbxRow.id,
            siteRow.id,
            r.dur,
            r.dur,
            r.dir,
            r.dest,
            r.outcome,
            r.charge > 0 ? 'RATED' : 'FREE',
            r.calling,
            r.called,
            r.called,
            r.called,
            r.base,
            r.charge,
            `${tag}-${i}`
          );
        insertedCallIds.push(Number(ins.lastInsertRowid));
      }

      // 1. Call Records directionSummary aggregates INBOUND, OUTBOUND, INTERNAL across active filters
      const callsRes = await fetch(`${baseUrl}/calls?search=${encodeURIComponent(tag)}&direction=OUTBOUND`, {
        headers: { Authorization: `Bearer ${superAdmin.token}` },
      });
      expect(callsRes.status).toBe(200);
      const callsJson = (await callsRes.json()) as {
        total: number;
        items: Array<{ direction: string }>;
        directionCounts: { ALL: number; OUTBOUND: number; INBOUND: number; INTERNAL: number };
        directionSummary: {
          ALL: { count: number; answeredCount: number; durationSec: number; subscriberChargeCentavos: number };
          INBOUND: { count: number; answeredCount: number; durationSec: number; subscriberChargeCentavos: number };
          OUTBOUND: { count: number; answeredCount: number; durationSec: number; baseCostCentavos: number; subscriberChargeCentavos: number };
          INTERNAL: { count: number; answeredCount: number; durationSec: number; subscriberChargeCentavos: number };
        };
      };
      expect(callsJson.total).toBe(1);
      expect(callsJson.items.every((c) => c.direction === 'OUTBOUND')).toBe(true);
      expect(callsJson.directionSummary.ALL.count).toBe(3);
      expect(callsJson.directionSummary.ALL.answeredCount).toBe(2);
      expect(callsJson.directionSummary.ALL.durationSec).toBe(225);
      expect(callsJson.directionSummary.INBOUND.count).toBe(1);
      expect(callsJson.directionSummary.INBOUND.durationSec).toBe(90);
      expect(callsJson.directionSummary.OUTBOUND.count).toBe(1);
      expect(callsJson.directionSummary.OUTBOUND.baseCostCentavos).toBe(650);
      expect(callsJson.directionSummary.OUTBOUND.subscriberChargeCentavos).toBe(780);
      expect(callsJson.directionSummary.INTERNAL.count).toBe(1);
      expect(callsJson.directionSummary.INTERNAL.answeredCount).toBe(0);
      expect(callsJson.directionSummary.INTERNAL.durationSec).toBe(15);

      const badDirRes = await fetch(`${baseUrl}/calls?direction=INVALID_DIR`, {
        headers: { Authorization: `Bearer ${superAdmin.token}` },
      });
      expect(badDirRes.status).toBe(400);

      // 2. Audit Logs RBAC enforcement
      const billingAuditRes = await fetch(`${baseUrl}/audit-logs`, {
        headers: { Authorization: `Bearer ${billingUser.token}` },
      });
      expect(billingAuditRes.status).toBe(403);

      const auditorRes = await fetch(`${baseUrl}/audit-logs`, {
        headers: { Authorization: `Bearer ${auditor.token}` },
      });
      expect(auditorRes.status).toBe(200);

      // 3. Seed audit entries from superAdmin & peerAdmin (including LOGIN and formula-prefixed detail for export test)
      const insAudit = db.prepare(
        "INSERT INTO audit_logs (username, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, '2026-12-10 08:15:00')"
      );
      insertedAuditIds.push(
        Number(insAudit.run(`audit_admin_${suffix}`, 'LOGIN', 'session', String(superAdmin.id), `Self sign-in ${suffix}`).lastInsertRowid),
        Number(insAudit.run(`audit_admin_${suffix}`, 'UPDATE_ENTERPRISE', 'enterprises', '1', `Self config change ${suffix}`).lastInsertRowid),
        Number(insAudit.run(`audit_peer_${suffix}`, 'LOGIN', 'session', String(peerAdmin.id), `Peer sign-in ${suffix}`).lastInsertRowid),
        Number(insAudit.run(`audit_peer_${suffix}`, 'CREATE_TARIFF_PLAN', 'tariff_plans', '99', `=SUM(1,2) Peer tariff change ${suffix}`).lastInsertRowid)
      );

      const auditHeaders = { Authorization: `Bearer ${superAdmin.token}` };
      for (const endpoint of ['audit-logs', 'audit-logs/export']) {
        for (const query of [
          'scope=others&scope=mine', 'username=a&username=b', 'search=a&search=b',
          'startDate=a&startDate=b', 'endDate=a&endDate=b', 'category=auth&category=system',
          'excludeLogins=0&excludeLogins=1', 'excludeLogins=yes',
        ]) {
          const response = await fetch(`${baseUrl}/${endpoint}?${query}`, { headers: auditHeaders });
          expect(response.status, endpoint + '?' + query).toBe(400);
        }
      }
      for (const scope of ['all', 'others', 'mine']) {
        for (const excludeLogins of [true, false]) {
          const query = new URLSearchParams({ scope, excludeLogins: String(excludeLogins), search: String(suffix) });
          const response = await fetch(`${baseUrl}/audit-logs?${query}`, { headers: auditHeaders });
          const result = await response.json() as { total: number; items: unknown[] };
          expect(result.total).toBe((scope === 'all' ? 2 : 1) * (excludeLogins ? 1 : 2));
          expect(result.items).toHaveLength(result.total);
        }
      }

      // scope=others returns only peerAdmin rows (none from superAdmin)
      const othersRes = await fetch(
        `${baseUrl}/audit-logs?scope=others&search=${encodeURIComponent(String(suffix))}&startDate=2026-12-10&endDate=2026-12-10`,
        { headers: { Authorization: `Bearer ${superAdmin.token}` } }
      );
      expect(othersRes.status).toBe(200);
      const othersJson = (await othersRes.json()) as {
        total: number;
        currentUsername: string;
        items: Array<{ username: string; actor_full_name: string | null; is_other_user: boolean; action: string }>;
        summary: { totalEvents: number; otherUsersEvents: number; changeEvents: number; otherUsersChangeEvents: number };
      };
      expect(othersJson.currentUsername).toBe(`audit_admin_${suffix}`);
      expect(othersJson.total).toBe(2);
      expect(othersJson.items.every((item) => item.username === `audit_peer_${suffix}` && item.is_other_user)).toBe(true);
      expect(othersJson.items[0].actor_full_name).toBe('Peer Operator');
      expect(othersJson.summary.totalEvents).toBe(4);
      expect(othersJson.summary.otherUsersEvents).toBe(2);
      expect(othersJson.summary.changeEvents).toBe(2);
      expect(othersJson.summary.otherUsersChangeEvents).toBe(1);

      // excludeLogins + category=tariffs isolates only the tariff change by peerAdmin
      const changesOnlyRes = await fetch(
        `${baseUrl}/audit-logs?scope=others&excludeLogins=1&category=tariffs&search=${encodeURIComponent(String(suffix))}`,
        { headers: { Authorization: `Bearer ${superAdmin.token}` } }
      );
      expect(changesOnlyRes.status).toBe(200);
      const changesOnlyJson = (await changesOnlyRes.json()) as {
        total: number;
        items: Array<{ action: string }>;
      };
      expect(changesOnlyJson.total).toBe(1);
      expect(changesOnlyJson.items[0].action).toBe('CREATE_TARIFF_PLAN');

      // Invalid audit filter values reject with 400
      const badScopeRes = await fetch(`${baseUrl}/audit-logs?scope=unknown`, {
        headers: { Authorization: `Bearer ${superAdmin.token}` },
      });
      expect(badScopeRes.status).toBe(400);

      const badDateAuditRes = await fetch(`${baseUrl}/audit-logs?startDate=2026-02-30`, {
        headers: { Authorization: `Bearer ${superAdmin.token}` },
      });
      expect(badDateAuditRes.status).toBe(400);

      // Export CSV neutralizes leading '=' formulas and writes an EXPORT_AUDIT_LOGS entry
      const exportRes = await fetch(
        `${baseUrl}/audit-logs/export?scope=others&excludeLogins=1&search=${encodeURIComponent(String(suffix))}`,
        { headers: { Authorization: `Bearer ${superAdmin.token}` } }
      );
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get('content-type')).toContain('text/csv');
      const csvText = await exportRes.text();
      expect(csvText).toContain('CREATE_TARIFF_PLAN');
      expect(csvText).toContain(`'=SUM(1,2) Peer tariff change ${suffix}`);

      const exportLogged = db
        .prepare("SELECT id FROM audit_logs WHERE username = ? AND action = 'EXPORT_AUDIT_LOGS' ORDER BY id DESC LIMIT 1")
        .get(`audit_admin_${suffix}`) as { id: number } | undefined;
      expect(exportLogged?.id).toBeGreaterThan(0);
      if (exportLogged) insertedAuditIds.push(exportLogged.id);
    } finally {
      for (const id of insertedAuditIds) {
        db.prepare('DELETE FROM audit_logs WHERE id = ?').run(id);
      }
      for (const id of insertedCallIds) {
        db.prepare('DELETE FROM logical_calls WHERE id = ?').run(id);
      }
      for (const u of [superAdmin.id, peerAdmin.id, auditor.id, billingUser.id]) {
        db.prepare('DELETE FROM users WHERE id = ?').run(u);
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Production Hardening Regressions (Dashboard Scoping, Locked Periods, Free Transfer Correlation)', () => {
  it('scopes dashboard summary controllers, quarantine, and alerts by siteId and department RBAC', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const primarySite = db.prepare('SELECT id, enterprise_id FROM sites ORDER BY id ASC LIMIT 1').get() as {
      id: number;
      enterprise_id: number;
    };
    const primaryPbx = db.prepare('SELECT id FROM pbx_systems WHERE site_id = ? ORDER BY id ASC LIMIT 1').get(primarySite.id) as {
      id: number;
    };

    const site2Id = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, home_area_code) VALUES (?, ?, ?, '032')")
        .run(primarySite.enterprise_id, `Branch ${suffix}`, `BR-${suffix}`).lastInsertRowid
    );
    const pbx2Id = Number(
      db
        .prepare("INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, parser_profile, status) VALUES (?, ?, '10.99.0.10', 1752, '099', 'auto', 'idle')")
        .run(site2Id, `MiVB-Branch-${suffix}`).lastInsertRowid
    );
    const deptAId = Number(
      db
        .prepare("INSERT INTO departments (site_id, name, division) VALUES (?, ?, 'Operations')")
        .run(primarySite.id, `Sales-${suffix}`).lastInsertRowid
    );
    const deptBId = Number(
      db
        .prepare("INSERT INTO departments (site_id, name, division) VALUES (?, ?, 'Finance')")
        .run(primarySite.id, `Finance-${suffix}`).lastInsertRowid
    );

    const adminId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Dash Admin', ?, 'Super Administrator', NULL, ?, 1)")
        .run(`dash_admin_${suffix}`, `dash_admin_${suffix}@example.com`, hashPassword('DashPass123!')).lastInsertRowid
    );
    const mgrId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Sales Manager', ?, 'Department Manager', ?, ?, 1)")
        .run(`dash_mgr_${suffix}`, `dash_mgr_${suffix}@example.com`, deptAId, hashPassword('DashPass123!')).lastInsertRowid
    );
    const orphanEmpId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Unlinked Employee', ?, 'Employee', NULL, ?, 1)")
        .run(`dash_emp_${suffix}`, `dash_emp_${suffix}@example.com`, hashPassword('DashPass123!')).lastInsertRowid
    );

    const adminToken = signToken({
      id: adminId,
      username: `dash_admin_${suffix}`,
      fullName: 'Dash Admin',
      email: `dash_admin_${suffix}@example.com`,
      role: 'Super Administrator',
      departmentId: null,
    });
    const mgrToken = signToken({
      id: mgrId,
      username: `dash_mgr_${suffix}`,
      fullName: 'Sales Manager',
      email: `dash_mgr_${suffix}@example.com`,
      role: 'Department Manager',
      departmentId: deptAId,
    });
    const orphanEmpToken = signToken({
      id: orphanEmpId,
      username: `dash_emp_${suffix}`,
      fullName: 'Unlinked Employee',
      email: `dash_emp_${suffix}@example.com`,
      role: 'Employee',
      departmentId: null,
    });

    const createdRawIds: number[] = [];
    const createdErrIds: number[] = [];
    const createdCallIds: number[] = [];
    const createdAlertIds: number[] = [];
    const createdEmployeeIds: number[] = [];

    try {
      const rawSite2Id = Number(
        db
          .prepare("INSERT INTO raw_smdr_records (pbx_id, raw_text, record_length, parse_status) VALUES (?, 'BAD_LINE', 8, 'error')")
          .run(pbx2Id).lastInsertRowid
      );
      createdRawIds.push(rawSite2Id);
      createdErrIds.push(
        Number(
          db
            .prepare("INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length, resolved) VALUES (?, ?, 'UNKNOWN_FORMAT_LENGTH', 'bad', 'BAD_LINE', 8, 0)")
            .run(rawSite2Id, pbx2Id).lastInsertRowid
        )
      );

      const callAId = Number(
        db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, department_id, started_at, ended_at,
              total_duration_sec, billable_duration_sec, direction, destination_type, outcome,
              billing_status, calling_party, called_party, base_cost_centavos, subscriber_charge_centavos, tax_centavos
            ) VALUES (?, ?, ?, ?, '2026-12-10T11:00:00Z', '2026-12-10T11:01:00Z', 60, 60, 'OUTBOUND', 'IDD', 'ANSWERED', 'RATED', '2101', '0012125550100', 2000, 2300, 276)`
          )
          .run(`dash-call-a-${suffix}`, primaryPbx.id, primarySite.id, deptAId).lastInsertRowid
      );
      const callBId = Number(
        db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, department_id, started_at, ended_at,
              total_duration_sec, billable_duration_sec, direction, destination_type, outcome,
              billing_status, calling_party, called_party, base_cost_centavos, subscriber_charge_centavos, tax_centavos
            ) VALUES (?, ?, ?, ?, '2026-12-10T11:05:00Z', '2026-12-10T11:06:00Z', 60, 60, 'OUTBOUND', 'IDD', 'ANSWERED', 'RATED', '2102', '0012125550101', 2000, 2300, 276)`
          )
          .run(`dash-call-b-${suffix}`, primaryPbx.id, primarySite.id, deptBId).lastInsertRowid
      );
      const callSite2Id = Number(
        db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, started_at, ended_at,
              total_duration_sec, billable_duration_sec, direction, destination_type, outcome,
              billing_status, calling_party, called_party, base_cost_centavos, subscriber_charge_centavos, tax_centavos
            ) VALUES (?, ?, ?, '2026-12-10T11:10:00Z', '2026-12-10T11:11:00Z', 60, 60, 'OUTBOUND', 'IDD', 'ANSWERED', 'RATED', '3101', '0012125550102', 2000, 2300, 276)`
          )
          .run(`dash-call-s2-${suffix}`, pbx2Id, site2Id).lastInsertRowid
      );
      createdCallIds.push(callAId, callBId, callSite2Id);

      createdAlertIds.push(
        Number(
          db
            .prepare("INSERT INTO alert_events (pbx_id, logical_call_id, severity, title, details, acknowledged) VALUES (?, ?, 'warning', 'Alert A', 'Dept A alert', 0)")
            .run(primaryPbx.id, callAId).lastInsertRowid
        ),
        Number(
          db
            .prepare("INSERT INTO alert_events (pbx_id, logical_call_id, severity, title, details, acknowledged) VALUES (?, ?, 'warning', 'Alert B', 'Dept B alert', 0)")
            .run(primaryPbx.id, callBId).lastInsertRowid
        ),
        Number(
          db
            .prepare("INSERT INTO alert_events (pbx_id, logical_call_id, severity, title, details, acknowledged) VALUES (?, ?, 'critical', 'Alert S2', 'Site 2 alert', 0)")
            .run(pbx2Id, callSite2Id).lastInsertRowid
        )
      );

      // The same extension can belong to a different owner or controller.
      const insertOwner = db.prepare('INSERT INTO employees (employee_code, full_name, site_id) VALUES (?, ?, ?)');
      createdEmployeeIds.push(
        Number(insertOwner.run(`dash-owner-a-${suffix}`, 'Same Name', primarySite.id).lastInsertRowid),
        Number(insertOwner.run(`dash-owner-b-${suffix}`, 'Same Name', primarySite.id).lastInsertRowid)
      );
      const setExtension = db.prepare("UPDATE logical_calls SET extension_number = '2101', employee_id = ? WHERE id = ?");
      setExtension.run(createdEmployeeIds[0], callAId);
      setExtension.run(createdEmployeeIds[1], callBId);
      setExtension.run(null, callSite2Id);

      const adminHeaders = { Authorization: `Bearer ${adminToken}` };
      const drillResponse = await fetch(
        `${baseUrl}/calls?pbxId=${primaryPbx.id}&extensionNumber=2101&employeeId=${createdEmployeeIds[0]}&startDate=2026-12-10&endDate=2026-12-10`,
        { headers: adminHeaders }
      );
      expect(drillResponse.status).toBe(200);
      expect((await drillResponse.json() as { items: Array<{ id: number }> }).items.map(({ id }) => id)).toEqual([callAId]);

      const diagnosticsResponse = await fetch(`${baseUrl}/smdr/errors?siteId=${site2Id}`, { headers: adminHeaders });
      expect(diagnosticsResponse.status).toBe(200);
      const diagnostics = await diagnosticsResponse.json() as {
        errors: Array<{ id: number }>;
        rawRecords: Array<{ id: number }>;
      };
      expect(diagnostics.errors.map(({ id }) => id)).toEqual(createdErrIds);
      expect(diagnostics.rawRecords.map(({ id }) => id)).toEqual(createdRawIds);
      const otherSiteQueue = await fetch(`${baseUrl}/smdr/errors?siteId=${primarySite.id}`, { headers: adminHeaders });
      expect(await otherSiteQueue.json()).toMatchObject({
        errors: expect.not.arrayContaining([expect.objectContaining({ id: createdErrIds[0] })]),
        rawRecords: expect.not.arrayContaining([expect.objectContaining({ id: rawSite2Id })]),
      });

      for (const token of [mgrToken, orphanEmpToken]) {
        for (const endpoint of ['/smdr/errors', '/smdr/stream']) {
          const denied = await fetch(`${baseUrl}${endpoint}`, { headers: { Authorization: `Bearer ${token}` } });
          expect(denied.status).toBe(403);
        }
      }

      for (const [token, site, count] of [
        [adminToken, site2Id, 1],
        [mgrToken, site2Id, 0],
        [mgrToken, primarySite.id, 1],
        [orphanEmpToken, primarySite.id, 0],
      ] as const) {
        const response = await fetch(`${baseUrl}/alerts/count?siteId=${site}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ openAlerts: count });
      }

      // Admin filtering to site2 sees only site2 controller, 1 site2 quarantine item, 1 site2 alert
      const s2Res = await fetch(`${baseUrl}/dashboard/summary?siteId=${site2Id}&startDate=2026-12-10&endDate=2026-12-10`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(s2Res.status).toBe(200);
      const s2Json = (await s2Res.json()) as {
        controllers: Array<{ id: number }>;
        openQuarantine: number;
        openAlerts: number;
        recentCalls: Array<{ id: number }>;
        byDay: Array<{ baseCostCentavos: number }>;
      };
      expect(s2Json.controllers.map((c) => c.id)).toEqual([pbx2Id]);
      expect(s2Json.openQuarantine).toBe(1);
      expect(s2Json.openAlerts).toBe(1);
      expect(s2Json.recentCalls.map((call) => call.id)).toEqual([callSite2Id]);
      expect(s2Json.byDay[0].baseCostCentavos).toBe(2000);

      // Department Manager (Dept A) only sees alerts matching Dept A calls (neither Dept B nor Site 2)
      const mgrDashRes = await fetch(`${baseUrl}/dashboard/summary?startDate=2026-12-10&endDate=2026-12-10`, {
        headers: { Authorization: `Bearer ${mgrToken}` },
      });
      expect(mgrDashRes.status).toBe(200);
      const mgrDashJson = (await mgrDashRes.json()) as { openAlerts: number; openQuarantine: number; recentCalls: Array<{ id: number }> };
      expect(mgrDashJson.openAlerts).toBe(1);
      expect(mgrDashJson.openQuarantine).toBe(0);
      expect(mgrDashJson.recentCalls.map((call) => call.id)).toEqual([callAId]);

      // Unlinked Employee fails closed to 0 alerts
      const empDashRes = await fetch(`${baseUrl}/dashboard/summary?startDate=2026-12-10&endDate=2026-12-10`, {
        headers: { Authorization: `Bearer ${orphanEmpToken}` },
      });
      expect(empDashRes.status).toBe(200);
      const empDashJson = (await empDashRes.json()) as { openAlerts: number; recentCalls: unknown[]; kpis: { noAnswerCalls: number } };
      expect(empDashJson.openAlerts).toBe(0);
      expect(empDashJson.recentCalls).toEqual([]);
      expect(empDashJson.kpis.noAnswerCalls).toBe(0);
    } finally {
      for (const id of createdAlertIds) db.prepare('DELETE FROM alert_events WHERE id = ?').run(id);
      for (const id of createdCallIds) db.prepare('DELETE FROM logical_calls WHERE id = ?').run(id);
      for (const id of createdEmployeeIds) db.prepare('DELETE FROM employees WHERE id = ?').run(id);
      for (const id of createdErrIds) db.prepare('DELETE FROM smdr_parse_errors WHERE id = ?').run(id);
      for (const id of createdRawIds) db.prepare('DELETE FROM raw_smdr_records WHERE id = ?').run(id);
      for (const id of [adminId, mgrId, orphanEmpId]) db.prepare('DELETE FROM users WHERE id = ?').run(id);
      for (const id of [deptAId, deptBId]) db.prepare('DELETE FROM departments WHERE id = ?').run(id);
      db.prepare('DELETE FROM pbx_systems WHERE id = ?').run(pbx2Id);
      db.prepare('DELETE FROM sites WHERE id = ?').run(site2Id);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('links historical calls when creating/locking a billing period and blocks re-rating inside locked dates', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const siteRow = db.prepare('SELECT id FROM sites ORDER BY id ASC LIMIT 1').get() as { id: number };
    const pbxRow = db.prepare('SELECT id FROM pbx_systems ORDER BY id ASC LIMIT 1').get() as { id: number };

    const billingAdminId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Lock Billing Admin', ?, 'Billing Administrator', NULL, ?, 1)")
        .run(`lock_bill_${suffix}`, `lock_bill_${suffix}@example.com`, hashPassword('LockPass123!')).lastInsertRowid
    );
    const token = signToken({
      id: billingAdminId,
      username: `lock_bill_${suffix}`,
      fullName: 'Lock Billing Admin',
      email: `lock_bill_${suffix}@example.com`,
      role: 'Billing Administrator',
      departmentId: null,
    });

    // Use a distant future month unlikely to collide with existing periods
    const periodCode = '2098-07';
    let periodId: number | null = null;
    let callId: number | null = null;

    try {
      db.prepare('DELETE FROM billing_periods WHERE period_code = ?').run(periodCode);

      // Historical/backfilled unlinked call in July 2098 (billing_period_id IS NULL)
      callId = Number(
        db
          .prepare(
            `INSERT INTO logical_calls (
              correlation_key, pbx_id, site_id, billing_period_id, started_at, ended_at,
              total_duration_sec, billable_duration_sec, direction, destination_type, outcome,
              billing_status, calling_party, called_party, dialed_digits, normalized_number,
              base_cost_centavos, subscriber_charge_centavos, tax_centavos
            ) VALUES (?, ?, ?, NULL, '2098-07-15T10:00:00Z', '2098-07-15T10:02:00Z', 120, 120, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '2001', '09175550199', '09175550199', '09175550199', 1300, 1495, 179)`
          )
          .run(`lock-call-${suffix}`, pbxRow.id, siteRow.id).lastInsertRowid
      );

      const createPeriodRes = await fetch(`${baseUrl}/accounting/periods`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ periodCode }),
      });
      expect(createPeriodRes.status).toBe(201);
      const createPeriodJson = (await createPeriodRes.json()) as { id: number };
      periodId = createPeriodJson.id;

      const linkedAfterCreate = db.prepare('SELECT billing_period_id FROM logical_calls WHERE id = ?').get(callId) as {
        billing_period_id: number | null;
      };
      expect(linkedAfterCreate.billing_period_id).toBe(periodId);

      // Even if a second call was inserted with billing_period_id = NULL before lock, lock links it too
      db.prepare('UPDATE logical_calls SET billing_period_id = NULL WHERE id = ?').run(callId);

      const lockRes = await fetch(`${baseUrl}/accounting/periods/${periodId}/lock`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(lockRes.status).toBe(200);

      const linkedAfterLock = db.prepare('SELECT billing_period_id FROM logical_calls WHERE id = ?').get(callId) as {
        billing_period_id: number | null;
      };
      expect(linkedAfterLock.billing_period_id).toBe(periodId);

      // Force billing_period_id back to NULL to verify date-range locked guard inside /rating/rerate
      db.prepare('UPDATE logical_calls SET billing_period_id = NULL WHERE id = ?').run(callId);

      const rerateRes = await fetch(`${baseUrl}/rating/rerate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ callIds: [callId] }),
      });
      expect(rerateRes.status).toBe(200);
      const rerateJson = (await rerateRes.json()) as { rerated: number };
      expect(rerateJson.rerated).toBe(0);

      const untouched = db
        .prepare('SELECT base_cost_centavos, subscriber_charge_centavos FROM logical_calls WHERE id = ?')
        .get(callId) as { base_cost_centavos: number; subscriber_charge_centavos: number };
      expect(untouched.base_cost_centavos).toBe(1300);
      expect(untouched.subscriber_charge_centavos).toBe(1495);
    } finally {
      if (callId) {
        db.prepare('DELETE FROM call_charges WHERE logical_call_id = ?').run(callId);
        db.prepare('DELETE FROM logical_calls WHERE id = ?').run(callId);
      }
      if (periodId) db.prepare('DELETE FROM billing_periods WHERE id = ?').run(periodId);
      db.prepare('DELETE FROM users WHERE id = ?').run(billingAdminId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('upgrades INTERNAL setup legs to OUTBOUND FREE/LOCAL metadata when bridged onto a free external leg', () => {
    initSchema();
    seedTestData();

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const siteRow = db.prepare('SELECT id FROM sites ORDER BY id ASC LIMIT 1').get() as { id: number };
    const pbxRow = db.prepare('SELECT id FROM pbx_systems WHERE site_id = ? ORDER BY id ASC LIMIT 1').get(siteRow.id) as { id: number };
    const callIdTag1 = `F${String(suffix).slice(-7)}`;
    const callIdTag2 = `G${String(suffix).slice(-7)}`;

    const rawLeg1 = encodeFixedWidthRecord('level2_207', {
      long_call_flag: ' ',
      date: '12/10',
      start_time: '09:10:00',
      duration: '00:00:12',
      calling_party: '2001',
      time_to_answer: '002',
      called_party: '2002',
      completion_status: 'A',
      dialed_digits: '2002',
      call_identifier: callIdTag1,
      associated_call_id: '',
    });
    const rawLeg2 = encodeFixedWidthRecord('level2_207', {
      long_call_flag: ' ',
      date: '12/10',
      start_time: '09:10:12',
      duration: '00:03:00',
      calling_party: '2002',
      time_to_answer: '004',
      called_party: 'T001',
      completion_status: 'A',
      transfer_flag: 'T',
      dialed_digits: '0282446888',
      call_identifier: callIdTag2,
      associated_call_id: callIdTag1,
    });

    const parsed1 = parseSmdrRecord(rawLeg1, 'level2_207', new Date('2026-12-10T12:00:00Z'));
    const parsed2 = parseSmdrRecord(rawLeg2, 'level2_207', new Date('2026-12-10T12:00:00Z'));
    expect(parsed1.ok).toBe(true);
    expect(parsed2.ok).toBe(true);

    const rawId1 = Number(
      db
        .prepare("INSERT INTO raw_smdr_records (pbx_id, raw_text, record_length, detected_profile, parse_status) VALUES (?, ?, ?, 'level2_207', 'parsed')")
        .run(pbxRow.id, rawLeg1, rawLeg1.length).lastInsertRowid
    );
    const rawId2 = Number(
      db
        .prepare("INSERT INTO raw_smdr_records (pbx_id, raw_text, record_length, detected_profile, parse_status) VALUES (?, ?, ?, 'level2_207', 'parsed')")
        .run(pbxRow.id, rawLeg2, rawLeg2.length).lastInsertRowid
    );

    let logicalCallId = 0;
    try {
      const res1 = processAndCorrelateParsedLeg({
        pbxId: pbxRow.id,
        siteId: siteRow.id,
        homeAreaCode: '02',
        trunkAccessCode: '9',
        digitInputMode: 'smdr',
        rawRecordId: rawId1,
        parsed: parsed1,
      });
      expect(res1.logicalCallId).not.toBeNull();
      logicalCallId = res1.logicalCallId!;

      const res2 = processAndCorrelateParsedLeg({
        pbxId: pbxRow.id,
        siteId: siteRow.id,
        homeAreaCode: '02',
        trunkAccessCode: '9',
        digitInputMode: 'smdr',
        rawRecordId: rawId2,
        parsed: parsed2,
      });
      expect(res2.logicalCallId).toBe(logicalCallId);

      const merged = db
        .prepare(
          'SELECT direction, destination_type, outcome, billing_status, leg_count, total_duration_sec, normalized_number FROM logical_calls WHERE id = ?'
        )
        .get(logicalCallId) as {
        direction: string;
        destination_type: string;
        outcome: string;
        billing_status: string;
        leg_count: number;
        total_duration_sec: number;
        normalized_number: string | null;
      };

      expect(merged.leg_count).toBe(2);
      expect(merged.total_duration_sec).toBe(192);
      expect(merged.direction).toBe('OUTBOUND');
      expect(merged.destination_type).toBe('LOCAL');
      expect(merged.outcome).toBe('ANSWERED');
      expect(merged.billing_status).toBe('FREE');
      expect(merged.normalized_number).toBe('0282446888');
    } finally {
      if (logicalCallId) {
        db.prepare('DELETE FROM alert_events WHERE logical_call_id = ?').run(logicalCallId);
        db.prepare('DELETE FROM call_charges WHERE logical_call_id = ?').run(logicalCallId);
        db.prepare('DELETE FROM call_legs WHERE logical_call_id = ?').run(logicalCallId);
        db.prepare('DELETE FROM logical_calls WHERE id = ?').run(logicalCallId);
      }
      db.prepare('DELETE FROM raw_smdr_records WHERE id IN (?, ?)').run(rawId1, rawId2);
    }
  });

  it('persists authenticated sessions across reloads via HttpOnly cookies with iframe/CSRF safeguards and clears them on logout', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    const localOrigin = `http://127.0.0.1:${address.port}`;

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const username = `cookie_admin_${suffix}`;
    const userId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Cookie Admin', ?, 'Super Administrator', NULL, ?, 1)")
        .run(username, `${username}@example.com`, hashPassword('CookiePass123!')).lastInsertRowid
    );

    try {
      // 1. Standard HTTP LAN login issues HttpOnly; SameSite=Lax cookie
      const loginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'CookiePass123!' }),
      });
      expect(loginRes.status).toBe(200);
      const httpSetCookie = loginRes.headers.get('set-cookie') || '';
      expect(httpSetCookie).toContain('smdr_session=');
      expect(httpSetCookie).toContain('HttpOnly');
      expect(httpSetCookie).toContain('SameSite=Lax');

      const cookiePair = httpSetCookie.split(';')[0];
      expect(cookiePair.startsWith('smdr_session=')).toBe(true);

      // An HTTPS embedding site does not mean the transport to MiCAS is HTTPS.
      const crossOriginLogin = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://portal.example.test' },
        body: JSON.stringify({ username, password: 'CookiePass123!' }),
      });
      expect(crossOriginLogin.status).toBe(200);
      expect(crossOriginLogin.headers.get('set-cookie')).toContain('SameSite=Lax');
      expect(crossOriginLogin.headers.get('set-cookie')).not.toContain('Secure');

      // 2. HTTPS / proxied iframe login issues HttpOnly; Secure; SameSite=None; Partitioned
      const httpsLoginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'ais-preview.example.test',
        },
        body: JSON.stringify({ username, password: 'CookiePass123!' }),
      });
      expect(httpsLoginRes.status).toBe(200);
      const httpsSetCookie = httpsLoginRes.headers.get('set-cookie') || '';
      expect(httpsSetCookie).toContain('HttpOnly');
      expect(httpsSetCookie).toContain('Secure');
      expect(httpsSetCookie).toContain('SameSite=None');
      expect(httpsSetCookie).toContain('Partitioned');

      // 3. Reload restore: GET /auth/me succeeds with ONLY the cookie (no Bearer header)
      const meRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { Cookie: cookiePair },
      });
      expect(meRes.status).toBe(200);
      const meJson = (await meRes.json()) as { user: { id: number; username: string } };
      expect(meJson.user.id).toBe(userId);
      expect(meJson.user.username).toBe(username);

      // 4. Cookie-authenticated mutation blocks mismatched cross-site Origin (403) and requires X-Requested-With if Origin absent
      const evilOriginRes = await fetch(`${baseUrl}/system/theme`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          Origin: 'https://evil-attacker.example.com',
          'X-Requested-With': 'SMDR-Insight',
        },
        body: JSON.stringify({ designStyle: 'glass' }),
      });
      expect(evilOriginRes.status).toBe(403);

      const missingHeaderRes = await fetch(`${baseUrl}/system/theme`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ designStyle: 'glass' }),
      });
      expect(missingHeaderRes.status).toBe(403);

      const appearanceBefore = await fetch(`${baseUrl}/system/theme`).then((response) => response.json());
      expect(appearanceBefore).toMatchObject({ phoneSoundEnabled: true });

      const invalidPhoneSoundRes = await fetch(`${baseUrl}/system/theme`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          Origin: localOrigin,
          'X-Requested-With': 'SMDR-Insight',
        },
        body: JSON.stringify({ phoneSoundEnabled: 'yes' }),
      });
      expect(invalidPhoneSoundRes.status).toBe(400);

      const sameOriginRes = await fetch(`${baseUrl}/system/theme`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          Origin: localOrigin,
          'X-Requested-With': 'SMDR-Insight',
        },
        body: JSON.stringify({ designStyle: 'glass', colorMode: 'dark', phoneSoundEnabled: false }),
      });
      expect(sameOriginRes.status).toBe(200);

      const appearance = await fetch(`${baseUrl}/system/theme`).then((response) => response.json());
      expect(appearance).toMatchObject({
        designStyle: 'glass',
        colorMode: 'dark',
        phoneSoundEnabled: false,
        surfaceTheme: 'mitel',
        surfacePalette: {
          name: 'mitel',
          light: { base: '#f4f7fa' },
          dark: { base: '#030a24' },
        },
      });

      // 5. Logout rejects cross-origin CSRF, and on valid same-origin clears cookie + logs LOGOUT
      const evilLogoutRes = await fetch(`${baseUrl}/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          Origin: 'https://evil-attacker.example.com',
        },
      });
      expect(evilLogoutRes.status).toBe(403);

      const logoutRes = await fetch(`${baseUrl}/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          Origin: localOrigin,
          'X-Requested-With': 'SMDR-Insight',
        },
      });
      expect(logoutRes.status).toBe(200);
      const clearedCookie = logoutRes.headers.get('set-cookie') || '';
      expect(clearedCookie).toContain('smdr_session=;');
      expect(clearedCookie).toContain('Max-Age=0');

      const me = async (headers: Record<string, string>) => (await fetch(baseUrl + '/auth/me', { headers })).status;
      const session = await loginRes.json();
      const other = await httpsLoginRes.json();
      expect(await me({ Cookie: cookiePair })).toBe(401);
      expect(await me({ Authorization: 'Bearer ' + session.token })).toBe(401);
      expect(await me({ Authorization: 'Bearer ' + other.token })).toBe(200);
      const repeat = await fetch(baseUrl + '/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + session.token } });
      expect(repeat.status).toBe(200);
      expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE username=? AND action='LOGOUT'").pluck().get(username)).toBe(1);
      const second = await fetch(baseUrl + '/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + other.token } });
      expect(second.status).toBe(200);
      expect(await me({ Cookie: httpsSetCookie.split(';')[0] })).toBe(401);

      const logoutAudit = db
        .prepare("SELECT id FROM audit_logs WHERE username = ? AND action = 'LOGOUT' ORDER BY id DESC LIMIT 1")
        .get(username) as { id: number } | undefined;
      expect(logoutAudit?.id).toBeGreaterThan(0);
    } finally {
      db.prepare('DELETE FROM audit_logs WHERE username = ?').run(username);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('supports self-service password change and Super Admin password reset with immediate token_version revocation', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const superUsername = `pw_super_${suffix}`;
    const sysUsername = `pw_sys_${suffix}`;
    const viewerUsername = `pw_viewer_${suffix}`;

    const superId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'PW Super', ?, 'Super Administrator', NULL, ?, 1)")
        .run(superUsername, `${superUsername}@example.com`, hashPassword('SuperPass123!')).lastInsertRowid
    );
    const sysId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'PW Sys', ?, 'System Administrator', NULL, ?, 1)")
        .run(sysUsername, `${sysUsername}@example.com`, hashPassword('SysPass123!')).lastInsertRowid
    );
    const viewerId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'PW Viewer', ?, 'Report Viewer', NULL, ?, 1)")
        .run(viewerUsername, `${viewerUsername}@example.com`, hashPassword('ViewerOld123!')).lastInsertRowid
    );

    try {
      // 1. Viewer logs in on two sessions (token A and token B)
      const loginA = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: viewerUsername, password: 'ViewerOld123!' }),
      });
      expect(loginA.status).toBe(200);
      const tokenA = ((await loginA.json()) as { token: string }).token;

      const loginB = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: viewerUsername, password: 'ViewerOld123!' }),
      });
      expect(loginB.status).toBe(200);
      const tokenB = ((await loginB.json()) as { token: string }).token;

      // Reject wrong current password & identical password & short password
      const badCurrentRes = await fetch(`${baseUrl}/auth/password`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'WrongPassword!', newPassword: 'ViewerNew123!' }),
      });
      expect(badCurrentRes.status).toBe(400);

      const samePwRes = await fetch(`${baseUrl}/auth/password`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'ViewerOld123!', newPassword: 'ViewerOld123!' }),
      });
      expect(samePwRes.status).toBe(400);

      const shortPwRes = await fetch(`${baseUrl}/auth/password`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'ViewerOld123!', newPassword: 'short' }),
      });
      expect(shortPwRes.status).toBe(400);

      // Self-service password change succeeds, issues refreshed token + cookie, revokes older token B
      const changeRes = await fetch(`${baseUrl}/auth/password`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'ViewerOld123!', newPassword: 'ViewerNew123!' }),
      });
      expect(changeRes.status).toBe(200);
      const changeJson = (await changeRes.json()) as { ok: boolean; token: string };
      expect(changeJson.ok).toBe(true);
      expect(changeJson.token).toBeTruthy();
      expect(changeRes.headers.get('set-cookie') || '').toContain('smdr_session=');

      const oldTokenMeRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(oldTokenMeRes.status).toBe(401);

      const newTokenMeRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${changeJson.token}` },
      });
      expect(newTokenMeRes.status).toBe(200);

      // Old password rejected, new password accepted
      const oldPwLogin = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: viewerUsername, password: 'ViewerOld123!' }),
      });
      expect(oldPwLogin.status).toBe(401);

      const newPwLogin = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: viewerUsername, password: 'ViewerNew123!' }),
      });
      expect(newPwLogin.status).toBe(200);

      // 2. Admin reset password: non-Super Admin rejected (403); Super Admin succeeds and revokes prior tokens
      const sysToken = signToken({
        id: sysId,
        username: sysUsername,
        fullName: 'PW Sys',
        email: `${sysUsername}@example.com`,
        role: 'System Administrator',
        departmentId: null,
      });
      const forbiddenResetRes = await fetch(`${baseUrl}/admin/users/${viewerId}/reset-password`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: 'AdminReset999!' }),
      });
      expect(forbiddenResetRes.status).toBe(403);

      const superToken = signToken({
        id: superId,
        username: superUsername,
        fullName: 'PW Super',
        email: `${superUsername}@example.com`,
        role: 'Super Administrator',
        departmentId: null,
      });
      const adminResetRes = await fetch(`${baseUrl}/admin/users/${viewerId}/reset-password`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${superToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: 'AdminReset999!' }),
      });
      expect(adminResetRes.status).toBe(200);

      // Viewer's previous token from self-service change is now revoked
      const revokedAfterReset = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${changeJson.token}` },
      });
      expect(revokedAfterReset.status).toBe(401);

      // Viewer can sign in with admin-reset password
      const resetLoginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: viewerUsername, password: 'AdminReset999!' }),
      });
      expect(resetLoginRes.status).toBe(200);

      // Audit logs captured both events
      const ownAudit = db
        .prepare("SELECT id FROM audit_logs WHERE username = ? AND action = 'CHANGE_OWN_PASSWORD' LIMIT 1")
        .get(viewerUsername) as { id: number } | undefined;
      expect(ownAudit?.id).toBeGreaterThan(0);

      const resetAudit = db
        .prepare("SELECT id FROM audit_logs WHERE username = ? AND action = 'RESET_USER_PASSWORD' LIMIT 1")
        .get(superUsername) as { id: number } | undefined;
      expect(resetAudit?.id).toBeGreaterThan(0);
    } finally {
      db.prepare('DELETE FROM audit_logs WHERE username IN (?, ?, ?)').run(superUsername, sysUsername, viewerUsername);
      db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(superId, sysId, viewerId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('previews, executes, and archives automated data retention safely while protecting open billing periods', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const sysUser = `ret_sys_${suffix}`;
    const auditorUser = `ret_aud_${suffix}`;
    const viewerUser = `ret_view_${suffix}`;

    const sysId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Ret Sys', ?, 'System Administrator', NULL, ?, 1)")
        .run(sysUser, `${sysUser}@example.com`, hashPassword('RetPass123!')).lastInsertRowid
    );
    const auditorId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Ret Aud', ?, 'Auditor', NULL, ?, 1)")
        .run(auditorUser, `${auditorUser}@example.com`, hashPassword('RetPass123!')).lastInsertRowid
    );
    const viewerId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Ret View', ?, 'Report Viewer', NULL, ?, 1)")
        .run(viewerUser, `${viewerUser}@example.com`, hashPassword('RetPass123!')).lastInsertRowid
    );

    const sysToken = signToken({
      id: sysId,
      username: sysUser,
      fullName: 'Ret Sys',
      email: `${sysUser}@example.com`,
      role: 'System Administrator',
      departmentId: null,
    });
    const auditorToken = signToken({
      id: auditorId,
      username: auditorUser,
      fullName: 'Ret Aud',
      email: `${auditorUser}@example.com`,
      role: 'Auditor',
      departmentId: null,
    });
    const viewerToken = signToken({
      id: viewerId,
      username: viewerUser,
      fullName: 'Ret View',
      email: `${viewerUser}@example.com`,
      role: 'Report Viewer',
      departmentId: null,
    });

    const pbxRow = db.prepare('SELECT id, site_id FROM pbx_systems ORDER BY id ASC LIMIT 1').get() as {
      id: number;
      site_id: number;
    };

    const lockedPeriodCode = `2019-01-${suffix.slice(-4)}`;
    const openPeriodCode = `2019-02-${suffix.slice(-4)}`;
    const lockedPeriodId = Number(
      db
        .prepare(
          "INSERT INTO billing_periods (period_code, start_date, end_date, status, locked_at, locked_by) VALUES (?, '2019-01-01', '2019-01-31', 'locked', '2019-02-01 00:00:00', 'test')"
        )
        .run(lockedPeriodCode).lastInsertRowid
    );
    const openPeriodId = Number(
      db
        .prepare(
          "INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES (?, '2019-02-01', '2019-02-28', 'open')"
        )
        .run(openPeriodCode).lastInsertRowid
    );

    const oldRawId = Number(
      db
        .prepare(
          "INSERT INTO raw_smdr_records (pbx_id, source_type, source_checksum, raw_text, record_length, detected_profile, received_at, parse_status) VALUES (?, 'import', ?, 'OLD-SMDR-RETENTION-LINE', 23, 'standard_90', '2019-01-10 08:00:00', 'parsed')"
        )
        .run(pbxRow.id, `ret-raw-${suffix}`).lastInsertRowid
    );
    const closedCallId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, billing_period_id, calling_party, called_party
          ) VALUES (?, ?, ?, '2019-01-15T10:00:00Z', '2019-01-15T10:02:00Z', 120, 120, 'OUTBOUND', 'LOCAL', 'ANSWERED', 'FREE', ?, '2001', '982441111')`
        )
        .run(`ret-closed-${suffix}`, pbxRow.id, pbxRow.site_id, lockedPeriodId).lastInsertRowid
    );
    const openCallId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, billing_period_id, calling_party, called_party
          ) VALUES (?, ?, ?, '2019-02-15T10:00:00Z', '2019-02-15T10:02:00Z', 120, 120, 'OUTBOUND', 'LOCAL', 'ANSWERED', 'FREE', ?, '2002', '982442222')`
        )
        .run(`ret-open-${suffix}`, pbxRow.id, pbxRow.site_id, openPeriodId).lastInsertRowid
    );

    const oldPbxEventId = Number(
      db
        .prepare(
          "INSERT INTO pbx_connection_events (pbx_id, event_type, message, occurred_at) VALUES (?, 'info', 'Old retention event', '2019-01-12 09:00:00')"
        )
        .run(pbxRow.id).lastInsertRowid
    );
    const ackAlertId = Number(
      db
        .prepare(
          "INSERT INTO alert_events (alert_rule_id, pbx_id, severity, title, details, acknowledged, acknowledged_by, acknowledged_at, created_at) VALUES (NULL, ?, 'warning', 'Old acked alert', 'Acked', 1, 'test', '2019-01-13 09:00:00', '2019-01-12 09:00:00')"
        )
        .run(pbxRow.id).lastInsertRowid
    );
    const unackAlertId = Number(
      db
        .prepare(
          "INSERT INTO alert_events (alert_rule_id, pbx_id, severity, title, details, acknowledged, created_at) VALUES (NULL, ?, 'warning', 'Old unacked alert', 'Open', 0, '2019-01-12 09:00:00')"
        )
        .run(pbxRow.id).lastInsertRowid
    );

    const createdBackups: string[] = [];
    for (let i = 0; i < 5; i++) {
      const f = path.join(BACKUPS_DIR, `test-prune-${suffix}-${i}.db`);
      fs.writeFileSync(f, `SQLite test placeholder ${i}`);
      const t = new Date(Date.now() - (i + 1) * 60_000);
      fs.utimesSync(f, t, t);
      createdBackups.push(f);
    }

    let createdArchiveFileName: string | null = null;

    try {
      // 1. RBAC enforcement
      const viewerGet = await fetch(`${baseUrl}/admin/retention`, {
        headers: { Authorization: `Bearer ${viewerToken}` },
      });
      expect(viewerGet.status).toBe(403);

      const audGet = await fetch(`${baseUrl}/admin/retention`, {
        headers: { Authorization: `Bearer ${auditorToken}` },
      });
      expect(audGet.status).toBe(200);

      const audPut = await fetch(`${baseUrl}/admin/retention`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${auditorToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, rawRecordsDays: 30 }),
      });
      expect(audPut.status).toBe(403);

      const audRun = await fetch(`${baseUrl}/admin/retention/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auditorToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(audRun.status).toBe(403);

      const requestRetention = (path: string, body: object) => fetch(baseUrl + '/admin/retention' + path, {
        method: path ? 'POST' : 'PUT',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const initial = await audGet.json();
      expect((await requestRetention('/run', {})).status).toBe(400);
      expect(createdBackups.every(file => fs.existsSync(file))).toBe(true);
      db.exec(`CREATE TEMP TRIGGER reject_policy_audit BEFORE INSERT ON audit_logs
        WHEN NEW.action = 'UPDATE_DATA_RETENTION' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
      try {
        expect((await requestRetention('', { enabled: !initial.policy.enabled })).status).toBe(500);
        const check = await fetch(baseUrl + '/admin/retention', { headers: { Authorization: `Bearer ${sysToken}` } });
        expect((await check.json()).policy).toEqual(initial.policy);
      } finally {
        db.exec('DROP TRIGGER reject_policy_audit');
      }

      // 2. Save policy & dry-run preview
      const saveRes = await fetch(`${baseUrl}/admin/retention`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          rawRecordsDays: 30,
          callRecordsDays: 365,
          eventsAndAlertsDays: 30,
          auditLogsDays: 0,
          backupRetentionCount: 3,
          archiveBeforePurge: true,
        }),
      });
      expect(saveRes.status).toBe(200);
      const saveJson = (await saveRes.json()) as {
        policy: { enabled: boolean; backupRetentionCount: number };
        preview: {
          previewId: string;
          counts: {
            rawRecords: number;
            callRecords: number;
            skippedOpenPeriodCalls: number;
            pbxEvents: number;
            acknowledgedAlerts: number;
            backupsToPrune: number;
          };
        };
      };
      expect(saveJson.policy.enabled).toBe(true);
      expect(saveJson.preview.counts.rawRecords).toBeGreaterThanOrEqual(1);
      expect(saveJson.preview.counts.callRecords).toBeGreaterThanOrEqual(1);
      expect(saveJson.preview.counts.skippedOpenPeriodCalls).toBeGreaterThanOrEqual(1);
      expect(saveJson.preview.counts.pbxEvents).toBeGreaterThanOrEqual(1);
      expect(saveJson.preview.counts.acknowledgedAlerts).toBeGreaterThanOrEqual(1);
      expect(saveJson.preview.counts.backupsToPrune).toBeGreaterThanOrEqual(2);

      // An older client draft includes every field and could otherwise mask a concurrent save.
      const stale = { ...initial.policy, expectedRevision: initial.retentionRevision };
      expect((await requestRetention('', stale)).status).toBe(409);
      expect((await requestRetention('/preview', stale)).status).toBe(409);
      expect((await requestRetention('/run', { ...initial.policy, previewId: initial.preview.previewId })).status).toBe(409);
      expect(createdBackups.every(file => fs.existsSync(file))).toBe(true);

      // Changing the archive policy after preview must not run any deletion.
      expect(saveJson.preview.previewId).toMatch(/^[a-f0-9]{64}$/);
      const changed = await fetch(`${baseUrl}/admin/retention/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ previewId: saveJson.preview.previewId, archiveBeforePurge: false }),
      });
      expect(changed.status).toBe(409);

      // 3. Execute retention & archival job
      const runRes = await fetch(`${baseUrl}/admin/retention/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ previewId: saveJson.preview.previewId }),
      });
      expect(runRes.status).toBe(200);
      const runJson = (await runRes.json()) as {
        result: {
          archiveFileName: string | null;
          archiveSizeBytes: number;
          purged: { rawRecords: number; callRecords: number; backupsPruned: number };
          skippedOpenPeriodCalls: number;
        };
        archives: Array<{ fileName: string }>;
      };
      expect(runJson.result.archiveFileName).toBeTruthy();
      createdArchiveFileName = runJson.result.archiveFileName;
      expect(runJson.result.archiveSizeBytes).toBeGreaterThan(0);
      expect(runJson.result.purged.rawRecords).toBeGreaterThanOrEqual(1);
      expect(runJson.result.purged.callRecords).toBeGreaterThanOrEqual(1);
      expect(runJson.result.purged.backupsPruned).toBeGreaterThanOrEqual(2);
      expect(runJson.result.skippedOpenPeriodCalls).toBeGreaterThanOrEqual(1);

      // Closed-period call & old raw/event/acked alert were purged; open-period call & unacked alert remain!
      expect(db.prepare('SELECT id FROM raw_smdr_records WHERE id = ?').get(oldRawId)).toBeUndefined();
      expect(db.prepare('SELECT id FROM logical_calls WHERE id = ?').get(closedCallId)).toBeUndefined();
      expect(db.prepare('SELECT id FROM logical_calls WHERE id = ?').get(openCallId)).toBeDefined();
      expect(db.prepare('SELECT id FROM pbx_connection_events WHERE id = ?').get(oldPbxEventId)).toBeUndefined();
      expect(db.prepare('SELECT id FROM alert_events WHERE id = ?').get(ackAlertId)).toBeUndefined();
      expect(db.prepare('SELECT id FROM alert_events WHERE id = ?').get(unackAlertId)).toBeDefined();

      // 4. Download archive .json.gz & verify gzip payload + path traversal rejection
      const dlRes = await fetch(`${baseUrl}/admin/archives/${encodeURIComponent(createdArchiveFileName!)}`, {
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      expect(dlRes.status).toBe(200);
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      const unpacked = JSON.parse(zlib.gunzipSync(dlBuf).toString('utf8')) as {
        format: string;
        tables: {
          raw_smdr_records: Array<{ id: number }>;
          logical_calls: Array<{ id: number }>;
        };
      };
      expect(unpacked.format).toBe('smdr-insight-archive-v1');
      expect(unpacked.tables.raw_smdr_records.some((r) => r.id === oldRawId)).toBe(true);
      expect(unpacked.tables.logical_calls.some((c) => c.id === closedCallId)).toBe(true);
      expect(unpacked.tables.logical_calls.some((c) => c.id === openCallId)).toBe(false);

      const badArchiveRes = await fetch(`${baseUrl}/admin/archives/..%2Fdb.sqlite`, {
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      expect(badArchiveRes.status).toBe(400);
    } finally {
      if (createdArchiveFileName) {
        fs.rmSync(path.join(ARCHIVES_DIR, createdArchiveFileName), { force: true });
      }
      for (const f of createdBackups) {
        fs.rmSync(f, { force: true });
      }
      db.prepare('DELETE FROM alert_events WHERE id IN (?, ?)').run(ackAlertId, unackAlertId);
      db.prepare('DELETE FROM pbx_connection_events WHERE id = ?').run(oldPbxEventId);
      db.prepare('DELETE FROM logical_calls WHERE id IN (?, ?)').run(closedCallId, openCallId);
      db.prepare('DELETE FROM raw_smdr_records WHERE id = ?').run(oldRawId);
      db.prepare('DELETE FROM billing_periods WHERE id IN (?, ?)').run(lockedPeriodId, openPeriodId);
      db.prepare("DELETE FROM system_settings WHERE key = 'data_retention_policy'").run();
      db.prepare('DELETE FROM audit_logs WHERE username IN (?, ?, ?)').run(sysUser, auditorUser, viewerUser);
      db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(sysId, auditorId, viewerId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('supports Unknown Extensions, Zero Usage with collection gaps, independent finance filters, department drill-through, and Usage vs Cost report reconciliation', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const entRow = db.prepare('SELECT id FROM enterprises ORDER BY id ASC LIMIT 1').get() as { id: number };
    const planRow = db.prepare('SELECT id FROM tariff_plans ORDER BY id ASC LIMIT 1').get() as { id: number };
    const rvRow = db
      .prepare('SELECT id, version_name, effective_from FROM rate_versions WHERE tariff_plan_id = ? ORDER BY id DESC LIMIT 1')
      .get(planRow.id) as { id: number; version_name: string; effective_from: string };
    const dpRow = db
      .prepare('SELECT id, rate_name, pattern FROM digit_patterns WHERE rate_version_id = ? ORDER BY id ASC LIMIT 1')
      .get(rvRow.id) as { id: number; rate_name: string; pattern: string };

    // Isolated sites, PBXs, departments, employees, extensions, trunk groups, billing period
    const healthySiteId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, home_area_code) VALUES (?, ?, ?, '02')")
        .run(entRow.id, `Healthy Site ${suffix}`, `HLTH_${suffix}`).lastInsertRowid
    );
    const gapSiteId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, home_area_code) VALUES (?, ?, ?, '032')")
        .run(entRow.id, `Gap Site ${suffix}`, `GAP_${suffix}`).lastInsertRowid
    );

    const healthyPbxId = Number(
      db
        .prepare(
          "INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, collection_enabled, status, last_record_at, records_received, error_count) VALUES (?, ?, '10.99.1.10', 1752, ?, 1, 'connected', '2026-04-15T12:00:00Z', 10, 0)"
        )
        .run(healthySiteId, `PBX Healthy ${suffix}`, `SYS_H_${suffix}`).lastInsertRowid
    );
    const gapPbxId = Number(
      db
        .prepare(
          "INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, collection_enabled, status, last_record_at, records_received, error_count) VALUES (?, ?, '10.99.2.10', 1752, ?, 1, 'disconnected', '2026-04-01T00:00:00Z', 0, 2)"
        )
        .run(gapSiteId, `PBX Gap ${suffix}`, `SYS_G_${suffix}`).lastInsertRowid
    );

    const deptAId = Number(
      db
        .prepare("INSERT INTO departments (site_id, name, division) VALUES (?, ?, 'Finance Test')")
        .run(healthySiteId, `Dept Alpha ${suffix}`).lastInsertRowid
    );
    const deptBId = Number(
      db
        .prepare("INSERT INTO departments (site_id, name, division) VALUES (?, ?, 'Ops Test')")
        .run(gapSiteId, `Dept Beta ${suffix}`).lastInsertRowid
    );

    const empActiveId = Number(
      db
        .prepare('INSERT INTO employees (employee_code, full_name, department_id, site_id) VALUES (?, ?, ?, ?)')
        .run(`EMP_A_${suffix}`, 'Alice Active', deptAId, healthySiteId).lastInsertRowid
    );
    const empZeroId = Number(
      db
        .prepare('INSERT INTO employees (employee_code, full_name, department_id, site_id) VALUES (?, ?, ?, ?)')
        .run(`EMP_Z_${suffix}`, 'Zack Zero', deptAId, healthySiteId).lastInsertRowid
    );
    const empGapId = Number(
      db
        .prepare('INSERT INTO employees (employee_code, full_name, department_id, site_id) VALUES (?, ?, ?, ?)')
        .run(`EMP_G_${suffix}`, 'Gina Gap', deptBId, gapSiteId).lastInsertRowid
    );
    const empUnassignedDateId = Number(
      db
        .prepare('INSERT INTO employees (employee_code, full_name, department_id, site_id) VALUES (?, ?, ?, ?)')
        .run(`EMP_U_${suffix}`, 'Uma UnassignedOnDate', deptAId, healthySiteId).lastInsertRowid
    );

    const extActiveNum = '7101';
    const extZeroNum = '7102';
    const extUnassignedDateNum = '7103';
    const extGapNum = '7201';
    const extMissingNum = '7999';

    const extActiveId = Number(
      db
        .prepare("INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, ?, 'Active Desk')")
        .run(healthyPbxId, extActiveNum).lastInsertRowid
    );
    const extZeroId = Number(
      db
        .prepare("INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, ?, 'Quiet Healthy Desk')")
        .run(healthyPbxId, extZeroNum).lastInsertRowid
    );
    const extUnassignedDateId = Number(
      db
        .prepare("INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, ?, 'Future Assigned Desk')")
        .run(healthyPbxId, extUnassignedDateNum).lastInsertRowid
    );
    const extGapId = Number(
      db
        .prepare("INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, ?, 'Quiet Gap Site Desk')")
        .run(gapPbxId, extGapNum).lastInsertRowid
    );

    // Assignments:
    // extActiveNum & extZeroNum & extGapNum active throughout 2026-04-01..2026-04-30
    // extUnassignedDateNum only effective starting 2026-04-20 (so a call on 2026-04-10 is unassigned_on_date)
    const assignIds: number[] = [];
    assignIds.push(
      Number(
        db
          .prepare('INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, ?, NULL)')
          .run(extActiveId, empActiveId, '2026-01-01').lastInsertRowid
      ),
      Number(
        db
          .prepare('INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, ?, NULL)')
          .run(extZeroId, empZeroId, '2026-01-01').lastInsertRowid
      ),
      Number(
        db
          .prepare('INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, ?, NULL)')
          .run(extGapId, empGapId, '2026-01-01').lastInsertRowid
      ),
      Number(
        db
          .prepare('INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, ?, NULL)')
          .run(extUnassignedDateId, empUnassignedDateId, '2026-04-20').lastInsertRowid
      )
    );

    const trunkGroupId = Number(
      db
        .prepare("INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type) VALUES (?, ?, ?, 'public')")
        .run(healthyPbxId, `TG_T_${suffix.slice(-4)}`, `SIP Main ${suffix}`).lastInsertRowid
    );

    const periodId = Number(
      db
        .prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES (?, '2026-04-01', '2026-04-30', 'open')")
        .run(`2026-04-${suffix.slice(-4)}`).lastInsertRowid
    );

    // Calls:
    // 1. Assigned extension 7101 (Alice, Dept Alpha): base=1000, sub=1200, tax=144, total=1344, OUTBOUND MOBILE on Trunk T001
    // 2. Missing directory extension 7999: base=500, sub=600, tax=72, total=672, OUTBOUND NDD on Trunk T001
    // 3. Unassigned on date extension 7103 on 2026-04-10 (assigned starting 2026-04-20): base=300, sub=350, tax=42, total=392, OUTBOUND LOCAL
    const callActiveId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
            normalized_number, extension_number, employee_id, department_id, trunk_identifier, trunk_group_id,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos, billing_period_id
          ) VALUES (?, ?, ?, '2026-04-10T09:00:00Z', '2026-04-10T09:03:00Z', 180, 180, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', ?, '09171234567', '09171234567', '09171234567', ?, ?, ?, 'T001', ?, 1000, 1200, 144, ?)`
        )
        .run(`test-act-${suffix}`, healthyPbxId, healthySiteId, extActiveNum, extActiveNum, empActiveId, deptAId, trunkGroupId, periodId).lastInsertRowid
    );

    const chargeId = Number(
      db
        .prepare(
          `INSERT INTO call_charges (logical_call_id, tariff_plan_id, rate_version_id, digit_pattern_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos, trace_json)
           VALUES (?, ?, ?, ?, 1000, 1200, 144, ?)`
        )
        .run(
          callActiveId,
          planRow.id,
          rvRow.id,
          dpRow.id,
          JSON.stringify({ status: 'RATED', matchedRateName: dpRow.rate_name, matchedPattern: dpRow.pattern })
        ).lastInsertRowid
    );

    const callMissingId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
            normalized_number, extension_number, employee_id, department_id, trunk_identifier, trunk_group_id,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos, billing_period_id
          ) VALUES (?, ?, ?, '2026-04-11T10:00:00Z', '2026-04-11T10:02:00Z', 120, 120, 'OUTBOUND', 'NDD', 'ANSWERED', 'RATED', ?, '0322311111', '0322311111', '0322311111', ?, NULL, ?, 'T001', ?, 500, 600, 72, ?)`
        )
        .run(`test-miss-${suffix}`, healthyPbxId, healthySiteId, extMissingNum, extMissingNum, deptAId, trunkGroupId, periodId).lastInsertRowid
    );

    const callUnassignedOnDateId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
            normalized_number, extension_number, employee_id, department_id, trunk_identifier, trunk_group_id,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos, billing_period_id
          ) VALUES (?, ?, ?, '2026-04-10T11:00:00Z', '2026-04-10T11:01:00Z', 60, 60, 'OUTBOUND', 'LOCAL', 'ANSWERED', 'RATED', ?, '8881234', '8881234', '8881234', ?, NULL, NULL, 'T002', NULL, 300, 350, 42, ?)`
        )
        .run(`test-unassign-${suffix}`, healthyPbxId, healthySiteId, extUnassignedDateNum, extUnassignedDateNum, periodId).lastInsertRowid
    );

    // Users: finance/admin + Dept A Manager for RBAC isolation tests
    const finUser = `fin_rec_${suffix}`;
    const mgrUser = `mgr_rec_${suffix}`;
    const finId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Finance Tester', ?, 'Billing Administrator', NULL, ?, 1)")
        .run(finUser, `${finUser}@example.com`, hashPassword('FinPass123!')).lastInsertRowid
    );
    const mgrId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Dept A Manager', ?, 'Department Manager', ?, ?, 1)")
        .run(mgrUser, `${mgrUser}@example.com`, deptAId, hashPassword('MgrPass123!')).lastInsertRowid
    );

    const finToken = signToken({
      id: finId,
      username: finUser,
      fullName: 'Finance Tester',
      email: `${finUser}@example.com`,
      role: 'Billing Administrator',
      departmentId: null,
    });
    const mgrToken = signToken({
      id: mgrId,
      username: mgrUser,
      fullName: 'Dept A Manager',
      email: `${mgrUser}@example.com`,
      role: 'Department Manager',
      departmentId: deptAId,
    });

    try {
      // 1. Unknown Extensions view
      const unkRes = await fetch(
        `${baseUrl}/calls/exceptions?view=unknown_extensions&siteId=${healthySiteId}&startDate=2026-04-01&endDate=2026-04-30`,
        { headers: { Authorization: `Bearer ${finToken}` } }
      );
      expect(unkRes.status).toBe(200);
      const unkJson = (await unkRes.json()) as {
        summary: { totalCalls: number; distinctExtensions: number; missingDirectoryCalls: number; unassignedOnDateCalls: number };
        items: Array<{ id: number; extension_number: string; exception_code: string }>;
      };
      expect(unkJson.summary.totalCalls).toBe(2);
      expect(unkJson.summary.distinctExtensions).toBe(2);
      expect(unkJson.summary.missingDirectoryCalls).toBe(1);
      expect(unkJson.summary.unassignedOnDateCalls).toBe(1);
      expect(unkJson.items.find((i) => i.id === callMissingId)?.exception_code).toBe('missing_directory');
      expect(unkJson.items.find((i) => i.id === callUnassignedOnDateId)?.exception_code).toBe('unassigned_on_date');
      expect(unkJson.items.some((i) => i.id === callActiveId)).toBe(false);

      // 2. Zero Usage view with collection gap flagging vs genuine zero usage
      const zuHealthyRes = await fetch(
        `${baseUrl}/calls/exceptions?view=zero_usage&siteId=${healthySiteId}&startDate=2026-04-01&endDate=2026-04-30`,
        { headers: { Authorization: `Bearer ${finToken}` } }
      );
      expect(zuHealthyRes.status).toBe(200);
      const zuHealthyJson = (await zuHealthyRes.json()) as {
        summary: { totalAssignedInventory: number; zeroUsageCount: number; collectionGapCount: number; genuineZeroUsageCount: number };
        items: Array<{ extensionNumber: string; silenceClassification: string; hasCollectionGap: boolean }>;
      };
      // Active on 2026-04-01..30: 7101 (made a call), 7102 (0 calls, healthy), 7103 (effective 2026-04-20, 1 call on 04-10!)
      expect(zuHealthyJson.summary.totalAssignedInventory).toBe(3);
      expect(zuHealthyJson.summary.zeroUsageCount).toBe(1);
      expect(zuHealthyJson.summary.genuineZeroUsageCount).toBe(1);
      expect(zuHealthyJson.summary.collectionGapCount).toBe(0);
      expect(zuHealthyJson.items[0]?.extensionNumber).toBe(extZeroNum);
      expect(zuHealthyJson.items[0]?.silenceClassification).toBe('genuine_zero_usage');
      expect(zuHealthyJson.items[0]?.hasCollectionGap).toBe(false);

      const zuGapRes = await fetch(
        `${baseUrl}/calls/exceptions?view=zero_usage&siteId=${gapSiteId}&startDate=2026-04-01&endDate=2026-04-30`,
        { headers: { Authorization: `Bearer ${finToken}` } }
      );
      expect(zuGapRes.status).toBe(200);
      const zuGapJson = (await zuGapRes.json()) as {
        summary: { zeroUsageCount: number; collectionGapCount: number; genuineZeroUsageCount: number; sitesWithGapsCount: number };
        siteGaps: Array<{ siteId: number; hasCollectionGap: boolean; gapReasons: string[] }>;
        items: Array<{ extensionNumber: string; silenceClassification: string; hasCollectionGap: boolean }>;
      };
      expect(zuGapJson.summary.zeroUsageCount).toBe(1);
      expect(zuGapJson.summary.collectionGapCount).toBe(1);
      expect(zuGapJson.summary.genuineZeroUsageCount).toBe(0);
      expect(zuGapJson.summary.sitesWithGapsCount).toBe(1);
      expect(zuGapJson.siteGaps[0]?.hasCollectionGap).toBe(true);
      expect(zuGapJson.siteGaps[0]?.gapReasons.length).toBeGreaterThan(0);
      expect(zuGapJson.items[0]?.extensionNumber).toBe(extGapNum);
      expect(zuGapJson.items[0]?.silenceClassification).toBe('collection_gap');
      expect(zuGapJson.items[0]?.hasCollectionGap).toBe(true);

      // Department Manager RBAC scoping on Zero Usage hides gapSiteId (Dept Beta)
      const mgrZuRes = await fetch(
        `${baseUrl}/calls/exceptions?view=zero_usage&startDate=2026-04-01&endDate=2026-04-30`,
        { headers: { Authorization: `Bearer ${mgrToken}` } }
      );
      expect(mgrZuRes.status).toBe(200);
      const mgrZuJson = (await mgrZuRes.json()) as { items: Array<{ extensionNumber: string }> };
      expect(mgrZuJson.items.some((i) => i.extensionNumber === extGapNum)).toBe(false);
      expect(mgrZuJson.items.some((i) => i.extensionNumber === extZeroNum)).toBe(true);

      // 3. Independent finance filters (carrier cost, subscriber subtotal, total with tax)
      const baseFiltered = await fetch(
        `${baseUrl}/calls?siteId=${healthySiteId}&minBaseCost=900&maxBaseCost=1100`,
        { headers: { Authorization: `Bearer ${finToken}` } }
      ).then((r) => r.json() as Promise<{ items: Array<{ id: number }>; total: number }>);
      expect(baseFiltered.total).toBe(1);
      expect(baseFiltered.items[0]?.id).toBe(callActiveId);

      const subFiltered = await fetch(
        `${baseUrl}/calls?siteId=${healthySiteId}&minSubtotal=550&maxSubtotal=650`,
        { headers: { Authorization: `Bearer ${finToken}` } }
      ).then((r) => r.json() as Promise<{ items: Array<{ id: number }>; total: number }>);
      expect(subFiltered.total).toBe(1);
      expect(subFiltered.items[0]?.id).toBe(callMissingId);

      const totalFiltered = await fetch(
        `${baseUrl}/calls?siteId=${healthySiteId}&minTotalWithTax=380&maxTotalWithTax=400`,
        { headers: { Authorization: `Bearer ${finToken}` } }
      ).then((r) => r.json() as Promise<{ items: Array<{ id: number }>; total: number }>);
      expect(totalFiltered.total).toBe(1);
      expect(totalFiltered.items[0]?.id).toBe(callUnassignedOnDateId);

      // 4. Department chargeback <-> Call Records drill-through 1-to-1 + /calls/:id trace
      const cbRes = await fetch(`${baseUrl}/accounting/chargeback?periodId=${periodId}`, {
        headers: { Authorization: `Bearer ${finToken}` },
      }).then(
        (r) =>
          r.json() as Promise<{
            rows: Array<{ departmentId: number; billableCalls: number; baseCostCentavos: number; subscriberChargeCentavos: number; taxCentavos: number }>;
          }>
      );
      const deptARow = cbRes.rows.find((r) => r.departmentId === deptAId);
      expect(deptARow).toBeDefined();
      expect(deptARow!.billableCalls).toBe(2);
      expect(deptARow!.baseCostCentavos).toBe(1500);
      expect(deptARow!.subscriberChargeCentavos).toBe(1800);

      const drillCallsRes = await fetch(
        `${baseUrl}/calls?departmentId=${deptAId}&billingPeriodId=${periodId}&billingStatus=RATED`,
        { headers: { Authorization: `Bearer ${finToken}` } }
      ).then(
        (r) =>
          r.json() as Promise<{
            total: number;
            items: Array<{ id: number; rate_version_name: string | null; matched_rule_name: string | null; matched_pattern: string | null }>;
          }>
      );
      expect(drillCallsRes.total).toBe(deptARow!.billableCalls);
      const activeDrillItem = drillCallsRes.items.find((i) => i.id === callActiveId);
      expect(activeDrillItem?.rate_version_name).toBe(rvRow.version_name);
      expect(activeDrillItem?.matched_rule_name).toBe(dpRow.rate_name);

      const callDetailRes = await fetch(`${baseUrl}/calls/${callActiveId}`, {
        headers: { Authorization: `Bearer ${finToken}` },
      }).then(
        (r) =>
          r.json() as Promise<{
            charges: Array<{ rate_version_name: string; rate_version_effective_from: string; rule_pattern: string; computed_trace?: { traceSteps?: Array<[string, string]> } }>;
          }>
      );
      expect(callDetailRes.charges[0]?.rate_version_name).toBe(rvRow.version_name);
      expect(callDetailRes.charges[0]?.rate_version_effective_from).toBe(rvRow.effective_from);
      expect(callDetailRes.charges[0]?.rule_pattern).toBe(dpRow.pattern);
      expect((callDetailRes.charges[0]?.computed_trace?.traceSteps?.length ?? 0)).toBeGreaterThan(0);

      // 5. Usage View vs Cost View reconciliation & shared drilldown
      const usagePreview = await fetch(`${baseUrl}/reports/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${finToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'outbound_detail',
          viewMode: 'usage',
          siteId: healthySiteId,
          startDate: '2026-04-01',
          endDate: '2026-04-30',
        }),
      }).then(
        (r) =>
          r.json() as Promise<{
            viewMode: string;
            columns: string[];
            reconciliation: {
              totals: { calls: number; durationSec: number; baseCostCentavos: number; subscriberChargeCentavos: number; taxCentavos: number; totalWithTaxCentavos: number };
              bySite: Array<{ calls: number; drillFilter: Record<string, unknown> }>;
              byTrunk: Array<{ calls: number; trunkKey: string; drillFilter: Record<string, unknown> }>;
              byDestination: Array<{ calls: number; destinationType: string; drillFilter: Record<string, unknown> }>;
            };
          }>
      );
      const costPreview = await fetch(`${baseUrl}/reports/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${finToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'outbound_detail',
          viewMode: 'cost',
          siteId: healthySiteId,
          startDate: '2026-04-01',
          endDate: '2026-04-30',
        }),
      }).then((r) => r.json() as Promise<typeof usagePreview>);

      expect(usagePreview.viewMode).toBe('usage');
      expect(costPreview.viewMode).toBe('cost');
      expect(usagePreview.columns).toContain('Talk time');
      expect(costPreview.columns).toContain('Total incl. VAT');
      expect(usagePreview.reconciliation.totals).toEqual(costPreview.reconciliation.totals);
      expect(usagePreview.reconciliation.totals.calls).toBe(3);
      expect(usagePreview.reconciliation.totals.durationSec).toBe(360);
      expect(costPreview.reconciliation.totals.baseCostCentavos).toBe(1800);
      expect(costPreview.reconciliation.totals.subscriberChargeCentavos).toBe(2150);
      expect(costPreview.reconciliation.totals.taxCentavos).toBe(258);
      expect(costPreview.reconciliation.totals.totalWithTaxCentavos).toBe(2408);

      const usageTrunkSlice = usagePreview.reconciliation.byTrunk.find((t) => t.trunkKey === `TG:${trunkGroupId}`);
      const costTrunkSlice = costPreview.reconciliation.byTrunk.find((t) => t.trunkKey === `TG:${trunkGroupId}`);
      expect(usageTrunkSlice?.calls).toBe(2);
      expect(costTrunkSlice?.calls).toBe(2);

      const drillFromUsage = await fetch(`${baseUrl}/reports/drilldown`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${finToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(usageTrunkSlice!.drillFilter),
      }).then((r) => r.json() as Promise<{ total: number; items: Array<{ id: number }>; totals: { totalWithTaxCentavos: number } }>);
      const drillFromCost = await fetch(`${baseUrl}/reports/drilldown`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${finToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(costTrunkSlice!.drillFilter),
      }).then((r) => r.json() as Promise<typeof drillFromUsage>);

      expect(drillFromUsage.items.map((i) => i.id)).toEqual(drillFromCost.items.map((i) => i.id));
      expect(drillFromUsage.items.map((i) => i.id).sort((a, b) => a - b)).toEqual([callActiveId, callMissingId].sort((a, b) => a - b));
      expect(drillFromUsage.totals.totalWithTaxCentavos).toBe(1344 + 672);

      // Department Manager RBAC scoping on drilldown excludes callUnassignedOnDateId (NULL department_id)
      const mgrDrill = await fetch(`${baseUrl}/reports/drilldown`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportType: 'outbound_detail', siteId: healthySiteId, startDate: '2026-04-01', endDate: '2026-04-30' }),
      }).then((r) => r.json() as Promise<{ items: Array<{ id: number }> }>);
      expect(mgrDrill.items.some((i) => i.id === callUnassignedOnDateId)).toBe(false);
    } finally {
      db.prepare('DELETE FROM call_charges WHERE id = ?').run(chargeId);
      db.prepare('DELETE FROM logical_calls WHERE id IN (?, ?, ?)').run(callActiveId, callMissingId, callUnassignedOnDateId);
      db.prepare('DELETE FROM billing_periods WHERE id = ?').run(periodId);
      db.prepare('DELETE FROM trunk_groups WHERE id = ?').run(trunkGroupId);
      for (const aid of assignIds) {
        db.prepare('DELETE FROM extension_assignments WHERE id = ?').run(aid);
      }
      db.prepare('DELETE FROM extensions WHERE id IN (?, ?, ?, ?)').run(extActiveId, extZeroId, extUnassignedDateId, extGapId);
      db.prepare('DELETE FROM employees WHERE id IN (?, ?, ?, ?)').run(empActiveId, empZeroId, empGapId, empUnassignedDateId);
      db.prepare('DELETE FROM audit_logs WHERE username IN (?, ?)').run(finUser, mgrUser);
      db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(finId, mgrId);
      db.prepare('DELETE FROM departments WHERE id IN (?, ?)').run(deptAId, deptBId);
      db.prepare('DELETE FROM pbx_systems WHERE id IN (?, ?)').run(healthyPbxId, gapPbxId);
      db.prepare('DELETE FROM sites WHERE id IN (?, ?)').run(healthySiteId, gapSiteId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('supports unassigned department export/zero-usage filtering and NOT_ANSWERED call outcome drill-through', async () => {
    initSchema();
    seedTestData();

    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

    const siteId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, home_area_code, timezone) VALUES (1, ?, ?, '02', 'Asia/Manila')")
        .run(`Reg Site ${suffix}`, `RGS${suffix.slice(-5)}`).lastInsertRowid
    );
    const pbxId = Number(
      db
        .prepare(
          `INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, software_version, parser_profile, home_area_code, collection_enabled, status, last_record_at)
           VALUES (?, ?, '127.0.0.1', 1752, ?, '10.6', 'level2_207', '02', 1, 'connected', datetime('now'))`
        )
        .run(siteId, `Reg PBX ${suffix}`, `R${suffix.slice(-5)}`).lastInsertRowid
    );
    const deptId = Number(
      db.prepare("INSERT INTO departments (site_id, name, division) VALUES (?, ?, 'Ops')")
        .run(siteId, `Reg Dept ${suffix}`).lastInsertRowid
    );

    const billingUser = `reg_bill_${suffix}`;
    const mgrUser = `reg_mgr_${suffix}`;
    const billId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES (?, 'Reg Billing', 'rb@example.com', 'Billing Administrator', ?, 1)")
        .run(billingUser, hashPassword('RegBilling!2026')).lastInsertRowid
    );
    const mgrId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash, active) VALUES (?, 'Reg Mgr', 'rm@example.com', 'Department Manager', ?, ?, 1)")
        .run(mgrUser, deptId, hashPassword('RegManager!2026')).lastInsertRowid
    );

    const billToken = signToken({ id: billId, username: billingUser, fullName: 'Reg Billing', email: 'rb@example.com', role: 'Billing Administrator', departmentId: null });
    const mgrToken = signToken({ id: mgrId, username: mgrUser, fullName: 'Reg Mgr', email: 'rm@example.com', role: 'Department Manager', departmentId: deptId });

    // One assigned employee WITH department, one assigned employee WITHOUT department
    const empWithDeptId = Number(
      db
        .prepare('INSERT INTO employees (employee_code, full_name, email, department_id) VALUES (?, ?, ?, ?)')
        .run(`RWD${suffix.slice(-4)}`, 'Dept Employee', 'wd@example.com', deptId).lastInsertRowid
    );
    const empNoDeptId = Number(
      db
        .prepare('INSERT INTO employees (employee_code, full_name, email, department_id) VALUES (?, ?, ?, NULL)')
        .run(`RND${suffix.slice(-4)}`, 'Float Employee', 'nd@example.com').lastInsertRowid
    );
    const extWithDeptId = Number(
      db.prepare("INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, ?, 'Dept Ext')").run(pbxId, `81${suffix.slice(-2)}`).lastInsertRowid
    );
    const extNoDeptId = Number(
      db.prepare("INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, ?, 'Float Ext')").run(pbxId, `82${suffix.slice(-2)}`).lastInsertRowid
    );
    const assign1Id = Number(
      db.prepare("INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, '2026-01-01', NULL)").run(extWithDeptId, empWithDeptId).lastInsertRowid
    );
    const assign2Id = Number(
      db.prepare("INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, '2026-01-01', NULL)").run(extNoDeptId, empNoDeptId).lastInsertRowid
    );

    // Calls: 1 ANSWERED in dept, 1 UNANSWERED unassigned, 1 BUSY in dept
    const callIds: number[] = [];
    for (const spec of [
      { key: `rg-ans-${suffix}`, ext: `81${suffix.slice(-2)}`, emp: empWithDeptId, dept: deptId, outcome: 'ANSWERED', dur: 60 },
      { key: `rg-una-${suffix}`, ext: `89${suffix.slice(-2)}`, emp: null, dept: null, outcome: 'UNANSWERED', dur: 0 },
      { key: `rg-bsy-${suffix}`, ext: `81${suffix.slice(-2)}`, emp: empWithDeptId, dept: deptId, outcome: 'BUSY', dur: 0 },
    ]) {
      callIds.push(
        Number(
          db
            .prepare(
              `INSERT INTO logical_calls (
                correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
                direction, destination_type, outcome, billing_status, calling_party, called_party, dialed_digits,
                normalized_number, extension_number, employee_id, department_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos
              ) VALUES (?, ?, ?, '2026-05-10T09:00:00Z', '2026-05-10T09:01:00Z', ?, ?, 'OUTBOUND', 'LOCAL', ?, 'FREE', ?, '81234567', '981234567', '0281234567', ?, ?, ?, 0, 0, 0)`
            )
            .run(spec.key, pbxId, siteId, spec.dur, spec.dur, spec.outcome, spec.ext, spec.ext, spec.emp, spec.dept).lastInsertRowid
        )
      );
    }

    let generatedJobId = 0;
    let generatedFileName = '';
    try {
      // 1. POST /reports/generate accepts departmentId: 'unassigned' and generates a CSV scoped to unassigned calls
      const genRes = await fetch(`${baseUrl}/reports/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${billToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'department_summary',
          format: 'csv',
          siteId,
          departmentId: 'unassigned',
          startDate: '2026-05-01',
          endDate: '2026-05-31',
        }),
      });
      expect(genRes.status).toBe(200);
      const genJson = (await genRes.json()) as { jobId: number; fileName: string; rowCount: number };
      generatedJobId = genJson.jobId;
      generatedFileName = genJson.fileName;
      expect(genJson.rowCount).toBeGreaterThanOrEqual(1);
      const csvBody = fs.readFileSync(path.join(REPORTS_DIR, generatedFileName), 'utf8');
      expect(csvBody).toContain('Unassigned');
      expect(csvBody).not.toContain(`Reg Dept ${suffix}`);

      // Scoped manager requesting departmentUnassigned: true cannot bypass department scope
      const mgrGenRes = await fetch(`${baseUrl}/reports/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgrToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'department_summary',
          format: 'csv',
          siteId,
          departmentId: 'unassigned',
          departmentUnassigned: true,
          startDate: '2026-05-01',
          endDate: '2026-05-31',
        }),
      });
      expect(mgrGenRes.status).toBe(200);
      const mgrGenJson = (await mgrGenRes.json()) as { jobId: number; fileName: string };
      const mgrCsv = fs.readFileSync(path.join(REPORTS_DIR, mgrGenJson.fileName), 'utf8');
      expect(mgrCsv).toContain(`Reg Dept ${suffix}`);
      db.prepare('DELETE FROM report_jobs WHERE id = ?').run(mgrGenJson.jobId);
      fs.rmSync(path.join(REPORTS_DIR, mgrGenJson.fileName), { force: true });

      // 2. GET /calls?outcome=NOT_ANSWERED returns both UNANSWERED and BUSY and excludes ANSWERED, matching unanswered_failed report
      const reportUnans = await fetch(`${baseUrl}/reports/preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${billToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportType: 'unanswered_failed', siteId, startDate: '2026-05-01', endDate: '2026-05-31' }),
      }).then((r) => r.json() as Promise<{ totalCalls: number }>);
      const callsNotAns = await fetch(`${baseUrl}/calls?siteId=${siteId}&outcome=NOT_ANSWERED&startDate=2026-05-01&endDate=2026-05-31`, {
        headers: { Authorization: `Bearer ${billToken}` },
      }).then((r) => r.json() as Promise<{ total: number; items: Array<{ outcome: string }> }>);
      expect(callsNotAns.total).toBe(2);
      expect(callsNotAns.total).toBe(reportUnans.totalCalls);
      expect(callsNotAns.items.map((c) => c.outcome).sort()).toEqual(['BUSY', 'UNANSWERED']);

      // 3. GET /calls/exceptions?view=zero_usage&departmentId=unassigned returns unassigned zero-usage extensions (not HTTP 400)
      const zeroUnassignedRes = await fetch(
        `${baseUrl}/calls/exceptions?view=zero_usage&siteId=${siteId}&departmentId=unassigned&startDate=2026-05-01&endDate=2026-05-31`,
        { headers: { Authorization: `Bearer ${billToken}` } }
      );
      expect(zeroUnassignedRes.status).toBe(200);
      const zeroUnassignedJson = (await zeroUnassignedRes.json()) as {
        total: number;
        items: Array<{ extensionId: number; departmentName: string }>;
      };
      expect(zeroUnassignedJson.total).toBe(1);
      expect(zeroUnassignedJson.items[0]?.extensionId).toBe(extNoDeptId);
      expect(zeroUnassignedJson.items[0]?.departmentName).toBe('Unassigned');
    } finally {
      if (generatedJobId) db.prepare('DELETE FROM report_jobs WHERE id = ?').run(generatedJobId);
      if (generatedFileName) fs.rmSync(path.join(REPORTS_DIR, generatedFileName), { force: true });
      db.prepare(`DELETE FROM logical_calls WHERE id IN (${callIds.map(() => '?').join(',')})`).run(...callIds);
      db.prepare('DELETE FROM extension_assignments WHERE id IN (?, ?)').run(assign1Id, assign2Id);
      db.prepare('DELETE FROM extensions WHERE id IN (?, ?)').run(extWithDeptId, extNoDeptId);
      db.prepare('DELETE FROM employees WHERE id IN (?, ?)').run(empWithDeptId, empNoDeptId);
      db.prepare('DELETE FROM audit_logs WHERE username IN (?, ?)').run(billingUser, mgrUser);
      db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(billId, mgrId);
      db.prepare('DELETE FROM departments WHERE id = ?').run(deptId);
      db.prepare('DELETE FROM pbx_systems WHERE id = ?').run(pbxId);
      db.prepare('DELETE FROM sites WHERE id = ?').run(siteId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Deep Dive Audit Fixes', () => {
  it('syncs call_charges for private tie-trunks, keeps decimal tariff rates, includes fixed_fee in markup-preview, and hardens report/backup/quarantine paths', async () => {
    initSchema();
    seedTestData();

    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

    const siteId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, home_area_code, timezone) VALUES (1, ?, ?, '02', 'Asia/Manila')")
        .run(`Audit Site ${suffix}`, `AUD${suffix.slice(-5)}`).lastInsertRowid
    );
    const pbxId = Number(
      db
        .prepare(
          `INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, software_version, parser_profile, home_area_code, collection_enabled, status, last_record_at)
           VALUES (?, ?, '127.0.0.1', 1752, ?, '10.6', 'level2_207', '02', 0, 'disabled', datetime('now'))`
        )
        .run(siteId, `Audit PBX ${suffix}`, `A${suffix.slice(-5)}`).lastInsertRowid
    );
    const sysUser = `aud_sys_${suffix}`;
    const sysId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES (?, 'Audit Sys', 'as@example.com', 'System Administrator', ?, 1)")
        .run(sysUser, hashPassword('AuditSys!2026')).lastInsertRowid
    );
    const billUser = `aud_bill_${suffix}`;
    const billId = Number(
      db
        .prepare("INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES (?, 'Audit Bill', 'ab@example.com', 'Billing Administrator', ?, 1)")
        .run(billUser, hashPassword('AuditBill!2026')).lastInsertRowid
    );
    const sysToken = signToken({ id: sysId, username: sysUser, fullName: 'Audit Sys', email: 'as@example.com', role: 'System Administrator', departmentId: null });
    const billToken = signToken({ id: billId, username: billUser, fullName: 'Audit Bill', email: 'ab@example.com', role: 'Billing Administrator', departmentId: null });

    const planId = Number(
      db
        .prepare("INSERT INTO tariff_plans (name, description, currency, local_calls_free, tax_percent, is_default) VALUES (?, 'Audit Carrier', 'PHP', 1, 12, 0)")
        .run(`Audit Plan ${suffix}`).lastInsertRowid
    );
    const rvId = Number(
      db
        .prepare("INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, is_active, note, created_by) VALUES (?, 'Version 1', '2026-12-01', 1, 'init', ?)")
        .run(planId, billUser).lastInsertRowid
    );
    const patId = Number(
      db
        .prepare(
          `INSERT INTO digit_patterns (
            rate_version_id, rate_name, call_type, pattern, priority,
            initial_charge_centavos, initial_interval_sec, subsequent_charge_centavos, subsequent_interval_sec,
            connection_fee_centavos, minimum_charge_centavos, min_duration_sec, subscriber_markup_pct, fixed_fee_centavos,
            rounding_mode, time_band, tax_percent, enabled
          ) VALUES (?, 'Audit Mobile', 'MOBILE', '^09', 100, 500, 60, 500, 60, 0, 0, 0, 10, 250, 'ceil', 'all', 12, 1)`
        )
        .run(rvId).lastInsertRowid
    );
    const pubGroupId = Number(
      db
        .prepare("INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, channel_count, tariff_plan_id) VALUES (?, 'PUBAUD', 'Public Audit', 'public', 10, ?)")
        .run(pbxId, planId).lastInsertRowid
    );
    const privGroupId = Number(
      db
        .prepare("INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, channel_count, tariff_plan_id) VALUES (?, 'TIEAUD', 'Tie Audit', 'private', 10, NULL)")
        .run(pbxId).lastInsertRowid
    );
    const pubTrunkId = Number(
      db
        .prepare("INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier) VALUES (?, ?, 'T100')")
        .run(pbxId, pubGroupId).lastInsertRowid
    );
    const privTrunkId = Number(
      db
        .prepare("INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier) VALUES (?, ?, 'T999')")
        .run(pbxId, privGroupId).lastInsertRowid
    );

    const periodId = Number(
      db
        .prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES (?, '2026-12-01', '2026-12-31', 'open')")
        .run(`2026-12-AUD-${suffix.slice(-4)}`).lastInsertRowid
    );

    // 1. Fixed-fee call for markup-preview + tie-trunk call previously rated with stale call_charges row
    const ratedCallId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, trunk_group_id, trunk_identifier, billing_period_id,
            started_at, ended_at, total_duration_sec, billable_duration_sec, direction, destination_type, outcome,
            billing_status, calling_party, called_party, dialed_digits, normalized_number,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos
          ) VALUES (?, ?, ?, ?, 'T100', ?, '2026-12-05T10:00:00Z', '2026-12-05T10:01:00Z', 60, 60, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '1001', '09171234567', '09171234567', '09171234567', 500, 800, 96)`
        )
        .run(`aud-rated-${suffix}`, pbxId, siteId, pubGroupId, periodId).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO call_charges (logical_call_id, tariff_plan_id, rate_version_id, digit_pattern_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos, trace_json)
       VALUES (?, ?, ?, ?, 500, 800, 96, '{}')`
    ).run(ratedCallId, planId, rvId, patId);

    const tieCallId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, trunk_group_id, trunk_identifier, billing_period_id,
            started_at, ended_at, total_duration_sec, billable_duration_sec, direction, destination_type, outcome,
            billing_status, calling_party, called_party, dialed_digits, normalized_number,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos
          ) VALUES (?, ?, ?, ?, 'T999', ?, '2026-12-05T10:05:00Z', '2026-12-05T10:06:00Z', 60, 60, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '1002', '09171234568', '09171234568', '09171234568', 500, 575, 69)`
        )
        .run(`aud-tie-${suffix}`, pbxId, siteId, privGroupId, periodId).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO call_charges (logical_call_id, tariff_plan_id, rate_version_id, digit_pattern_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos, trace_json)
       VALUES (?, ?, ?, ?, 500, 575, 69, '{"matchedRateName":"Audit Mobile"}')`
    ).run(tieCallId, planId, rvId, patId);

    const savedRepId = Number(
      db
        .prepare("INSERT INTO saved_reports (owner_id, name, report_type, filters_json) VALUES (?, ?, 'detailed_calls', '{corrupted-json')")
        .run(billId, `Corrupted ${suffix}`).lastInsertRowid
    );

    const badRawId = Number(
      db
        .prepare("INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, detected_profile, parse_status) VALUES (?, 'tcp', 'NOT_A_VALID_SMDR_RECORD', 23, 'level2_207', 'quarantined')")
        .run(pbxId).lastInsertRowid
    );
    const badErrId = Number(
      db
        .prepare("INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length, resolved) VALUES (?, ?, 'OLD_CODE', 'old msg', 'NOT_A_VALID_SMDR_RECORD', 23, 0)")
        .run(badRawId, pbxId).lastInsertRowid
    );

    const badBackupPath = path.join('/tmp', `not-sqlite-${suffix}.db`);
    fs.writeFileSync(badBackupPath, 'definitely not sqlite content', 'utf8');

    const stopSpy = vi.spyOn(smdrCollector, 'stopAll');

    try {
      // A. markup-preview includes fixed_fee_centavos (500 * 1.2 + 250 = 850, tax = 102 -> total 952)
      const previewRes = await fetch(`${baseUrl}/accounting/markup-preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${billToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ periodId, callType: 'MOBILE', newMarkupPct: 20 }),
      });
      expect(previewRes.status).toBe(200);
      const previewJson = (await previewRes.json()) as { projectedSubtotalCentavos: number; projectedTaxCentavos: number };
      expect(previewJson.projectedSubtotalCentavos).toBeGreaterThanOrEqual(850);
      expect(previewJson.projectedTaxCentavos).toBeGreaterThanOrEqual(102);

      // B. POST /tariffs/versions preserves fractional subscriberMarkupPct & taxPercent AND syncs tie-trunk call_charges + rerated
      const verRes = await fetch(`${baseUrl}/tariffs/versions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${billToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tariffPlanId: planId,
          effectiveFrom: '2026-12-01',
          note: 'Decimal check',
          patterns: [
            {
              rateName: 'Audit Mobile Decimal',
              callType: 'MOBILE',
              pattern: '^09',
              priority: 100,
              initialChargeCentavos: 500,
              initialIntervalSec: 60,
              subsequentChargeCentavos: 500,
              subsequentIntervalSec: 60,
              connectionFeeCentavos: 0,
              minimumChargeCentavos: 0,
              minDurationSec: 0,
              subscriberMarkupPct: 12.5,
              fixedFeeCentavos: 250,
              roundingMode: 'ceil',
              taxPercent: 12.5,
              enabled: true,
            },
          ],
        }),
      });
      expect(verRes.status).toBe(201);
      const verJson = (await verRes.json()) as { versionId: number; rerated: number };
      expect(verJson.rerated).toBeGreaterThanOrEqual(2);
      const storedPat = db
        .prepare('SELECT subscriber_markup_pct, tax_percent FROM digit_patterns WHERE rate_version_id = ? LIMIT 1')
        .get(verJson.versionId) as { subscriber_markup_pct: number; tax_percent: number };
      expect(storedPat.subscriber_markup_pct).toBe(12.5);
      expect(storedPat.tax_percent).toBe(12.5);

      const latestTieCharge = db
        .prepare('SELECT digit_pattern_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos FROM call_charges WHERE logical_call_id = ? ORDER BY id DESC LIMIT 1')
        .get(tieCallId) as { digit_pattern_id: number | null; base_cost_centavos: number; subscriber_charge_centavos: number; tax_centavos: number };
      expect(latestTieCharge).toEqual({
        digit_pattern_id: null,
        base_cost_centavos: 0,
        subscriber_charge_centavos: 0,
        tax_centavos: 0,
      });

      // C. Report ID validation (400) & malformed saved filters_json resilience
      const savedListRes = await fetch(`${baseUrl}/reports/saved`, {
        headers: { Authorization: `Bearer ${billToken}` },
      });
      expect(savedListRes.status).toBe(200);
      const savedListJson = (await savedListRes.json()) as { reports: Array<{ id: number; filters: Record<string, unknown> }> };
      const unreadable = savedListJson.reports.find((r) => r.id === savedRepId);
      expect(unreadable?.filters).toEqual({});
      expect(unreadable).toHaveProperty('unavailable', true);

      expect((await fetch(`${baseUrl}/reports/saved/abc`, { method: 'DELETE', headers: { Authorization: `Bearer ${billToken}` } })).status).toBe(400);
      expect((await fetch(`${baseUrl}/reports/schedules/abc`, { method: 'PUT', headers: { Authorization: `Bearer ${billToken}`, 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await fetch(`${baseUrl}/reports/schedules/abc/runs`, { headers: { Authorization: `Bearer ${billToken}` } })).status).toBe(400);
      expect((await fetch(`${baseUrl}/reports/schedules/abc/run`, { method: 'POST', headers: { Authorization: `Bearer ${billToken}` } })).status).toBe(400);

      // D. System Administrator cannot restore backups (403); Super Administrator invalid upload returns 400 WITHOUT stopping collectors
      const deniedForm = new FormData();
      deniedForm.append('backup', new Blob([fs.readFileSync(badBackupPath)]), 'bad-backup.db');
      const deniedRestoreRes = await fetch(`${baseUrl}/admin/backups/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}` },
        body: deniedForm,
      });
      expect(deniedRestoreRes.status).toBe(403);
      expect(stopSpy).not.toHaveBeenCalled();

      const superUser = `aud_super_${suffix}`;
      const superId = Number(
        db
          .prepare("INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES (?, 'Audit Super', 'asu@example.com', 'Super Administrator', ?, 1)")
          .run(superUser, hashPassword('AuditSuper!2026')).lastInsertRowid
      );
      const superToken = signToken({ id: superId, username: superUser, fullName: 'Audit Super', email: 'asu@example.com', role: 'Super Administrator', departmentId: null });
      const form = new FormData();
      form.append('backup', new Blob([fs.readFileSync(badBackupPath)]), 'bad-backup.db');
      const restoreRes = await fetch(`${baseUrl}/admin/backups/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${superToken}` },
        body: form,
      });
      expect(restoreRes.status).toBe(400);
      expect(stopSpy).not.toHaveBeenCalled();

      // E. Quarantine reprocess failure updates error_code / error_message & detected_profile
      const reprocessRes = reprocessQuarantinedRecords([badErrId], 'mivb_standard_90');
      expect(reprocessRes.stillFailing).toBe(1);
      const updatedErr = db.prepare('SELECT error_code, error_message FROM smdr_parse_errors WHERE id = ?').get(badErrId) as {
        error_code: string;
        error_message: string;
      };
      const updatedRaw = db.prepare('SELECT detected_profile FROM raw_smdr_records WHERE id = ?').get(badRawId) as {
        detected_profile: string;
      };
      expect(updatedErr.error_code).not.toBe('OLD_CODE');
      expect(updatedErr.error_message).not.toBe('old msg');
      expect(updatedRaw.detected_profile).toBe('mivb_standard_90');
    } finally {
      stopSpy.mockRestore();
      fs.rmSync(badBackupPath, { force: true });
      db.prepare('DELETE FROM smdr_parse_errors WHERE id = ?').run(badErrId);
      db.prepare('DELETE FROM raw_smdr_records WHERE id = ?').run(badRawId);
      db.prepare('DELETE FROM saved_reports WHERE id = ?').run(savedRepId);
      db.prepare('DELETE FROM call_charges WHERE logical_call_id IN (?, ?)').run(ratedCallId, tieCallId);
      db.prepare('DELETE FROM logical_calls WHERE id IN (?, ?)').run(ratedCallId, tieCallId);
      db.prepare('DELETE FROM billing_periods WHERE id = ?').run(periodId);
      db.prepare('DELETE FROM trunks WHERE id IN (?, ?)').run(pubTrunkId, privTrunkId);
      db.prepare('DELETE FROM trunk_groups WHERE id IN (?, ?)').run(pubGroupId, privGroupId);
      db.prepare('DELETE FROM digit_patterns WHERE rate_version_id IN (SELECT id FROM rate_versions WHERE tariff_plan_id = ?)').run(planId);
      db.prepare('DELETE FROM rate_versions WHERE tariff_plan_id = ?').run(planId);
      db.prepare('DELETE FROM tariff_plans WHERE id = ?').run(planId);
      db.prepare('DELETE FROM audit_logs WHERE username IN (?, ?)').run(sysUser, billUser);
      db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(sysId, billId);
      db.prepare('DELETE FROM pbx_systems WHERE id = ?').run(pbxId);
      db.prepare('DELETE FROM sites WHERE id = ?').run(siteId);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('recovers quarantined MiVB Native Level 2 records via auto reprocess and correlates live inbound DID and outbound prefixed digits', () => {
    const siteId = (db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').get() as { id: number }).id;
    const planId = (db.prepare('SELECT id FROM tariff_plans WHERE is_default = 1 LIMIT 1').get() as { id: number }).id;
    const pbxId = Number(
      db
        .prepare(
          `INSERT INTO pbx_systems (
            site_id, name, ip_address, smdr_port, system_id, software_version, parser_profile,
            home_area_code, trunk_access_code, digit_input_mode, default_tariff_plan_id, collection_enabled, status
          ) VALUES (?, 'Live MiVB Regression', '192.168.87.231', 1752, '010', '10.6', 'auto', '02', '9', 'smdr', ?, 0, 'disabled')`
        )
        .run(siteId, planId).lastInsertRowid
    );

    const capture16Raw =
      ' 12/14 16:53:02  0000:02:47 1001    0004 3400                      I 3400                                  001'.padEnd(
        207,
        ' '
      );
    const inboundMobileRaw =
      ' 02/04 13:26:52  0000:04:12 T1      0001 09151058860 4216            T3                                    010   09151058860          4216               K0100293 A';
    const outboundMobileRaw =
      ' 02/04 13:26:26  0000:00:02 8012         8012 09551932863          A T3                                    010   108012                                  M0100278 A';

    const createdRawIds: number[] = [];
    const createdCallIds: number[] = [];
    let qErrId = 0;

    try {
      // Simulate Capture #16 originally quarantined under level2_207 before reprocessing with auto
      const qRawId = Number(
        db
          .prepare(
            "INSERT INTO raw_smdr_records (pbx_id, received_at, source_type, raw_text, record_length, detected_profile, parse_status) VALUES (?, '2026-12-14T08:55:51.000Z', 'tcp', ?, ?, 'level2_207', 'quarantined')"
          )
          .run(pbxId, capture16Raw, capture16Raw.length).lastInsertRowid
      );
      createdRawIds.push(qRawId);
      qErrId = Number(
        db
          .prepare(
            "INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length, resolved) VALUES (?, ?, 'INVALID_DURATION', ?, ?, ?, 0)"
          )
          .run(qRawId, pbxId, "Invalid call duration '0000:02' at fixed offsets.", capture16Raw, capture16Raw.length)
          .lastInsertRowid
      );

      const reprocess = reprocessQuarantinedRecords([qErrId], 'auto');
      expect(reprocess).toEqual({ resolved: 1, stillFailing: 0 });
      const recoveredRaw = db
        .prepare('SELECT parse_status, detected_profile FROM raw_smdr_records WHERE id = ?')
        .get(qRawId) as { parse_status: string; detected_profile: string };
      expect(recoveredRaw).toEqual({ parse_status: 'parsed', detected_profile: 'mivb_level2_207' });

      const recoveredCall = db
        .prepare('SELECT id, direction, destination_type, extension_number, total_duration_sec FROM logical_calls WHERE pbx_id = ?')
        .get(pbxId) as { id: number; direction: string; destination_type: string; extension_number: string; total_duration_sec: number };
      expect(recoveredCall).toMatchObject({
        direction: 'INTERNAL',
        destination_type: 'INTERNAL',
        extension_number: '1001',
        total_duration_sec: 167,
      });
      createdCallIds.push(recoveredCall.id);

      // Correlate Inbound Mobile across T1 -> T3 with DID 4216 and Outbound Mobile with calling_party prefix
      for (const rawText of [inboundMobileRaw, outboundMobileRaw]) {
        const rawId = Number(
          db
            .prepare(
              "INSERT INTO raw_smdr_records (pbx_id, received_at, source_type, raw_text, record_length, parse_status) VALUES (?, '2026-02-04T14:00:00.000Z', 'tcp', ?, ?, 'parsed')"
            )
            .run(pbxId, rawText, rawText.length).lastInsertRowid
        );
        createdRawIds.push(rawId);
        const parsed = parseSmdrRecord(rawText, 'auto', new Date('2026-02-04T14:00:00.000Z'));
        expect(parsed.ok).toBe(true);
        const corr = processAndCorrelateParsedLeg({
          rawRecordId: rawId,
          pbxId,
          siteId,
          homeAreaCode: '02',
          trunkAccessCode: '9',
          digitInputMode: 'smdr',
          parsed,
        });
        expect(corr.logicalCallId).toBeGreaterThan(0);
        createdCallIds.push(corr.logicalCallId!);
      }

      const inboundRow = db
        .prepare('SELECT direction, destination_type, extension_number, normalized_number, billing_status FROM logical_calls WHERE id = ?')
        .get(createdCallIds[1]) as Record<string, unknown>;
      expect(inboundRow).toMatchObject({
        direction: 'INBOUND',
        destination_type: 'MOBILE',
        extension_number: '4216',
        normalized_number: '09151058860',
        billing_status: 'FREE',
      });

      const outboundRow = db
        .prepare('SELECT direction, destination_type, extension_number, normalized_number, billing_status, base_cost_centavos FROM logical_calls WHERE id = ?')
        .get(createdCallIds[2]) as Record<string, unknown>;
      expect(outboundRow).toMatchObject({
        direction: 'OUTBOUND',
        destination_type: 'MOBILE',
        extension_number: '8012',
        normalized_number: '09551932863',
        billing_status: 'RATED',
        base_cost_centavos: 650,
      });
    } finally {
      if (createdCallIds.length > 0) {
        const placeholders = createdCallIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM alert_events WHERE logical_call_id IN (${placeholders})`).run(...createdCallIds);
        db.prepare(`DELETE FROM call_charges WHERE logical_call_id IN (${placeholders})`).run(...createdCallIds);
        db.prepare(`DELETE FROM call_legs WHERE logical_call_id IN (${placeholders})`).run(...createdCallIds);
        db.prepare(`DELETE FROM logical_calls WHERE id IN (${placeholders})`).run(...createdCallIds);
      }
      if (qErrId) db.prepare('DELETE FROM smdr_parse_errors WHERE id = ?').run(qErrId);
      if (createdRawIds.length > 0) {
        const placeholders = createdRawIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM raw_smdr_records WHERE id IN (${placeholders})`).run(...createdRawIds);
      }
      db.prepare('DELETE FROM pbx_systems WHERE id = ?').run(pbxId);
    }
  });
});

describe('Login Security Hardening (Status Redaction, Timing Mitigation, Per-IP Rate Limit)', () => {
  it('enforces a 50-failure per-IP limit across usernames without resetting on a successful login', () => {
    const ip = '10.99.88.77';
    const baseTime = 1_700_500_000_000;

    for (let i = 0; i < 49; i++) {
      const targetUser = `user_${i}`;
      recordLoginFailure(ip, targetUser, baseTime + i * 100);
      expect(checkLoginRateLimit(ip, `other_${i}`, baseTime + i * 100).allowed).toBe(true);
    }

    // Successful login for one username clears that username's bucket only, NOT the per-IP counter
    clearLoginFailures(ip, 'legit_user');
    expect(checkLoginRateLimit(ip, 'legit_user', baseTime + 5_000).allowed).toBe(true);

    // 50th failure from the same IP trips the IP-wide limit for all usernames
    recordLoginFailure(ip, 'user_49', baseTime + 5_100);
    const blockedAnyUser = checkLoginRateLimit(ip, 'legit_user', baseTime + 5_200);
    expect(blockedAnyUser.allowed).toBe(false);
    expect(blockedAnyUser.retryAfterSec).toBeGreaterThan(0);

    // Separate IP remains unaffected
    expect(checkLoginRateLimit('10.99.88.78', 'legit_user', baseTime + 5_200).allowed).toBe(true);

    // Per-IP limit clears once the 15-minute window expires
    expect(checkLoginRateLimit(ip, 'legit_user', baseTime + 16 * 60 * 1000).allowed).toBe(true);
  });

  // More than 50 sequential requests use real password hashing. Allow for CPU contention in CI.
  it('redacts PBX network details from /auth/status when bootstrapped, verifies dummy hashes on unknown/inactive users, and rate-limits proxied IPs with Retry-After', async () => {
    initSchema();
    seedTestData();

    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    const existingAdmin = db
      .prepare("SELECT id FROM users WHERE role = 'Super Administrator' AND active = 1 LIMIT 1")
      .get() as { id: number } | undefined;
    let tempAdminId: number | null = null;
    if (!existingAdmin) {
      tempAdminId = Number(
        db
          .prepare(
            "INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES ('status_sec_admin', 'Status Sec Admin', 'sec-admin@example.com', 'Super Administrator', ?, 1)"
          )
          .run(hashPassword('ValidAdmin!2026')).lastInsertRowid
      );
    }

    const activeUserId = Number(
      db
        .prepare(
          "INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES ('timing_active_user', 'Timing Active', 'active@example.com', 'Report Viewer', ?, 1)"
        )
        .run(hashPassword('CorrectPass!2026')).lastInsertRowid
    );
    const inactiveUserId = Number(
      db
        .prepare(
          "INSERT INTO users (username, full_name, email, role, password_hash, active) VALUES ('timing_inactive_user', 'Timing Inactive', 'inactive@example.com', 'Report Viewer', ?, 0)"
        )
        .run(hashPassword('CorrectPass!2026')).lastInsertRowid
    );

    try {
      // 1. /auth/status redacts network topology fields when an admin exists (needsBootstrap === false)
      const statusRes = await fetch(`${baseUrl}/auth/status`);
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as Record<string, unknown>;
      expect(statusJson.needsBootstrap).toBe(false);
      expect(statusJson).toHaveProperty('enterpriseName');
      expect(statusJson).toHaveProperty('uiTheme');
      expect(statusJson).toHaveProperty('bootstrapTokenRequired');
      expect(statusJson).toHaveProperty('envPasscodeActive');
      expect(statusJson).not.toHaveProperty('pbxLocation');
      expect(statusJson).not.toHaveProperty('pbxHomeAreaCode');
      expect(statusJson).not.toHaveProperty('pbxIpAddress');
      expect(statusJson).not.toHaveProperty('pbxSmdrPort');
      expect(statusJson).not.toHaveProperty('areaCodes');

      // 2. Unknown user, inactive user, and wrong password all trigger scryptSync and return identical 401 body
      const cryptoMod = await import('crypto');
      const scryptSpy = vi.spyOn(cryptoMod.default, 'scryptSync');

      const loginAttempt = (username: string, password: string, clientIp: string) =>
        fetch(`${baseUrl}/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': clientIp,
          },
          body: JSON.stringify({ username, password }),
        });

      const rUnknown = await loginAttempt('no_such_user_xyz', 'WrongPass!2026', '203.0.113.10');
      const unknownBody = (await rUnknown.json()) as { error: string };
      expect(scryptSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

      const countBeforeInactive = scryptSpy.mock.calls.length;
      const rInactive = await loginAttempt('timing_inactive_user', 'CorrectPass!2026', '203.0.113.11');
      const inactiveBody = (await rInactive.json()) as { error: string };
      expect(scryptSpy.mock.calls.length).toBeGreaterThan(countBeforeInactive);

      const countBeforeWrongPass = scryptSpy.mock.calls.length;
      const rWrongPass = await loginAttempt('timing_active_user', 'WrongPass!2026', '203.0.113.12');
      const wrongPassBody = (await rWrongPass.json()) as { error: string };
      expect(scryptSpy.mock.calls.length).toBeGreaterThan(countBeforeWrongPass);

      scryptSpy.mockRestore();

      expect(rUnknown.status).toBe(401);
      expect(rInactive.status).toBe(401);
      expect(rWrongPass.status).toBe(401);
      expect(unknownBody).toEqual({ error: 'Invalid credentials or inactive account.' });
      expect(inactiveBody).toEqual(unknownBody);
      expect(wrongPassBody).toEqual(unknownBody);

      // 3. Per-IP cap blocks after 50 failed attempts across distinct usernames even after a valid login
      const attackerIp = '198.51.100.44';
      for (let i = 0; i < 40; i++) {
        const failRes = await loginAttempt(`spray_user_${i}`, 'bad-pass', attackerIp);
        expect(failRes.status).toBe(401);
      }

      const validRes = await loginAttempt('timing_active_user', 'CorrectPass!2026', attackerIp);
      expect(validRes.status).toBe(200);

      for (let i = 40; i < 50; i++) {
        const failRes = await loginAttempt(`spray_user_${i}`, 'bad-pass', attackerIp);
        expect(failRes.status).toBe(401);
      }

      const rateLimitedRes = await loginAttempt('timing_active_user', 'CorrectPass!2026', attackerIp);
      expect(rateLimitedRes.status).toBe(429);
      const retryAfter = Number(rateLimitedRes.headers.get('retry-after'));
      expect(Number.isFinite(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(0);

      // Clean client IP is not affected
      const cleanIpLogin = await loginAttempt('timing_active_user', 'CorrectPass!2026', '198.51.100.45');
      expect(cleanIpLogin.status).toBe(200);
    } finally {
      db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(activeUserId, inactiveUserId);
      if (tempAdminId !== null) {
        db.prepare('DELETE FROM users WHERE id = ?').run(tempAdminId);
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 12_000);
});







