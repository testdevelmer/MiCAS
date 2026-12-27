import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-commissioning-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});
import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';

let server: http.Server;
let url: string;

function operator(username: string, role: 'System Administrator' | 'Auditor') {
  const row = db.prepare("INSERT INTO users (username,full_name,email,role,password_hash) VALUES (?,?,'',?,'')").run(username, username, role);
  const token = signToken({ id: Number(row.lastInsertRowid), username, fullName: username, role, email: '', departmentId: null });
  return (body?: object, method = body ? 'PATCH' : 'GET') => fetch(url, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  initSchema();
  server = http.createServer(express().use(express.json()).use('/api/v1', apiRouter));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/v1/admin/commissioning';
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('merges concurrent sign-offs, ignores repeats and keeps auditors read-only', async () => {
  const first = operator('first', 'System Administrator');
  const second = operator('second', 'System Administrator');
  const auditor = operator('viewer', 'Auditor');
  const wizard = { section: 'wizard', key: 'site_area', checked: true };
  const acceptance = { section: 'acceptance', key: 'acc_backup', checked: true };
  expect((await first({ wizard: { tcp_probe: true } }, 'PUT')).ok).toBe(true);
  const saves = await Promise.all([first(wizard), second(acceptance)]);
  expect(saves.map(r => r.status)).toEqual([200, 200]);
  expect((await second(acceptance)).ok).toBe(true);
  expect((await auditor(wizard)).status).toBe(403);
  expect((await first({ ...wizard, key: 'acc_backup' })).status).toBe(400);
  expect((await first({ ...wizard, checked: 'false' })).status).toBe(400);
  expect(await (await auditor()).json()).toMatchObject({ wizard: { site_area: true, tcp_probe: true }, acceptance: { acc_backup: true } });
  expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='UPDATE_COMMISSIONING'").pluck().get()).toBe(3);
});

it('preserves damaged stored settings instead of presenting an empty writable checklist', async () => {
  const owner = operator('owner', 'System Administrator');
  for (const value of ['{', '{"wizard":{"site_area":"false"}}']) {
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('commissioning_state', ?)").run(value);
    expect((await owner()).status).toBe(409);
    expect((await owner({ section: 'wizard', key: 'tcp_probe', checked: true })).status).toBe(409);
    expect(db.prepare("SELECT value FROM system_settings WHERE key='commissioning_state'").pluck().get()).toBe(value);
  }
});
