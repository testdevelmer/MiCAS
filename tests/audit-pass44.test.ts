import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass44-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { hashPassword, signToken } from '../src/server/auth.ts';
import { db, initSchema, REPORTS_DIR } from '../src/server/db.ts';
import { hardenReportExportPermissions, writeReportExportFile } from '../src/server/reports.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT audit_pass44_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO audit_pass44_fixture; RELEASE audit_pass44_fixture');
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

describe('Audit Pass 44 security, export permissions, and diagnostics regressions', () => {
  it('rejects duplicate usernames differing only by case when creating an operator account', async () => {
    const token = createAuthToken('pass44root', 'Super Administrator');
    await withServer(async (baseUrl) => {
      const first = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          username: 'AlicePass44',
          fullName: 'Alice Example',
          email: 'alice@example.com',
          role: 'Report Viewer',
          password: 'ValidPassword!44',
        }),
      });
      expect(first.status).toBe(201);

      const second = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          username: 'alicepass44',
          fullName: 'Alice Duplicate',
          email: 'alice2@example.com',
          role: 'Report Viewer',
          password: 'ValidPassword!44',
        }),
      });
      expect(second.status).toBe(409);
      expect(((await second.json()) as { error: string }).error).toMatch(/already exists/i);
    });
  });

  it('creates CSV, XLSX, and PDF report export files with owner-only 0o600 permissions', async () => {
    for (const format of ['csv', 'xlsx', 'pdf'] as const) {
      const result = await writeReportExportFile({
        reportType: 'detailed_calls',
        format,
        filters: {},
        generatedBy: 'audit-pass44',
      });
      const filePath = path.join(REPORTS_DIR, result.fileName);
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    }
  });

  it('verifies data directory traversal, read, and write permissions in GET /admin/doctor', async () => {
    const token = createAuthToken('pass44sys', 'System Administrator');
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/admin/doctor`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        checks: Array<{ name: string; status: string; detail: string }>;
      };
      for (const name of [
        'Disk Spool Directory',
        'Backups Directory',
        'Archives Directory',
        'Reports Export Directory',
      ]) {
        const entry = body.checks.find((c) => c.name === name);
        expect(entry?.status).toBe('pass');
        expect(entry?.detail).toMatch(/^Accessible & writable:/);
      }
      const uniqueness = body.checks.find((c) => c.name === 'Operator Username Uniqueness');
      expect(uniqueness?.status).toBe('pass');
    });
  });

  it('tightens REPORTS_DIR (0o700) and pre-existing permissive export files (0o600) while skipping symlinks and unrelated files', () => {
    expect(fs.statSync(REPORTS_DIR).mode & 0o777).toBe(0o700);
    const csvFile = path.join(REPORTS_DIR, 'legacy_export_1.csv');
    const xlsxFile = path.join(REPORTS_DIR, 'legacy_export_1.xlsx');
    const pdfFile = path.join(REPORTS_DIR, 'legacy_export_1.pdf');
    const unrelatedFile = path.join(REPORTS_DIR, 'README.txt');
    const externalTarget = path.join(testDataDir, 'outside.pdf');
    const symlinkFile = path.join(REPORTS_DIR, 'linked_export.pdf');

    fs.chmodSync(REPORTS_DIR, 0o755);
    for (const file of [csvFile, xlsxFile, pdfFile, unrelatedFile, externalTarget]) {
      fs.writeFileSync(file, 'data', { encoding: 'utf8', mode: 0o644 });
      fs.chmodSync(file, 0o644);
    }
    fs.symlinkSync(externalTarget, symlinkFile);

    expect(hardenReportExportPermissions()).toEqual({ dirHardened: true, filesHardened: 3, errors: 0 });
    expect(fs.statSync(REPORTS_DIR).mode & 0o777).toBe(0o700);
    expect(fs.statSync(csvFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(xlsxFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(pdfFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(unrelatedFile).mode & 0o777).toBe(0o644);
    expect(fs.statSync(externalTarget).mode & 0o777).toBe(0o644);
    expect(hardenReportExportPermissions()).toEqual({ dirHardened: false, filesHardened: 0, errors: 0 });
  });

  it('flags legacy mixed-case duplicate usernames as a warning in GET /admin/doctor', async () => {
    const token = createAuthToken('pass44doctor', 'System Administrator');
    const pwHash = hashPassword('StrongPass123!');
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES (?, ?, ?, 'Report Viewer', ?, 1, 1)`
    ).run('LegacyDup', 'Legacy Upper', 'legacy1@example.com', pwHash);
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES (?, ?, ?, 'Report Viewer', ?, 1, 1)`
    ).run('legacydup', 'Legacy Lower', 'legacy2@example.com', pwHash);

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/admin/doctor`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        checks: Array<{ name: string; status: string; detail: string }>;
      };
      const uniqueness = body.checks.find((c) => c.name === 'Operator Username Uniqueness');
      expect(uniqueness?.status).toBe('warn');
      expect(uniqueness?.detail).toContain('LegacyDup');
      expect(uniqueness?.detail).toContain('legacydup');
    });
  });
});
