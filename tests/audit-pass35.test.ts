import express from 'express';
import fs from 'fs';
import http from 'http';
import { afterAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-pass35-vitest-${process.pid}-${Date.now()}`;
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

describe('Audit Pass 35 regressions', () => {
  it('enforces uniqueness and overlap checks atomically on POST /tariffs/plans and POST /accounting/periods', async () => {
    initSchema();
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('p35billing', 'Pass 35 Billing', 'p35billing@example.com', 'Billing Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('p35billing') as {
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
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      };

      // POST /tariffs/plans: create succeeds, case-insensitive duplicate returns 409
      const createPlanRes = await fetch(`${baseUrl}/tariffs/plans`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: '  Pass 35 Tariff Plan  ',
          description: 'Regression test plan',
          localCallsFree: true,
          taxPercent: 12,
        }),
      });
      expect(createPlanRes.status).toBe(201);
      const createdPlan = (await createPlanRes.json()) as { id?: number };
      expect(typeof createdPlan.id).toBe('number');
      const savedPlan = db
        .prepare('SELECT name FROM tariff_plans WHERE id = ?')
        .get(createdPlan.id) as { name: string } | undefined;
      expect(savedPlan?.name).toBe('Pass 35 Tariff Plan');

      const dupPlanRes = await fetch(`${baseUrl}/tariffs/plans`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'pass 35 tariff plan',
          description: 'Duplicate attempt',
        }),
      });
      expect(dupPlanRes.status).toBe(409);
      expect(((await dupPlanRes.json()) as { error?: string }).error).toBe(
        'Tariff plan "pass 35 tariff plan" already exists.'
      );

      // POST /accounting/periods: create succeeds, duplicate code returns 409, overlap returns 409
      const createPeriodRes = await fetch(`${baseUrl}/accounting/periods`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ periodCode: '2029-05' }),
      });
      expect(createPeriodRes.status).toBe(201);
      const createdPeriod = (await createPeriodRes.json()) as {
        id?: number;
        periodCode?: string;
        startDate?: string;
        endDate?: string;
        status?: string;
      };
      expect(createdPeriod).toMatchObject({
        periodCode: '2029-05',
        startDate: '2029-05-01',
        endDate: '2029-05-31',
        status: 'open',
      });

      const dupPeriodRes = await fetch(`${baseUrl}/accounting/periods`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ periodCode: '2029-05' }),
      });
      expect(dupPeriodRes.status).toBe(409);
      expect(((await dupPeriodRes.json()) as { error?: string }).error).toBe(
        'Billing period 2029-05 already exists.'
      );

      db.prepare(
        "INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2029-Q3-CUSTOM', '2029-07-15', '2029-08-15', 'open')"
      ).run();

      const overlapPeriodRes = await fetch(`${baseUrl}/accounting/periods`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ periodCode: '2029-07' }),
      });
      expect(overlapPeriodRes.status).toBe(409);
      expect(((await overlapPeriodRes.json()) as { error?: string }).error).toBe(
        'Dates overlap billing period 2029-Q3-CUSTOM. Resolve the overlap before proceeding.'
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
