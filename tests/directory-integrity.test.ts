import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const dataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-directory-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { assignmentDay } from '../src/server/extension-assignments.ts';
import { smdrCollector } from '../src/server/smdr/collector.ts';
import { seedInitialData } from '../src/server/seed.ts';

let base: string;
let server: http.Server;
let siteId: number;
let pbxId: number;
let token: string;

beforeAll(async () => {
  initSchema();
  seedInitialData();
  const controller = db.prepare('SELECT id, site_id FROM pbx_systems LIMIT 1').get() as { id: number; site_id: number };
  siteId = controller.site_id;
  pbxId = controller.id;
  const id = Number(db.prepare(`INSERT INTO users(username, full_name, role, email, password_hash)
    VALUES ('directory', 'Directory', 'System Administrator', 'directory@example.test', '')`).run().lastInsertRowid);
  token = signToken({ id, username: 'directory', fullName: 'Directory', role: 'System Administrator',
    email: 'directory@example.test', departmentId: null });
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  app.use(((error, _req, res, _next) => {
    res.status(error.status ?? 500).json({ error: error.message });
  }) as express.ErrorRequestHandler);
  server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

beforeEach(() => { db.exec('SAVEPOINT fixture'); });
afterEach(() => { db.exec('ROLLBACK TO fixture; RELEASE fixture'); });
afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function send(path: string, body: object, method = 'POST') {
  return fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
}

async function importRows(rowsText: string) {
  const response = await send('/organization/employees/import', { rowsText, siteId, pbxId });
  expect(response.status).toBe(201);
  return response.json();
}

it('keeps quoted fields together, finds the site department, and returns only rejected rows for retry', async () => {
  const other = db.prepare(`INSERT INTO sites (enterprise_id, name, site_code)
    SELECT enterprise_id, 'Other', 'OTHER' FROM sites WHERE id = ?`).run(siteId).lastInsertRowid;
  db.prepare("INSERT INTO departments (site_id, name) VALUES (?, 'Finance')").run(other);
  const header = 'fullName,employeeCode,department,email,extension';
  const result = await importRows(['\uFEFF' + header, '"Santos, ""Maria""",EMP-01,Finance,maria@example.com,0042',
    'Duplicate,emp-01,Orphan,,0043', 'Other,EMP-02,Orphan,,0042', 'Invalid,EMP-03,Orphan,bad,'].join('\r\n'));
  expect(result).toMatchObject({ imported: 1, skipped: 3 });
  expect(result.errors[0]).toContain('Line 3');
  expect(result.retryText.split('\n')).toEqual([header, 'Duplicate,emp-01,Orphan,,0043', 'Other,EMP-02,Orphan,,0042', 'Invalid,EMP-03,Orphan,bad,']);
  expect(db.prepare(`SELECT e.full_name, d.site_id, x.extension_number FROM employees e JOIN departments d ON e.department_id = d.id
    JOIN extension_assignments a ON a.employee_id = e.id JOIN extensions x ON x.id = a.extension_id
    WHERE e.employee_code = 'EMP-01'`).get()).toEqual({ full_name: 'Santos, "Maria"', site_id: siteId, extension_number: '0042' });
  expect(db.prepare("SELECT id FROM departments WHERE name = 'Orphan'").get()).toBeUndefined();
  expect(await importRows(result.retryText.replace('emp-01', 'EMP-04').replace('0042', '0044').replace('bad', '')))
    .toMatchObject({ imported: 3, skipped: 0, retryText: '' });
});

it('preserves empty TSV cells, rejects broken quotes before writing and never silently drops an extension', async () => {
  expect(await importRows('E01\tTaylor, Pat\t\tOperations\t5100\n\tMissing code\t\t\t5200'))
    .toMatchObject({ imported: 1, skipped: 1, retryText: '\tMissing code\t\t\t5200' });
  for (const rowsText of ['E02,James\nE03,"unterminated', 'employeeCode,fullName', 'employeeCode,fullName,unknown\nE02,James,x']) {
    expect((await send('/organization/employees/import', { siteId, pbxId, rowsText })).status).toBe(400);
  }
  const missing = await send('/organization/employees/import', { siteId, rowsText: 'E02,James,,,5101' });
  expect(await missing.json()).toMatchObject({ imported: 0, skipped: 1 });
  expect((await send('/organization/employees', { siteId, employeeCode: 'E02', fullName: 'James',
    departmentId: null, extensionNumber: '5101' })).status).toBe(400);
  expect(db.prepare("SELECT id FROM employees WHERE employee_code = 'E02'").get()).toBeUndefined();
});

it('keeps multiple extensions and their dates on employee edits and repeated assignment', async () => {
  const employee = { siteId, pbxId, employeeCode: 'E01', fullName: 'Jordan Lee', departmentId: null,
    extensionNumber: '5100', effectiveFrom: '2024-06-01' };
  const { id } = await (await send('/organization/employees', employee)).json();
  const { id: extId } = await (await send('/organization/extensions',
    { pbxId, employeeId: id, extensionNumber: '5101', effectiveFrom: '2024-07-01' })).json();
  const assign = '/organization/extensions/' + extId + '/assign';
  expect((await send(assign, { employeeId: id })).status).toBe(200);
  const update = { ...employee, fullName: 'Jordan Chan', extensionNumber: '5101', effectiveFrom: '' };
  expect((await send('/organization/employees/' + id, update, 'PUT')).status).toBe(200);
  expect((await send('/organization/employees/' + id, { ...update, extensionNumber: '' }, 'PUT')).status).toBe(409);
  expect(db.prepare(`SELECT x.label, a.effective_from, a.effective_to FROM extension_assignments a
    JOIN extensions x ON a.extension_id = x.id WHERE a.employee_id = ? ORDER BY a.id`).all(id)).toEqual([
    { label: 'Jordan Chan', effective_from: '2024-06-01', effective_to: null },
    { label: 'Jordan Chan', effective_from: '2024-07-01', effective_to: null },
  ]);
});

it('rejects impossible and overlapping dates and keeps only real days of assignment history', async () => {
  const employee = { siteId, pbxId, employeeCode: 'E01', fullName: 'Jo Lee', departmentId: null, extensionNumber: '5100' };
  expect((await send('/organization/employees', { ...employee, effectiveFrom: '2026-02-30' })).status).toBe(400);
  const { id } = await (await send('/organization/employees', { ...employee, effectiveFrom: '2024-01-01' })).json();
  const { id: next } = await (await send('/organization/employees', { ...employee, employeeCode: 'E02',
    fullName: 'Bo Lee', effectiveFrom: '2024-03-01' })).json();
  const ext = db.prepare("SELECT id FROM extensions WHERE extension_number = '5100'").pluck().get();
  const path = '/organization/extensions/' + ext + '/assign';
  expect((await send(path, { employeeId: next, effectiveFrom: '2024-02-15' })).status).toBe(409);
  expect((await send(path, { employeeId: id, effectiveFrom: '2024-03-01' })).status).toBe(200);
  expect(db.prepare('SELECT effective_from, effective_to FROM extension_assignments WHERE extension_id = ? ORDER BY id').all(ext))
    .toEqual([{ effective_from: '2024-01-01', effective_to: '2024-02-29' }, { effective_from: '2024-03-01', effective_to: null }]);
});

it('rejects unknown time zones before changing enterprise, site or controller settings', async () => {
  const timezone = 'Unknown/Zone';
  for (const [path, body] of [
    ['/organization/enterprise', { name: 'Test enterprise', timezone }],
    ['/organization/sites/' + siteId, { name: 'HQ', siteCode: 'HQ', homeAreaCode: '02', timezone }],
    ['/pbx/' + pbxId, { timezone }],
  ] as const) {
    const response = await send(path, body, 'PUT');
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('time zone');
  }
});

const today = () => assignmentDay();
async function directory(path = '') {
  const res = await fetch(base + '/organization' + path, { headers: { Authorization: 'Bearer ' + token } });
  expect(res.status).toBe(200);
  return res.json();
}

async function scheduleTransfer() {
  const profile = { siteId, pbxId, departmentId: null, extensionNumber: '5100' };
  const first = await send('/organization/employees', { ...profile, employeeCode: 'FIRST', fullName: 'First Holder', effectiveFrom: '2020-01-01' });
  const current = await send('/organization/employees', { ...profile, employeeCode: 'NOW', fullName: 'Current Holder', effectiveFrom: '2021-01-01' });
  const next = await send('/organization/employees', { ...profile, employeeCode: 'NEXT', fullName: 'Next Holder', effectiveFrom: '2099-07-01' });
  expect([first.status, current.status, next.status]).toEqual([201, 201, 201]);
  const ext = db.prepare("SELECT id FROM extensions WHERE extension_number = '5100'").pluck().get() as number;
  return { ext, current: (await current.json()).id, next: (await next.json()).id };
}

it('distinguishes the current holder, scheduled handoff and completed assignments on both directory tabs', async () => {
  const { ext, current, next } = await scheduleTransfer();
  const org = await directory();
  expect(org.extensions).toMatchObject([{ id: ext, assigned_employee_id: current, effective_to: '2099-06-30',
    history_count: 1, previous_employee: 'First Holder', next_employee: 'Next Holder', next_effective_from: '2099-07-01' }]);
  expect(org.employees.find((e: { id: number }) => e.id === current).active_extension).toBe('5100');
  expect(org.employees.find((e: { id: number }) => e.id === next).active_extension).toBeNull();
  const history = await directory('/extensions/' + ext + '/history');
  expect(history.assignments).toMatchObject([
    { full_name: 'Next Holder', status: 'scheduled' }, { full_name: 'Current Holder', status: 'current' },
    { full_name: 'First Holder', status: 'past', effective_to: '2020-12-31' },
  ]);
});

it('reports the enterprise assignment day and actual fallback time zone in both views', async () => {
  const { ext } = await scheduleTransfer();
  for (const zone of ['America/Los_Angeles', 'Invalid/Zone']) {
    db.prepare('UPDATE enterprises SET timezone=?').run(zone);
    const expected = zone === 'Invalid/Zone' ? 'Asia/Manila' : zone;
    const org = await directory();
    expect(org).toMatchObject({ asOf: today(), assignmentTimeZone: expected });
    expect(await directory('/extensions/' + ext + '/history')).toMatchObject({ asOf: org.asOf, timeZone: expected });
  }
});

it('keeps employee edits and open call ownership intact when a stale profile is saved or deleted', async () => {
  const { current } = await scheduleTransfer();
  const path = '/organization/employees/' + current;
  const employee = async () => (await directory()).employees.find((row: { id: number }) => row.id === current);
  const { revision } = await employee();
  expect(revision).toMatch(/^[a-f0-9]{64}$/);
  const departmentId = Number(db.prepare("INSERT INTO departments(name,site_id) VALUES('Finance',?)").run(siteId).lastInsertRowid);
  db.prepare(`INSERT INTO logical_calls(correlation_key, pbx_id, site_id, started_at, ended_at, direction,
    destination_type, outcome, billing_status, calling_party, called_party, employee_id)
    VALUES ('profile', ?, ?, '2025-02-01T10:00:00', '2025-02-01T10:01:00', 'INBOUND', 'LOCAL',
      'ANSWERED','RATED','T004','5100',?)`).run(pbxId, siteId, current);
  const profile = { siteId, employeeCode: 'NOW', fullName: 'Current Holder', departmentId, expectedRevision: revision };
  expect((await send(path, profile, 'PUT')).status).toBe(200);
  expect((await send(path, { ...profile, departmentId: null, fullName: 'Stale' }, 'PUT')).status).toBe(409);
  expect((await send(path, { expectedRevision: revision }, 'DELETE')).status).toBe(409);
  expect((await send(path, { expectedRevision: null }, 'DELETE')).status).toBe(400);
  expect(await employee()).toMatchObject({ department_id: departmentId, full_name: 'Current Holder' });
  expect(db.prepare("SELECT department_id FROM logical_calls WHERE correlation_key='profile'").pluck().get()).toBe(departmentId);
  expect((await send(path, { ...profile, fullName: 'Reviewed', expectedRevision: (await employee()).revision }, 'PUT')).status).toBe(200);
});

it('detects scheduled changes even when the active assignment ID stays the same', async () => {
  const { current, next, ext } = await scheduleTransfer();
  const path = '/organization/extensions/' + ext;
  const before = (await directory()).extensions[0];
  const stale = { expectedRevision: before.revision };
  expect(stale.expectedRevision).toMatch(/^[a-f0-9]{64}$/);
  expect((await send(path + '/assign', { ...stale, employeeId: current, effectiveFrom: '2099-08-01' })).status).toBe(200);
  const after = (await directory()).extensions[0];
  expect(after.assignment_id).toBe(before.assignment_id);
  expect(after.revision).not.toBe(before.revision);
  expect((await send(path, { ...stale, expectedAssignmentId: before.assignment_id, pbxId, extensionNumber: '5100',
    employeeId: next, effectiveFrom: '2099-08-01' }, 'PUT')).status).toBe(409);
  expect((await send(path + '/unassign', stale)).status).toBe(409);
  expect((await send(path, stale, 'DELETE')).status).toBe(409);
  expect((await send(path, { expectedRevision: 'bad' }, 'DELETE')).status).toBe(400);
  expect((await directory(path.slice('/organization'.length) + '/history')).assignments).toHaveLength(4);
  expect((await send(path, { expectedRevision: after.revision }, 'DELETE')).status).toBe(200);
});

it('removes orphaned employee-name labels on same-day moves and deletion but preserves custom labels', async () => {
  const profile = { siteId, pbxId, employeeCode: 'EMP106', fullName: 'Previous Holder', departmentId: null };
  const { id } = await (await send('/organization/employees', { ...profile, extensionNumber: '8100' })).json();
  const path = '/organization/employees/' + id;
  expect((await send(path, { ...profile, fullName: 'Renamed Holder', extensionNumber: '8101' }, 'PUT')).status).toBe(200);
  expect((await directory()).extensions[0]).toMatchObject({ label: '8100', assigned_employee: null });
  expect((await send('/organization/extensions', { pbxId, employeeId: id, extensionNumber: '8102', label: 'Front Desk' })).status).toBe(201);
  const person = (await directory()).employees.find((row: { id: number }) => row.id === id);
  expect((await send(path, { expectedRevision: person.revision }, 'DELETE')).status).toBe(200);
  expect((await directory()).extensions.map((row: {label: string}) => row.label)).toEqual(['8100','8101','Front Desk']);
});

it('unassigns today without dropping a scheduled handoff and caps a replacement at the next start', async () => {
  const { ext, next } = await scheduleTransfer();
  const path = '/organization/extensions/' + ext;
  expect((await send(path + '/unassign', {})).status).toBe(200);
  const list = () => db.prepare('SELECT employee_id, effective_from, effective_to FROM extension_assignments WHERE extension_id=? ORDER BY effective_from').all(ext);
  expect(list().at(-1)).toMatchObject({ employee_id: next, effective_from: '2099-07-01', effective_to: null });
  expect((await directory()).extensions[0].assigned_employee_id).toBeNull();
  const id = (await (await send('/organization/employees', { siteId, departmentId: null, employeeCode: 'REP', fullName: 'Replacement' })).json()).id;
  expect((await send(path + '/assign', { employeeId: id })).status).toBe(200);
  expect(list().slice(-2)).toEqual([
    { employee_id: id, effective_from: today(), effective_to: '2099-06-30' },
    { employee_id: next, effective_from: '2099-07-01', effective_to: null },
  ]);
});

it('skips a bounded assignment ending today without rolling back unrelated employee imports', async () => {
  const { next } = await scheduleTransfer();
  db.prepare('DELETE FROM extension_assignments WHERE employee_id=?').run(next);
  db.prepare("UPDATE extension_assignments SET effective_to=? WHERE effective_to='2099-06-30'").run(today());
  const result = await importRows('GOOD,Row One,,,5101\nBAD,Row Two,,,5100');
  expect(result).toMatchObject({ imported: 1, skipped: 1, retryText: 'BAD,Row Two,,,5100' });
  expect((await directory()).extensions[0].assigned_employee).toBe('Current Holder');
});

it('does not move a scheduled extension when editing another extension of the same employee', async () => {
  const { next, ext } = await scheduleTransfer();
  const profile = { siteId, pbxId, employeeCode: 'NEXT', fullName: 'Next Holder', departmentId: null };
  await send('/organization/extensions', { pbxId, employeeId: next, extensionNumber: '5200', effectiveFrom: '2023-01-01' });
  const moved = await send('/organization/employees/' + next, { ...profile, extensionNumber: '5201' }, 'PUT');
  expect(moved.status).toBe(200);
  expect(db.prepare('SELECT employee_id FROM extension_assignments WHERE extension_id=? AND effective_to IS NULL').pluck().get(ext)).toBe(next);
});

it('ignores calls locked by date when choosing the first automatic assignment day', async () => {
  db.exec("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES('2020-01','2020-01-01','2020-01-31','locked')");
  const call = db.prepare(`INSERT INTO logical_calls(correlation_key, pbx_id, site_id, started_at, ended_at, direction,
    destination_type, outcome, billing_status, calling_party, called_party)
    VALUES (?, ?, ?, ?, ?, 'OUTBOUND','LOCAL','ANSWERED','RATED','5700','T001')`);
  for (const day of ['2020-01-01','2020-02-02']) call.run(day, pbxId, siteId, day+'T08:00:00Z', day+'T08:01:00Z');
  await importRows('OLD,Older Calls,,,5700');
  expect((await directory()).extensions[0].effective_from).toBe('2020-02-02');
});

it('rejects an outdated edit after a same-day handoff without changing the label or reclaiming the number', async () => {
  const { ext, current } = await scheduleTransfer();
  const original = (await directory()).extensions[0];
  const newEmployee = await send('/organization/employees', { siteId, departmentId: null, employeeCode: 'NEW', fullName: 'New Holder' });
  const employeeId = (await newEmployee.json()).id;
  const path = '/organization/extensions/' + ext;
  expect((await send(path + '/assign', { employeeId })).status).toBe(200);
  const response = await send(path, { pbxId, employeeId: current, expectedAssignmentId: original.assignment_id,
    extensionNumber: '5100', label: 'Stale edit' }, 'PUT');
  expect(response.status).toBe(409);
  expect((await directory()).extensions[0]).toMatchObject({ label: 'New Holder', assigned_employee_id: employeeId });
});

it('keeps a later holder intact when today’s employee moves after their assignment ends', async () => {
  const { current, next, ext } = await scheduleTransfer();
  const response = await send('/organization/employees/' + current, {
    siteId, pbxId, employeeCode: 'NOW', fullName: 'Current Holder', departmentId: null,
    extensionNumber: '5222', effectiveFrom: '2099-08-01',
  }, 'PUT');
  expect(response.status).toBe(200);
  expect(db.prepare('SELECT effective_to FROM extension_assignments WHERE extension_id=? AND employee_id=?')
    .get(ext, next)).toEqual({ effective_to: null });
});

it('updates open call owners on each side of a scheduled transfer and leaves locked calls untouched', async () => {
  const { ext, current, next } = await scheduleTransfer();
  const insert = db.prepare(`INSERT INTO logical_calls(correlation_key, pbx_id, site_id, started_at, ended_at, direction,
    destination_type, outcome, billing_status, calling_party, called_party, employee_id)
    VALUES (?, ?, ?, ?, ?, 'INBOUND','LOCAL','ANSWERED','RATED','T004','5100',?)`);
  db.exec("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES('2099-06','2099-06-01','2099-06-30','locked')");
  for (const day of ['2099-05-31','2099-06-30','2099-07-01']) insert.run(day, pbxId, siteId, day+'T08:00:00Z', day+'T08:01:00Z', current);
  const response = await send('/organization/extensions/' + ext + '/unassign', {});
  expect(response.status).toBe(200);
  expect(db.prepare("SELECT employee_id FROM logical_calls WHERE called_party='5100' ORDER BY started_at").pluck().all())
    .toEqual([null, current, next]);
});

it('requires an explicit handoff instead of taking an occupied number during employee creation or a move', async () => {
  const { current } = await scheduleTransfer();
  const profile = { siteId, pbxId, departmentId: null, employeeCode: 'NEW', fullName: 'New Employee' };
  const occupied = { ...profile, extensionNumber: '5100' };
  expect((await send('/organization/employees', occupied)).status).toBe(409);
  const { id } = await (await send('/organization/employees', { ...profile, extensionNumber: '5102' })).json();
  expect((await send('/organization/employees/' + id, occupied, 'PUT')).status).toBe(409);
  expect((await directory()).extensions.map((ext: {assigned_employee_id:number}) => ext.assigned_employee_id)).toEqual([current, id]);
});

it('rejects a stale employee move even if there is only one active desk left', async () => {
  const { current } = await scheduleTransfer();
  const path = '/organization/employees/' + current;
  const profile = { siteId, pbxId, departmentId: null, employeeCode: 'NOW', fullName: 'Current Holder' };
  const expectedAssignmentId = (await directory()).extensions[0].assignment_id;
  expect((await send(path, { ...profile, expectedAssignmentId, extensionNumber: '5102' }, 'PUT')).status).toBe(200);
  const stale = await send(path, { ...profile, expectedAssignmentId, extensionNumber: '', fullName: 'Stale Name' }, 'PUT');
  expect(stale.status).toBe(409);
  expect((await directory()).extensions[1]).toMatchObject({ assigned_employee: 'Current Holder', extension_number: '5102' });
});

it('keeps independent cost centers on profile edits and applies changed defaults to past desks only for open calls', async () => {
  const { current } = await scheduleTransfer();
  const center = (code: string) => Number(db.prepare('INSERT INTO cost_centers(code,name) VALUES (?,?)').run(code,code).lastInsertRowid);
  const old = center('OLD'), updated = center('NEW'), manual = center('MANUAL'), project = center('PROJECT');
  db.prepare('UPDATE employees SET cost_center_id=? WHERE id=?').run(old, current);
  db.prepare("INSERT INTO account_codes(code,description,cost_center_id) VALUES ('AC01','Work',?)").run(project);
  const insert = db.prepare(`INSERT INTO logical_calls(correlation_key,pbx_id,site_id,started_at,ended_at,direction,
    destination_type,outcome,billing_status,calling_party,called_party,employee_id,cost_center_id,account_code)
    VALUES (?,?,?,?,'2024-01-01','OUTBOUND','LOCAL','ANSWERED','RATED',?,'T001',?,?,?)`);
  db.exec("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES('2024-02','2024-02-01','2024-02-29','locked')");
  insert.run('manual', pbxId, siteId, '2024-01-01', '5100', current, manual, '');
  insert.run('other', pbxId, siteId, '2024-01-02', '5900', current, old, '');
  insert.run('project', pbxId, siteId, '2024-01-03', '5100', current, project, ' ac01 ');
  insert.run('locked', pbxId, siteId, '2024-02-01', '5100', current, old, '');
  const profile = { siteId, departmentId: null, employeeCode: 'NOW', fullName: 'Renamed Holder' };
  const path = '/organization/employees/' + current;
  const costs = () => db.prepare('SELECT cost_center_id FROM logical_calls ORDER BY id').pluck().all();
  expect((await send(path, profile, 'PUT')).status).toBe(200);
  expect(costs()).toEqual([manual,old,project,old]);
  expect((await send(path, { ...profile, costCenterId: updated }, 'PUT')).status).toBe(200);
  expect(costs()).toEqual([manual,updated,project,old]);
});

it.each(['CREATE_EMPLOYEE', 'IMPORT_EMPLOYEES', 'CREATE_EXTENSION'])('rolls back %s when the audit entry fails', async action => {
  db.exec(`CREATE TEMP TRIGGER fail_directory_audit BEFORE INSERT ON audit_logs WHEN NEW.action='${action}'
    BEGIN SELECT RAISE(ABORT,'Audit unavailable'); END;`);
  const result = action === 'CREATE_EXTENSION'
    ? await send('/organization/extensions', { pbxId, extensionNumber: '7200' })
    : action === 'IMPORT_EMPLOYEES'
      ? await send('/organization/employees/import', { siteId, pbxId, rowsText: 'ET,Employee Test,,,7200' })
      : await send('/organization/employees', { siteId, pbxId, departmentId: null, employeeCode: 'ET', fullName: 'Employee Test', extensionNumber: '7200' });
  expect(result.status).toBe(500);
  expect((await directory()).employees).toEqual([]);
  expect((await directory()).extensions).toEqual([]);
});

it('matches trimmed desk and account aliases and skips calls locked by period id during a desk change', async () => {
  const { ext, current, next } = await scheduleTransfer();
  const center = db.prepare("INSERT INTO cost_centers(code,name) VALUES ('AC','Account')").run().lastInsertRowid;
  db.prepare("INSERT INTO account_codes(code,description,cost_center_id) VALUES ('AC1','Account',?)").run(center);
  const locked = db.prepare("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES ('LOCK','2020-01-01','2020-01-31','locked')").run().lastInsertRowid;
  const insert = db.prepare(`INSERT INTO logical_calls(correlation_key,pbx_id,site_id,started_at,ended_at,direction,
    destination_type,outcome,billing_status,calling_party,called_party,extension_number,employee_id,account_code,billing_period_id)
    VALUES (?,?,?, '2024-02-01','2024-02-01','OUTBOUND','LOCAL','ANSWERED','RATED','5100','T001',?,?,' ac1 ',?)`);
  insert.run('open', pbxId, siteId, ' 5100 ', current, null);
  insert.run('other', pbxId, siteId, '5101', current, null);
  insert.run('locked', pbxId, siteId, '', current, locked);
  const response = await send('/organization/extensions/' + ext + '/assign', { employeeId: next, effectiveFrom: '2024-01-01' });
  expect(await response.json()).toMatchObject({ syncedCalls: 1 });
  expect(db.prepare('SELECT employee_id,cost_center_id FROM logical_calls ORDER BY id').raw().all())
    .toEqual([[next, center], [current, null], [current, null]]);
});

it('restores surviving account and employee defaults only on calls referencing a deleted center', async () => {
  const { current } = await scheduleTransfer();
  const center = (code: string) => Number(db.prepare('INSERT INTO cost_centers(code,name) VALUES (?,?)').run(code,code).lastInsertRowid);
  const old = center('OLD'), team = center('TEAM'), project = center('PROJECT'), manual = center('MANUAL');
  db.prepare('UPDATE employees SET cost_center_id=? WHERE id=?').run(team, current);
  db.prepare("INSERT INTO account_codes(code,description,cost_center_id) VALUES ('OLD','Old',?), ('AC1','Work',?)").run(old, project);
  const insert = db.prepare(`INSERT INTO logical_calls(correlation_key,pbx_id,site_id,started_at,ended_at,direction,
    destination_type,outcome,billing_status,calling_party,called_party,employee_id,cost_center_id,account_code)
    VALUES (?,?,?,'2024-01-01','2024-01-01','OUTBOUND','LOCAL','ANSWERED','RATED','5100','T077',?,?,?)`);
  insert.run('team',pbxId,siteId,current,old,'OLD');
  insert.run('account',pbxId,siteId,current,old,' ac1 ');
  insert.run('manual',pbxId,siteId,current,manual,'AC1');
  insert.run('none',pbxId,siteId,null,old,'');
  const costs = () => db.prepare('SELECT cost_center_id FROM logical_calls ORDER BY id').pluck().all();
  const path = '/organization/cost-centers/' + old;
  db.exec(`CREATE TEMP TRIGGER fail_center BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT,'Audit unavailable'); END;`);
  expect((await send(path, {}, 'DELETE')).status).toBe(500);
  expect(costs()).toEqual([old,old,manual,old]);
  expect(db.prepare("SELECT cost_center_id FROM account_codes WHERE code='OLD'").pluck().get()).toBe(old);
  db.exec('DROP TRIGGER fail_center');
  expect((await send(path, {}, 'DELETE')).status).toBe(200);
  expect(costs()).toEqual([team,project,manual,null]);
});

it('rolls back both the directory and open call tags when the mapping audit fails', async () => {
  const group = await send('/organization/trunk-groups', { pbxId, groupCode: 'GR', name: 'Group' });
  const center = await send('/organization/cost-centers', { code: 'CC', name: 'Center' });
  expect([group.status, center.status]).toEqual([201,201]);
  db.prepare(`INSERT INTO logical_calls(correlation_key,pbx_id,site_id,started_at,ended_at,direction,
    destination_type,outcome,billing_status,calling_party,called_party,trunk_identifier,account_code)
    VALUES ('sample',?,?,'2024-01-01','2024-01-01','OUTBOUND','LOCAL','ANSWERED','RATED','5100','T077',' t77 ',' ac77 ')`).run(pbxId,siteId);
  db.exec(`CREATE TEMP TRIGGER fail_mappings BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT,'Audit unavailable'); END;`);
  const trunk = await send('/organization/trunks', { pbxId, trunkIdentifier: 'T77', trunkGroupId: (await group.json()).id });
  const code = await send('/organization/account-codes', { code: 'AC77', description: 'Work', costCenterId: (await center.json()).id });
  expect([trunk.status, code.status]).toEqual([500,500]);
  expect(db.prepare("SELECT id FROM trunks WHERE trunk_identifier='T77'").get()).toBeUndefined();
  expect(db.prepare("SELECT id FROM account_codes WHERE code='AC77'").get()).toBeUndefined();
  expect(db.prepare("SELECT trunk_group_id,cost_center_id FROM logical_calls WHERE correlation_key='sample'").raw().get()).toEqual([null,null]);
});

async function getController(id: number) {
  const res = await fetch(base + '/pbx', { headers: { Authorization: 'Bearer ' + token } });
  expect(res.status).toBe(200);
  return (await res.json()).controllers.find((c: { id: number }) => c.id === id);
}

const settings = { ipAddress: '127.0.0.1', systemId: '089', name: 'Branch', collectionEnabled: false };

it('rejects a stale PBX review for removal and connection testing, but ignores live counters', async () => {
  expect((await send('/pbx', { ...settings, siteId, name: '   ' })).status).toBe(400);
  const { id } = await (await send('/pbx', { ...settings, siteId })).json();
  const path = '/pbx/' + id;
  const stale = { expectedRevision: (await getController(id)).configRevision };
  expect((await send(path, { ...stale, name: 'Changed office' }, 'PUT')).status).toBe(200);
  expect((await send(path + '/test', stale)).status).toBe(409);
  expect((await send(path, stale, 'DELETE')).status).toBe(409);
  expect((await send(path, { expectedRevision: '' }, 'DELETE')).status).toBe(400);
  const reviewed = { expectedRevision: (await getController(id)).configRevision };
  db.prepare('UPDATE pbx_systems SET records_received=10 WHERE id=?').run(id);
  expect((await send(path, reviewed, 'DELETE')).status).toBe(200);
  expect(await getController(id)).toBeUndefined();
});

it('keeps the controller, sites, history and collector intact when PBX auditing fails', async () => {
  const { id } = await (await send('/pbx', { ...settings, siteId })).json();
  const path = '/pbx/' + id;
  db.prepare("INSERT INTO extensions(pbx_id,extension_number) VALUES (?,'5900')").run(id);
  const before = await getController(id);
  const start = vi.spyOn(smdrCollector, 'connectController').mockImplementation(() => {});
  const stop = vi.spyOn(smdrCollector, 'disconnectController').mockImplementation(() => {});
  try {
    db.exec(`CREATE TEMP TRIGGER fail_pbx_audit BEFORE INSERT ON audit_logs
      BEGIN SELECT RAISE(ABORT,'Audit unavailable'); END;`);
    const attempts = [
      () => send('/pbx', { ...settings, siteId, name: 'Duplicate', collectionEnabled: true }),
      () => send(path, { siteName: 'New office', collectionEnabled: true }, 'PUT'),
      () => send(path + '/tariff-plan', { tariffPlanId: db.prepare('SELECT id FROM tariff_plans LIMIT 1').pluck().get() }, 'PUT'),
      () => send(path + '/toggle', {}),
      () => send(path, { expectedRevision: before.configRevision }, 'DELETE'),
    ];
    for (const attempt of attempts) {
      const response = await attempt();
      expect(response.status, response.url).toBe(500);
      expect(await getController(id)).toEqual(before);
    }
    expect(db.prepare("SELECT id FROM pbx_systems WHERE name='Duplicate'").get()).toBeUndefined();
    expect(db.prepare("SELECT id FROM extensions WHERE extension_number='5900'").get()).toBeDefined();
    expect(start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  } finally {
    start.mockRestore();
    stop.mockRestore();
  }
});

it('rejects stale mapping writes before they can retag calls or append audit entries', async () => {
  const { id: trunkGroupId } = await (await send('/organization/trunk-groups', { pbxId, groupCode: 'G1', name: 'Group' })).json();
  const { id: costCenterId } = await (await send('/organization/cost-centers', { code: 'CC', name: 'Center' })).json();
  db.prepare(`INSERT INTO logical_calls(correlation_key,pbx_id,site_id,started_at,ended_at,direction,
    destination_type,outcome,billing_status,calling_party,called_party,trunk_identifier,account_code)
    VALUES ('review',?,?,'2024-01-01','2024-01-01','OUTBOUND','LOCAL','ANSWERED','RATED','5100','T077',' t77 ',' ac77 ')`).run(pbxId,siteId);
  const trunk = { pbxId, trunkIdentifier: 'T77', description: 'Line', trunkGroupId: null };
  const account = { code: 'AC77', description: 'Work', costCenterId: null };
  const { id: tid } = await (await send('/organization/trunks', trunk)).json();
  const { id: aid } = await (await send('/organization/account-codes', account)).json();
  const before = await directory();
  const trunkPath = '/organization/trunks/' + tid;
  const accountPath = '/organization/account-codes/' + aid;
  for (const [path, original, update, expectedRevision] of [
    [trunkPath, trunk, { trunkGroupId }, before.trunks.find((t: { id: number }) => t.id === tid).revision],
    [accountPath, account, { costCenterId }, before.accountCodes.find((a: { id: number }) => a.id === aid).revision],
  ] as const) {
    expect(expectedRevision).toMatch(/^[a-f0-9]{64}$/);
    const saved = await send(path, { ...original, ...update, expectedRevision }, 'PUT');
    expect(await saved.json()).toMatchObject({ syncedCalls: 1 });
    const count = () => db.prepare('SELECT COUNT(*) FROM audit_logs').pluck().get();
    const events = count();
    expect((await send(path, { ...original, expectedRevision }, 'PUT')).status).toBe(409);
    expect((await send(path, { expectedRevision }, 'DELETE')).status).toBe(409);
    expect((await send(path, { expectedRevision: null }, 'DELETE')).status).toBe(400);
    expect(count()).toBe(events);
  }
  const latest = await directory();
  const current = latest.trunks.find((t: { id: number }) => t.id === tid);
  const edit = await send(trunkPath, { ...trunk, trunkGroupId, description: 'Updated', expectedRevision: current.revision }, 'PUT');
  expect(await edit.json()).toMatchObject({ syncedCalls: 0 });
  expect(db.prepare("SELECT trunk_group_id,cost_center_id FROM logical_calls WHERE correlation_key='review'").raw().get())
    .toEqual([trunkGroupId, costCenterId]);
  const rename = await send(trunkPath, { ...trunk, trunkGroupId, trunkIdentifier: 'T78' }, 'PUT');
  expect(await rename.json()).toMatchObject({ syncedCalls: 1 });
  const code = latest.accountCodes.find((a: { id: number }) => a.id === aid);
  expect((await send(accountPath, { expectedRevision: code.revision }, 'DELETE')).status).toBe(200);
  expect(db.prepare("SELECT trunk_group_id,cost_center_id FROM logical_calls WHERE correlation_key='review'").raw().get())
    .toEqual([null, null]);
});

it('reviews the group and channel count for deletes and plan changes and keeps private ties zero-rated', async () => {
  const group = { pbxId, groupCode: 'G2', name: 'Public' };
  const { id } = await (await send('/organization/trunk-groups', group)).json();
  const path = '/organization/trunk-groups/' + id;
  const plan = path + '/tariff-plan';
  const tariffPlanId = db.prepare('SELECT id FROM tariff_plans LIMIT 1').pluck().get();
  const review = async () => (await directory()).trunkGroups.find((g: { id: number }) => g.id === id).revision;
  const first = await review();
  expect((await send('/organization/trunks', { pbxId, trunkIdentifier: 'T8', trunkGroupId: id })).status).toBe(201);
  expect((await send(path, { expectedRevision: first }, 'DELETE')).status).toBe(409);
  const expectedRevision = await review();
  expect((await send(plan, { tariffPlanId, expectedRevision }, 'PUT')).status).toBe(200);
  expect((await send(path, { ...group, expectedRevision }, 'PUT')).status).toBe(409);
  expect((await send(plan, { tariffPlanId: null, expectedRevision }, 'PUT')).status).toBe(409);
  expect((await send(path, { ...group, trunkType: 'private', expectedRevision: await review() }, 'PUT')).status).toBe(200);
  expect((await send(plan, { tariffPlanId }, 'PUT')).status).toBe(409);
  expect(db.prepare('SELECT tariff_plan_id FROM trunk_groups WHERE id=?').pluck().get(id)).toBeNull();
  expect((await send(path, { expectedRevision: await review() }, 'DELETE')).status).toBe(200);
});

it('rejects a stale profile or site review including a changed controller area', async () => {
  const { enterprise, sites } = await (await fetch(base + '/organization', {
    headers: { Authorization: 'Bearer ' + token },
  })).json();
  const site = sites.find((row: { id: number }) => row.id === siteId);
  expect(site.revision).toHaveLength(64);
  expect(enterprise.revision).toHaveLength(64);
  const profile = { name: 'Saved name', expectedRevision: enterprise.revision };
  expect((await send('/organization/enterprise', profile, 'PUT')).status).toBe(200);
  expect((await send('/organization/enterprise', { ...profile, name: 'Other name' }, 'PUT')).status).toBe(409);
  expect(db.prepare('SELECT name FROM enterprises').pluck().get()).toBe('Saved name');
  const path = '/organization/sites/' + siteId;
  const update = { name: 'Branch', siteCode: site.site_code, timezone: 'Asia/Manila', homeAreaCode: '02',
    expectedRevision: site.revision, syncControllers: true };
  const area = db.prepare('SELECT home_area_code FROM pbx_systems WHERE id=?').pluck().get(pbxId);
  const changed = area === '032' ? '033' : '032';
  const change = db.prepare('UPDATE pbx_systems SET home_area_code=? WHERE id=?');
  change.run(changed, pbxId);
  const refreshed = await (await fetch(base + '/organization', {
    headers: { Authorization: 'Bearer ' + token },
  })).json();
  expect(refreshed.sites.find((row: { id: number }) => row.id === siteId).hasAreaOverrides)
    .toBe(changed !== site.home_area_code);
  expect((await send(path, update, 'PUT')).status).toBe(409);
  expect(db.prepare('SELECT home_area_code FROM pbx_systems WHERE id=?').pluck().get(pbxId)).toBe(changed);
  change.run(area, pbxId);
  expect((await send(path, update, 'PUT')).status).toBe(200);
  expect((await send(path, update, 'PUT')).status).toBe(409);
});

it('preserves inherited employee sites and checks assignments against the department site', async () => {
  const departmentId = Number(db.prepare("INSERT INTO departments (site_id, name) VALUES (?, 'Inherited')").run(siteId).lastInsertRowid);
  const id = db.prepare("INSERT INTO employees (employee_code, full_name, department_id) VALUES ('INH', 'First', ?)").run(departmentId).lastInsertRowid;
  const path = '/organization/employees/' + id;
  const update = { employeeCode: 'INH', fullName: 'Edited name', siteId: null, departmentId };
  expect((await send(path, update, 'PUT')).status).toBe(200);
  expect(db.prepare('SELECT site_id, full_name FROM employees WHERE id=?').get(id)).toEqual({ site_id: null, full_name: update.fullName });
  const { employees } = await (await fetch(base + '/organization', {
    headers: { Authorization: 'Bearer ' + token },
  })).json();
  const inherited = employees.find((row: { id: number }) => row.id === id);
  expect(inherited).toMatchObject({ site_id: null, site_name: db.prepare('SELECT name FROM sites WHERE id=?').pluck().get(siteId) });
  const desk = { ...update, pbxId, extensionNumber: '5520', expectedRevision: inherited.revision };
  expect((await send(path, { ...desk, departmentId: null }, 'PUT')).status).toBe(400);
  expect((await send(path, desk, 'PUT')).status).toBe(200);
  expect((await send(path, { ...update, siteId }, 'PUT')).status).toBe(200);
  expect((await send(path, update, 'PUT')).status).toBe(400);
});
