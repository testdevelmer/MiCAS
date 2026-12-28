import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-backup-workflows-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});

import { BACKUP_LIMIT } from '../src/lib/upload-limits.ts';
import { signToken } from '../src/server/auth.ts';
import { BACKUPS_DIR, db, IMPORTS_DIR, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';

let server: http.Server;
let base: string;
let operator: number;
let onUploadEnd: (() => void) | undefined;

function headers() {
  const token = signToken({ id: operator, username: 'operator', fullName: 'Operator', email: '',
    role: 'Super Administrator', departmentId: null });
  return { Authorization: 'Bearer ' + token };
}

beforeAll(async () => {
  initSchema();
  operator = Number(db.prepare(`INSERT INTO users (username, full_name, email, role, password_hash)
    VALUES ('operator', 'Operator', '', 'Super Administrator', '')`).run().lastInsertRowid);
  const app = express();
  // Change access after the first check but before the file finishes writing.
  app.use((req, _res, next) => {
    if (onUploadEnd) req.once('end', onUploadEnd);
    next();
  });
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it.each([
  ['/admin/backups/restore', 'backup'],
  ['/smdr/import', 'file'],
  ['/accounting/reconciliation/invoices', 'file'],
  ['/accounting/reconciliation/preview-csv', 'file'],
])('rechecks revoked sessions and cleans up completed uploads at %s', async (endpoint, field) => {
  onUploadEnd = () => { db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(operator); };
  try {
    const body = new FormData();
    body.append(field, new Blob(['Test file']), 'fixture.db');
    const response = await fetch(base + endpoint, { method: 'POST', headers: headers(), body });
    expect(response.status).toBe(401);
    expect(fs.readdirSync(IMPORTS_DIR)).toEqual([]);
  } finally {
    onUploadEnd = undefined;
  }
});

it('describes upload eligibility without treating arbitrary nonempty files as verified', async () => {
  const sizes = { 'empty.db': 0, 'archive.tar.gz': 1, 'normal.db': BACKUP_LIMIT, 'large.db': BACKUP_LIMIT + 1, 'bad..name.db': 1 };
  for (const [name, size] of Object.entries(sizes)) {
    const file = path.join(BACKUPS_DIR, name);
    fs.writeFileSync(file, '');
    fs.truncateSync(file, size);
  }
  const response = await fetch(base + '/admin/overview', { headers: headers() });
  expect(response.status).toBe(200);
  const { backups } = await response.json();
  expect(Object.fromEntries(backups.map((item: { fileName: string; status: string }) => [item.fileName, item.status])))
    .toEqual({ 'empty.db': 'Empty file', 'archive.tar.gz': 'Archive only', 'normal.db': 'Check on upload', 'large.db': 'Exceeds upload limit' });
});
