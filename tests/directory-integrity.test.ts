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
import { seedInitialData } from '../src/server/seed.ts';

let base: string;
let server: http.Server;
let siteId: number;
let pbxId: number;
let token: string;

beforeAll(async () => {
  initSchema();
  seedInitialData({ cleanProduction: true });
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
