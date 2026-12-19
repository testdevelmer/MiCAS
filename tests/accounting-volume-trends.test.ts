import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-volume-trends-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});

import { signToken, type UserRole } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';

let server: http.Server;
let base: string;
let periodId: number;
let deptA: number;
let deptB: number;

function makeUser(role: UserRole, username: string, departmentId: number | null = null) {
  const id = Number(
    db
      .prepare('INSERT INTO users (username, full_name, email, role, password_hash, department_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(username, username, `${username}@example.test`, role, '', departmentId).lastInsertRowid
  );
  const bearer = signToken({ id, username, fullName: username, role, departmentId, email: `${username}@example.test` });
  const request = (url: string) =>
    fetch(base + url, { headers: { Authorization: `Bearer ${bearer}` } });
  return { request };
}

let admin: ReturnType<typeof makeUser>;
let supervisorA: ReturnType<typeof makeUser>;

beforeAll(async () => {
  initSchema();
  seedInitialData({ cleanProduction: true });
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;

  const pbx = db.prepare('SELECT id, site_id FROM pbx_systems LIMIT 1').get() as { id: number; site_id: number };
  periodId = Number(
    db
      .prepare("INSERT INTO billing_periods (period_code, start_date, end_date) VALUES ('2026-08', '2026-08-01', '2026-08-31')")
      .run().lastInsertRowid
  );
  deptA = Number(db.prepare('INSERT INTO departments (name, site_id) VALUES (?, ?)').run('Sales', pbx.site_id).lastInsertRowid);
  deptB = Number(db.prepare('INSERT INTO departments (name, site_id) VALUES (?, ?)').run('Support', pbx.site_id).lastInsertRowid);

  const insertCall = db.prepare(`
    INSERT INTO logical_calls (
      correlation_key, pbx_id, site_id, department_id, started_at, ended_at,
      total_duration_sec, billable_duration_sec, direction, destination_type,
      outcome, billing_status, calling_party, called_party, extension_number,
      base_cost_centavos, subscriber_charge_centavos, tax_centavos, billing_period_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OUTBOUND', 'MOBILE', ?, ?, ?, '09171234567', ?, ?, ?, 0, ?)
  `);

  const samples: Array<[string, number, string, number, string, string, string | null, number, number]> = [
    ['c1', deptA, '2026-08-05T09:05:00Z', 120, 'ANSWERED', 'RATED', '1001', 500, 600],
    ['c2', deptA, '2026-08-05T09:15:00Z', 60, 'ANSWERED', 'RATED', '1001', 300, 360],
    ['c3', deptA, '2026-08-05T09:30:00Z', 0, 'NO_ANSWER', 'FREE', '1001', 0, 0],
    ['c4', deptA, '2026-08-05T09:45:00Z', 180, 'ANSWERED', 'RATED', '1002', 900, 1080],
    ['c5', deptA, '2026-08-06T14:10:00Z', 90, 'ANSWERED', 'RATED', '1002', 450, 540],
    ['c6', deptA, '2026-08-06T14:20:00Z', 60, 'ANSWERED', 'RATED', '1003', 300, 360],
    ['c7', deptB, '2026-08-06T15:00:00Z', 60, 'ANSWERED', 'RATED', '2001', 300, 360],
    ['c8', deptB, '2026-08-06T15:10:00Z', 60, 'ANSWERED', 'RATED', '2002', 300, 360],
    ['c9', deptB, '2026-08-06T15:20:00Z', 60, 'ANSWERED', 'RATED', '2003', 300, 360],
    ['c10', deptB, '2026-08-06T15:30:00Z', 60, 'ANSWERED', 'RATED', null, 300, 360],
  ];

  for (const [key, dept, started, dur, outcome, status, ext, cost, charge] of samples) {
    insertCall.run(key, pbx.id, pbx.site_id, dept, started, started, dur, dur, outcome, status, ext ?? 'trunk', ext, cost, charge, periodId);
  }

  admin = makeUser('Super Administrator', 'trend-admin');
  supervisorA = makeUser('Supervisor', 'trend-sup-a', deptA);
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('GET /api/v1/accounting/volume-trends', () => {
  it('aggregates 24 hourly buckets, peak hour, top 5 extensions, and Other rollup', async () => {
    const res = await admin.request(`/accounting/volume-trends?periodId=${periodId}`);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.hourly).toHaveLength(24);
    expect(body.summary.totalCalls).toBe(10);
    expect(body.summary.billableCalls).toBe(9);
    expect(body.summary.activeExtensions).toBe(7); // 1001, 1002, 1003, 2001, 2002, 2003, Unassigned
    expect(body.summary.peakHour).toBe(9);
    expect(body.summary.peakHourCalls).toBe(4);
    expect(body.summary.busiestExtension).toBe('1001');
    expect(body.summary.busiestExtensionCalls).toBe(3);

    expect(body.hourly[9].totalCalls).toBe(4);
    expect(body.hourly[9].billableCalls).toBe(3);
    expect(body.hourly[9].nonBillableCalls).toBe(1);
    expect(body.hourly[15].totalCalls).toBe(4);

    expect(body.topSeries).toHaveLength(6); // top 5 + Other
    expect(body.topSeries[5].extension).toBe('Other');
    expect(body.topSeries[5].totalCalls).toBe(2);
    expect(body.hourly[15].ext_other).toBe(2);
  });

  it('filters hourly series by selected extension while keeping extension list intact', async () => {
    const res = await admin.request(`/accounting/volume-trends?periodId=${periodId}&extension=1002`);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.filters.extension).toBe('1002');
    expect(body.summary.totalCalls).toBe(2);
    expect(body.hourly[9].totalCalls).toBe(1);
    expect(body.hourly[14].totalCalls).toBe(1);
    expect(body.extensions.length).toBe(7);
  });

  it('enforces department scoping and rejects cross-department queries and invalid params', async () => {
    const scopedRes = await supervisorA.request(`/accounting/volume-trends?periodId=${periodId}`);
    expect(scopedRes.status).toBe(200);
    const scopedBody = await scopedRes.json();
    expect(scopedBody.summary.totalCalls).toBe(6);
    expect(scopedBody.extensions.every((e: { departmentName: string }) => e.departmentName === 'Sales')).toBe(true);

    expect((await supervisorA.request(`/accounting/volume-trends?periodId=${periodId}&departmentId=${deptB}`)).status).toBe(403);
    expect((await admin.request('/accounting/volume-trends?periodId=abc')).status).toBe(400);
    expect((await admin.request(`/accounting/volume-trends?periodId=${periodId}&departmentId=invalid`)).status).toBe(400);
    expect((await admin.request(`/accounting/volume-trends?periodId=${periodId}&metric=cost`)).status).toBe(400);
  });

  it('computes exact billable vs non-billable durations and ranks extensions and peak hours by metric', async () => {
    const minRes = await admin.request(`/accounting/volume-trends?periodId=${periodId}&metric=minutes`);
    expect(minRes.status).toBe(200);
    const minBody = await minRes.json();

    expect(minBody.filters.metric).toBe('minutes');
    // At 09:00: 1001 has 120s+60s rated and 0s free, 1002 has 180s rated -> 360s billable, 0s non-billable.
    expect(minBody.hourly[9].billableDurationSec).toBe(360);
    expect(minBody.hourly[9].nonBillableDurationSec).toBe(0);
    // Busiest by duration is 1002 (180+90=270s) ahead of 1001 (180s).
    expect(minBody.summary.busiestExtension).toBe('1002');
    expect(minBody.summary.busiestExtensionValue).toBe(4.5);
    expect(minBody.extensions[0].extension).toBe('1002');

    const chargeRes = await admin.request(`/accounting/volume-trends?periodId=${periodId}&metric=charge`);
    expect(chargeRes.status).toBe(200);
    const chargeBody = await chargeRes.json();
    expect(chargeBody.filters.metric).toBe('charge');
    expect(chargeBody.summary.busiestExtension).toBe('1002');
    expect(chargeBody.summary.busiestExtensionValue).toBe(16.2); // 1080 + 540 centavos = PHP 16.20
    expect(chargeBody.hourly[9].billableChargeCentavos).toBe(2040);
    expect(chargeBody.hourly[9].nonBillableChargeCentavos).toBe(0);
    expect(chargeBody.summary.peakHour).toBe(9);
    expect(chargeBody.summary.peakHourValue).toBe(20.4);

    // Unassigned drilldown matches /calls?extensionNumber=Unassigned
    const callsRes = await admin.request(`/calls?billingPeriodId=${periodId}&extensionNumber=Unassigned`);
    expect(callsRes.status).toBe(200);
    const callsBody = await callsRes.json();
    expect(callsBody.total).toBe(1);
    expect(callsBody.items[0].correlation_key).toBe('c10');
  });
});
