import express from 'express';
import fs from 'fs';
import http from 'http';
import { afterAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-pass34-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import type { UserRole } from '../src/types/smdr.ts';

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 34 regressions', () => {
  it('enforces PUT /tariffs/plans/:id guards atomically inside the transaction', async () => {
    initSchema();
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('p34billing', 'Pass 34 Billing', 'p34billing@example.com', 'Billing Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('p34billing') as {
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

    const defaultPlanId = Number(
      db
        .prepare(
          `INSERT INTO tariff_plans (name, description, is_default, local_calls_free, tax_percent)
           VALUES ('Default Plan P34', 'Initial default', 1, 1, 12)`
        )
        .run().lastInsertRowid
    );
    const secondaryPlanId = Number(
      db
        .prepare(
          `INSERT INTO tariff_plans (name, description, is_default, local_calls_free, tax_percent)
           VALUES ('Secondary Plan P34', 'No rates yet', 0, 1, 12)`
        )
        .run().lastInsertRowid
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

      const missingRes = await fetch(`${baseUrl}/tariffs/plans/999999`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ name: 'Ghost Plan' }),
      });
      expect(missingRes.status).toBe(404);
      expect(((await missingRes.json()) as { error?: string }).error).toBe('Tariff plan not found');

      const staleRevisionRes = await fetch(`${baseUrl}/tariffs/plans/${secondaryPlanId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ name: 'Renamed', expectedRevision: '0'.repeat(64) }),
      });
      expect(staleRevisionRes.status).toBe(409);
      expect(((await staleRevisionRes.json()) as { error?: string }).error).toMatch(/changed/i);

      const unsetDefaultRes = await fetch(`${baseUrl}/tariffs/plans/${defaultPlanId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ isDefault: false }),
      });
      expect(unsetDefaultRes.status).toBe(409);
      expect(((await unsetDefaultRes.json()) as { error?: string }).error).toBe(
        'Set another plan as default to replace the enterprise default.'
      );

      const noPublishedRes = await fetch(`${baseUrl}/tariffs/plans/${secondaryPlanId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ isDefault: true }),
      });
      expect(noPublishedRes.status).toBe(409);
      expect(((await noPublishedRes.json()) as { error?: string }).error).toBe(
        'Publish rates before making this plan the enterprise default.'
      );

      const duplicateRes = await fetch(`${baseUrl}/tariffs/plans/${secondaryPlanId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ name: 'default plan p34' }),
      });
      expect(duplicateRes.status).toBe(409);
      expect(((await duplicateRes.json()) as { error?: string }).error).toBe(
        'Tariff plan "default plan p34" already exists.'
      );

      const plansRes = await fetch(`${baseUrl}/tariffs`, { headers });
      expect(plansRes.status).toBe(200);
      const plansBody = (await plansRes.json()) as { plans?: Array<{ id: number; revision?: string }> };
      const secondary = plansBody.plans?.find((p) => p.id === secondaryPlanId);
      expect(secondary?.revision).toMatch(/^[a-f0-9]{64}$/);

      const okRes = await fetch(`${baseUrl}/tariffs/plans/${secondaryPlanId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          name: 'Updated Secondary P34',
          localCallsFree: false,
          expectedRevision: secondary?.revision,
        }),
      });
      expect(okRes.status).toBe(200);

      const updated = db
        .prepare('SELECT name, local_calls_free, is_default FROM tariff_plans WHERE id = ?')
        .get(secondaryPlanId) as { name: string; local_calls_free: number; is_default: number };
      expect(updated).toEqual({
        name: 'Updated Secondary P34',
        local_calls_free: 0,
        is_default: 0,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
