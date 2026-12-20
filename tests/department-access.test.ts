import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-department-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});
import { signToken, type UserRole } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';

let server: http.Server;
let base: string;

function user(role: UserRole, departmentId: number | null = null) {
  const username = role + (departmentId ?? '');
  const email = 'operator@example.test';
  const id = Number(db.prepare('INSERT INTO users (username, full_name, email, role, password_hash, department_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(username, role, email, role, '', departmentId).lastInsertRowid);
  const token = () => signToken({ id, username, fullName: role, role, departmentId, email });
  const bearer = token();
  const request = (url: string, body?: object, method = body ? 'POST' : 'GET') =>
    fetch(base + url, { method, headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { id, token, request, async json(url: string, body?: object) {
    const response = await request(url, body);
    expect(response.status, url).toBe(200);
    return response.json();
  } };
}

let admin: ReturnType<typeof user>, supervisor: ReturnType<typeof user>, unassigned: ReturnType<typeof user>;
let own: number, other: number, ownCall: number, otherCall: number, otherAlert: number, period: number;
const filters = { startDate: '2026-04-01', endDate: '2026-04-30', reportType: 'detailed_calls' };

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
  period = Number(db.prepare("INSERT INTO billing_periods (period_code, start_date, end_date) VALUES ('2026-04','2026-04-01','2026-04-30')").run().lastInsertRowid);
  function fixture(name: string) {
    const dept = Number(db.prepare('INSERT INTO departments (name, site_id) VALUES (?, ?)').run(name, pbx.site_id).lastInsertRowid);
    const call = Number(db.prepare(`INSERT INTO logical_calls (correlation_key, pbx_id, site_id, department_id,
      started_at, ended_at, total_duration_sec, direction, destination_type, outcome, billing_status, calling_party, called_party, billing_period_id)
      VALUES (?, ?, ?, ?, '2026-04-12T10:00:00Z', '2026-04-12T10:01:00Z', 60, 'OUTBOUND', 'IDD', 'ANSWERED', 'RATED', '2001', '12345', ?)`)
      .run(name, pbx.id, pbx.site_id, dept, period).lastInsertRowid);
    const alert = Number(db.prepare("INSERT INTO alert_events (pbx_id, logical_call_id, severity, title, details) VALUES (?, ?, 'warning', ?, ?)")
      .run(pbx.id, call, name, name).lastInsertRowid);
    db.prepare("INSERT INTO billing_adjustments (billing_period_id, department_id, amount_centavos, reason, created_by) VALUES (?, ?, -500, ?, 'admin')")
      .run(period, dept, name);
    return [dept, call, alert];
  }
  [own, ownCall] = fixture('Own');
  [other, otherCall, otherAlert] = fixture('Other');
  admin = user('Super Administrator');
  supervisor = user('Supervisor', own);
  unassigned = user('Supervisor');
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('limits calls, chargebacks, directory, PBX coverage and tariff adjustments to the assigned department', async () => {
  const op = supervisor;
  expect((await op.json('/calls')).items.map((r: { id: number }) => r.id)).toEqual([ownCall]);
  expect((await op.request('/calls/' + otherCall)).status).toBe(403);
  expect((await op.request('/smdr/errors')).status).toBe(403);
  const charges = await op.json('/accounting/chargeback?periodId=' + period);
  expect(charges.rows).toMatchObject([{ departmentId: own, totalCalls: 1 }]);
  expect(charges.adjustments).toMatchObject([{ department_id: own }]);
  expect((await op.json('/organization')).departments).toMatchObject([{ id: own }]);
  const tariffs = await op.json('/tariffs');
  expect(tariffs.adjustments).toMatchObject([{ department_id: own }]);
  expect(tariffs.ratedCallCounts.IDD).toBe(1);
  const days = Object.values((await op.json('/pbx')).coverage).flat() as Array<{ hours: Array<{ count: number }> }>;
  expect(days.flatMap((d) => d.hours).reduce((n, h) => n + h.count, 0)).toBe(1);
});

it('keeps reports scoped even with a conflicting filter or a direct download link', async () => {
  const scoped = { ...filters, departmentId: other };
  expect((await supervisor.json('/reports/preview', scoped)).totalCalls).toBe(1);
  const result = await supervisor.json('/reports/generate', { ...scoped, format: 'csv' });
  expect(result.rowCount).toBe(1);
  expect((await supervisor.request('/reports/' + result.jobId + '/download')).status).toBe(200);
  const foreign = await admin.json('/reports/generate', { ...scoped, format: 'csv' });
  expect((await supervisor.request('/reports/' + foreign.jobId + '/download')).status).toBe(403);
  db.prepare('UPDATE report_jobs SET filters_json = ? WHERE id = ?')
    .run(JSON.stringify({ departmentId: own, departmentUnassigned: true }), foreign.jobId);
  expect((await supervisor.request('/reports/' + foreign.jobId + '/download')).status).toBe(403);
  db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < 65)
    INSERT INTO report_jobs (report_type, format, filters_json, generated_by)
    SELECT 'detailed_calls', 'csv', ?, 'other' FROM seq`).run(JSON.stringify({ departmentId: other }));
  expect((await supervisor.json('/calls?reportType=detailed_calls')).total).toBe(1);
  expect((await supervisor.json('/reports/catalog')).jobs).toMatchObject([{ id: result.jobId }]);
});

it('only permits acknowledgement of alerts in the assigned department', async () => {
  expect((await supervisor.json('/alerts')).events).toMatchObject([{ logical_call_id: ownCall }]);
  expect((await supervisor.request('/alerts/' + otherAlert + '/acknowledge', {})).status).toBe(403);
  expect(await supervisor.json('/alerts/acknowledge-all', {})).toMatchObject({ updated: 1 });
  expect(db.prepare('SELECT acknowledged FROM alert_events WHERE id = ?').pluck().get(otherAlert)).toBe(0);
});

it.each(['Auditor', 'Report Viewer'] as const)('retains enterprise read access for %s', async (role) => {
  const op = user(role);
  expect((await op.json('/calls')).total).toBe(2);
  expect((await op.json('/reports/preview', filters)).totalCalls).toBe(2);
  expect((await op.json('/alerts')).events).toHaveLength(2);
  expect((await op.request('/alerts/acknowledge-all', {})).status).toBe(403);
});

it('requires a department at creation and lets only a Super Administrator assign legacy accounts', async () => {
  expect((await admin.request('/admin/users', { username: 'newuser', fullName: 'Test User', email: 'new@example.test',
    role: 'Supervisor', password: 'TestOnly123!' })).status).toBe(400);
  expect((await unassigned.json('/calls')).total).toBe(0);
  expect((await unassigned.json('/reports/preview', filters)).totalCalls).toBe(0);
  expect((await unassigned.json('/alerts')).events).toEqual([]);
  const url = '/admin/users/' + unassigned.id + '/department';
  expect((await supervisor.request(url, { departmentId: other }, 'PATCH')).status).toBe(403);
  expect((await admin.request(url, { departmentId: 999999 }, 'PATCH')).status).toBe(404);
  expect((await admin.request(url, { departmentId: other }, 'PATCH')).status).toBe(200);
  expect((await unassigned.request('/calls')).status).toBe(401);
  const fresh = await fetch(base + '/calls', { headers: { Authorization: 'Bearer ' + unassigned.token() } });
  expect((await fresh.json()).items).toMatchObject([{ id: otherCall }]);
});

it('pages quarantine results within the selected site and keeps older entries reachable', async () => {
  const content = Array.from({ length: 105 }, (_, i) => 'fragment-' + i).join('\n');
  expect(await admin.json('/smdr/import', { pbxId: 1, content })).toMatchObject({ quarantined: 105 });
  const page1 = await admin.json('/smdr/errors?siteId=1');
  expect(page1.pagination).toEqual({ page: 1, pages: 2, total: 105, unresolved: 105 });
  expect(page1.errors).toHaveLength(100);
  const page2 = await admin.json('/smdr/errors?siteId=1&page=2');
  expect(page2.errors.map((e: { raw_text: string }) => e.raw_text))
    .toEqual(['fragment-4', 'fragment-3', 'fragment-2', 'fragment-1', 'fragment-0']);
  expect((await admin.json('/smdr/errors?siteId=999&page=2')).pagination)
    .toEqual({ page: 1, pages: 1, total: 0, unresolved: 0 });
  expect((await admin.request('/smdr/errors?page=0')).status).toBe(400);
  expect((await supervisor.request('/smdr/errors?page=2')).status).toBe(403);
});

it('rejects malformed historical import scopes before storing captures', async () => {
  for (const scope of [{ importYear: [2025] }, { importYear: '2.025e3' }, { startDate: 20250101, endDate: 20251231 }]) {
    const res = await admin.request('/smdr/import', { pbxId: 1, content: 'invalid-scope', ...scope });
    expect(res.status).toBe(400);
  }
  expect(db.prepare("SELECT id FROM raw_smdr_records WHERE raw_text = 'invalid-scope'").get()).toBeUndefined();
});

it('pages the full alert feed per department and preserves the original acknowledgement', async () => {
  db.exec('SAVEPOINT pagedAlerts');
  try {
    db.exec('DELETE FROM alert_events');
    const add = db.prepare("INSERT INTO alert_events (pbx_id,logical_call_id,severity,title,details,acknowledged) VALUES (1,?,'warning','Event','Details',?)");
    const oldId = Number(add.run(ownCall, 1).lastInsertRowid);
    const firstId = Number(add.run(ownCall, 0).lastInsertRowid);
    for (let i = 0; i < 104; i++) add.run(ownCall, 0);
    add.run(otherCall, 0);
    const first = await supervisor.json('/alerts?siteId=1&status=open');
    expect(first.events).toHaveLength(100);
    expect(first.pagination).toMatchObject({ total: 105, open: 105, page: 1, pages: 2 });
    const second = await supervisor.json('/alerts?status=open&page=30');
    expect(second.events).toHaveLength(5);
    expect(second.pagination.page).toBe(2);
    expect((await supervisor.json('/alerts?status=ack')).events).toMatchObject([{ id: oldId }]);
    expect((await user('Employee').json('/alerts')).pagination.total).toBe(0);
    await supervisor.json('/alerts/' + firstId + '/acknowledge', {});
    await admin.json('/alerts/' + firstId + '/acknowledge', {});
    expect(db.prepare('SELECT acknowledged_by FROM alert_events WHERE id=?').pluck().get(firstId)).toBe('Supervisor' + own);
    add.run(ownCall, 0);
    expect(await supervisor.json('/alerts/acknowledge-all', { throughId: first.pagination.throughId, siteId: 1 })).toMatchObject({ updated: 104 });
    expect((await admin.json('/alerts?status=open')).events).toHaveLength(2);
    for (const qs of ['page=0', 'status=closed', 'siteId=1&siteId=2']) {
      expect((await admin.request('/alerts?' + qs)).status).toBe(400);
    }
    expect((await admin.request('/alerts/acknowledge-all', { throughId: 0 })).status).toBe(400);
  } finally {
    db.exec('ROLLBACK TO pagedAlerts; RELEASE pagedAlerts');
  }
});

it('restores a valid page after call and exception results shrink', async () => {
  for (const path of ['/calls?', '/calls/exceptions?view=unknown_extensions&', '/calls/exceptions?view=zero_usage&']) {
    const page = await admin.json(path + 'page=999');
    expect(page.page).toBe(1);
    expect(page.items).toHaveLength(page.total);
  }
});
