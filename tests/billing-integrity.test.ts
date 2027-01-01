import express from 'express';
import { fmtPhpCentavos } from '../src/lib/charge.ts';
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
import { currentPublishedVersionIds, resolvePublishedRateVersionForDate } from '../src/server/smdr/tariffs.ts';
import { ingestRawSmdrLine } from '../src/server/smdr/collector.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';

let server: http.Server;
let base: string;
let admin: string, supervisor: string;
let period: number, dept: number, site: number, pbx: number;

function operator(role: 'Super Administrator' | 'Supervisor', departmentId: number | null) {
  const id = Number(db.prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash) VALUES (?, ?, '', ?, ?, '')")
    .run(role, role, role, departmentId).lastInsertRowid);
  return signToken({ id, username: role, fullName: role, email: '', role, departmentId });
}

const testToday = new Date('2026-04-01T12:00:00Z');

beforeAll(async () => {
  vi.setSystemTime(testToday);
  initSchema();
  seedInitialData();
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

beforeEach(() => {
  vi.setSystemTime(testToday);
  db.exec('SAVEPOINT fixture');
});
afterEach(() => { db.exec('ROLLBACK TO fixture; RELEASE fixture'); });
afterAll(async () => {
  vi.useRealTimers();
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

it('refreshes dashboard comparisons in the same department and site across a month boundary', async () => {
  const setDate = db.prepare('UPDATE logical_calls SET started_at=? WHERE id=?');
  setDate.run('2026-03-31T23:59:59Z', call('yesterday'));
  setDate.run('2026-03-31T09:00:00Z', call('other department', null));
  setDate.run('2026-04-01T00:00:00Z', call('today'));
  db.prepare("UPDATE logical_calls SET outcome='UNANSWERED' WHERE correlation_key='today'").run();
  const other = db.prepare("INSERT INTO sites (enterprise_id,name,site_code) VALUES (1,'Other','OTHER')").run();
  db.prepare("UPDATE logical_calls SET site_id=?, started_at='2026-03-31T10:00:00Z' WHERE id=?")
    .run(other.lastInsertRowid, call('other site'));
  const url = '/dashboard/summary?window=today&siteId=' + site;
  const first = await request(url, undefined, supervisor);
  expect(first.comparison.previous).toEqual({
    startDate: '2026-03-31', endDate: '2026-03-31',
    totals: { calls: 1, carrierCost: 650, internalCharges: 780, unanswered: 0 },
  });
  expect(first.comparison.current.totals).toMatchObject({ calls: 1, unanswered: 1 });
  setDate.run('2026-04-01T01:00:00Z', call('another'));
  const next = await request(url, undefined, supervisor);
  expect(next.comparison.current.totals).toEqual({ calls: 2, carrierCost: 1300, internalCharges: 1560, unanswered: 1 });
  expect(next.comparison.current.totals.calls).toBe(next.kpis.totalCalls);
  expect(next.comparison.previous).toEqual(first.comparison.previous);
  expect((await request(url)).comparison.previous.totals.calls).toBe(2);
  expect((await request('/dashboard/summary')).comparison).toBeNull();
});

it('returns the same enterprise calendar used to select the active tariff at midnight', async () => {
  vi.setSystemTime(new Date('2026-03-31T16:00:00Z'));
  db.exec("UPDATE enterprises SET timezone = 'Asia/Manila'");
  db.exec("UPDATE rate_versions SET effective_from = '2026-04-01'");
  const result = await request('/tariffs');
  expect(result.calendar).toEqual({ asOf: '2026-04-01', timeZone: 'Asia/Manila' });
  expect(result.versions.some((version: { is_active: number }) => version.is_active)).toBe(true);
});

const proposal = () => ({ periodId: period, callType: 'MOBILE', newMarkupPct: 30 });
it.each(['historical', 'new price', 'private trunk', 'missing tariff'])('previews the exact markup result for %s without writing charges', async (scenario) => {
  call('projected');
  if (scenario === 'historical') db.exec("UPDATE rate_versions SET effective_to='2026-02-28'");
  if (scenario === 'new price') db.exec("UPDATE digit_patterns SET initial_charge_centavos = 1200, fixed_fee_centavos = 75, tax_percent = 8");
  if (scenario === 'missing tariff') db.exec("UPDATE rate_versions SET effective_from = '2026-03-01'");
  if (scenario === 'private trunk') {
    const group = db.prepare("INSERT INTO trunk_groups (pbx_id,group_code,name,trunk_type) VALUES (?,'P','Private','private')").run(pbx);
    db.prepare('UPDATE logical_calls SET trunk_group_id = ?').run(group.lastInsertRowid);
  }
  const preview = await request('/accounting/markup-preview', proposal());
  expect(preview.currentTotalCentavos).toBe(874);
  if (scenario === 'historical') expect(preview.projectedTotalCentavos).toBe(874);
  expect(db.prepare('SELECT COUNT(*) FROM call_charges').pluck().get()).toBe(0);
  expect(db.prepare('SELECT subscriber_charge_centavos FROM logical_calls').pluck().get()).toBe(780);
  await request('/accounting/apply-markup', proposal());
  const after = await request('/accounting/chargeback');
  expect(preview.projectedTotalCentavos).toBe(after.totals.totalDueCentavos);
  expect(preview.projectedTaxCentavos).toBe(after.totals.taxCentavos);
});

it.each(['new call', 'changed price', 'trunk remapped', 'percentage', 'period', 'missing period'])(
  'keeps reviewed markup atomic after a change to %s', async scenario => {
    call('reviewed');
    const group = db.prepare("INSERT INTO trunk_groups (pbx_id,group_code,name,trunk_type) VALUES (?,'PUB','Carrier','sip')").run(pbx);
    db.prepare('UPDATE logical_calls SET trunk_group_id=?').run(group.lastInsertRowid);
    const preview = await request('/accounting/markup-preview', proposal());
    const body: Record<string, unknown> = { ...proposal(), expectedRulesRevision: preview.rulesRevision };
    if (scenario === 'new call') call('late');
    if (scenario === 'changed price') db.exec('UPDATE logical_calls SET subscriber_charge_centavos=990');
    if (scenario === 'trunk remapped') db.exec("UPDATE trunk_groups SET trunk_type='private'");
    if (scenario === 'percentage') body.newMarkupPct = 50;
    if (scenario === 'period') body.periodId = marchPeriod();
    if (scenario === 'missing period') delete body.periodId;
    const rates = () => db.prepare('SELECT id, subscriber_markup_pct FROM digit_patterns ORDER BY id').all();
    const before = rates();
    const result = await fetch(base + '/accounting/apply-markup', {
      method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(result.status).toBe(scenario === 'missing period' ? 400 : 409);
    expect(rates()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) FROM call_charges').pluck().get()).toBe(0);
  }
);

it('rejects a bulk markup when a reviewed active rule has since changed', async () => {
  call('stale markup');
  const preview = await request('/accounting/markup-preview', proposal());
  db.exec("UPDATE digit_patterns SET subscriber_markup_pct=45 WHERE call_type='MOBILE'");
  const apply = await fetch(base + '/accounting/apply-markup', {
    method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...proposal(), expectedRulesRevision: preview.rulesRevision }),
  });
  expect(apply.status).toBe(409);
  expect(db.prepare("SELECT DISTINCT subscriber_markup_pct FROM digit_patterns WHERE call_type='MOBILE'").pluck().all()).toEqual([45]);
  expect(db.prepare('SELECT COUNT(*) FROM call_charges').pluck().get()).toBe(0);
  const next = await request('/accounting/markup-preview', proposal());
  expect(next.rulesRevision).not.toBe(preview.rulesRevision);
  const result = await request('/accounting/apply-markup', { ...proposal(), expectedRulesRevision: next.rulesRevision });
  expect(result.patternsUpdated).toBe(next.rulesToChange);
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

it('rejects stale site removal even when employee counts stay equal', async () => {
  const branch = Number(db.prepare("INSERT INTO sites (enterprise_id, name, site_code) SELECT enterprise_id,'Branch','BR' FROM sites LIMIT 1").run().lastInsertRowid);
  db.prepare('UPDATE departments SET site_id=? WHERE id=?').run(branch, dept);
  const add = db.prepare('INSERT INTO employees (employee_code,full_name,site_id,department_id) VALUES (?,?,?,?)');
  add.run('A', 'Inherited', null, dept);
  add.run('B', 'Other site', site, dept);
  add.run('C', 'Direct', branch, null);
  const review = async () => (await request('/organization')).sites.find((row: { id: number }) => row.id === branch).removal;
  const remove = (expectedRevision: string) => fetch(base + '/organization/sites/' + branch, {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision }),
  });
  const before = await review();
  expect(before).toMatchObject({ departmentCount: 1, employeeCount: 2 });
  db.prepare("UPDATE employees SET site_id=? WHERE employee_code='A'").run(site);
  db.prepare("UPDATE employees SET site_id=NULL WHERE employee_code='B'").run();
  expect((await remove(before.revision)).status).toBe(409);
  const latest = await review();
  expect(latest.employeeCount).toBe(2);
  expect(latest.revision).not.toBe(before.revision);
  expect((await remove(latest.revision)).status).toBe(200);
  expect(db.prepare("SELECT employee_code FROM employees WHERE employee_code IN ('A','B','C')").pluck().all()).toEqual(['A']);
  expect(db.pragma('foreign_key_check')).toEqual([]);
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

function proposedVersion(effectiveFrom: string) {
  return {
    tariffPlanId: db.prepare('SELECT default_tariff_plan_id FROM pbx_systems').pluck().get(),
    effectiveFrom,
    patterns: [{ rateName: 'New mobile', callType: 'MOBILE', pattern: '^09', initialChargeCentavos: 500,
      initialIntervalSec: 60, subsequentChargeCentavos: 500, subsequentIntervalSec: 60, subscriberMarkupPct: 0, taxPercent: 0 }],
  };
}

async function saveVersion(payload: object) {
  const response = await fetch(base + '/tariffs/versions', {
    method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  expect(response.status).toBe(201);
  return response.json();
}

it('protects a reviewed draft from competing creates, edits and publication', async () => {
  call('competing');
  const draft = { ...proposedVersion('2026-02-01'), status: 'draft', expectedDraftRevision: null };
  const saved = await saveVersion(draft);
  const revision = async () => (await request('/tariffs')).versions.find((v: {id: number}) => v.id === saved.versionId).draftRevision;
  const original = await revision();
  const conflict = async (path: string, body: object) => {
    const res = await fetch(base + '/tariffs/versions' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(409);
  };
  await conflict('', { ...draft, note: 'Another user' });
  expect(original).toBeTruthy();
  const edit = { ...draft, expectedDraftRevision: original };
  const update = await saveVersion({ ...edit, patterns: [{ ...draft.patterns[0], initialChargeCentavos: 925 }] });
  expect(update.versionId).toBe(saved.versionId);
  const updated = await revision();
  expect(updated).not.toBe(original);
  await conflict('', edit);
  await conflict('/' + saved.versionId + '/publish', { expectedDraftRevision: original });
  expect(db.prepare('SELECT COUNT(*) FROM call_charges').pluck().get()).toBe(0);
  await request('/tariffs/versions/' + saved.versionId + '/publish', { expectedDraftRevision: updated });
  expect(db.prepare('SELECT subscriber_charge_centavos FROM logical_calls').pluck().get()).toBe(925);
  await conflict('', { ...edit, expectedDraftRevision: updated });
});

it('saves a fresh publishable draft after an earlier draft was superseded on the same date', async () => {
  const plan = proposedVersion('2026-02-01');
  const prior = await saveVersion({ ...plan, status: 'draft' });
  await saveVersion(plan);
  const next = await saveVersion({ ...plan, status: 'draft', expectedDraftRevision: null });
  expect(next.versionId).not.toBe(prior.versionId);
  await request('/tariffs/versions/' + next.versionId + '/publish', {});
});

it('separates private trunk credits from tariff edits and reconciles their combined impact by department', async () => {
  const version = proposedVersion('2026-02-01');
  const group = db.prepare("INSERT INTO trunk_groups (pbx_id,group_code,name,trunk_type) VALUES (?,'P','Private','private')").run(pbx);
  call('private');
  call('outside department', null);
  db.prepare('UPDATE logical_calls SET trunk_group_id = ?').run(group.lastInsertRowid);
  call('public');
  const scoped = await request('/tariffs/impact-preview', version, supervisor);
  expect(scoped).toMatchObject({ changedCalls: 1, deltaTotalCentavos: -374, privateCallsCredited: 1, privateCreditCentavos: 874 });
  const preview = await request('/tariffs/impact-preview', version);
  expect(preview).toMatchObject({ changedCalls: 1, privateCallsCredited: 2, privateCreditCentavos: 1748 });
  const before = (await request('/accounting/chargeback')).totals.totalDueCentavos;
  await saveVersion(version);
  const after = (await request('/accounting/chargeback')).totals.totalDueCentavos;
  expect(after - before).toBe(preview.deltaTotalCentavos - preview.privateCreditCentavos);
});

it('keeps a same-date draft separate from published rules and existing charge links until publication', async () => {
  const callId = call('draft');
  const proposal = proposedVersion('2026-01-01');
  const rule = db.prepare(`SELECT dp.id, rv.id AS version FROM digit_patterns dp JOIN rate_versions rv ON rv.id = dp.rate_version_id
    WHERE rv.tariff_plan_id = ? AND dp.call_type = 'MOBILE'`).get(proposal.tariffPlanId) as { id: number; version: number };
  db.prepare("INSERT INTO call_charges (logical_call_id, rate_version_id, digit_pattern_id, trace_json) VALUES (?, ?, ?, '{}')")
    .run(callId, rule.version, rule.id);
  const draft = await saveVersion({ ...proposal, status: 'draft' });
  expect(draft.versionId).not.toBe(rule.version);
  expect(db.prepare('SELECT status FROM rate_versions WHERE id=?').pluck().get(rule.version)).toBe('published');
  expect((await saveVersion({ ...proposal, status: 'draft' })).versionId).toBe(draft.versionId);
  expect(db.prepare('SELECT subscriber_charge_centavos FROM logical_calls').pluck().get()).toBe(780);
  await request('/tariffs/versions/' + draft.versionId + '/publish', {});
  expect(db.prepare('SELECT subscriber_charge_centavos FROM logical_calls').pluck().get()).toBe(500);
  expect(db.prepare('SELECT digit_pattern_id FROM call_charges ORDER BY id LIMIT 1').pluck().get()).toBe(rule.id);
});

it('includes unrated calls in the tariff estimate and leaves charges outside the effective dates alone', async () => {
  call('in-range');
  const later = call('outside');
  db.exec("UPDATE logical_calls SET billing_status='UNRATED', subscriber_charge_centavos=0, tax_centavos=0, base_cost_centavos=0");
  db.prepare("UPDATE logical_calls SET started_at='2026-02-27T11:00:00Z' WHERE id=?").run(later);
  const version = { ...proposedVersion('2026-02-01'), effectiveTo: '2026-02-15' };
  expect(await request('/tariffs/impact-preview', version)).toMatchObject({ changedCalls: 1, deltaTotalCentavos: 500 });
  expect((await saveVersion(version)).rerated).toBe(1);
  expect(db.prepare('SELECT billing_status FROM logical_calls WHERE id=?').pluck().get(later)).toBe('UNRATED');
  expect((await request('/accounting/chargeback')).totals.totalDueCentavos).toBe(500);
});

it('switches the catalog and markup target when a scheduled version starts, without a restart', async () => {
  vi.setSystemTime(new Date('2026-02-09T12:00:00Z'));
  try {
    const plan = proposedVersion('2026-02-10');
    const next = await saveVersion(plan);
    const activeId = async () => (await request('/tariffs')).versions.find(
      (v: { tariff_plan_id: number; is_active: number }) => v.tariff_plan_id === plan.tariffPlanId && v.is_active
    )?.id;
    const previous = await activeId();
    expect(previous).not.toBe(next.versionId);
    vi.setSystemTime(new Date('2026-02-10T00:01:00Z'));
    expect(await activeId()).toBe(next.versionId);
    call('scheduled');
    const preview = await request('/accounting/markup-preview', proposal());
    expect(preview.projectedTotalCentavos).toBe(650);
    await request('/accounting/apply-markup', proposal());
    expect(db.prepare('SELECT subscriber_charge_centavos FROM logical_calls').pluck().get()).toBe(650);
    expect(db.prepare("SELECT subscriber_markup_pct FROM digit_patterns WHERE rate_version_id=? AND call_type='MOBILE'").pluck().get(previous)).toBe(20);
  } finally {
    vi.useRealTimers();
  }
});

it('rejects a stale draft or repeated publication without generating more charges', async () => {
  call('newer');
  const plan = proposedVersion('2026-02-01');
  const stale = await saveVersion({ ...plan, status: 'draft' });
  const published = await saveVersion(plan);
  for (const id of [stale.versionId, published.versionId]) {
    const res = await fetch(base + '/tariffs/versions/' + id + '/publish', {
      method: 'POST', headers: { Authorization: 'Bearer ' + admin },
    });
    expect(res.status).toBe(409);
  }
  expect(db.prepare('SELECT rate_version_id FROM call_charges').all()).toEqual([{ rate_version_id: published.versionId }]);
});

it('excludes locked calls from projected changes and leaves them unchanged during a later markup update', async () => {
  call('locked-legacy');
  db.exec("UPDATE logical_calls SET started_at='2026-01-31T23:59:59Z'");
  db.exec("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2026-01','2026-01-01','2026-01-31','locked')");
  const preview = await request('/accounting/markup-preview', proposal());
  expect(preview).toMatchObject({ currentTotalCentavos: 874, projectedTotalCentavos: 874 });
  expect((await request('/accounting/apply-markup', proposal())).rerated).toBe(0);
  expect(db.prepare('SELECT COUNT(*) FROM call_charges').pluck().get()).toBe(0);
});

function marchPeriod() {
  return Number(db.prepare("INSERT INTO billing_periods (period_code,start_date,end_date) VALUES ('2026-03','2026-03-01','2026-03-31')").run().lastInsertRowid);
}

function chargedIds() {
  return db.prepare('SELECT logical_call_id FROM call_charges ORDER BY logical_call_id').pluck().all();
}

async function rejected(path: string, body: object, status: number) {
  const res = await fetch(base + path, {
    headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    method: 'POST', body: JSON.stringify(body),
  });
  expect(res.status, JSON.stringify(body)).toBe(status);
}

it('re-rates only the selected period, including its unassigned month-end calls', async () => {
  const feb = call('feb');
  const unassigned = call('unassigned');
  db.prepare("UPDATE logical_calls SET started_at='2026-02-28T23:59:59Z', billing_period_id=NULL WHERE id=?").run(unassigned);
  db.prepare("UPDATE logical_calls SET started_at='2026-03-01T00:00:00Z', billing_period_id=? WHERE id=?").run(marchPeriod(), call('mar'));
  expect(await request('/rating/rerate', { periodId: period })).toMatchObject({ rerated: 2 });
  expect(chargedIds()).toEqual([feb, unassigned]);
  expect(db.prepare("SELECT details FROM audit_logs WHERE action='RERATE_CALLS' ORDER BY id DESC LIMIT 1").pluck().get()).toContain('2026-02');
});

it('confines current-rate overrides to the requested inclusive dates', async () => {
  call('before');
  const target = call('end');
  db.prepare("UPDATE logical_calls SET started_at='2026-02-28T23:59:59.999Z' WHERE id=?").run(target);
  db.prepare("UPDATE logical_calls SET started_at='2026-03-01T00:00:00Z', billing_period_id=NULL WHERE id=?").run(call('after'));
  await request('/rating/rerate', {
    startDate: '2026-02-11', endDate: '2026-02-28', useCurrentActiveTariff: true, overrideReason: 'Approved correction',
  });
  expect(chargedIds()).toEqual([target]);
  expect(db.prepare("SELECT details FROM audit_logs WHERE action='RERATE_CALLS_OVERRIDE' ORDER BY id DESC LIMIT 1").pluck().get()).toContain('2026-02-11');
});

it('intersects selected calls with the unrated filter', async () => {
  const rated = call('rated');
  const selected = call('selected');
  call('other');
  db.prepare("UPDATE logical_calls SET billing_status='UNRATED' WHERE id<>?").run(rated);
  await request('/rating/rerate', { callIds: [rated, selected], onlyUnrated: true });
  expect(chargedIds()).toEqual([selected]);
});

it('rejects invalid re-rating scopes without adding charges and preserves explicit global sync', async () => {
  const id = call('guard');
  for (const body of [
    { callIds: [] }, { callId: id }, { startDate: '2026-02-01' }, { endDate: '2026-02-28' },
    { startDate: '2026-02-29', endDate: '2026-03-01' }, { startDate: '2026-02-20', endDate: '2026-02-10' },
  ]) await rejected('/rating/rerate', body, 400);
  await rejected('/rating/rerate', { periodId: 999999 }, 404);
  db.exec("UPDATE billing_periods SET status='locked'");
  await rejected('/rating/rerate', { periodId: period }, 409);
  expect(chargedIds()).toEqual([]);
  db.exec("UPDATE billing_periods SET status='open'");
  await request('/rating/rerate', {});
  expect(chargedIds()).toEqual([id]);
});

function captureLeg(fields: Record<string, string> = {}) {
  return ingestRawSmdrLine(pbx, encodeFixedWidthRecord('mivb_level2_207', {
    date: '02/28', start_time: '11:59:00P', duration: '0000:01:30', calling_party: '1001',
    dialed_digits: '09175550199', completion_status: 'A', called_party: 'T001', transfer_flag: 'T',
    call_identifier: 'A0010042', ...fields,
  }), 'import', { importYear: 2026, receivedAt: testToday, skipSpoolWrite: true });
}

function legacyOverlap() {
  db.exec("INSERT INTO billing_periods (period_code,start_date,end_date,status) VALUES ('legacy','2026-02-28','2026-03-02','locked')");
}

it('holds imports covered by a legacy lock even when an open month also matches', () => {
  legacyOverlap();
  expect(captureLeg()).toMatchObject({ parseStatus: 'quarantined', errorMessage: expect.stringContaining('legacy') });
  expect(chargedIds()).toEqual([]);
});

it('prevents opening or locking overlapping periods and leaves unassigned calls intact', async () => {
  legacyOverlap();
  call('unassigned');
  db.exec("UPDATE logical_calls SET started_at='2026-03-01T00:00:00Z', billing_period_id=NULL");
  await rejected('/accounting/periods', { periodCode: '2026-03' }, 409);
  await rejected('/accounting/periods/' + period + '/lock', {}, 409);
  expect(db.prepare('SELECT billing_period_id FROM logical_calls').pluck().get()).toBeNull();
});

it('retains the charged trunk leg when re-rating a transfer across two months', async () => {
  const march = marchPeriod();
  const first = captureLeg({ called_party: '1002', dialed_digits: '1002' });
  const trunk = captureLeg({ date: '03/01', start_time: '12:01:00A', calling_party: '1002', duration: '0000:05:15' });
  expect(first.parseStatus).toBe('parsed');
  expect(trunk.logicalCallId).toBe(first.logicalCallId);
  const path = '/calls/' + first.logicalCallId;
  const before = await request(path);
  expect(before.legs).toHaveLength(2);
  expect(before.timeline.chargeLegId).toBe(before.legs[1].id);
  expect((await request('/rating/rerate', { periodId: march })).rerated).toBe(0);
  expect((await request('/rating/rerate', { periodId: period })).rerated).toBe(1);
  const after = await request(path);
  expect(after.timeline.chargeLegId).toBe(before.timeline.chargeLegId);
  expect(after.charges[0].computed_trace.sourceRawRecordId).toBe(trunk.rawRecordId);
  expect(after.call.subscriber_charge_centavos).toBe(before.call.subscriber_charge_centavos);
  expect(after.call.dialed_digits).toBe('09175550199');
});

it.each(['chronological', 'reverse'])('uses the call start tariff across midnight in %s order', async (order) => {
  marchPeriod();
  db.exec(`
    INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, is_active)
      SELECT id, 'March rate', '2026-03-01', 1 FROM tariff_plans;
    INSERT INTO digit_patterns (rate_version_id, rate_name, call_type, pattern, initial_charge_centavos, subsequent_charge_centavos)
      SELECT id, 'March mobile', 'MOBILE', '^09', 2200, 2200 FROM rate_versions WHERE version_name='March rate';
  `);
  const internal = () => captureLeg({ called_party: '1002', dialed_digits: '1002' });
  const external = () => captureLeg({ date: '03/01', start_time: '12:01:00A', calling_party: '1002', duration: '0000:05:15' });
  if (order === 'chronological') internal();
  const trunk = external();
  if (order === 'reverse') internal();
  const path = '/calls/' + trunk.logicalCallId;
  const before = await request(path);
  expect(before.legs).toHaveLength(2);
  expect(before.call.billing_period_id).toBe(period);
  expect(before.charges[0].computed_trace.sourceRawRecordId).toBe(trunk.rawRecordId);
  expect(before.charges[0].rate_version_effective_from).toBe('2026-01-01');
  expect(before.call.base_cost_centavos).toBe(6 * 650);
  await request('/rating/rerate', { periodId: period });
  const after = await request(path);
  expect(after.call.base_cost_centavos).toBe(before.call.base_cost_centavos);
  expect(after.timeline.chargeLegId).toBe(after.legs[1].id);
});

it('keeps internal transfer time out of billed minutes and preserves short calls in trend tooltips', async () => {
  call('transfer');
  db.exec("UPDATE logical_calls SET total_duration_sec = 61, billable_duration_sec = 37, extension_number = '2010'");
  const trends = await request(`/accounting/volume-trends?periodId=${period}&metric=minutes`);
  const statement = await request(`/accounting/chargeback?periodId=${period}`);
  for (const row of [trends.summary, trends.hourly[8], trends.extensions[0]]) {
    expect(row.billableDurationSec).toBe(statement.totals.durationSec);
    expect(row.nonBillableDurationSec).toBe(24);
    expect(row.totalDurationSec).toBe(61);
  }
  expect(trends.summary.peakHourValue * 60).toBeCloseTo(61);
  expect(trends.hourly[8].ext_0_min * 60).toBeCloseTo(61);
  db.exec('UPDATE logical_calls SET total_duration_sec = 2, billable_duration_sec = 2');
  const short = await request(`/accounting/volume-trends?periodId=${period}&metric=minutes`);
  expect(short.extensions[0].durationMinutes * 60).toBeCloseTo(2);
  expect(short.hourly[8].billableDurationMinutes * 60).toBeCloseTo(2);
});

it('keeps recorded extensions separate from inferred parties in accounting drill-downs', async () => {
  const recorded = call('recorded');
  db.prepare("UPDATE logical_calls SET extension_number = '2010' WHERE id = ?").run(recorded);
  call('fallback');
  call('system');
  db.exec("UPDATE logical_calls SET calling_party = 'T001' WHERE correlation_key = 'system'");
  const trends = await request(`/accounting/volume-trends?periodId=${period}&extension=2010`);
  const items = await request(`/calls?billingPeriodId=${period}&extensionNumber=2010&extensionSource=recorded`);
  expect(items.total).toBe(trends.summary.totalCalls);
  expect(items.items.map((r: { id: number }) => r.id)).toEqual([recorded]);
  expect((await request('/calls?extensionNumber=2010')).total).toBe(2);
  expect((await request('/calls?extensionNumber=Unassigned')).total).toBe(2);
  expect((await request('/calls?extensionNumber=')).total).toBe(1);
});

it('rejects adjustments that are zero or contain fractional centavos while accepting credits', async () => {
  const post = (amountPhp: number) => fetch(base + '/accounting/adjustments', {
    method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ billingPeriodId: period, departmentId: dept, amountPhp, reason: 'Test credit' }),
  });
  for (const amount of [0, -0.001, 5.125]) expect((await post(amount)).status).toBe(400);
  expect((await post(-1.15)).status).toBe(201);
  expect(db.prepare('SELECT amount_centavos FROM billing_adjustments').all()).toEqual([{ amount_centavos: -115 }]);
});

it('posts a retried adjustment once, even after locking, and rejects a changed payload', async () => {
  const body = { billingPeriodId: period, departmentId: dept, amountPhp: -1.15, reason: 'Test credit',
    requestKey: 'ab'.repeat(16) };
  const post = (changes = {}) => fetch(base + '/accounting/adjustments', {
    method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, ...changes }),
  });
  const responses = await Promise.all([post(), post()]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 201]);
  const [first, second] = await Promise.all(responses.map(r => r.json()));
  expect(first.id).toBe(second.id);
  expect((await post({ amountPhp: 1.15 })).status).toBe(409);
  expect((await post({ departmentId: null })).status).toBe(409);
  expect((await post({ reason: 'New credit' })).status).toBe(409);
  expect((await post({ requestKey: '' })).status).toBe(400);
  const bill = await request('/accounting/chargeback?periodId=' + period);
  expect(bill.adjustments).toHaveLength(1);
  expect(bill.adjustments[0]).not.toHaveProperty('request_key');
  expect(db.prepare("SELECT count(*) FROM audit_logs WHERE action = 'CREATE_ADJUSTMENT'").pluck().get()).toBe(1);
  expect((await post({ requestKey: 'cd'.repeat(16) })).status).toBe(201);
  db.prepare("UPDATE billing_periods SET status = 'locked' WHERE id = ?").run(period);
  expect(await (await post()).json()).toEqual({ id: first.id, replayed: true });
  expect((await post({ requestKey: 'ef'.repeat(16) })).status).toBe(409);
  expect(db.prepare('SELECT SUM(amount_centavos) FROM billing_adjustments').pluck().get()).toBe(-230);
});

it('indexes the adjustment lookup used for each department in a billing period', () => {
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT SUM(amount_centavos) FROM billing_adjustments
    WHERE billing_period_id = ? AND department_id = ?`).all(period, dept);
  expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining('idx_adjustments_period_department') }));
});

it('includes carrier reconciliation in accounting audit lists and CSV with literal search text', async () => {
  const insert = db.prepare("INSERT INTO audit_logs (username, action, entity_type, details) VALUES ('operator', ?, ?, ?)");
  insert.run('UPLOAD_CARRIER_INVOICE', 'carrier_invoices', 'Batch_3 20%');
  insert.run('RESOLVE_RECONCILIATION_ITEM', 'carrier_reconciliation_items', 'Batch_3 20%');
  insert.run('CREATE_ADJUSTMENT', 'billing_adjustments', 'BatchX3 200');
  const query = '?category=accounting&search=' + encodeURIComponent('Batch_3 20%');
  const results = await request('/audit-logs' + query);
  expect(results.items.map((item: { action: string }) => item.action).sort())
    .toEqual(['RESOLVE_RECONCILIATION_ITEM', 'UPLOAD_CARRIER_INVOICE']);
  const headers = { Authorization: 'Bearer ' + admin };
  const csv = await fetch(base + '/audit-logs/export' + query, { headers }).then(res => res.text());
  expect(csv).toContain('RESOLVE_RECONCILIATION_ITEM');
  expect(csv).toContain('UPLOAD_CARRIER_INVOICE');
  expect(csv).not.toContain('BatchX3');
  for (const path of ['/audit-logs', '/audit-logs/export']) {
    const invalid = await fetch(base + path + '?startDate=2026-02-28&endDate=2026-02-01', { headers });
    expect(invalid.status).toBe(400);
  }
});

it.each(['period', 'date'])('keeps locked call attribution consistent after a backdated assignment (%s lock)', async (lock) => {
  const id = call('history');
  const newer = db.prepare("INSERT INTO departments (site_id,name) VALUES (?, 'Engineering')").run(site).lastInsertRowid;
  const employee = db.prepare('INSERT INTO employees (employee_code,full_name,department_id,site_id) VALUES (?,?,?,?)');
  const oldId = employee.run('A', 'Original Owner', dept, site).lastInsertRowid;
  const newId = employee.run('B', 'Later Owner', newer, site).lastInsertRowid;
  db.prepare('UPDATE logical_calls SET employee_id=?, billing_period_id=? WHERE id=?')
    .run(oldId, lock === 'date' ? null : period, id);
  db.exec("UPDATE billing_periods SET status='locked'");
  if (lock === 'period') db.exec("UPDATE logical_calls SET started_at='2026-01-31T23:55:00Z'");
  const response = await fetch(base + '/organization/extensions/resolve', {
    method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pbxId: pbx, extensionNumber: '2010', effectiveFrom: '2026-01-01', owner: { employeeId: newId } }),
  });
  expect(response.status).toBe(201);
  expect((await response.json()).syncedCalls).toBe(0);
  const original = { employee_name: 'Original Owner', department_name: 'Sales', calling_employee_name: 'Original Owner' };
  expect((await request('/calls', undefined, supervisor)).items).toMatchObject([original]);
  expect((await request('/calls/' + id)).call).toMatchObject(original);
  expect((await request('/calls?employeeId=' + oldId)).total).toBe(1);
  expect((await request('/calls?searchField=emp&search=Later')).total).toBe(0);
  const report = await request('/reports/preview', { reportType: 'detailed_calls' });
  expect(JSON.stringify(report.rows)).toContain('Original Owner');
  expect((await request('/dashboard/summary?startDate=2026-01-01&endDate=2026-02-28')).topExtensions)
    .toMatchObject([{ employeeId: oldId, employeeName: 'Original Owner' }]);
});

it('moves account mappings on rename, restores employee defaults, and leaves overrides and locks alone', async () => {
  const center = db.prepare('INSERT INTO cost_centers (code, name) VALUES (?, ?)');
  const inherited = center.run('EMP', 'Employee').lastInsertRowid;
  const project = center.run('PROJ', 'Project').lastInsertRowid;
  const custom = center.run('OTHER', 'Other').lastInsertRowid;
  const owner = db.prepare("INSERT INTO employees (employee_code,full_name,cost_center_id) VALUES ('E1','Example',?)")
    .run(inherited).lastInsertRowid;
  const ids = ['old','new','custom','lock'].map(key => call(key));
  const tag = db.prepare("UPDATE logical_calls SET employee_id=?, account_code=?, cost_center_id=? WHERE id=?");
  ids.forEach((id, i) => tag.run(owner, i === 1 ? ' new ' : 'OLD', i === 2 ? custom : inherited, id));
  const centers = () => db.prepare('SELECT cost_center_id FROM logical_calls ORDER BY id').pluck().all();
  const send = (path: string, method: string, code?: string, costCenterId?: number | bigint | null) =>
    fetch(base + '/organization/account-codes' + path, {
      method, headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      body: code ? JSON.stringify({ code, description: 'Project', costCenterId }) : undefined,
    });
  const created = await send('', 'POST', 'OLD', project);
  expect(created.status).toBe(201);
  const path = '/' + (await created.json()).id;
  expect(centers()).toEqual([project, inherited, custom, project]);
  db.prepare("UPDATE logical_calls SET started_at='2025-12-01T00:00:00Z', billing_period_id=NULL WHERE id=?").run(ids[3]);
  db.exec("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES ('2025-12','2025-12-01','2025-12-31','locked')");
  expect((await send(path, 'PUT', 'NEW', project)).status).toBe(200);
  expect(centers()).toEqual([inherited, project, custom, project]);
  expect((await send(path, 'PUT', 'NEW', null)).status).toBe(200);
  expect(centers()).toEqual([inherited, inherited, custom, project]);
  expect((await send(path, 'PUT', 'new', project)).status).toBe(200);
  expect(centers()).toEqual([inherited, project, custom, project]);
  expect((await send(path, 'DELETE')).status).toBe(200);
  expect(centers()).toEqual([inherited, inherited, custom, project]);
});

it.each(['plan', 'version'])('protects recorded charges linked by %s when deleting a tariff plan', async (link) => {
  const plan = db.prepare("INSERT INTO tariff_plans(name) VALUES ('Past plan')").run().lastInsertRowid;
  const version = db.prepare("INSERT INTO rate_versions(tariff_plan_id,version_name,effective_from) VALUES (?, 'Past rates', '2026-01-01')").run(plan).lastInsertRowid;
  const charge = db.prepare("INSERT INTO call_charges(logical_call_id,tariff_plan_id,rate_version_id,trace_json) VALUES (?,?,?,'{}')")
    .run(call('past'), link === 'plan' ? plan : null, link === 'version' ? version : null).lastInsertRowid;
  const remove = () => fetch(base + '/tariffs/plans/' + plan, {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + admin },
  });
  expect((await remove()).status).toBe(409);
  expect(db.prepare('SELECT tariff_plan_id,rate_version_id FROM call_charges WHERE id=?').get(charge))
    .toEqual({ tariff_plan_id: link === 'plan' ? plan : null, rate_version_id: link === 'version' ? version : null });
  db.prepare('DELETE FROM call_charges WHERE id=?').run(charge);
  expect((await remove()).status).toBe(200);
  expect(db.prepare('SELECT id FROM rate_versions WHERE id=?').get(version)).toBeUndefined();
});

it.each([true, false])('keeps the first account and its cost center together across transfers (internal first %s)', internalFirst => {
  const center = db.prepare('INSERT INTO cost_centers (code,name) VALUES (?,?)');
  const first = center.run('A','Alpha').lastInsertRowid;
  const second = center.run('B','Bravo').lastInsertRowid;
  db.prepare("INSERT INTO account_codes(code,description,cost_center_id) VALUES ('111','Alpha',?), ('222','Bravo',?)").run(first,second);
  const internal = { called_party:'1002', dialed_digits:'1002' };
  expect(captureLeg({...(internalFirst ? internal : {}), account_code:'111'}).parseStatus).toBe('parsed');
  expect(captureLeg({...(internalFirst ? {} : internal), account_code:'222', start_time:'11:59:30P'}).parseStatus).toBe('parsed');
  expect(db.prepare('SELECT leg_count,account_code,cost_center_id FROM logical_calls').all())
    .toEqual([{leg_count:2,account_code:'111',cost_center_id:first}]);
});

it('raises a high-cost alert once if a late leg moves the call to a more expensive day', () => {
  marchPeriod();
  db.exec(`
    UPDATE alert_rules SET threshold_value=2500, enabled=1 WHERE rule_type='high_cost_centavos';
    INSERT INTO rate_versions (tariff_plan_id, version_name, effective_from, is_active)
      SELECT id, 'March rate', '2026-03-01', 1 FROM tariff_plans;
    INSERT INTO digit_patterns (rate_version_id, rate_name, call_type, pattern, initial_charge_centavos, subsequent_charge_centavos)
      SELECT id, 'March mobile', 'MOBILE', '^09', 100, 100 FROM rate_versions WHERE version_name='March rate';
  `);
  const external = captureLeg({ date: '03/01', start_time: '12:01:00A', calling_party: '1002', duration: '0000:05:15' });
  const count = () => db.prepare(`SELECT COUNT(*) FROM alert_events e JOIN alert_rules r ON r.id = e.alert_rule_id
    WHERE e.logical_call_id = ? AND r.rule_type = 'high_cost_centavos'`).pluck().get(external.logicalCallId);
  expect(count()).toBe(0);
  expect(captureLeg({ called_party: '1002', dialed_digits: '1002' }).logicalCallId).toBe(external.logicalCallId);
  expect(db.prepare('SELECT subscriber_charge_centavos FROM logical_calls').pluck().get()).toBeGreaterThan(2500);
  expect(count()).toBe(1);
  captureLeg({ called_party: '1003', dialed_digits: '1003', start_time: '11:59:10P' });
  expect(count()).toBe(1);
});

function assignCallerDepartment() {
  db.exec(`
    INSERT INTO employees(employee_code,full_name,department_id,site_id) VALUES ('E','Pat',${dept},${site});
    INSERT INTO extensions(pbx_id,extension_number) VALUES (${pbx}, '1001');
    INSERT INTO extension_assignments(extension_id,employee_id,effective_from)
      SELECT x.id,e.id,'2026-01-01' FROM extensions x, employees e WHERE x.extension_number='1001' AND e.employee_code='E';
  `);
}

it('emits one department alert at the exact limit, including the notification and triggering call', async () => {
  db.exec(`
    UPDATE alert_rules SET enabled = (rule_type='dept_spend_limit'), threshold_value=1000;
    INSERT INTO notification_webhooks(name,url,events_json) VALUES ('Test','https://example.invalid/hook','["alert"]');
  `);
  assignCallerDepartment();
  const first = captureLeg({ call_identifier: 'A0010001', transfer_flag: '' });
  const price = db.prepare('SELECT subscriber_charge_centavos FROM logical_calls WHERE id=?').pluck().get(first.logicalCallId) as number;
  expect(price).toBeGreaterThan(0);
  db.prepare("UPDATE alert_rules SET threshold_value=? WHERE rule_type='dept_spend_limit'").run(2 * price);
  db.exec('DELETE FROM notification_deliveries; DELETE FROM alert_events');
  const second = captureLeg({ call_identifier: 'A0010002', transfer_flag: '' });
  captureLeg({ call_identifier: 'A0010003', transfer_flag: '' });
  const alerts = await request('/alerts', undefined, supervisor);
  expect(alerts.events.map((e: {logical_call_id: number}) => e.logical_call_id)).toEqual([second.logicalCallId]);
  expect(db.prepare("SELECT source_id FROM notification_deliveries WHERE event_type='alert'").pluck().all())
    .toEqual(['alert:' + alerts.events[0].id]);
});

it('drills into every repeated destination by PBX within the operator scope', async () => {
  const other = db.prepare("INSERT INTO pbx_systems(site_id,name,ip_address,system_id,collection_enabled) VALUES (?,'Second','192.0.2.4','999',0)").run(site).lastInsertRowid;
  db.exec("UPDATE alert_rules SET threshold_value=2 WHERE rule_type='repeated_destination'");
  for (const [index, phone] of ['1111111','1111111','2222222','2222222','11111112','3333333','3333333','4444444','4444444'].entries()) {
    const id = call('repeat-' + index, index === 8 ? null : dept);
    db.prepare('UPDATE logical_calls SET normalized_number=?, pbx_id=? WHERE id=?').run(phone, index === 6 ? other : pbx, id);
  }
  const alerts = await request('/alerts', undefined, supervisor);
  expect(alerts.rules.find((r: {rule_type:string}) => r.rule_type === 'repeated_destination').matchingCount).toBe(2);
  const rows = await request('/calls?repeatMin=2', undefined, supervisor);
  expect(rows.total).toBe(4);
  expect(rows.items.map((r: {normalized_number:string}) => r.normalized_number).sort()).toEqual(['1111111','1111111','2222222','2222222']);
  expect((await request('/calls?repeatMin=2')).total).toBe(6);
});

it.each([['high_cost_centavos', 0], ['dept_spend_limit', 0], ['repeated_destination', 1]])(
  'rejects invalid %s thresholds without changing the saved rule', async (type, thresholdValue) => {
    const id = db.prepare('SELECT id FROM alert_rules WHERE rule_type=?').pluck().get(type);
    const res = await fetch(base + '/alerts/rules/' + id, { method: 'PUT',
      headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ thresholdValue }) });
    expect(res.status).toBe(400);
    expect(db.prepare('SELECT threshold_value FROM alert_rules WHERE id=?').pluck().get(id)).not.toBe(thresholdValue);
  }
);

it('keeps unrated alerts opt-in and links the alert to the newly unrated call', async () => {
  expect(db.prepare("SELECT enabled FROM alert_rules WHERE rule_type='unrated_call'").pluck().get()).toBe(0);
  db.exec("UPDATE rate_versions SET effective_from='2026-03-01'; UPDATE alert_rules SET enabled=0");
  captureLeg({ call_identifier: 'A0010001', transfer_flag: '' });
  db.exec("UPDATE alert_rules SET enabled=1 WHERE rule_type='unrated_call'");
  const second = captureLeg({ call_identifier: 'A0010002', transfer_flag: '' });
  const alerts = await request('/alerts');
  expect(alerts.rules.find((r: {rule_type: string}) => r.rule_type === 'unrated_call').matchingCount).toBe(2);
  expect(alerts.events.map((e: {logical_call_id: number}) => e.logical_call_id)).toEqual([second.logicalCallId]);
});

it('counts existing charges when a late leg first identifies the department', () => {
  db.exec(`
    UPDATE alert_rules SET threshold_value=1, enabled=(rule_type='dept_spend_limit');
  `);
  assignCallerDepartment();
  const external = captureLeg({ calling_party: '1002' });
  expect(db.prepare('SELECT COUNT(*) FROM alert_events').pluck().get()).toBe(0);
  captureLeg({ called_party: '1002', dialed_digits: '1002', start_time: '11:59:10P' });
  expect(db.prepare('SELECT logical_call_id FROM alert_events').pluck().all()).toEqual([external.logicalCallId]);
});

it('alerts when a late transfer moves an answered trunk call into a tariff gap', () => {
  marchPeriod();
  db.exec("UPDATE rate_versions SET effective_from='2026-03-01'; UPDATE alert_rules SET enabled=(rule_type='unrated_call')");
  const external = captureLeg({ date: '03/01', start_time: '12:01:00A', calling_party: '1002', duration: '0000:05:15' });
  expect(db.prepare('SELECT COUNT(*) FROM alert_events').pluck().get()).toBe(0);
  captureLeg({ called_party: '1002', dialed_digits: '1002' });
  expect(db.prepare('SELECT logical_call_id FROM alert_events').pluck().all()).toEqual([external.logicalCallId]);
});

it('checks full department spend near the limit even with a large history and a credit', () => {
  assignCallerDepartment();
  for (let i = 0; i < 150; i++) call('history-' + i);
  const credit = call('credit');
  db.prepare('UPDATE logical_calls SET subscriber_charge_centavos=? WHERE id=?').run(-50 * 780, credit);
  db.exec("UPDATE alert_rules SET threshold_value=78001, enabled=(rule_type='dept_spend_limit')");
  const crossing = captureLeg({ call_identifier: 'A0010001', transfer_flag: '' });
  captureLeg({ call_identifier: 'A0010002', transfer_flag: '' });
  expect(db.prepare('SELECT logical_call_id FROM alert_events').pluck().all()).toEqual([crossing.logicalCallId]);
});

it('keeps case-sensitive operator accounts distinct in audit counts, filters and CSV', async () => {
  db.exec(`
    INSERT INTO users(username,full_name,email,role,password_hash) VALUES
      ('super administrator','Peer','','Auditor',''),('all','Allan','','Auditor','');
    INSERT INTO audit_logs(username,action,entity_type,details) VALUES
      ('Super Administrator','UPDATE','users','Case check by owner'),
      ('super administrator','UPDATE','users','Case check by peer'),
      ('all','UPDATE','users','Case check by Allan');
  `);
  const query = '?search=Case%20check';
  const all = await request('/audit-logs' + query);
  expect(all.summary).toMatchObject({totalEvents:3, otherUsersEvents:2, distinctActors:3});
  expect(all.items).toHaveLength(3);
  expect((await request('/audit-logs' + query + '&scope=mine')).items)
    .toMatchObject([{actor_full_name:'Super Administrator', is_other_user:false}]);
  expect((await request('/audit-logs' + query + '&username=super%20administrator')).items)
    .toMatchObject([{actor_full_name:'Peer', is_other_user:true}]);
  expect((await request('/audit-logs' + query + '&username=all')).items)
    .toMatchObject([{actor_full_name:'Allan'}]);
  const csv = await fetch(base + '/audit-logs/export' + query + '&username=all',
    { headers: {Authorization:'Bearer ' + admin} }).then(res => res.text());
  expect(csv).toContain('Case check by Allan');
  expect(csv).not.toContain('Case check by peer');
  expect(csv).not.toContain('Case check by owner');
});

it('excludes both login and logout sessions from audit change counts and downloads', async () => {
  db.exec(`INSERT INTO audit_logs(username,action,entity_type,details) VALUES
    ('Pat','LOGIN','session','Session test entry'), ('Pat','LOGOUT','session','Session test exit'),
    ('Pat','UPDATE','users','Session test change')`);
  const query = '?search=Session%20test&excludeLogins=1';
  const result = await request('/audit-logs' + query);
  expect(result.summary).toMatchObject({totalEvents:3, changeEvents:1, otherUsersChangeEvents:1});
  expect(result.items).toMatchObject([{action:'UPDATE'}]);
  const csv = await fetch(base + '/audit-logs/export' + query, {headers:{Authorization:'Bearer ' + admin}}).then(r=>r.text());
  expect(csv).toContain('Session test change');
  expect(csv).not.toContain('LOGOUT');
});

it('matches literal account codes across searches, exceptions and report drill-throughs', async () => {
  const code = 'R!_7%';
  for (const value of [code, 'R!X7%', 'R!_700']) {
    db.prepare('UPDATE logical_calls SET account_code=? WHERE id=?').run(value, call(value));
  }
  const search = encodeURIComponent(code);
  for (const op of ['contains', 'starts', 'ends', 'exact']) {
    const result = await request('/calls?searchField=acct&searchOp=' + op + '&search=' + search);
    expect(result.items.map((row: {account_code:string}) => row.account_code), op).toEqual([code]);
  }
  expect((await request('/calls/exceptions?view=unknown_account_codes&search=' + search)).total).toBe(1);
  const reportType = 'account_code_accounting';
  expect((await request('/calls?reportType=' + reportType + '&search=' + search)).total).toBe(1);
  expect((await request('/reports/preview', { reportType, search: code })).totalCalls).toBe(1);
  expect((await request('/reports/drilldown', { reportType, search: code })).total).toBe(1);
});

it.each(['/calls?', '/calls/exceptions?view=zero_usage&', '/calls/exceptions?view=unknown_extensions&',
  '/calls/exceptions?view=unknown_trunks&', '/calls/exceptions?view=unknown_account_codes&'])(
  'rejects reversed date filters on %s', async path => {
    const response = await fetch(base + path + 'startDate=2026-02-28&endDate=2026-02-01',
      { headers: { Authorization: 'Bearer ' + admin } });
    expect(response.status).toBe(400);
  }
);

it('opens malformed historical charge traces without replacing stored charges or inventing a mismatched breakdown', async () => {
  const leg = captureLeg();
  const path = '/calls/' + leg.logicalCallId;
  const original = (await request(path)).charges[0];
  const change = db.prepare('UPDATE call_charges SET trace_json=? WHERE id=?');
  change.run('null', original.id);
  const restored = (await request(path)).charges[0];
  expect(restored.computed_trace.reconstructed).toBe(true);
  expect(restored.computed_trace.traceSteps.length).toBeGreaterThan(0);
  expect(restored.computed_trace.taxPercent).toBe(original.computed_trace.taxPercent);
  db.prepare('UPDATE digit_patterns SET initial_charge_centavos=777777 WHERE id=?').run(original.digit_pattern_id);
  change.run('{"traceSteps":[null],"reason":{}}', original.id);
  const historical = (await request(path)).charges[0];
  expect(historical.subscriber_charge_centavos).toBe(original.subscriber_charge_centavos);
  expect(historical.computed_trace.breakdownUnavailable).toBe(true);
  expect(historical.computed_trace.traceSteps).toEqual([
    ['Recorded carrier cost', fmtPhpCentavos(original.base_cost_centavos)],
    ['Recorded subscriber subtotal', fmtPhpCentavos(original.subscriber_charge_centavos)],
    ['Recorded VAT', fmtPhpCentavos(original.tax_centavos)],
    ['Recorded total incl. VAT', fmtPhpCentavos(original.subscriber_charge_centavos + original.tax_centavos)],
  ]);
  expect(historical.computed_trace.reason).toBeTypeOf('string');
});

it('counts receiving extensions on internal and transferred calls in the zero-usage inventory', async () => {
  assignCallerDepartment();
  for (const extension of ['1002','1003','1004']) {
    const id = db.prepare("INSERT INTO extensions(pbx_id,extension_number) VALUES (?,?)").run(pbx,extension).lastInsertRowid;
    db.prepare(`INSERT INTO extension_assignments(extension_id,employee_id,effective_from)
      SELECT ?,id,'2026-01-01' FROM employees WHERE employee_code='E'`).run(id);
  }
  captureLeg({call_identifier:'A1111001', called_party:'1002', dialed_digits:'1002', transfer_flag:''});
  captureLeg({called_party:'1003', dialed_digits:'1003'});
  captureLeg({calling_party:'1003',start_time:'11:59:10P'});
  const result = await request('/calls/exceptions?view=zero_usage&startDate=2026-02-01&endDate=2026-02-28');
  expect(result.items.map((row: {extensionNumber:string}) => row.extensionNumber)).toEqual(['1004']);
});

it('isolates a failing PBX from healthy extensions on another controller at the same site', async () => {
  assignCallerDepartment();
  db.prepare("UPDATE pbx_systems SET status='connected', collection_enabled=1 WHERE id=?").run(pbx);
  db.prepare("INSERT INTO pbx_systems(site_id,name,ip_address,system_id,collection_enabled) VALUES (?,'Silent','192.0.2.4','999',0)").run(site);
  call('other-extension');
  const result = await request('/calls/exceptions?view=zero_usage&startDate=2026-02-01&endDate=2026-02-28');
  expect(result.summary.sitesWithGapsCount).toBeGreaterThan(0);
  expect(result.items).toMatchObject([{extensionNumber:'1001', hasCollectionGap:false}]);
});

it('keeps combined alert counters scoped and inclusive at time and charge boundaries', async () => {
  db.exec(`UPDATE alert_rules SET threshold_value=780 WHERE rule_type='high_cost_centavos';
    UPDATE alert_rules SET threshold_value=60 WHERE rule_type='long_duration_sec';`);
  const outside = call('outside', null);
  const start = call('opening');
  const end = call('closing');
  const weekend = call('weekend');
  const update = db.prepare("UPDATE logical_calls SET started_at=?, destination_type='IDD', billing_status='UNRATED' WHERE id=?");
  update.run('2026-02-10T06:59:59Z', outside);
  update.run('2026-02-10T07:00:00Z', start);
  update.run('2026-02-10T20:00:00Z', end);
  update.run('2026-02-14T11:00:00Z', weekend);
  db.prepare('UPDATE logical_calls SET total_duration_sec=59, subscriber_charge_centavos=779 WHERE id=?').run(start);
  for (const [token, total] of [[supervisor, 3], [admin, 4]] as const) {
    const { rules } = await request('/alerts?siteId=' + site, undefined, token);
    const counts = Object.fromEntries(rules.map((r: { rule_type:string; matchingCount:number }) => [r.rule_type, r.matchingCount]));
    expect(counts).toMatchObject({ high_cost_centavos: total - 1, long_duration_sec: total - 1,
      idd_call: total, unrated_call: total, after_hours: total - 1 });
  }
});

it('leaves billing, pricing and open calls unchanged when audit records cannot be written', async () => {
  call('audit billing');
  const draft = await saveVersion({ ...proposedVersion('2026-02-01'), status: 'draft' });
  const snapshot = () => ['billing_adjustments', 'billing_periods', 'tariff_plans', 'rate_versions',
    'digit_patterns', 'logical_calls', 'call_charges'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
  const original = snapshot();
  db.exec(`CREATE TEMP TRIGGER no_billing_audit BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT, 'Audit unavailable'); END`);
  const operations: [string, object][] = [
    ['/accounting/adjustments', { billingPeriodId: period, departmentId: dept, amountPhp: -5, reason: 'Credit' }],
    ['/accounting/periods', { periodCode: '2026-06' }],
    ['/tariffs/plans', { name: 'Separate plan', isDefault: true }],
    ['/tariffs/versions', { ...proposedVersion('2026-02-10'), status: 'published' }],
    [`/tariffs/versions/${draft.versionId}/publish`, {}],
    ['/rating/rerate', { periodId: period }],
    ['/accounting/apply-markup', proposal()],
    [`/accounting/periods/${period}/lock`, {}],
  ];
  for (const [url, body] of operations) {
    await rejected(url, body, 500);
    expect(snapshot(), url).toEqual(original);
  }
});

function tariffWrite(method: string, path: string, body?: object) {
  return fetch(base + '/tariffs/' + path, {
    method, headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

it('counts open rated calls by date and by period link within the viewer scope', async () => {
  call('visible');
  call('other', null);
  const locked = call('locked-by-date');
  db.exec("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES ('2026-01','2026-01-01','2026-01-31','locked')");
  db.prepare("UPDATE logical_calls SET billing_period_id=NULL, started_at='2026-01-31T23:59:00Z' WHERE id=?").run(locked);
  db.prepare("UPDATE logical_calls SET billing_period_id=(SELECT id FROM billing_periods WHERE status='locked') WHERE id=?").run(call('locked-by-link'));
  expect((await request('/tariffs')).ratedCallCounts).toEqual({ MOBILE: 2 });
  expect((await request('/tariffs', undefined, supervisor)).ratedCallCounts).toEqual({ MOBILE: 1 });
});

const mobileRule = { rateName: 'Mobile', callType: 'MOBILE', pattern: '^09', initialChargePhp: 5,
  initialIntervalSec: 60, subsequentChargePhp: 5, subsequentIntervalSec: 60 };

it('rejects unsafe centavo amounts and totals across previews and tariff writes', async () => {
  const preview = (values: object) => fetch(base + '/rating/preview', {
    method: 'POST', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...mobileRule, durationSec: 135, ...values }),
  });
  expect((await preview({ durationSec: 1.5 })).status).toBe(400);
  expect((await preview({ fixedFeePhp: 1e308 })).status).toBe(400);
  expect((await preview({ durationSec: 86400, subsequentIntervalSec: 1, subsequentChargePhp: 2e9 })).status).toBe(400);
  const valid = await preview({ initialChargePhp: 1.005, durationSec: 60 });
  expect((await valid.json()).baseCostCentavos).toBe(101);
  const draft = { ...proposedVersion('2026-03-01'), status: 'draft' };
  const { versionId } = await saveVersion(draft);
  const id = db.prepare('SELECT id FROM digit_patterns WHERE rate_version_id=?').pluck().get(versionId);
  expect((await tariffWrite('POST', 'patterns', { ...mobileRule, rateVersionId: versionId, initialChargePhp: 1e308 })).status).toBe(400);
  expect((await tariffWrite('PUT', 'patterns/' + id, { minimumChargePhp: 1e308 })).status).toBe(400);
  expect((await tariffWrite('PUT', 'patterns/' + id, { subsequentChargePhp: 2e9, subsequentIntervalSec: 1 })).status).toBe(400);
  const excessive = { ...draft.patterns[0], subsequentChargeCentavos: 2e11, subsequentIntervalSec: 1 };
  expect((await tariffWrite('POST', 'versions', { ...draft, patterns: [excessive] })).status).toBe(400);
  expect(db.prepare('SELECT subsequent_charge_centavos FROM digit_patterns WHERE id=?').pluck().get(id)).toBe(500);
});

it.each(['published', 'draft version', 'draft pattern'])('retains billing evidence for a %s through all rule mutations', async kind => {
  const payload = { ...proposedVersion('2026-03-01'), status: kind === 'published' ? 'published' : 'draft' };
  const { versionId } = await saveVersion(payload);
  const id = db.prepare('SELECT id FROM digit_patterns WHERE rate_version_id=?').pluck().get(versionId);
  const change = () => tariffWrite('PUT', 'patterns/' + id, { rateName: 'Different' });
  if (kind === 'published') expect((await change()).status).toBe(409);
  const links = { rate_version_id: kind === 'draft version' ? versionId : null, digit_pattern_id: kind === 'draft version' ? null : id };
  db.prepare("INSERT INTO call_charges(logical_call_id,rate_version_id,digit_pattern_id,trace_json) VALUES (?,?,?,'{}')")
    .run(call('preserved'), links.rate_version_id, links.digit_pattern_id);
  expect((await tariffWrite('POST', 'patterns', { ...mobileRule, rateVersionId: versionId })).status).toBe(409);
  expect((await change()).status).toBe(409);
  expect((await tariffWrite('DELETE', 'patterns/' + id)).status).toBe(409);
  if (kind !== 'published') {
    expect((await tariffWrite('POST', 'versions', payload)).status).toBe(409);
    expect((await tariffWrite('POST', 'versions/' + versionId + '/publish')).status).toBe(409);
  }
  expect(db.prepare('SELECT rate_name FROM digit_patterns WHERE id=?').pluck().get(id)).toBe('New mobile');
  expect(db.prepare('SELECT rate_version_id,digit_pattern_id FROM call_charges').get()).toEqual(links);
});

it('keeps a default while an unseeded plan is populated, published and promoted', async () => {
  const original = db.prepare('SELECT id FROM tariff_plans WHERE is_default=1').pluck().get();
  expect((await tariffWrite('PUT', 'plans/' + original, { isDefault: false })).status).toBe(409);
  expect((await tariffWrite('POST', 'plans', { name: '  x ' })).status).toBe(400);
  expect((await tariffWrite('PUT', 'plans/' + original, { name: '   ' })).status).toBe(400);
  const created = await tariffWrite('POST', 'plans', { name: ' Zero VAT ', taxPercent: 0, seedDefaultRules: false });
  expect(created.status).toBe(201);
  const { id } = await created.json();
  expect((await tariffWrite('POST', 'plans', { name: 'zero vat' })).status).toBe(409);
  const promote = () => tariffWrite('PUT', 'plans/' + id, { isDefault: true });
  const rateVersionId = db.prepare('SELECT id FROM rate_versions WHERE tariff_plan_id=?').pluck().get(id);
  const publish = () => tariffWrite('POST', 'versions/' + rateVersionId + '/publish');
  expect((await promote()).status).toBe(409);
  expect((await publish()).status).toBe(409);
  const add = () => tariffWrite('POST', 'patterns', { ...mobileRule, rateVersionId });
  const first = await (await add()).json();
  expect((await tariffWrite('PUT', 'patterns/' + first.id, { rateName: 'Mobile test' })).status).toBe(200);
  expect((await tariffWrite('DELETE', 'patterns/' + first.id)).status).toBe(200);
  expect((await add()).status).toBe(201);
  expect(db.prepare('SELECT id FROM tariff_plans WHERE is_default=1').pluck().all()).toEqual([original]);
  expect((await publish()).status).toBe(200);
  expect((await promote()).status).toBe(200);
  expect(db.prepare('SELECT id FROM tariff_plans WHERE is_default=1').pluck().all()).toEqual([id]);
});

it('matches active tariff lookup per plan across gaps, inclusive boundaries, drafts and same-day replacements', async () => {
  const { id } = await (await tariffWrite('POST', 'plans', { name: 'Branch', effectiveFrom: '2026-03-01', effectiveTo: '2026-03-31' })).json();
  const version = { ...proposedVersion('2026-03-01'), tariffPlanId: id, effectiveTo: '2026-03-15' };
  await saveVersion(version);
  await saveVersion({ ...version, status: 'draft' });
  const plans = db.prepare('SELECT id FROM tariff_plans ORDER BY id').pluck().all() as number[];
  for (const date of ['2026-02-28', '2026-03-01', '2026-03-15', '2026-03-16', '2026-03-31', '2026-04-01']) {
    expect(currentPublishedVersionIds(date)).toEqual(plans.map(plan => resolvePublishedRateVersionForDate(plan, date)?.id).filter(Boolean));
  }
});

it('compares plan history, settings and controller and trunk assignments at write time', async () => {
  const { id } = await (await tariffWrite('POST', 'plans', { name: 'Temporary plan' })).json();
  const read = async (token = admin) => (await request('/tariffs', undefined, token)).plans.find((p: { id: number }) => p.id === id);
  expect(await read(supervisor)).not.toHaveProperty('assignedControllers');
  const path = 'plans/' + id;
  const remove = (expectedRevision: string) => tariffWrite('DELETE', path, { expectedRevision });
  const initial = await read();
  expect(initial.revision).toHaveLength(64);
  expect((await tariffWrite('PUT', path, { localCallsFree: false, expectedRevision: initial.revision })).status).toBe(200);
  expect((await tariffWrite('PUT', path, { isDefault: true, expectedRevision: initial.revision })).status).toBe(409);
  const settings = await read();
  const { versionId } = await saveVersion({ ...proposedVersion('2026-03-01'), tariffPlanId: id, status: 'draft' });
  expect((await remove(settings.revision)).status).toBe(409);
  const draft = await read();
  db.prepare('UPDATE digit_patterns SET priority=99 WHERE rate_version_id=?').run(versionId);
  expect((await remove(draft.revision)).status).toBe(409);
  const changed = await read();
  db.prepare('UPDATE pbx_systems SET default_tariff_plan_id=? WHERE id=?').run(id, pbx);
  expect((await remove(changed.revision)).status).toBe(409);
  const assigned = await read();
  db.prepare("INSERT INTO trunk_groups (pbx_id,group_code,name,tariff_plan_id) VALUES (?,'A','Assigned',?)").run(pbx, id);
  expect((await remove(assigned.revision)).status).toBe(409);
  const reviewed = await read();
  expect(reviewed).toMatchObject({ assignedControllers: 1, assignedTrunks: 1 });
  expect((await remove(reviewed.revision)).status).toBe(200);
  expect(await read()).toBeUndefined();
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('keeps audit pages, summary, actors and CSV aligned while additional events arrive', async () => {
  const insert = db.prepare("INSERT INTO audit_logs(username,action,entity_type,details,created_at) VALUES (?, 'UPDATE', 'users', ?, ?)");
  for (let n = 0; n < 20; n++) {
    insert.run('original', 'AuditSeries ' + n, n ? '2026-02-28T23:59:59.999Z' : '2026-02-01 00:00:00');
  }
  insert.run('outside', 'AuditSeries excluded', '2026-03-01 00:00:00');
  const query = '?search=AuditSeries&limit=10&startDate=2026-02-01&endDate=2026-02-28';
  const first = await request('/audit-logs' + query);
  expect(first.total).toBe(20);
  insert.run('later', 'AuditSeries new', '2026-02-28T23:59:59.999Z');
  const fixed = query + '&throughId=' + first.throughId;
  const second = await request('/audit-logs' + fixed + '&page=2');
  expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(20);
  expect(second.summary).toEqual(first.summary);
  expect(second.actors).toEqual(first.actors);
  expect(second.total).toBe(20);
  const headers = { Authorization: 'Bearer ' + admin };
  const csv = await fetch(base + '/audit-logs/export' + fixed, { headers }).then(r => r.text());
  expect(csv.match(/AuditSeries/g)).toHaveLength(20);
  expect(csv).toContain('AuditSeries 0');
  expect(csv).not.toMatch(/AuditSeries (new|excluded)/);
  expect((await request('/audit-logs' + query)).total).toBe(21);
  expect((await request('/audit-logs?throughId=0')).total).toBe(0);
});

it('rejects malformed or ambiguous event cutoffs on both audit endpoints', async () => {
  const headers = { Authorization: 'Bearer ' + admin };
  for (const path of ['/audit-logs', '/audit-logs/export']) {
    for (const value of ['-1', '', '3&throughId=4', '1.5', '9007199254740992']) {
      expect((await fetch(base + path + '?throughId=' + value, { headers })).status).toBe(400);
    }
  }
});

it('keeps extension pairs on a shared T3 private, free and separate from local stations and public traffic', async () => {
  const incoming = '02/04 13:26:40  0000:04:41 T3      0017 4207 2301                   2301                                  010   4207                 2301               M0100366 A';
  const outgoing = '02/04 13:23:37  0000:02:54 2701         2701 5504                 A T3                                    010   102701                                  I0104297 A';
  for (const line of [incoming, outgoing]) {
    const result = ingestRawSmdrLine(pbx, line, 'import', { importYear: 2026, receivedAt: testToday, skipSpoolWrite: true });
    expect(result.parseStatus).toBe('parsed');
  }
  captureLeg({ calling_party: '2701', called_party: '2301', dialed_digits: '2301', completion_status: 'I', call_identifier: 'S0100001' });
  captureLeg({ calling_party: '2701', called_party: 'T3', dialed_digits: '2701 09551932863', call_identifier: 'P0100002' });
  const check = async () => {
    const filtered = await request('/calls?direction=PRIVATE_TRUNK');
    expect(filtered.directionCounts).toMatchObject({ ALL: 4, PRIVATE_TRUNK: 2, INTERNAL: 1, OUTBOUND: 1 });
    expect(filtered.total).toBe(2);
    expect(filtered.directionSummary.PRIVATE_TRUNK).toMatchObject({ count: 2, durationSec: 455, subscriberChargeCentavos: 0 });
    const rows = db.prepare(`SELECT extension_number, normalized_number, total_duration_sec, billable_duration_sec, trunk_identifier,
      destination_type, billing_status, base_cost_centavos, subscriber_charge_centavos, tax_centavos
      FROM logical_calls WHERE direction='PRIVATE_TRUNK' ORDER BY started_at`).raw().all();
    expect(rows).toEqual([
      ['2701', '5504', 174, 0, 'T3', 'PRIVATE_TRUNK', 'FREE', 0, 0, 0],
      ['2301', '4207', 281, 0, 'T3', 'PRIVATE_TRUNK', 'FREE', 0, 0, 0],
    ]);
    expect((await request('/calls?destinationType=INTERNAL')).total).toBe(1);
    expect((await request('/calls?destinationType=MOBILE')).total).toBe(1);
    expect((await request('/reports/preview', { reportType: 'internal_detail' })).totalCalls).toBe(1);
    expect((await request('/reports/preview', { reportType: 'private_trunk_detail' })).totalCalls).toBe(2);
    expect((await request('/reports/preview', { reportType: 'detailed_calls', destinationType: 'PRIVATE_NETWORK' })).totalCalls).toBe(2);
    const summary = await request('/dashboard/summary?startDate=2026-02-01&endDate=2026-02-28');
    expect(summary.kpis).toMatchObject({ internalCalls: 1, privateTrunkCalls: 2, outboundCalls: 1 });
  };
  await check();
  // A prior release stored the two types of trunk leg as inbound and outbound.
  db.exec(`UPDATE logical_calls SET direction=CASE WHEN calling_party='T3' THEN 'INBOUND' ELSE 'OUTBOUND' END,
    destination_type='INVALID', normalized_number=NULL, billing_status='UNRATED' WHERE direction='PRIVATE_TRUNK'`);
  await request('/rating/rerate', { periodId: period });
  await check();
});

it('splits the old combined category once and preserves locked calls during upgrade and re-rating', async () => {
  const id = call('station');
  const trunk = call('tie');
  const locked = call('closed');
  db.exec(`DELETE FROM system_settings WHERE key='separate_internal_calls_v1';
    UPDATE logical_calls SET direction='INTERNAL', destination_type='PRIVATE_NETWORK',
      billing_status='FREE', base_cost_centavos=0, subscriber_charge_centavos=0, tax_centavos=0;
    UPDATE logical_calls SET called_party='2011' WHERE id=${id};
    UPDATE logical_calls SET trunk_identifier='T001' WHERE id IN (${trunk},${locked});
    INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES ('prior','2026-01-01','2026-01-31','locked');
    UPDATE logical_calls SET started_at='2026-01-20T08:00:00Z', billing_period_id=NULL WHERE id=${locked}`);
  const read = (key: number) => db.prepare('SELECT * FROM logical_calls WHERE id=?').get(key);
  const original = read(locked);
  initSchema();
  expect(read(id)).toMatchObject({ direction: 'INTERNAL', destination_type: 'INTERNAL' });
  expect(read(trunk)).toMatchObject({ direction: 'PRIVATE_TRUNK', destination_type: 'PRIVATE_TRUNK', billable_duration_sec: 0 });
  expect(read(locked)).toEqual(original);
  expect((await request('/calls?destinationType=INTERNAL')).total).toBe(2);
  expect((await request('/reports/preview', { reportType: 'private_trunk_detail' })).totalCalls).toBe(1);
  await request('/rating/rerate', {});
  expect(read(locked)).toEqual(original);
  expect(db.prepare('SELECT COUNT(*) FROM call_charges WHERE logical_call_id=?').pluck().get(locked)).toBe(0);
});

function mapNecAndCarrier() {
  const plan = db.prepare('SELECT id FROM tariff_plans WHERE is_default=0').pluck().get() as number;
  db.prepare('UPDATE tariff_plans SET local_calls_free=0 WHERE id=?').run(plan);
  for (const [identifier, type, tariff] of [['T3', 'private', null], ['T001', 'public', plan]] as const) {
    const group = db.prepare('INSERT INTO trunk_groups(pbx_id,group_code,name,trunk_type,tariff_plan_id) VALUES (?,?,?,?,?)')
      .run(pbx, identifier, type, type, tariff);
    db.prepare('INSERT INTO trunks(pbx_id,trunk_group_id,trunk_identifier) VALUES (?,?,?)')
      .run(pbx, group.lastInsertRowid, identifier);
  }
  return plan;
}

const viaCarrier = { calling_party: 'T3', called_party: 'T001', dialed_digits: '5501 84226888' };
const viaTie = { calling_party: 'T3', called_party: '2301', dialed_digits: '5501 2301', ani: '5501', dnis: '2301' };

it('uses only the outgoing carrier plan for NEC 5501 to a landline and keeps a MiVB extension free', async () => {
  const plan = mapNecAndCarrier();
  const carrier = captureLeg(viaCarrier);
  const tie = captureLeg({ ...viaTie, call_identifier: 'A0010043' });
  const path = '/calls/' + carrier.logicalCallId;
  const detail = await request(path);
  expect(detail.call).toMatchObject({
    direction: 'OUTBOUND', destination_type: 'LOCAL', extension_number: '5501', normalized_number: '84226888',
    calling_party: 'T3', called_party: 'T001', trunk_identifier: 'T001', billing_status: 'RATED',
    base_cost_centavos: 180, subscriber_charge_centavos: 207, tax_centavos: 25,
  });
  expect(detail.charges[0].tariff_plan_id).toBe(plan);
  expect(detail.timeline.origin).toBe('5501');
  expect((await request('/reports/preview', { reportType: 'detailed_calls' })).rows).toContainEqual(
    expect.arrayContaining(['5501', '84226888', 'Outbound · Trunk-to-Trunk / LOCAL']));
  expect((await request('/calls/' + tie.logicalCallId)).call).toMatchObject({
    direction: 'PRIVATE_TRUNK', extension_number: '2301', normalized_number: '5501',
    billing_status: 'FREE', billable_duration_sec: 0, subscriber_charge_centavos: 0,
  });
  expect((await request('/reports/preview', { reportType: 'private_trunk_detail' })).totalCalls).toBe(1);
  expect((await request('/accounting/chargeback')).totals.totalDueCentavos).toBe(232);
  db.prepare('UPDATE tariff_plans SET local_calls_free=1 WHERE id=?').run(plan);
  await request('/rating/rerate', { periodId: period });
  expect((await request(path)).call).toMatchObject({ direction: 'OUTBOUND', destination_type: 'LOCAL',
    billing_status: 'FREE', subscriber_charge_centavos: 0, tax_centavos: 0 });
});

it.each([true, false])('charges just the outgoing leg in a correlated call (private first %s)', async (first) => {
  mapNecAndCarrier();
  const station = { ...viaTie, duration: '0000:00:25' };
  const provider = { ...viaCarrier, dialed_digits: '84226888', ani: '5501' };
  const a = captureLeg(first ? station : provider);
  const b = captureLeg(first ? provider : station);
  expect(a.logicalCallId).toBe(b.logicalCallId);
  await request('/rating/rerate', { periodId: period });
  const detail = await request('/calls/' + a.logicalCallId);
  expect(detail.call).toMatchObject({ direction: 'OUTBOUND', extension_number: '5501', normalized_number: '84226888',
    calling_party: 'T3', called_party: 'T001', leg_count: 2, billable_duration_sec: 90, subscriber_charge_centavos: 207 });
  expect(detail.charges[0].computed_trace.sourceRawRecordId).toBe((first ? b : a).rawRecordId);
  expect((await request('/accounting/chargeback')).totals.totalDueCentavos).toBe(232);
});

it('reclassifies legacy transit only after trunk mapping and explicit open-period re-rating', async () => {
  const a = captureLeg(viaCarrier);
  const b = captureLeg({ ...viaCarrier, date: '01/28', call_identifier: 'A0010043' });
  const read = (id: number) => db.prepare('SELECT * FROM logical_calls WHERE id=?').get(id);
  mapNecAndCarrier();
  db.exec("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES ('prior','2026-01-01','2026-01-31','locked')");
  expect(read(a.logicalCallId!)).toMatchObject({ direction: 'TRANSIT', billing_status: 'FREE' });
  const before = read(b.logicalCallId!);
  for (let pass = 0; pass < 2; pass++) {
    await request('/rating/rerate', {});
    expect(read(a.logicalCallId!)).toMatchObject({ direction: 'OUTBOUND', extension_number: '5501',
      normalized_number: '84226888', billing_status: 'RATED', subscriber_charge_centavos: 207 });
    expect(read(b.logicalCallId!)).toEqual(before);
  }
});

it('reverses and restores carrier billing after the incoming trunk mapping is corrected', async () => {
  mapNecAndCarrier();
  const id = captureLeg(viaCarrier).logicalCallId!;
  const read = () => db.prepare('SELECT * FROM logical_calls WHERE id=?').get(id);
  expect(read()).toMatchObject({ direction: 'OUTBOUND', extension_number: '5501', subscriber_charge_centavos: 207 });
  db.exec("UPDATE trunk_groups SET trunk_type='public' WHERE group_code='T3'");
  await request('/rating/rerate', { periodId: period });
  expect(read()).toMatchObject({ direction: 'TRANSIT', billing_status: 'FREE', subscriber_charge_centavos: 0,
    extension_number: null, employee_id: null, department_id: null, tax_centavos: 0 });
  db.exec("UPDATE trunk_groups SET trunk_type='private' WHERE group_code='T3'");
  await request('/rating/rerate', { periodId: period });
  expect(read()).toMatchObject({ direction: 'OUTBOUND', extension_number: '5501', subscriber_charge_centavos: 207 });
});

it('recovers a public tariff from a mistaken tie mapping without charging private extension pairs', async () => {
  mapNecAndCarrier();
  db.exec("UPDATE trunk_groups SET trunk_type='private' WHERE group_code='T001'");
  const id = captureLeg({ dialed_digits: '84226888' }).logicalCallId!;
  const other = captureLeg({ dialed_digits: '1001 5501', call_identifier: 'A0010043' }).logicalCallId!;
  const read = (key: number) => db.prepare('SELECT * FROM logical_calls WHERE id=?').get(key);
  expect(read(id)).toMatchObject({ direction: 'PRIVATE_TRUNK', billable_duration_sec: 0 });
  db.exec("UPDATE trunk_groups SET trunk_type='public' WHERE group_code='T001'");
  await request('/rating/rerate', { periodId: period });
  expect(read(id)).toMatchObject({ direction: 'OUTBOUND', normalized_number: '84226888', destination_type: 'LOCAL',
    billable_duration_sec: 90, subscriber_charge_centavos: 207, tax_centavos: 25 });
  expect(read(other)).toMatchObject({ direction: 'PRIVATE_TRUNK', billable_duration_sec: 0, subscriber_charge_centavos: 0 });
});

it('preserves named centers and rejects ambiguous or stale department and center writes', async () => {
  const directory = () => request('/organization');
  const change = (path: string, body: object, method = 'PUT') => fetch(base + '/organization/' + path, {
    method, headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(res => res.status);
  const add = db.prepare('INSERT INTO cost_centers(code,name,department_id) VALUES (?,?,?)');
  const center = add.run('HQ', 'Operations HQ', dept).lastInsertRowid;
  const path = 'departments/' + dept;
  const ccPath = 'cost-centers/' + center;
  const current = async () => (await directory()).departments.find((row: { id: number }) => row.id === dept);
  const initial = await current();
  const form = { siteId: site, division: 'East', name: 'New name', costCenterCode: 'HQ', expectedRevision: initial.revision };
  expect(await change(path, form)).toBe(200);
  expect(await change(path, { ...form, name: 'Stale' })).toBe(409);
  expect(await change(path, form, 'DELETE')).toBe(409);
  const latest = await current();
  const cc = (await directory()).costCenters.find((row: { id: number }) => row.id === center);
  expect(cc.name).toBe('Operations HQ');
  add.run('WH', 'Warehouse', dept);
  expect(await change(path, { ...form, expectedRevision: latest.revision })).toBe(409);
  const multiple = await current();
  expect(multiple.cost_center_count).toBe(2);
  for (const code of ['', 'OTHER', 'WH']) {
    expect(await change(path, { ...form, costCenterCode: code, expectedRevision: multiple.revision })).toBe(409);
  }
  expect((await current()).cost_center_count).toBe(2);
  expect(await change(path, { ...form, expectedRevision: multiple.revision, costCenterCode: undefined })).toBe(200);
  const edit = { code: 'HQ', name: 'Current name', departmentId: dept, expectedRevision: cc.revision };
  expect(await change(ccPath, edit)).toBe(200);
  expect(await change(ccPath, { ...edit, name: 'Stale' })).toBe(409);
  expect(await change(ccPath, edit, 'DELETE')).toBe(409);
  expect(db.prepare('SELECT name FROM cost_centers WHERE department_id=? ORDER BY id').pluck().all(dept))
    .toEqual(['Current name', 'Warehouse']);
});

it('discovers both trunk endpoints once per logical call and keeps department and date filters', async () => {
  const id = captureLeg(viaCarrier).logicalCallId!;
  const exceptions = '/calls/exceptions?view=unknown_trunks';
  const rows = (await request(exceptions)).items;
  expect(rows).toHaveLength(2);
  for (const identifier of ['T3', 'T001']) {
    expect(rows).toContainEqual(expect.objectContaining({ identifier, callCount: 1, pbxId: pbx }));
    expect((await request('/organization')).unmappedTrunks).toContainEqual(
      expect.objectContaining({ trunk_identifier: identifier, call_count: 1, pbx_id: pbx }));
  }
  expect((await request(exceptions, undefined, supervisor)).total).toBe(0);
  db.prepare('UPDATE logical_calls SET department_id=? WHERE id=?').run(dept, id);
  expect((await request(exceptions + '&search=t3', undefined, supervisor)).total).toBe(1);
  expect((await request(exceptions + '&endDate=2026-02-27')).total).toBe(0);
  mapNecAndCarrier();
  expect((await request(exceptions)).total).toBe(0);
  expect((await request('/organization')).unmappedTrunks).toHaveLength(0);
});

it('shows the same extension and destination on the dashboard and preserves the captured route', async () => {
  mapNecAndCarrier();
  const carrier = captureLeg(viaCarrier);
  const station = captureLeg({ ...viaTie, call_identifier: 'A0010043' });
  const { recentCalls } = await request('/dashboard/summary');
  expect(recentCalls).toContainEqual(expect.objectContaining({ id: carrier.logicalCallId,
    callingParty: 'T3', calledParty: 'T001', displayFrom: '5501', displayTo: '84226888', billingStatus: 'RATED' }));
  expect(recentCalls).toContainEqual(expect.objectContaining({ id: station.logicalCallId,
    callingParty: 'T3', calledParty: '2301', displayFrom: '5501', displayTo: '2301', billingStatus: 'FREE' }));
});

it('replays a committed re-rate only for the original selection without repeating history', async () => {
  const id = call('retry');
  const path = '/rating/rerate';
  const body = { requestKey: 'a'.repeat(32), periodId: period };
  await rejected(path, { requestKey: '' }, 400);
  const result = await request(path, body);
  expect(result).toEqual({ rerated: 1, overrideAppliedCount: 0 });
  call('arrived-after-commit');
  expect(await request(path, body)).toEqual({ ...result, replayed: true });
  await rejected(path, { requestKey: body.requestKey }, 409);
  expect(chargedIds()).toEqual([id]);
  expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='RERATE_CALLS'").pluck().get()).toBe(1);
  expect(await request(path, { ...body, requestKey: 'b'.repeat(32) })).toMatchObject({ rerated: 2 });
});

it('rolls back charges and audit together when the re-rate receipt cannot be recorded', async () => {
  const id = call('rollback');
  const path = '/rating/rerate';
  const body = { requestKey: 'c'.repeat(32) };
  db.exec("CREATE TEMP TRIGGER reject_receipt BEFORE INSERT ON rerate_receipts BEGIN SELECT RAISE(ABORT, 'receipt failure'); END");
  await rejected(path, body, 500);
  expect(chargedIds()).toEqual([]);
  expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='RERATE_CALLS'").pluck().get()).toBe(0);
  db.exec('DROP TRIGGER reject_receipt');
  expect(await request(path, body)).toMatchObject({ rerated: 1 });
  expect(chargedIds()).toEqual([id]);
});
