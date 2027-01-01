import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass45-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { hashPassword, signToken } from '../src/server/auth.ts';
import {
  ARCHIVES_DIR,
  BACKUPS_DIR,
  createDatabaseBackup,
  db,
  DB_PATH,
  hardenDataStoragePermissions,
  IMPORTS_DIR,
  initSchema,
} from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT audit_pass45_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO audit_pass45_fixture; RELEASE audit_pass45_fixture');
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

async function withServer(fn: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function createAuthToken(username: string, role: UserRole): string {
  const pwHash = hashPassword('StrongPass123!');
  db.prepare(
    `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
     VALUES (?, ?, ?, ?, ?, 1, 1)`
  ).run(username, `${username} User`, `${username}@example.com`, role, pwHash);
  const user = db
    .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
    .get(username) as {
    id: number;
    username: string;
    full_name: string;
    email: string;
    role: UserRole;
    department_id: number | null;
    token_version: number;
  };
  return signToken({
    id: user.id,
    username: user.username,
    fullName: user.full_name,
    email: user.email,
    role: user.role,
    departmentId: user.department_id,
    tokenVersion: user.token_version,
  });
}

describe('Audit Pass 45 storage hardening, tariff deletion atomicity, and SMTP cleanup', () => {
  it('initializes private storage dirs as 0o700 and creates backup snapshots as 0o600', async () => {
    expect(fs.statSync(BACKUPS_DIR).mode & 0o777).toBe(0o700);
    expect(fs.statSync(ARCHIVES_DIR).mode & 0o777).toBe(0o700);
    expect(fs.statSync(IMPORTS_DIR).mode & 0o777).toBe(0o700);

    const { dest } = await createDatabaseBackup();
    expect(fs.statSync(dest).mode & 0o777).toBe(0o600);
  });

  it('tightens backups, archives, imports dirs (0o700) and DB/backup/archive files (0o600) while skipping symlinks and unrelated files', () => {
    const tempRoot = path.join(testDataDir, 'perm-check');
    const backupsDir = path.join(tempRoot, 'backups');
    const archivesDir = path.join(tempRoot, 'archives');
    const importsDir = path.join(tempRoot, 'imports');
    const fakeDb = path.join(tempRoot, 'app.db');
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o755 });
    fs.mkdirSync(archivesDir, { recursive: true, mode: 0o755 });
    fs.mkdirSync(importsDir, { recursive: true, mode: 0o755 });
    fs.chmodSync(backupsDir, 0o755);
    fs.chmodSync(archivesDir, 0o755);
    fs.chmodSync(importsDir, 0o755);

    const backupDb = path.join(backupsDir, 'snap.db');
    const backupTar = path.join(backupsDir, 'snap.tar.gz');
    const archiveGz = path.join(archivesDir, 'bundle.json.gz');
    const archiveJson = path.join(archivesDir, 'bundle.json');
    const fakeWal = `${fakeDb}-wal`;
    const unrelatedFile = path.join(backupsDir, 'README.txt');
    const externalTarget = path.join(tempRoot, 'outside.db');
    const symlinkBackup = path.join(backupsDir, 'linked.db');

    for (const file of [backupDb, backupTar, archiveGz, archiveJson, fakeDb, fakeWal, unrelatedFile, externalTarget]) {
      fs.writeFileSync(file, 'data', { encoding: 'utf8', mode: 0o644 });
      fs.chmodSync(file, 0o644);
    }
    fs.symlinkSync(externalTarget, symlinkBackup);

    const first = hardenDataStoragePermissions({ backupsDir, archivesDir, importsDir, dbPath: fakeDb });
    expect(first).toEqual({ dirsHardened: 3, filesHardened: 6, errors: 0 });
    expect(fs.statSync(backupsDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(archivesDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(importsDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(backupDb).mode & 0o777).toBe(0o600);
    expect(fs.statSync(backupTar).mode & 0o777).toBe(0o600);
    expect(fs.statSync(archiveGz).mode & 0o777).toBe(0o600);
    expect(fs.statSync(archiveJson).mode & 0o777).toBe(0o600);
    expect(fs.statSync(fakeDb).mode & 0o777).toBe(0o600);
    expect(fs.statSync(fakeWal).mode & 0o777).toBe(0o600);
    expect(fs.statSync(unrelatedFile).mode & 0o777).toBe(0o644);
    expect(fs.statSync(externalTarget).mode & 0o777).toBe(0o644);

    // Calling again on already-hardened paths is a clean no-op.
    expect(hardenDataStoragePermissions({ backupsDir, archivesDir, importsDir, dbPath: fakeDb })).toEqual({
      dirsHardened: 0,
      filesHardened: 0,
      errors: 0,
    });
    expect(DB_PATH.startsWith(testDataDir)).toBe(true);
  });

  it('checks tariff plan existence and default flag atomically inside DELETE /tariffs/plans/:id', async () => {
    const token = createAuthToken('pass45billing', 'Billing Administrator');
    const defaultPlan = db.prepare('SELECT id FROM tariff_plans WHERE is_default = 1 LIMIT 1').get() as { id: number };
    const extraInfo = db
      .prepare("INSERT INTO tariff_plans (name, currency, tax_percent, is_default) VALUES ('Pass45 Temp Plan', 'PHP', 12, 0)")
      .run();
    const extraId = Number(extraInfo.lastInsertRowid);

    await withServer(async (baseUrl) => {
      const missingRes = await fetch(`${baseUrl}/api/v1/tariffs/plans/999999`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(missingRes.status).toBe(404);

      const defaultRes = await fetch(`${baseUrl}/api/v1/tariffs/plans/${defaultPlan.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(defaultRes.status).toBe(409);
      expect(((await defaultRes.json()) as { error: string }).error).toMatch(/default tariff plan/i);

      const deleteRes = await fetch(`${baseUrl}/api/v1/tariffs/plans/${extraId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(deleteRes.status).toBe(200);
      expect((await deleteRes.json()) as { deleted: boolean }).toEqual({ deleted: true });
    });
  });

  it('ensures retention archive creation uses 0o700 and SMTP transport closes in finally', () => {
    const retentionSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/retention.ts'), 'utf8');
    expect(retentionSrc).toContain('fs.mkdirSync(ARCHIVES_DIR, { recursive: true, mode: 0o700 });');

    const notifSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/notifications.ts'), 'utf8');
    expect(notifSrc).toMatch(/await transporter\.sendMail\([\s\S]*?\}\s*finally\s*\{\s*transporter\.close\(\);/);
  });
});
