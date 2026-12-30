import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-pass36-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { assignmentDay } from '../src/server/extension-assignments.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT p36_fixture');
});

afterEach(() => {
  vi.useRealTimers();
  db.exec('ROLLBACK TO p36_fixture; RELEASE p36_fixture');
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 36 regressions', () => {
  it('resolves assignmentDay() using the business timezone across UTC midnight', () => {
    const enterpriseId = Number(db.prepare('SELECT id FROM enterprises ORDER BY id LIMIT 1').pluck().get());
    const utcSiteId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'UTC Branch', 'P36-UTC', 'UTC')")
        .run(enterpriseId).lastInsertRowid
    );
    const laSiteId = Number(
      db
        .prepare(
          "INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'LA Branch', 'P36-LA', 'America/Los_Angeles')"
        )
        .run(enterpriseId).lastInsertRowid
    );
    const laPbxId = Number(
      db
        .prepare("INSERT INTO pbx_systems (site_id, name, ip_address, system_id) VALUES (?, 'PBX LA', '10.36.0.1', 'P36-SYS-LA')")
        .run(laSiteId).lastInsertRowid
    );

    const utcMidnightEdge = new Date('2026-12-31T23:00:00Z');
    db.prepare("UPDATE enterprises SET timezone = 'Asia/Manila' WHERE id = ?").run(enterpriseId);
    expect(assignmentDay(undefined, utcMidnightEdge)).toBe('2027-01-01');
    expect(assignmentDay({ siteId: utcSiteId }, utcMidnightEdge)).toBe('2026-12-31');
    expect(assignmentDay({ pbxId: laPbxId }, utcMidnightEdge)).toBe('2026-12-31');

    db.prepare("UPDATE enterprises SET timezone = 'America/Los_Angeles' WHERE id = ?").run(enterpriseId);
    expect(assignmentDay(undefined, utcMidnightEdge)).toBe('2026-12-31');

    db.prepare("UPDATE enterprises SET timezone = '' WHERE id = ?").run(enterpriseId);
    expect(assignmentDay(undefined, utcMidnightEdge)).toBe('2027-01-01');
  });

  it('persists department creation and alert acknowledgement atomically with immediate transactions', async () => {
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('p36admin', 'Pass 36 Admin', 'p36admin@example.com', 'System Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('p36admin') as {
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
    const siteId = Number(db.prepare('SELECT id FROM sites ORDER BY id LIMIT 1').pluck().get());

    const ruleId = Number(
      db
        .prepare("SELECT id FROM alert_rules ORDER BY id LIMIT 1")
        .pluck()
        .get()
    );
    const alertId = Number(
      db
        .prepare(
          "INSERT INTO alert_events (alert_rule_id, severity, title, details, acknowledged) VALUES (?, 'warning', 'Pass 36 test alert', 'details', 0)"
        )
        .run(ruleId).lastInsertRowid
    );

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

      const deptRes = await fetch(`${baseUrl}/organization/departments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          siteId,
          name: 'Pass 36 Operations',
          division: 'Ops',
          costCenterCode: 'CC-P36',
        }),
      });
      expect(deptRes.status).toBe(201);
      const deptBody = (await deptRes.json()) as { id?: number };
      expect(typeof deptBody.id).toBe('number');
      expect(db.prepare('SELECT code FROM cost_centers WHERE department_id = ?').pluck().get(deptBody.id)).toBe('CC-P36');

      const ackRes = await fetch(`${baseUrl}/alerts/${alertId}/acknowledge`, {
        method: 'POST',
        headers,
      });
      expect(ackRes.status).toBe(200);
      expect(db.prepare('SELECT acknowledged FROM alert_events WHERE id = ?').pluck().get(alertId)).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
