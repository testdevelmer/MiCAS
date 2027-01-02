import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Keep hostname validation active without depending on an external DNS resolver.
vi.mock('node:dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
}));

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-pass37-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { createWebhook, deleteWebhook, sendTestWebhook, updateWebhook } from '../src/server/notifications.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT p37_fixture');
});

afterEach(() => {
  vi.useRealTimers();
  db.exec('ROLLBACK TO p37_fixture; RELEASE p37_fixture');
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 37 regressions', () => {
  it('uses the business timezone for Zero Usage default period bounds across UTC midnight', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));

    db.prepare('DELETE FROM billing_periods').run();
    const enterpriseId = Number(db.prepare('SELECT id FROM enterprises ORDER BY id LIMIT 1').pluck().get());
    db.prepare("UPDATE enterprises SET timezone = 'Asia/Manila' WHERE id = ?").run(enterpriseId);
    const utcSiteId = Number(
      db
        .prepare("INSERT INTO sites (enterprise_id, name, site_code, timezone) VALUES (?, 'UTC Site', 'P37-UTC', 'UTC')")
        .run(enterpriseId).lastInsertRowid
    );

    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('p37admin', 'Pass 37 Admin', 'p37admin@example.com', 'System Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('p37admin') as {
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

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');
      const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
      const headers = { Authorization: `Bearer ${token}` };

      const mnlRes = await fetch(`${baseUrl}/calls/exceptions?view=zero_usage`, { headers });
      expect(mnlRes.status).toBe(200);
      const mnlBody = (await mnlRes.json()) as { periodStart: string; periodEnd: string };
      expect(mnlBody.periodEnd).toBe('2027-01-01');
      expect(mnlBody.periodStart).toBe('2026-12-02');

      const utcRes = await fetch(`${baseUrl}/calls/exceptions?view=zero_usage&siteId=${utcSiteId}`, { headers });
      expect(utcRes.status).toBe(200);
      const utcBody = (await utcRes.json()) as { periodStart: string; periodEnd: string };
      expect(utcBody.periodEnd).toBe('2026-12-31');
      expect(utcBody.periodStart).toBe('2026-12-01');

      db.exec(`INSERT INTO billing_periods(period_code,start_date,end_date) VALUES
        ('2026-12','2026-12-01','2026-12-31'),('2027-01','2027-01-01','2027-01-31'),('2027-02','2027-02-01','2027-02-28')`);
      expect(await (await fetch(mnlRes.url, { headers })).json()).toMatchObject({ periodStart: '2027-01-01' });
      expect(await (await fetch(utcRes.url, { headers })).json()).toMatchObject({ periodStart: '2026-12-01' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('validates webhooks atomically in immediate transactions on create, update, test, and delete', async () => {
    const created = await createWebhook(
      {
        name: 'Pass 37 Hook',
        url: 'https://example.com/webhook',
        format: 'json',
        events: ['alert'],
        enabled: true,
      },
      'p37admin'
    );
    expect(created.name).toBe('Pass 37 Hook');

    await expect(sendTestWebhook(999999, undefined, 'p37admin')).rejects.toMatchObject({ status: 404 });
    await expect(sendTestWebhook(created.id, '0'.repeat(64), 'p37admin')).rejects.toMatchObject({ status: 409 });

    db.exec(`CREATE TEMP TRIGGER reject_hook_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'UPDATE_NOTIFICATION_WEBHOOK'
      BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
    await expect(updateWebhook(created.id, {
      name: 'Must roll back', url: 'https://example.com/webhook', format: 'json', events: ['alert'],
      enabled: false, expectedRevision: created.revision,
    }, 'p37admin')).rejects.toThrow('audit unavailable');
    expect(db.prepare('SELECT name, enabled FROM notification_webhooks WHERE id=?').get(created.id))
      .toEqual({ name: 'Pass 37 Hook', enabled: 1 });
    db.exec('DROP TRIGGER reject_hook_audit');

    const updated = await updateWebhook(
      created.id,
      {
        name: 'Pass 37 Hook Updated',
        url: 'https://example.com/webhook-v2',
        format: 'json',
        events: ['alert'],
        enabled: false,
        expectedRevision: created.revision,
      },
      'p37admin'
    );
    expect(updated?.name).toBe('Pass 37 Hook Updated');
    expect(updated?.enabled).toBe(false);

    expect(deleteWebhook(created.id, 'p37admin', updated!.revision)).toBe(true);
    expect(deleteWebhook(created.id, 'p37admin')).toBe(false);
  });
});
