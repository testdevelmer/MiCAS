import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-pass38-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT p38_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO p38_fixture; RELEASE p38_fixture');
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 38 regressions', () => {
  it('enforces org CRUD existence, duplicate, and locked-period checks atomically inside immediate transactions', async () => {
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('p38admin', 'Pass 38 Admin', 'p38admin@example.com', 'System Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('p38admin') as {
      id: number;
      username: string;
      full_name: string;
      email: string;
      role: UserRole;
      department_id: number | null;
      token_version: number;
    };
    const token = signToken({
      id: user.id,
      username: user.username,
      fullName: user.full_name,
      email: user.email,
      role: user.role,
      departmentId: user.department_id,
      tokenVersion: user.token_version,
    });
    const baseSiteId = Number(db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').pluck().get());
    const pbxId = Number(db.prepare('SELECT id FROM pbx_systems ORDER BY id LIMIT 1').pluck().get());

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');
      const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      };

      // Site create + duplicate 409 + missing update 404
      const siteRes = await fetch(`${baseUrl}/organization/sites`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Pass 38 Branch', siteCode: 'p38br', homeAreaCode: '032', timezone: 'Asia/Manila' }),
      });
      expect(siteRes.status).toBe(201);
      const { id: siteId } = (await siteRes.json()) as { id: number };

      const dupSiteRes = await fetch(`${baseUrl}/organization/sites`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Pass 38 Dup', siteCode: 'P38BR', homeAreaCode: '032', timezone: 'Asia/Manila' }),
      });
      expect(dupSiteRes.status).toBe(409);

      const missingSitePut = await fetch(`${baseUrl}/organization/sites/999999`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ name: 'Ghost', siteCode: 'GHOST', homeAreaCode: '02', timezone: 'Asia/Manila' }),
      });
      expect(missingSitePut.status).toBe(404);

      // Trunk group create + duplicate 409 + missing controller 404
      const tgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ pbxId, groupCode: 'p38tg', name: 'Pass 38 Trunk Group', trunkType: 'public' }),
      });
      expect(tgRes.status).toBe(201);
      const dupTgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ pbxId, groupCode: 'P38TG', name: 'Dup Group', trunkType: 'public' }),
      });
      expect(dupTgRes.status).toBe(409);
      const badPbxTgRes = await fetch(`${baseUrl}/organization/trunk-groups`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ pbxId: 999999, groupCode: 'BAD', name: 'Bad PBX', trunkType: 'public' }),
      });
      expect(badPbxTgRes.status).toBe(404);

      // Department + cost center create, duplicate 409, and locked-period delete 409
      const deptRes = await fetch(`${baseUrl}/organization/departments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ siteId, name: 'Pass 38 Dept', division: 'Ops', costCenterCode: 'CC-P38' }),
      });
      expect(deptRes.status).toBe(201);
      const { id: deptId } = (await deptRes.json()) as { id: number };

      const dupCcRes = await fetch(`${baseUrl}/organization/cost-centers`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'cc-p38', name: 'Dup Cost Center', departmentId: deptId }),
      });
      expect(dupCcRes.status).toBe(409);

      const lockedPeriodId = Number(
        db
          .prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2028-01', '2028-01-01', '2028-01-31', 'locked')")
          .run().lastInsertRowid
      );
      db.prepare(
        `INSERT INTO logical_calls (
          correlation_key, pbx_id, site_id, billing_period_id, department_id, started_at, ended_at,
          direction, destination_type, outcome, billing_status, calling_party, called_party
        ) VALUES ('p38-lock-call', ?, ?, ?, ?, '2028-01-10T08:00:00Z', '2028-01-10T08:01:00Z', 'OUTBOUND', 'LOCAL', 'ANSWERED', 'RATED', '1001', '8881234')`
      ).run(pbxId, baseSiteId, lockedPeriodId, deptId);

      const delLockedDept = await fetch(`${baseUrl}/organization/departments/${deptId}`, { method: 'DELETE', headers });
      expect(delLockedDept.status).toBe(409);
      expect(((await delLockedDept.json()) as { error?: string }).error).toMatch(/locked billing period 2028-01/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
