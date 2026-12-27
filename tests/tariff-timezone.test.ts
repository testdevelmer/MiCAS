import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-tariff-tz-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});

import { db, initSchema } from '../src/server/db.ts';
import { seedInitialData } from '../src/server/seed.ts';
import {
  currentPublishedVersionIds,
  getBusinessTodayIso,
  getBusinessTimezone,
  isoDateInTimeZone,
  refreshActiveRateVersionForPlan,
  resolveEffectiveTariffForCall,
} from '../src/server/smdr/tariffs.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT tz_fixture');
});

afterEach(() => {
  vi.useRealTimers();
  db.exec('ROLLBACK TO tz_fixture; RELEASE tz_fixture');
});

afterAll(() => {
  vi.useRealTimers();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('isoDateInTimeZone', () => {
  it('formats dates in the requested IANA timezone across midnight and year boundaries', () => {
    const yearBoundary = new Date('2026-12-31T23:00:00Z');
    expect(isoDateInTimeZone(yearBoundary, 'Asia/Manila')).toBe('2027-01-01');
    expect(isoDateInTimeZone(yearBoundary, 'UTC')).toBe('2026-12-31');

    const westBoundary = new Date('2026-12-31T02:00:00Z');
    expect(isoDateInTimeZone(westBoundary, 'America/Los_Angeles')).toBe('2026-12-30');
    expect(isoDateInTimeZone(westBoundary, 'Asia/Manila')).toBe('2026-12-31');
  });

  it('falls back safely to Asia/Manila for blank or invalid timezones', () => {
    const instant = new Date('2026-12-31T23:00:00Z');
    expect(isoDateInTimeZone(instant, null)).toBe('2027-01-01');
    expect(isoDateInTimeZone(instant, '   ')).toBe('2027-01-01');
    expect(isoDateInTimeZone(instant, 'Not/A_Real_Zone')).toBe('2027-01-01');
  });
});

describe('enterprise and site timezone resolution', () => {
  it('prefers pbx site timezone, then site timezone, then enterprise timezone, then Asia/Manila', () => {
    const enterpriseId = Number(db.prepare('SELECT id FROM enterprises ORDER BY id LIMIT 1').pluck().get());
    db.prepare("UPDATE enterprises SET timezone = 'Pacific/Honolulu' WHERE id = ?").run(enterpriseId);

    const siteUtcId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'UTC Site', 'TZ-UTC', 'UTC')")
        .run(enterpriseId).lastInsertRowid
    );
    const siteBlankId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'Blank Site', 'TZ-BLK', '  ')")
        .run(enterpriseId).lastInsertRowid
    );
    const siteTokyoId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'Tokyo Site', 'TZ-TYO', 'Asia/Tokyo')")
        .run(enterpriseId).lastInsertRowid
    );

    const pbxTokyoId = Number(
      db
        .prepare("INSERT INTO pbx_systems (site_id, name, ip_address, system_id) VALUES (?, 'PBX Tokyo', '10.9.0.1', 'SYS-TYO')")
        .run(siteTokyoId).lastInsertRowid
    );
    const pbxBlankId = Number(
      db
        .prepare("INSERT INTO pbx_systems (site_id, name, ip_address, system_id) VALUES (?, 'PBX Blank', '10.9.0.2', 'SYS-BLK')")
        .run(siteBlankId).lastInsertRowid
    );

    const boundary = new Date('2026-12-31T15:30:00Z'); // Honolulu: 2026-12-31, UTC: 2026-12-31, Tokyo: 2027-01-01

    expect(getBusinessTimezone({ pbxId: pbxTokyoId, siteId: siteUtcId })).toBe('Asia/Tokyo');
    expect(getBusinessTodayIso({ pbxId: pbxTokyoId, siteId: siteUtcId }, boundary)).toBe('2027-01-01');

    expect(getBusinessTimezone({ siteId: siteUtcId })).toBe('UTC');
    expect(getBusinessTodayIso({ siteId: siteUtcId }, boundary)).toBe('2026-12-31');

    expect(getBusinessTimezone({ pbxId: pbxBlankId })).toBe('Pacific/Honolulu');
    expect(getBusinessTimezone()).toBe('Pacific/Honolulu');

    db.prepare("UPDATE enterprises SET timezone = '' WHERE id = ?").run(enterpriseId);
    expect(getBusinessTimezone({ pbxId: pbxBlankId })).toBe('Asia/Manila');
    expect(getBusinessTimezone()).toBe('Asia/Manila');
  });

  it('resolves current-active tariff overrides using the controller site timezone', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));

    const enterpriseId = Number(db.prepare('SELECT id FROM enterprises ORDER BY id LIMIT 1').pluck().get());
    db.prepare("UPDATE enterprises SET timezone = 'Asia/Manila' WHERE id = ?").run(enterpriseId);

    const planId = Number(
      db
        .prepare("INSERT INTO tariff_plans (name, currency, is_default, local_calls_free, tax_percent) VALUES ('TZ Test Plan', 'PHP', 0, 1, 12)")
        .run().lastInsertRowid
    );
    const v2026Id = Number(
      db
        .prepare(
          "INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, effective_to, is_active, status) VALUES (?, 'FY2026', '2026-01-01', '2026-12-31', 1, 'published')"
        )
        .run(planId).lastInsertRowid
    );
    const v2027Id = Number(
      db
        .prepare(
          "INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, effective_to, is_active, status) VALUES (?, 'FY2027', '2027-01-01', NULL, 0, 'published')"
        )
        .run(planId).lastInsertRowid
    );

    const siteManilaId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'Manila TZ', 'TZ-MNL', 'Asia/Manila')")
        .run(enterpriseId).lastInsertRowid
    );
    const siteUtcId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'UTC TZ', 'TZ-LON', 'UTC')")
        .run(enterpriseId).lastInsertRowid
    );
    const pbxManilaId = Number(
      db
        .prepare("INSERT INTO pbx_systems (site_id, name, ip_address, system_id, default_tariff_plan_id) VALUES (?, 'PBX MNL', '10.9.1.1', 'SYS-MNL', ?)")
        .run(siteManilaId, planId).lastInsertRowid
    );
    const pbxUtcId = Number(
      db
        .prepare("INSERT INTO pbx_systems (site_id, name, ip_address, system_id, default_tariff_plan_id) VALUES (?, 'PBX UTC', '10.9.1.2', 'SYS-UTC', ?)")
        .run(siteUtcId, planId).lastInsertRowid
    );

    const manilaResolved = resolveEffectiveTariffForCall(
      { pbxId: pbxManilaId, callStartedAt: '2026-12-15T08:00:00Z' },
      { useCurrentActiveTariff: true }
    );
    const utcResolved = resolveEffectiveTariffForCall(
      { pbxId: pbxUtcId, callStartedAt: '2026-12-15T08:00:00Z' },
      { useCurrentActiveTariff: true }
    );

    expect(manilaResolved.rateVersionId).toBe(v2027Id);
    expect(manilaResolved.rateVersionName).toBe('FY2027');
    expect(utcResolved.rateVersionId).toBe(v2026Id);
    expect(utcResolved.rateVersionName).toBe('FY2026');

    // Enterprise-level helpers default to enterprise timezone (Asia/Manila -> 2027-01-01)
    expect(currentPublishedVersionIds()).toContain(v2027Id);
    expect(refreshActiveRateVersionForPlan(planId)).toBe(v2027Id);
  });
});
