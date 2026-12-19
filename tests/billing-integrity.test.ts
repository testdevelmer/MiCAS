import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-billing-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});
import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';

let server: http.Server;
let base: string;
let admin: string, supervisor: string;
let period: number, dept: number, site: number, pbx: number;

function operator(role: 'Super Administrator' | 'Supervisor', departmentId: number | null) {
  const id = Number(db.prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash) VALUES (?, ?, '', ?, ?, '')")
    .run(role, role, role, departmentId).lastInsertRowid);
  return signToken({ id, username: role, fullName: role, email: '', role, departmentId });
}

beforeAll(async () => {
  initSchema();
  seedInitialData({ cleanProduction: true });
  site = Number(db.prepare('SELECT id FROM sites').pluck().get());
  pbx = Number(db.prepare('SELECT id FROM pbx_systems').pluck().get());
  dept = Number(db.prepare("INSERT INTO departments (site_id,name) VALUES (?, 'Sales')").run(site).lastInsertRowid);
  db.exec('DELETE FROM billing_periods');
  period = Number(db.prepare("INSERT INTO billing_periods (period_code,start_date,end_date) VALUES ('2026-02','2026-02-01','2026-02-28')").run().lastInsertRowid);
  admin = operator('Super Administrator', null);
  supervisor = operator('Supervisor', dept);
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

beforeEach(() => { db.exec('SAVEPOINT fixture'); });
afterEach(() => { db.exec('ROLLBACK TO fixture; RELEASE fixture'); });
afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function request(path: string, body?: object, token = admin) {
  const res = await fetch(base + path, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
  });
  expect(res.status, path).toBe(200);
  return res.json();
}
function call(key: string, department: number | null = dept) {
  return Number(db.prepare(`INSERT INTO logical_calls (correlation_key, pbx_id, site_id, department_id, started_at, ended_at,
    total_duration_sec, billable_duration_sec, direction, destination_type, outcome, billing_status, calling_party,
    called_party, normalized_number, billing_period_id, base_cost_centavos, subscriber_charge_centavos, tax_centavos)
    VALUES (?, ?, ?, ?, '2026-02-10T08:00:00Z', '2026-02-10T08:01:00Z', 60, 60, 'OUTBOUND', 'MOBILE', 'ANSWERED',
    'RATED', '2010', 'T001', '09170000000', ?, 650, 780, 94)`).run(key, pbx, site, department, period).lastInsertRowid);
}
function adjustment(department: number | null, amount: number) {
  db.prepare("INSERT INTO billing_adjustments (department_id,billing_period_id,amount_centavos,reason,created_by) VALUES (?,?,?,'credit','admin')")
    .run(department, period, amount);
}

it('counts each call once across multiple cost centers and matches the itemized report', async () => {
  for (const code of ['Primary', 'Secondary']) {
    db.prepare('INSERT INTO cost_centers (code,name,department_id) VALUES (?,?,?)').run(code, code, dept);
  }
  call('first');
  call('same-price');
  adjustment(dept, -300);
  for (const token of [admin, supervisor]) {
    const bill = await request('/accounting/chargeback', undefined, token);
    const report = await request('/reports/preview', { reportType: 'detailed_calls' }, token);
    expect(bill.rows).toMatchObject([{ totalCalls: 2, billableCalls: 2, durationSec: 120, baseCostCentavos: 1300,
      subscriberChargeCentavos: 1560, taxCentavos: 188, totalDueCentavos: 1448, categories: [{ calls: 2 }] }]);
    expect(bill.totals.totalDueCentavos).toBe(report.reconciliation.totals.totalWithTaxCentavos - 300);
  }
});

it('accounts for unassigned calls once, keeps general credits separate and allows exact drill-down', async () => {
  call('assigned');
  const id = call('no-owner', null);
  adjustment(null, -250);
  const bill = await request('/accounting/chargeback');
  expect(bill.totals).toMatchObject({ totalCalls: 2, totalDueCentavos: 1498 });
  expect(bill.unallocatedAdjustmentCentavos).toBe(-250);
  const row = bill.rows.find((r: { departmentId: unknown }) => r.departmentId === 'unassigned');
  expect(row).toMatchObject({ totalDueCentavos: 874, categories: [{ calls: 1, callType: 'MOBILE' }] });
  const details = await request(`/calls?billingPeriodId=${period}&departmentId=${row.departmentId}`);
  expect(details.items).toMatchObject([{ id }]);
  const scoped = await request('/accounting/chargeback', undefined, supervisor);
  expect(scoped.rows).toMatchObject([{ departmentId: dept }]);
  expect(scoped.totals.totalDueCentavos).toBe(874);
  expect(scoped.adjustments).toEqual([]);
});

const proposal = () => ({ periodId: period, callType: 'MOBILE', newMarkupPct: 30 });
it.each(['historical', 'new price', 'private trunk', 'missing tariff'])('previews the exact markup result for %s without writing charges', async (scenario) => {
  call('projected');
  if (scenario === 'historical') db.exec("UPDATE rate_versions SET is_active = 0");
  if (scenario === 'new price') db.exec("UPDATE digit_patterns SET initial_charge_centavos = 1200, fixed_fee_centavos = 75, tax_percent = 8");
  if (scenario === 'missing tariff') db.exec("UPDATE rate_versions SET effective_from = '2026-03-01'");
  if (scenario === 'private trunk') {
    const group = db.prepare("INSERT INTO trunk_groups (pbx_id,group_code,name,trunk_type) VALUES (?,'P','Private','private')").run(pbx);
    db.prepare('UPDATE logical_calls SET trunk_group_id = ?').run(group.lastInsertRowid);
  }
  const preview = await request('/accounting/markup-preview', proposal());
  expect(preview.currentTotalCentavos).toBe(874);
  expect(db.prepare('SELECT COUNT(*) FROM call_charges').pluck().get()).toBe(0);
  expect(db.prepare('SELECT subscriber_charge_centavos FROM logical_calls').pluck().get()).toBe(780);
  await request('/accounting/apply-markup', proposal());
  const after = await request('/accounting/chargeback');
  expect(preview.projectedTotalCentavos).toBe(after.totals.totalDueCentavos);
  expect(preview.projectedTaxCentavos).toBe(after.totals.taxCentavos);
});

it.each(['departments', 'employees', 'cost-centers', 'trunk-groups'] as const)('prevents deletion of %s referenced by locked calls', async (kind) => {
  call('locked');
  const employee = db.prepare("INSERT INTO employees (employee_code,full_name,site_id) VALUES ('E','Owner',?)").run(site).lastInsertRowid;
  const center = db.prepare("INSERT INTO cost_centers (code,name) VALUES ('CC','Center')").run().lastInsertRowid;
  const trunk = db.prepare("INSERT INTO trunk_groups (pbx_id,group_code,name) VALUES (?,'G','Group')").run(pbx).lastInsertRowid;
  const ids = { departments: dept, employees: employee, 'cost-centers': center, 'trunk-groups': trunk };
  db.prepare('UPDATE logical_calls SET employee_id=?, cost_center_id=?, trunk_group_id=?, billing_period_id=NULL').run(employee, center, trunk);
  db.exec("UPDATE billing_periods SET status='locked'");
  const response = await fetch(base + '/organization/' + kind + '/' + ids[kind], { method: 'DELETE', headers: { Authorization: 'Bearer ' + admin } });
  expect(response.status).toBe(409);
  expect(db.prepare('SELECT department_id, employee_id, cost_center_id, trunk_group_id FROM logical_calls').get())
    .toEqual({ department_id: dept, employee_id: employee, cost_center_id: center, trunk_group_id: trunk });
});

it('preserves locked adjustments when their department or its parent site would be deleted', async () => {
  const second = db.prepare("INSERT INTO sites (enterprise_id, name, site_code) SELECT enterprise_id,'Branch','BR' FROM sites LIMIT 1").run().lastInsertRowid;
  db.prepare('UPDATE departments SET site_id = ?').run(second);
  adjustment(dept, -250);
  db.exec("UPDATE billing_periods SET status='locked'");
  for (const url of ['sites/' + second, 'departments/' + dept]) {
    const response = await fetch(base + '/organization/' + url, { method: 'DELETE', headers: { Authorization: 'Bearer ' + admin } });
    expect(response.status).toBe(409);
  }
  expect(db.prepare('SELECT department_id FROM billing_adjustments').pluck().get()).toBe(dept);
});

it('retains open credits on site deletion and protects calls linked to a lock outside their date', async () => {
  const second = db.prepare("INSERT INTO sites (enterprise_id, name, site_code) SELECT enterprise_id,'Branch','BR' FROM sites LIMIT 1").run().lastInsertRowid;
  db.prepare('UPDATE departments SET site_id = ?').run(second);
  adjustment(dept, -250);
  const remove = () => fetch(base + '/organization/sites/' + second, { method: 'DELETE', headers: { Authorization: 'Bearer ' + admin } });
  call('cross-site');
  db.exec("UPDATE logical_calls SET started_at='2026-01-31T23:59:00Z'; UPDATE billing_periods SET status='locked'; UPDATE billing_adjustments SET department_id=NULL");
  expect((await remove()).status).toBe(409);
  db.exec("UPDATE billing_periods SET status='open'");
  db.prepare('UPDATE billing_adjustments SET department_id=?').run(dept);
  expect((await remove()).status).toBe(200);
  expect((await request('/accounting/chargeback')).totals.totalDueCentavos).toBe(624);
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('scopes the tariff impact preview to the department before estimating changes', async () => {
  call('sales');
  call('unassigned', null);
  const draft = {
    tariffPlanId: db.prepare('SELECT default_tariff_plan_id FROM pbx_systems').pluck().get(),
    effectiveFrom: '2026-02-01',
    patterns: [{ rateName: 'Mobile', callType: 'MOBILE', pattern: '^09', initialChargeCentavos: 500,
      initialIntervalSec: 60, subsequentChargeCentavos: 500, subsequentIntervalSec: 60 }],
  };
  expect((await request('/tariffs/impact-preview', draft)).changedCalls).toBe(2);
  expect((await request('/tariffs/impact-preview', draft, supervisor)).changedCalls).toBe(1);
});
