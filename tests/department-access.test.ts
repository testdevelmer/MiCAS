import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-department-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});
import { hashPassword, signToken, type UserRole } from '../src/server/auth.ts';
import { db, initSchema, REPORT_JOB_DEPARTMENT_SQL } from '../src/server/db.ts';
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
  seedInitialData();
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

it('loads only site labels for the authenticated workspace filter', async () => {
  expect((await fetch(base + '/organization/sites')).status).toBe(401);
  for (const operator of [admin, supervisor]) {
    const { sites } = await operator.json('/organization');
    const labels = sites.map(({ id, name }: { id: number; name: string }) => ({ id, name }));
    expect(await operator.json('/organization/sites')).toEqual({ sites: labels });
  }
});

it('rolls back account changes and issues no session if the audit write fails', async () => {
  db.exec('SAVEPOINT account_failure');
  try {
    const currentPassword = 'TestOriginal123';
    const newPassword = 'TestChanged456';
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(currentPassword), admin.id);
    const accounts = () => db.prepare('SELECT * FROM users ORDER BY id').all();
    const before = accounts();
    db.exec(`CREATE TEMP TRIGGER reject_account_audit BEFORE INSERT ON audit_logs
      BEGIN SELECT RAISE(ABORT, 'simulated audit failure'); END`);
    const attempts = [
      () => admin.request('/auth/login', { username: 'Super Administrator', password: currentPassword }),
      () => admin.request('/auth/password', { currentPassword, newPassword }, 'PUT'),
      () => admin.request('/admin/users/' + admin.id + '/reset-password', { newPassword }),
      () => admin.request('/admin/users', {
        username: 'fixture', email: 'test@example.org', fullName: 'Test User', role: 'Auditor', password: newPassword,
      }),
    ];
    for (const attempt of attempts) {
      const response = await attempt();
      expect(response.status, response.url).toBe(500);
      expect(response.headers.has('set-cookie')).toBe(false);
      expect(accounts()).toEqual(before);
      expect((await admin.request('/auth/me')).status).toBe(200);
    }
  } finally {
    db.exec('ROLLBACK TO account_failure; RELEASE account_failure');
  }
});

it('rejects an obsolete password reset after another change and keeps the winning credentials', async () => {
  db.exec('SAVEPOINT reset_conflict');
  try {
    const overview = await admin.json('/admin/overview');
    const target = overview.users.find((u: { id: number }) => u.id === supervisor.id);
    expect(target).not.toHaveProperty('token_version');
    expect(target.accessRevision).toMatch(/^[a-f0-9]{64}$/);
    const endpoint = '/admin/users/' + supervisor.id + '/reset-password';
    const reset = (newPassword: string) => admin.request(endpoint, { newPassword, expectedRevision: target.accessRevision });
    expect((await reset('TestChanged123')).status).toBe(200);
    expect((await supervisor.request('/auth/me')).status).toBe(401);
    expect((await reset('TestChanged456')).status).toBe(409);
    expect((await admin.request('/auth/login', { username: target.username, password: 'TestChanged123' })).status).toBe(200);
    expect(db.prepare("SELECT id FROM audit_logs WHERE action = 'RESET_USER_PASSWORD' AND entity_id = ?")
      .all(String(supervisor.id))).toHaveLength(1);
  } finally {
    db.exec('ROLLBACK TO reset_conflict; RELEASE reset_conflict');
  }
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
  expect(tariffs.departments).toEqual([{ id: own, name: 'Own' }]);
  expect((await admin.json('/tariffs')).departments).toEqual(expect.arrayContaining([
    { id: own, name: 'Own' }, { id: other, name: 'Other' },
  ]));
  expect(tariffs.adjustments).toMatchObject([{ department_id: own }]);
  expect(tariffs.ratedCallCounts.IDD).toBe(1);
  const days = Object.values((await op.json('/pbx')).coverage).flat() as Array<{ hours: Array<{ count: number }> }>;
  expect(days.flatMap((d) => d.hours).reduce((n, h) => n + h.count, 0)).toBe(1);
});

it('keeps reports scoped even with a conflicting filter or a direct download link', async () => {
  const scoped = { ...filters, departmentId: other };
  const exportRequest = { ...scoped, format: 'csv', requestKey: 'b'.repeat(32) };
  expect((await supervisor.json('/reports/preview', scoped)).totalCalls).toBe(1);
  const result = await supervisor.json('/reports/generate', exportRequest);
  expect(await supervisor.json('/reports/generate', exportRequest)).toMatchObject({ jobId: result.jobId, replayed: true });
  expect(result.rowCount).toBe(1);
  expect((await supervisor.request('/reports/' + result.jobId + '/download')).status).toBe(200);
  const foreign = await admin.json('/reports/generate', exportRequest);
  expect(foreign.jobId).not.toBe(result.jobId);
  expect((await supervisor.request('/reports/' + foreign.jobId + '/download')).status).toBe(403);
  db.prepare('UPDATE report_jobs SET filters_json = ? WHERE id = ?')
    .run(JSON.stringify({ departmentId: own, departmentUnassigned: true }), foreign.jobId);
  expect((await supervisor.request('/reports/' + foreign.jobId + '/download')).status).toBe(403);
  db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < 65)
    INSERT INTO report_jobs (report_type, format, filters_json, generated_by)
    SELECT 'detailed_calls', 'csv', ?, 'other' FROM seq`).run(JSON.stringify({ departmentId: other }));
  expect((await supervisor.json('/calls?reportType=detailed_calls')).total).toBe(1);
  const legacy = db.prepare(`INSERT INTO report_jobs (report_type, format, filters_json, generated_by)
    VALUES ('detailed_calls', 'csv', ?, 'legacy')`);
  legacy.run('broken');
  legacy.run(JSON.stringify({ departmentId: String(own) }));
  expect((await supervisor.json('/reports/catalog')).jobs).toMatchObject([{ id: result.jobId }]);
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM report_jobs
    WHERE ${REPORT_JOB_DEPARTMENT_SQL} = ? ORDER BY id DESC`).all(own);
  expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringContaining('idx_report_jobs_department_recent') }));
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
  expect((await unassigned.json('/calls/exceptions?view=zero_usage')).siteGaps).toEqual([]);
  expect((await unassigned.json('/tariffs')).departments).toEqual([]);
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
  const summary = await admin.json('/smdr/errors?view=summary&siteId=1');
  expect(summary).toMatchObject({ rawRecords: [], errors: [], pagination: page1.pagination });
  expect(summary.controllers.length).toBeGreaterThan(0);
  expect((await admin.request('/smdr/errors?view=bogus')).status).toBe(400);
  const raw = await admin.json('/smdr/errors?view=raw&siteId=1&page=2');
  expect(raw.errors).toEqual([]);
  expect(raw.rawRecords[0]).toMatchObject({
    id: page1.errors[0].raw_record_id, error_code: page1.errors[0].error_code, error_message: page1.errors[0].error_message,
  });
  const page2 = await admin.json('/smdr/errors?siteId=1&page=2&view=quarantine');
  expect(page2.rawRecords).toEqual([]);
  expect(page2.errors.map((e: { raw_text: string }) => e.raw_text))
    .toEqual(['fragment-4', 'fragment-3', 'fragment-2', 'fragment-1', 'fragment-0']);
  expect((await admin.json('/smdr/errors?siteId=999&page=2')).pagination)
    .toEqual({ page: 1, pages: 1, total: 0, unresolved: 0 });
  expect((await admin.request('/smdr/errors?page=0')).status).toBe(400);
  expect((await supervisor.request('/smdr/errors?page=2')).status).toBe(403);
});

it('checks the reviewed controller before accepting pasted or uploaded records', async () => {
  db.exec('SAVEPOINT captureDestination');
  try {
    const controller = (await admin.json('/smdr/errors?siteId=1')).controllers.find((c: { id: number }) => c.id === 1);
    expect(controller).not.toHaveProperty('ip_address');
    const expectedRevision = controller.configRevision;
    expect(expectedRevision).toMatch(/^[a-f0-9]{64}$/);
    db.exec("UPDATE pbx_systems SET last_connected_at = datetime('now') WHERE id=1");
    const payload = { pbxId: 1, content: 'new-fragment', expectedRevision };
    expect((await admin.request('/smdr/import', { ...payload, expectedRevision: [] })).status).toBe(400);
    expect((await admin.request('/smdr/import', { ...payload, content: '  ' })).status).toBe(400);
    db.exec("UPDATE pbx_systems SET name = name || ' updated' WHERE id=1");
    expect((await admin.request('/smdr/import', payload)).status).toBe(409);
    const form = new FormData();
    form.append('pbxId', '1');
    form.append('expectedRevision', expectedRevision);
    form.append('file', new Blob([payload.content]), 'capture.txt');
    const upload = await fetch(base + '/smdr/import', {
      method: 'POST', headers: { Authorization: 'Bearer ' + admin.token() }, body: form,
    });
    expect(upload.status).toBe(409);
    expect(db.prepare('SELECT id FROM raw_smdr_records WHERE raw_text=?').get(payload.content)).toBeUndefined();
  } finally {
    db.exec('ROLLBACK TO captureDestination; RELEASE captureDestination');
  }
});

it('rejects malformed historical import scopes before storing captures', async () => {
  for (const scope of [{ importYear: [2025] }, { importYear: '2.025e3' }, { startDate: 20250101, endDate: 20251231 }]) {
    const res = await admin.request('/smdr/import', { pbxId: 1, content: 'invalid-scope', ...scope });
    expect(res.status).toBe(400);
  }
  expect(db.prepare("SELECT id FROM raw_smdr_records WHERE raw_text = 'invalid-scope'").get()).toBeUndefined();
});

it('pins alert pages across arrivals and rejects a changed review without acknowledging unseen events', async () => {
  db.exec('SAVEPOINT reviewedAlerts');
  try {
    db.exec('DELETE FROM alert_events');
    const add = db.prepare(`INSERT INTO alert_events (pbx_id,logical_call_id,severity,title,details)
      VALUES (1,?,'warning','Event','Details')`);
    const hidden = Number(add.run(otherCall).lastInsertRowid);
    const visible = Number(add.run(ownCall).lastInsertRowid);
    for (let i = 0; i < 100; i++) add.run(ownCall);
    const path = '/alerts?siteId=1&status=open&includeRules=0';
    const feed = await supervisor.json(path);
    const { throughId, revision } = feed.pagination;
    const selection = { siteId: 1, throughId, expectedRevision: revision };
    const page = path + '&page=2&throughId=' + throughId + '&expectedRevision=' + revision;
    const arrival = Number(add.run(ownCall).lastInsertRowid);
    const tail = await supervisor.json(page);
    expect(tail.events).toMatchObject([{ id: visible }]);
    expect(tail.pagination).toMatchObject({ revision, throughId, open: 101, newOpen: 1 });
    const rules = await supervisor.json('/alerts?includeEvents=0');
    expect(rules.events).toEqual([]);
    expect(rules.openAlerts).toBe(102);
    expect(rules.rules.length).toBeGreaterThan(0);
    for (const qs of ['includeEvents=bad', 'expectedRevision=bad', 'throughId=1', 'expectedRevision=' + revision]) {
      expect((await supervisor.request('/alerts?' + qs)).status).toBe(400);
    }
    expect((await supervisor.request(page + '&expectedRevision=' + revision)).status).toBe(400);
    expect((await supervisor.request('/alerts/acknowledge-all', { expectedRevision: revision })).status).toBe(400);
    expect((await supervisor.request('/alerts/acknowledge-all', { throughId, expectedRevision: null })).status).toBe(400);

    // A reattribution swaps the oldest visible event without changing counts or the newest ID.
    const swap = () => db.prepare(`UPDATE alert_events SET logical_call_id =
      CASE logical_call_id WHEN ? THEN ? ELSE ? END WHERE id IN (?,?)`)
      .run(ownCall, otherCall, ownCall, hidden, visible);
    swap();
    expect((await supervisor.request(page)).status).toBe(409);
    expect((await supervisor.request('/alerts/acknowledge-all', selection)).status).toBe(409);
    expect(db.prepare('SELECT SUM(acknowledged) FROM alert_events').pluck().get()).toBe(0);
    swap();
    expect(await supervisor.json('/alerts/acknowledge-all', selection)).toMatchObject({ updated: 101 });
    expect(db.prepare('SELECT id FROM alert_events WHERE acknowledged = 0 ORDER BY id').pluck().all())
      .toEqual([hidden, arrival]);
  } finally {
    db.exec('ROLLBACK TO reviewedAlerts; RELEASE reviewedAlerts');
  }
});

it('checks the selected site and reports when a different reviewer acknowledged an alert first', async () => {
  db.exec('SAVEPOINT concurrentAck');
  try {
    const id = db.prepare(`INSERT INTO alert_events (pbx_id,logical_call_id,severity,title,details)
      VALUES (1,?,'warning','Event','Details')`).run(ownCall).lastInsertRowid;
    const action = '/alerts/' + id + '/acknowledge';
    const { pagination } = await supervisor.json('/alerts?includeRules=0');
    expect((await supervisor.request(action, { siteId: 0 })).status).toBe(400);
    expect((await supervisor.request(action, { siteId: 99999 })).status).toBe(409);
    expect(await admin.json(action, { siteId: 1 })).toMatchObject({ updated: 1 });
    expect(await supervisor.json(action, {})).toMatchObject({ updated: 0 });
    expect((await supervisor.request('/alerts/acknowledge-all', {
      throughId: pagination.throughId, expectedRevision: pagination.revision,
    })).status).toBe(409);
    expect(db.prepare('SELECT acknowledged_by FROM alert_events WHERE id=?').pluck().get(id)).toBe('Super Administrator');
  } finally {
    db.exec('ROLLBACK TO concurrentAck; RELEASE concurrentAck');
  }
});

it('pages the full alert feed per department and preserves the original acknowledgement', async () => {
  db.exec('SAVEPOINT pagedAlerts');
  try {
    db.exec('DELETE FROM alert_events');
    const add = db.prepare("INSERT INTO alert_events (pbx_id,logical_call_id,severity,title,details,acknowledged) VALUES (1,?,'warning','Event','Details',?)");
    const oldId = Number(add.run(ownCall, 1).lastInsertRowid);
    const firstId = Number(add.run(ownCall, 0).lastInsertRowid);
    for (let i = 0; i < 104; i++) add.run(ownCall, 0);
    const newestId = Number(add.run(otherCall, 0).lastInsertRowid);
    const all = await admin.json('/alerts?includeRules=0');
    expect(all.pagination).toMatchObject({ total: 107, open: 106, throughId: newestId });
    expect(all.events[0]).toMatchObject({ id: newestId, acknowledged: 0, pbx_name: expect.any(String) });
    const tail = await admin.json('/alerts?includeRules=0&page=2');
    expect(tail.events.slice(-2)).toMatchObject([{ id: firstId, acknowledged: 0 }, { id: oldId, acknowledged: 1 }]);
    expect(await admin.json('/alerts/count')).toEqual({ openAlerts: 106 });
    expect(await supervisor.json('/alerts/count')).toEqual({ openAlerts: 105 });
    const first = await supervisor.json('/alerts?siteId=1&status=open');
    expect(first.events).toHaveLength(100);
    const feed = await supervisor.json('/alerts?siteId=1&status=open&includeRules=0');
    expect(feed.events).toEqual(first.events);
    expect(feed.pagination).toEqual(first.pagination);
    expect(feed.rules).toEqual([]);
    expect(feed.departmentSpend).toBeUndefined();
    expect(first.rules.length).toBeGreaterThan(0);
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
    for (const qs of ['page=0', 'status=closed', 'siteId=1&siteId=2', 'includeRules=bad']) {
      expect((await admin.request('/alerts?' + qs)).status).toBe(400);
    }
    expect((await admin.request('/alerts/acknowledge-all', { throughId: 0 })).status).toBe(400);
    expect(await admin.json('/alerts/acknowledge-all', { throughId: null })).toMatchObject({ ok: true });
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

it('scopes unknown identifiers and syncs assignments only within the missing date range', async () => {
  db.exec('SAVEPOINT mappings');
  try {
    const tag = db.prepare('UPDATE logical_calls SET extension_number=?, trunk_identifier=?, account_code=? WHERE id=?');
    tag.run('8888', ' t77 ', ' Ac3 ', ownCall);
    tag.run('7777', 'T78', 'aC3', otherCall);
    const trunks = '/calls/exceptions?view=unknown_trunks';
    const codes = '/calls/exceptions?view=unknown_account_codes';
    expect((await supervisor.json(trunks)).items).toMatchObject([{ identifier: 'T77', callCount: 1 }]);
    expect((await supervisor.json(codes)).items).toMatchObject([{ callCount: 1 }]);
    expect((await user('Department Manager').json(trunks)).items).toEqual([]);
    expect((await admin.json(trunks + '&startDate=2026-05-01')).total).toBe(0);
    expect((await admin.json(trunks + '&search=t78&page=9')).page).toBe(1);
    expect((await admin.json(codes)).items).toMatchObject([{ callCount: 2 }]);
    const { pbxId, firstSeenAt } = (await admin.json('/calls/exceptions?view=unknown_extensions&search=8888')).summaryByExtension[0];
    expect(firstSeenAt.slice(0, 10)).toBe('2026-04-12');
    const path = '/organization/extensions/resolve';
    const payload = {
      pbxId, extensionNumber: '8888', effectiveFrom: '2026-04-12',
      owner: { employeeCode: 'DIRECT1', fullName: 'First Employee', department: 'West' },
    };
    expect((await supervisor.request(path, payload)).status).toBe(403);
    const next = await admin.request(path, {
      ...payload, effectiveFrom: '2026-05-01', owner: { employeeCode: 'DIRECT2', fullName: 'Later Employee', department: own },
    });
    expect(next.status).toBe(201);
    expect((await next.json()).syncedCalls).toBe(0);
    const first = await admin.request(path, payload);
    expect(first.status).toBe(201);
    const result = await first.json();
    expect(result).toMatchObject({ syncedCalls: 1, effectiveTo: '2026-04-30' });
    const row = db.prepare('SELECT employee_id, department_id FROM logical_calls WHERE id = ?');
    expect(row.get(ownCall)).toEqual({ employee_id: result.employeeId, department_id: db.prepare("SELECT id FROM departments WHERE name='West'").pluck().get() });
    expect((await admin.request(path, { ...payload, owner: { employeeId: result.employeeId } })).status).toBe(409);
    expect((await admin.json('/calls/exceptions?view=unknown_extensions&search=8888')).total).toBe(0);
    expect(db.prepare('SELECT COUNT(*) FROM extension_assignments WHERE extension_id=?').pluck().get(result.id)).toBe(2);

    // A code takes precedence over the employee default, preserving independent center overrides.
    const inherited = Number(db.prepare("INSERT INTO cost_centers (code, name) VALUES ('DEPT', 'Department')").run().lastInsertRowid);
    const mapped = Number(db.prepare("INSERT INTO cost_centers (code, name) VALUES ('PROJ', 'Project')").run().lastInsertRowid);
    db.prepare('UPDATE employees SET cost_center_id=? WHERE id=?').run(inherited, result.employeeId);
    db.prepare('UPDATE logical_calls SET cost_center_id=?').run(inherited);
    const code = await admin.request('/organization/account-codes', { code: 'AC3', description: 'Project', costCenterId: mapped });
    expect(code.status).toBe(201);
    expect((await code.json()).syncedCalls).toBe(1);
    const cost = db.prepare('SELECT cost_center_id FROM logical_calls WHERE id=?').pluck();
    expect(cost.get(ownCall)).toBe(mapped);
    expect(cost.get(otherCall)).toBe(inherited);
    expect((await admin.json(codes)).total).toBe(0);

    db.prepare("UPDATE billing_periods SET status='locked' WHERE id=?").run(period);
    const locked = await admin.request(path, { ...payload, extensionNumber: '7777', owner: { employeeId: result.employeeId } });
    expect(locked.status).toBe(201);
    expect((await locked.json()).syncedCalls).toBe(0);
    expect(row.get(otherCall)).toEqual({ employee_id: null, department_id: other });
  } finally {
    db.exec('ROLLBACK TO mappings; RELEASE mappings');
  }
});

it('limits capture data, controller options and live totals to the selected site', async () => {
  db.exec('SAVEPOINT inspectorSite');
  try {
    const site = db.prepare("INSERT INTO sites(enterprise_id,name,site_code) VALUES (1,'Branch','BR')").run().lastInsertRowid;
    const pbx = db.prepare("INSERT INTO pbx_systems(name,site_id,ip_address,system_id,collection_enabled) VALUES ('Branch PBX',?,'192.0.2.41','041',0)").run(site).lastInsertRowid;
    const add = db.prepare("INSERT INTO raw_smdr_records(pbx_id,raw_text,record_length) VALUES (?,'line',4)");
    add.run(1);
    const capture = add.run(pbx).lastInsertRowid;
    const snapshot = await admin.json('/smdr/stream?siteId=' + site);
    expect(snapshot.lines.map((r: {id: number}) => r.id)).toEqual([capture]);
    expect(snapshot.controllers).toMatchObject([{ id: pbx }]);
    expect(snapshot.collectorSummary).toEqual({ total: 1, connected: 0, enabled: 0 });
    expect((await admin.json('/smdr/stream?pbxId=1&siteId=' + site)).lines).toEqual([]);
    expect((await admin.json('/smdr/errors?siteId=' + site)).controllers).toMatchObject([{ id: pbx }]);
    expect((await admin.json('/smdr/stream?siteId=99999')).collectorSummary).toEqual({ total: 0, connected: 0, enabled: 0 });
    expect(snapshot).toHaveProperty('spoolFiles');
    expect(await admin.json('/smdr/stream?includeStorage=0')).not.toHaveProperty('spoolFiles');
    for (const query of ['siteId=bad', 'pbxId=1&pbxId=2', 'sinceId=1&sinceId=2', 'source=typo',
      'limit=bad', 'limit=0', 'limit=10&limit=20', 'includeStorage=no']) {
      expect((await admin.request('/smdr/stream?' + query)).status).toBe(400);
    }
    expect((await admin.request('/smdr/import', { content: 'no target' })).status).toBe(400);
    expect((await admin.request('/smdr/import', { pbxId: 1, siteId: site, content: 'wrong site' })).status).toBe(409);
    const held = db.prepare(`INSERT INTO smdr_parse_errors(raw_record_id,pbx_id,error_code,error_message,raw_text,record_length)
      VALUES (?,?,'BAD_LENGTH','Review','line',4)`).run(capture, pbx).lastInsertRowid;
    for (const path of ['/smdr/reprocess', '/smdr/quarantine/dismiss']) {
      expect((await admin.request(path, {siteId: 1, errorIds: [held]})).status).toBe(409);
    }
    const retry = {siteId: site, errorIds: [held], importYear: 2023};
    expect(await admin.json('/smdr/reprocess', retry)).toEqual({resolved: 0, stillFailing: 1});
    expect(db.prepare('SELECT import_year FROM raw_smdr_records WHERE id=?').pluck().get(capture)).toBeNull();
    db.prepare('UPDATE smdr_parse_errors SET resolved=1 WHERE id=?').run(held);
    expect((await admin.request('/smdr/reprocess', retry)).status).toBe(409);
  } finally {
    db.exec('ROLLBACK TO inspectorSite; RELEASE inspectorSite');
  }
});

it('returns every capture in order across a burst larger than the live cursor page', async () => {
  db.exec('SAVEPOINT burst');
  try {
    const add = db.prepare("INSERT INTO raw_smdr_records(pbx_id,raw_text,record_length) VALUES (1,'line',4)");
    const start = add.run().lastInsertRowid;
    const ids = Array.from({ length: 24 }, () => add.run().lastInsertRowid);
    const stream = '/smdr/stream?limit=10&source=tcp';
    const latest = await admin.json(stream);
    expect(latest.lines.map((r: { id: number }) => r.id)).toEqual(ids.slice(-10));
    const received: number[] = [];
    let cursor = start;
    for (let i = 0; i < 3; i++) {
      const page = await admin.json(stream + '&sinceId=' + cursor);
      received.push(...page.lines.map((r: { id: number }) => r.id));
      cursor = page.latestId;
    }
    expect(received).toEqual(ids);
    expect(await admin.json(stream + '&sinceId=' + cursor)).toMatchObject({ lines: [], latestId: cursor });
  } finally {
    db.exec('ROLLBACK TO burst; RELEASE burst');
  }
});

it('shows a supervisor only their current holder and withholds other departments’ assignment history', async () => {
  db.exec('SAVEPOINT holder_scope');
  try {
    const { id, site_id } = db.prepare('SELECT id, site_id FROM pbx_systems LIMIT 1').get() as { id: number; site_id: number };
    const add = db.prepare('INSERT INTO employees(employee_code,full_name,department_id,site_id) VALUES(?,?,?,?)');
    const first = add.run('A22', 'Present Employee', own, site_id).lastInsertRowid;
    const second = add.run('B22', 'Scheduled Employee', other, site_id).lastInsertRowid;
    const ext = db.prepare("INSERT INTO extensions(pbx_id,extension_number,label) VALUES(?,'9922','Scheduled Employee')").run(id).lastInsertRowid;
    const assign = db.prepare('INSERT INTO extension_assignments(extension_id,employee_id,effective_from,effective_to) VALUES(?,?,?,?)');
    assign.run(ext, second, '2000-01-01', '2002-01-01');
    assign.run(ext, first, '2002-01-02', '2098-12-31');
    assign.run(ext, second, '2099-01-01', null);
    const scoped = await supervisor.json('/organization');
    expect(scoped.extensions.find((e: { id: number }) => e.id === ext)).toMatchObject({
      assigned_employee: 'Present Employee', previous_employee: null, history_count: 0,
    });
    expect(JSON.stringify(scoped)).not.toContain('Scheduled Employee');
    for (const row of [...scoped.extensions, ...scoped.employees]) {
      expect(row).not.toHaveProperty('review');
      expect(row).not.toHaveProperty('revision');
    }
    const path = '/organization/extensions/' + ext + '/history';
    expect((await supervisor.request(path)).status).toBe(403);
    expect((await admin.json(path)).assignments).toHaveLength(3);
  } finally { db.exec('ROLLBACK TO holder_scope; RELEASE holder_scope'); }
});

it('keeps historical spend at the call site when a department moves, without widening supervisor scope', async () => {
  db.exec('SAVEPOINT move_department');
  try {
    const site = db.prepare('SELECT site_id FROM logical_calls WHERE id=?').pluck().get(ownCall);
    const moved = db.prepare("INSERT INTO sites (enterprise_id,name,site_code) SELECT enterprise_id,'Moved','MOVED' FROM sites WHERE id=?")
      .run(site).lastInsertRowid;
    db.prepare('UPDATE departments SET site_id=? WHERE id=?').run(moved, own);
    db.prepare('UPDATE logical_calls SET subscriber_charge_centavos=1500 WHERE id IN (?,?)').run(ownCall, otherCall);
    db.exec("UPDATE alert_rules SET threshold_value=1000 WHERE rule_type='dept_spend_limit'");
    const historical = await supervisor.json('/alerts?siteId=' + site);
    expect(historical.departmentSpend).toMatchObject([{ departmentId: own, callCount: 1, subscriberChargeCentavos: 1500 }]);
    expect(historical.rules).toContainEqual(expect.objectContaining({ rule_type: 'dept_spend_limit', matchingCount: 1 }));
    expect((await admin.json('/alerts?siteId=' + site)).departmentSpend).toContainEqual(
      expect.objectContaining({ departmentId: own, subscriberChargeCentavos: 1500 }));
    expect((await supervisor.json('/alerts?siteId=' + moved)).departmentSpend).toMatchObject([
      { departmentId: own, callCount: 0, subscriberChargeCentavos: 0 },
    ]);
  } finally {
    db.exec('ROLLBACK TO move_department; RELEASE move_department');
  }
});

it('applies an explicit account state once, including session revocation and auditing', async () => {
  const operator = user('Employee', own);
  const path = '/admin/users/' + operator.id + '/toggle';
  const change = (active: boolean) => admin.request(path, { active }, 'PATCH');
  const state = () => db.prepare('SELECT active, token_version FROM users WHERE id=?').get(operator.id);
  expect(await (await change(false)).json()).toEqual({ active: false });
  const disabled = state();
  expect((await operator.request('/calls')).status).toBe(401);
  expect(await (await change(false)).json()).toEqual({ active: false });
  expect(state()).toEqual(disabled);
  expect((await admin.request(path, {}, 'PATCH')).status).toBe(400);
  expect((await admin.request(path, { active: 'false' }, 'PATCH')).status).toBe(400);
  expect((await change(true)).status).toBe(200);
  expect((await change(true)).status).toBe(200);
  expect(state()).toMatchObject({ active: 1 });
  expect((await operator.request('/calls')).status).toBe(401);
  expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='TOGGLE_USER_ACTIVE' AND entity_id=?")
    .pluck().get(String(operator.id))).toBe(2);
});

it('rejects stale department assignments including a previously unassigned operator', async () => {
  const operator = user('Department Manager');
  const path = '/admin/users/' + operator.id + '/department';
  const assign = (departmentId: number, expectedDepartmentId: number | null) =>
    admin.request(path, { departmentId, expectedDepartmentId }, 'PATCH');
  expect((await assign(own, null)).status).toBe(200);
  expect((await assign(other, null)).status).toBe(409);
  expect((await assign(other, own)).status).toBe(200);
  expect((await assign(own, own)).status).toBe(409);
  expect(db.prepare('SELECT department_id FROM users WHERE id=?').pluck().get(operator.id)).toBe(other);
});

it('guards PBX saves against new controller and site settings while ignoring live counters', async () => {
  const controller = async () => (await admin.json('/pbx')).controllers[0];
  const before = await controller();
  const change = (name: string) => admin.request('/pbx/' + before.id,
    { name, expectedRevision: before.configRevision }, 'PUT');
  db.exec('SAVEPOINT settings');
  try {
    db.prepare('UPDATE pbx_systems SET records_received=records_received+1 WHERE id=?').run(before.id);
    expect((await controller()).configRevision).toBe(before.configRevision);
    db.prepare("UPDATE sites SET name='New location' WHERE id=?").run(before.site_id);
    expect((await change('Overwrite')).status).toBe(409);
    db.prepare('UPDATE sites SET name=? WHERE id=?').run(before.site_name, before.site_id);
    expect((await change('Updated')).status).toBe(200);
    expect((await change('Stale')).status).toBe(409);
    expect((await controller()).name).toBe('Updated');
    const path = '/pbx/' + before.id;
    const changeArea = await admin.request(path, {
      siteName: 'Updated location', homeAreaCode: before.site_home_area_code === '02' ? '032' : '02',
    }, 'PUT');
    expect(changeArea.status).toBe(200);
    expect((await controller()).site_home_area_code).toBe(before.site_home_area_code);
    const plan = db.prepare('SELECT id FROM tariff_plans LIMIT 1').pluck().get() as number;
    db.prepare('UPDATE pbx_systems SET default_tariff_plan_id = NULL WHERE id = ?').run(before.id);
    const setPlan = () => admin.request(path + '/tariff-plan', { tariffPlanId: plan, expectedPlanId: null }, 'PUT');
    expect((await setPlan()).status).toBe(200);
    expect((await setPlan()).status).toBe(409);
  } finally {
    db.exec('ROLLBACK TO settings; RELEASE settings');
  }
});

it('validates PBX hosts and withholds invalid legacy diagnostic commands', async () => {
  const controller = (await admin.json('/pbx')).controllers[0];
  const change = (ipAddress: string) => admin.request('/pbx/' + controller.id, { ipAddress }, 'PUT');
  db.exec('SAVEPOINT address');
  try {
    db.prepare('UPDATE pbx_systems SET collection_enabled=0, ip_address=? WHERE id=?').run('host with spaces', controller.id);
    expect((await admin.json('/pbx')).controllers[0].probeCommand).toBeNull();
    expect((await admin.request('/pbx/' + controller.id + '/test', {})).status).toBe(400);
    for (const host of ['host with spaces', 'https://example.test', '999.2.2.2', 'pbx:1752', '-invalid']) {
      expect((await change(host)).status, host).toBe(400);
    }
    for (const host of ['192.0.2.1', 'pbx.example.test', '::1', 'local-pbx']) {
      expect((await change(host)).status, host).toBe(200);
      expect((await admin.json('/pbx')).controllers[0].probeCommand).toBe('nc -vz ' + host + ' ' + controller.smdr_port);
    }
  } finally {
    db.exec('ROLLBACK TO address; RELEASE address');
  }
});

it('limits coverage to seven days ending at the department’s latest call, including boundary hours', async () => {
  db.exec('SAVEPOINT coverage');
  try {
    db.prepare("UPDATE logical_calls SET started_at='2026-04-12T23:59:59.999Z' WHERE id=?").run(ownCall);
    db.prepare("UPDATE logical_calls SET started_at='2026-05-10T00:00:00Z' WHERE id=?").run(otherCall);
    const pbxId = db.prepare('SELECT pbx_id FROM logical_calls WHERE id=?').pluck().get(ownCall) as number;
    const event = db.prepare("INSERT INTO pbx_connection_events (pbx_id,event_type,message,occurred_at) VALUES (?, 'disconnect', 'Gap', ?)");
    event.run(pbxId, '2026-04-06 00:00:00');
    event.run(pbxId, '2026-04-12 23:59:59');
    event.run(pbxId, '2026-04-13 00:00:00');
    const days = (await supervisor.json('/pbx')).coverage[pbxId];
    expect(days).toHaveLength(7);
    expect(days[0].date).toBe('2026-04-06');
    expect(days[0].hours[0]).toMatchObject({ state: 'gap', count: 0 });
    expect(days[6].date).toBe('2026-04-12');
    expect(days[6].hours[23]).toMatchObject({ state: 'ok', count: 1 });
    expect((await admin.json('/pbx')).coverage[pbxId][6].date).toBe('2026-05-10');
  } finally {
    db.exec('ROLLBACK TO coverage; RELEASE coverage');
  }
});

it('validates the action for every selected quarantine row and rolls back on failed audit writes', async () => {
  db.exec('SAVEPOINT reviewQueue');
  try {
    function held(code: string) {
      const raw = db.prepare(`INSERT INTO raw_smdr_records(pbx_id,raw_text,record_length,parse_status,source_type)
        VALUES (1,'fragment',8,'quarantined','import')`).run().lastInsertRowid;
      return Number(db.prepare(`INSERT INTO smdr_parse_errors(raw_record_id,pbx_id,error_code,error_message,raw_text,record_length)
        VALUES (?,1,?,'Review','fragment',8)`).run(raw, code).lastInsertRowid);
    }
    const overlap = held('OVERLAP_DUPLICATE_REVIEW');
    const ordinary = held('BAD_LENGTH');
    const errorIds = [overlap, ordinary];
    const dismiss = '/smdr/quarantine/dismiss';
    const retry = '/smdr/reprocess';
    expect((await admin.request(dismiss, { errorIds })).status).toBe(409);
    expect((await admin.request(retry, { errorIds, acceptOverlapDuplicate: true })).status).toBe(409);
    expect((await admin.request(retry, { errorIds })).status).toBe(409);
    expect((await admin.request(retry, { errorIds: [overlap], acceptOverlapDuplicate: true, importYear: 2025 })).status).toBe(400);
    expect((await admin.request(retry, { errorIds: Array(201).fill(ordinary) })).status).toBe(400);
    const second = held('BAD_LENGTH');
    const queue = await admin.json('/smdr/errors');
    const revisions = Object.fromEntries(queue.errors.map((e: { id: number; revision: string }) => [e.id, e.revision]));
    const batch = { errorIds: [ordinary, second], expectedRevisions: { [ordinary]: revisions[ordinary], [second]: revisions[second] } };
    expect((await admin.request(retry, { ...batch, expectedRevisions: {} })).status).toBe(409);
    db.prepare("UPDATE smdr_parse_errors SET error_message='Changed' WHERE id=?").run(second);
    expect((await admin.request(retry, batch)).status).toBe(409);
    const review = { errorIds: [overlap], expectedRevisions: { [overlap]: revisions[overlap] } };
    db.exec("UPDATE pbx_systems SET name=name || 'x' WHERE id=1");
    expect((await admin.request(dismiss, review)).status).toBe(409);
    expect((await admin.request(retry, { ...review, acceptOverlapDuplicate: true })).status).toBe(409);
    db.exec("UPDATE pbx_systems SET name=substr(name,1,length(name)-1) WHERE id=1");
    db.exec(`CREATE TEMP TRIGGER block_review_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action IN ('DISMISS_OVERLAP_SMDR','REPROCESS_SMDR') BEGIN SELECT RAISE(ABORT, 'audit offline'); END;`);
    expect((await admin.request(dismiss, { errorIds: [overlap] })).status).toBe(500);
    expect((await admin.request(retry, { errorIds: [ordinary] })).status).toBe(500);
    const read = db.prepare('SELECT resolved, error_message FROM smdr_parse_errors WHERE id=?');
    for (const id of errorIds) expect(read.get(id)).toEqual({ resolved: 0, error_message: 'Review' });
    db.exec('DROP TRIGGER block_review_audit');
    expect(await admin.json(dismiss, review)).toEqual({ dismissed: 1, skipped: 0 });
  } finally {
    db.exec('ROLLBACK TO reviewQueue; RELEASE reviewQueue');
  }
});

it('keeps other assignment windows and former holder labels out of scoped exception results', async () => {
  db.exec('SAVEPOINT desk_labels');
  try {
    const add = db.prepare('INSERT INTO employees(employee_code,full_name,department_id) VALUES (?,?,?)');
    const past = add.run('A01', 'Former Holder', other).lastInsertRowid;
    const current = add.run('A02', 'Current Holder', own).lastInsertRowid;
    const desk = db.prepare("INSERT INTO extensions(pbx_id,extension_number,label) VALUES (1,'7711','Former Holder')").run().lastInsertRowid;
    const assign = db.prepare('INSERT INTO extension_assignments(extension_id,employee_id,effective_from,effective_to) VALUES (?,?,?,?)');
    assign.run(desk, past, '2026-01-01', '2026-03-31');
    db.prepare("UPDATE logical_calls SET extension_number='7711' WHERE id=?").run(ownCall);
    const path = '/calls/exceptions?view=unknown_extensions&search=7711';
    expect((await admin.json(path)).items[0].nearest_assignment).toContain('Former Holder');
    const scoped = await supervisor.json(path);
    expect(scoped.items[0]).toMatchObject({ nearest_assignment: null, directory_label: null });
    expect(scoped.summaryByExtension[0].directoryLabel).toBeNull();
    assign.run(desk, current, '2026-05-01', null);
    const zero = '/calls/exceptions?view=zero_usage&startDate=2026-05-01&endDate=2026-05-31';
    expect((await supervisor.json(zero + '&search=Former')).total).toBe(0);
    expect((await supervisor.json(zero + '&search=7711')).items[0].extensionLabel).toBe('Current Holder');
  } finally {
    db.exec('ROLLBACK TO desk_labels; RELEASE desk_labels');
  }
});

it('limits collector diagnostics to assigned PBXs without confusing a quiet department with a failed stream', async () => {
  db.exec('SAVEPOINT shared_pbx');
  try {
    db.exec(`
      INSERT INTO sites(enterprise_id,name,site_code) SELECT enterprise_id,'Remote','RMTEST' FROM sites WHERE id=1;
      INSERT INTO pbx_systems(site_id,name,ip_address,system_id,collection_enabled) VALUES (1,'Unrelated','192.0.2.9','009',0);
      UPDATE pbx_systems SET status='connected', collection_enabled=1, last_record_at=NULL WHERE id=1;`);
    const employee = db.prepare("INSERT INTO employees(employee_code,full_name,department_id) VALUES ('D01','Quiet Desk',?)").run(own).lastInsertRowid;
    const desk = db.prepare("INSERT INTO extensions(pbx_id,extension_number) VALUES (1,'7712')").run().lastInsertRowid;
    db.prepare("INSERT INTO extension_assignments(extension_id,employee_id,effective_from) VALUES (?,?,'2026-04-01')").run(desk, employee);
    db.prepare("UPDATE logical_calls SET started_at='2026-04-30T23:59:59.999Z' WHERE id=?").run(otherCall);
    const path = '/calls/exceptions?view=zero_usage&startDate=2026-04-30&endDate=2026-04-30';
    for (const result of [await supervisor.json(path), await admin.json(path + '&departmentId=' + own)]) {
      expect(result.siteGaps).toMatchObject([{ siteId: 1, pbxCount: 1, hasCollectionGap: false, callsInPeriod: 0 }]);
      expect(result.summary.sitesWithGapsCount).toBe(0);
      expect(result.items).toContainEqual(expect.objectContaining({ extensionNumber: '7712', hasCollectionGap: false }));
    }
    expect((await supervisor.json(path + '&departmentId=' + other)).siteGaps).toEqual([]);
    expect((await admin.json(path)).siteGaps).toContainEqual(expect.objectContaining({ siteCode: 'RMTEST' }));
  } finally {
    db.exec('ROLLBACK TO shared_pbx; RELEASE shared_pbx');
  }
});

it('counts only assigned days, including the last day, and bounds history to the displayed assignment', async () => {
  db.exec('SAVEPOINT desk_usage');
  try {
    const employee = db.prepare("INSERT INTO employees(employee_code,full_name,department_id) VALUES ('D02','New Desk',?)").run(own).lastInsertRowid;
    const desk = db.prepare("INSERT INTO extensions(pbx_id,extension_number) VALUES (1,'7713')").run().lastInsertRowid;
    const assign = db.prepare('INSERT INTO extension_assignments(extension_id,employee_id,effective_from,effective_to) VALUES (?,?,?,?)');
    assign.run(desk, employee, '2026-03-01', '2026-04-05');
    assign.run(desk, employee, '2026-04-15', null);
    const move = db.prepare("UPDATE logical_calls SET extension_number='7713', started_at=? WHERE id=?");
    const path = '/calls/exceptions?view=zero_usage&search=7713&startDate=2026-04-01&endDate=2026-04-30';
    move.run('2026-04-12T10:00:00Z', ownCall);
    move.run('2026-05-01T00:00:00Z', otherCall);
    expect((await admin.json(path)).total).toBe(0); // Desk-wide usage includes the April 12 call.
    for (const report of [await supervisor.json(path), await admin.json(path + '&departmentId=' + own)]) {
      expect(report.items).toMatchObject([{ effectiveFrom: '2026-04-15', lastCallAt: null }]);
    }
    move.run('2026-04-05T23:59:59Z', ownCall);
    expect((await supervisor.json(path)).total).toBe(0);
    move.run('2026-04-15T00:00:00Z', ownCall);
    expect((await supervisor.json(path)).total).toBe(0);
    const later = path.replace('2026-04-01', '2026-04-16');
    expect((await admin.json(later)).items).toMatchObject([{ lastCallAt: '2026-04-15T00:00:00Z' }]);
  } finally {
    db.exec('ROLLBACK TO desk_usage; RELEASE desk_usage');
  }
});

it('counts a two-desk exception once and drills into the exact PBX and extension with VAT', async () => {
  db.exec('SAVEPOINT two_desks');
  try {
    const pbx = db.prepare("INSERT INTO pbx_systems(name,site_id,ip_address,system_id,collection_enabled) VALUES ('Second',1,'192.0.2.7','007',0)").run().lastInsertRowid;
    db.prepare(`UPDATE logical_calls SET direction='INTERNAL', calling_party='055', called_party='0550',
      subscriber_charge_centavos=100, tax_centavos=12 WHERE id=?`).run(ownCall);
    db.prepare("UPDATE logical_calls SET pbx_id=?, calling_party='055' WHERE id=?").run(pbx, otherCall);
    const path = '/calls/exceptions?view=unknown_extensions';
    const scoped = await supervisor.json(path);
    expect(scoped.summary).toEqual({ totalCalls: 1, missingDirectoryCalls: 1, unassignedOnDateCalls: 0, distinctExtensions: 2 });
    expect(scoped.total).toBe(2);
    expect(scoped.items.map((r: { resolved_extension: string }) => r.resolved_extension)).toEqual(['055','0550']);
    expect((await admin.json(path + '&search=055')).total).toBe(3);
    const exact = await admin.json(path + '&exceptionPbx=1&exceptionExt=055');
    expect(exact.total).toBe(1);
    expect(exact.summaryByExtension).toMatchObject([{ extensionNumber: '055', pbxId: 1, subscriberChargeCentavos: 100, taxCentavos: 12 }]);
    expect(exact.items).toMatchObject([{ id: ownCall, resolved_extension: '055' }]);
    db.prepare("INSERT INTO extensions(pbx_id,extension_number) VALUES (1,'0550')").run();
    for (const [type, number] of [['missing_directory','055'], ['unassigned_on_date','0550']]) {
      const result = await supervisor.json(path + '&exceptionType=' + type);
      expect(result.summary).toMatchObject({ totalCalls: 1, missingDirectoryCalls: 1, unassignedOnDateCalls: 1 });
      expect(result.total).toBe(1);
      expect(result.items).toMatchObject([{ resolved_extension: number }]);
    }
    for (const bad of ['exceptionPbx=1', 'exceptionExt=055', 'exceptionPbx=0&exceptionExt=055']) {
      expect((await admin.request(path + '&' + bad)).status).toBe(400);
    }
  } finally {
    db.exec('ROLLBACK TO two_desks; RELEASE two_desks');
  }
});

it('keeps historical spend and PBX-wide alert counts out of reassigned department feeds', async () => {
  db.exec('SAVEPOINT moved_alerts');
  try {
    const insert = db.prepare(`INSERT INTO alert_events(alert_rule_id,logical_call_id,severity,title,details)
      SELECT id,?,'warning',name,? FROM alert_rules WHERE rule_type=?`);
    insert.run(otherCall, 'Former team reached PHP 9500', 'dept_spend_limit');
    insert.run(otherCall, 'Destination called 312 times', 'repeated_destination');
    insert.run(otherCall, 'Call duration 900s', 'long_duration_sec');
    db.prepare('UPDATE logical_calls SET department_id=? WHERE id=?').run(own, otherCall);
    for (const suffix of ['', '?includeRules=0&status=open']) {
      const { events } = await supervisor.json('/alerts' + suffix);
      const details = events.filter((e: { logical_call_id: number }) => e.logical_call_id === otherCall)
        .map((e: { details: string }) => e.details);
      expect(details).toContain('Call duration 900s');
      expect(details).toContain('Review call #' + otherCall + ' for details within your department.');
      expect(JSON.stringify(events)).not.toMatch(/Former team|312 times/);
    }
    const full = await admin.json('/alerts');
    expect(full.events).toContainEqual(expect.objectContaining({ details: 'Former team reached PHP 9500' }));
    expect(full.events).toContainEqual(expect.objectContaining({ details: 'Destination called 312 times' }));
  } finally {
    db.exec('ROLLBACK TO moved_alerts; RELEASE moved_alerts');
  }
});

it('rejects a stale activation after reassignment and preserves the access audit', async () => {
  db.exec('SAVEPOINT activation');
  try {
    const operator = user('Supervisor', other);
    const path = '/admin/users/' + operator.id;
    const read = async () => (await admin.json('/admin/overview?includeAudit=0')).users.find((u: { id: number }) => u.id === operator.id);
    const set = (active: boolean, expectedRevision: string) => admin.request(path + '/toggle', { active, expectedRevision }, 'PATCH');
    const original = await read();
    expect((await set(false, original.accessRevision)).status).toBe(200);
    const disabled = await read();
    expect((await set(false, original.accessRevision)).status).toBe(200);
    expect((await admin.request(path + '/department', {
      departmentId: own, expectedRevision: disabled.accessRevision, expectedDepartmentId: other,
    }, 'PATCH')).status).toBe(200);
    expect((await set(true, disabled.accessRevision)).status).toBe(409);
    const assigned = await read();
    expect(assigned).toMatchObject({ active: 0, department_id: own });
    expect((await set(true, assigned.accessRevision)).status).toBe(200);
    expect((await operator.request('/auth/me')).status).toBe(401);
    expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='TOGGLE_USER_ACTIVE' AND entity_id=?")
      .pluck().get(String(operator.id))).toBe(2);
  } finally {
    db.exec('ROLLBACK TO activation; RELEASE activation');
  }
});

it('checks the reviewed destination on account creation and department assignment', async () => {
  db.exec('SAVEPOINT department_review');
  try {
    db.prepare("UPDATE sites SET name='Access branch' WHERE id=(SELECT site_id FROM departments WHERE id=?)").run(other);
    const view = await admin.json('/admin/overview?includeAudit=0');
    expect(view.auditLogs).toEqual([]);
    expect((await admin.request('/admin/overview?includeAudit=maybe')).status).toBe(400);
    const dept = view.departments.find((d: { id: number }) => d.id === other);
    expect(dept.site_name).toBe('Access branch');
    expect(dept.revision).toMatch(/^[a-f0-9]{64}$/);
    const selection = { departmentId: other, expectedDepartmentRevision: dept.revision };
    const operator = user('Supervisor', other);
    const path = '/admin/users/' + operator.id + '/department';
    expect((await admin.request(path, { departmentId: own }, 'PATCH')).status).toBe(200);
    db.prepare("UPDATE departments SET name='Renamed' WHERE id=?").run(other);
    expect((await admin.request(path, selection, 'PATCH')).status).toBe(409);
    const create = { ...selection, username: 'branch-user', fullName: 'Branch Test', role: 'Supervisor',
      email: 'branch@example.invalid', password: 'FixturePassword10' };
    expect((await admin.request('/admin/users', create)).status).toBe(409);
    expect(db.prepare("SELECT id FROM users WHERE username='branch-user'").get()).toBeUndefined();
    expect(db.prepare('SELECT department_id FROM users WHERE id=?').pluck().get(operator.id)).toBe(own);
    const updated = await admin.json('/admin/overview');
    const revised = updated.departments.find((d: { id: number }) => d.id === other);
    expect((await admin.request('/admin/users', { ...create, expectedDepartmentRevision: revised.revision })).status).toBe(201);
  } finally {
    db.exec('ROLLBACK TO department_review; RELEASE department_review');
  }
});

it.each(['sites', 'departments'])('revokes affected sessions when deleting from %s', async kind => {
  db.exec('SAVEPOINT revoke_department');
  try {
    const site = db.prepare("INSERT INTO sites(enterprise_id,name,site_code) VALUES (1,'Old branch','OLDB')").run().lastInsertRowid;
    const dept = Number(db.prepare("INSERT INTO departments(site_id,name) VALUES (?,'Old')").run(site).lastInsertRowid);
    const operator = user('Supervisor', dept);
    expect((await operator.request('/auth/me')).status).toBe(200);
    const path = '/organization/' + kind + '/' + (kind === 'sites' ? site : dept);
    expect((await admin.request(path, undefined, 'DELETE')).status).toBe(200);
    expect((await operator.request('/auth/me')).status).toBe(401);
    expect(db.prepare('SELECT department_id FROM users WHERE id=?').pluck().get(operator.id)).toBeNull();
    expect((await admin.request('/auth/me')).status).toBe(200);
  } finally {
    db.exec('ROLLBACK TO revoke_department; RELEASE revoke_department');
  }
});
