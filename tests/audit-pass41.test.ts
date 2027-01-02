import { renderToStaticMarkup } from 'react-dom/server';
import { ViewErrorBoundary } from '../src/components/ui/ViewErrorBoundary.tsx';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass41-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { hashPassword, signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { runReportSchedule } from '../src/server/report-scheduler.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT audit_pass41_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO audit_pass41_fixture; RELEASE audit_pass41_fixture');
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

describe('Audit Pass 41 integrity, concurrency, diagnostics, and UI regressions', () => {
  it('rejects assigning a PBX controller from a different site on employee create, update, and import', async () => {
    const token = createAuthToken('pass41sys', 'System Administrator');
    const pbx = db.prepare('SELECT id, site_id FROM pbx_systems LIMIT 1').get() as { id: number; site_id: number };
    const otherSiteId = Number(
      db
        .prepare(
          `INSERT INTO sites (enterprise_id, name, site_code)
           SELECT enterprise_id, 'Remote Branch', 'REMOTE41' FROM sites WHERE id = ?`
        )
        .run(pbx.site_id).lastInsertRowid
    );

    await withServer(async (baseUrl) => {
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };

      const createMismatch = await fetch(`${baseUrl}/api/v1/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'P41-X1',
          fullName: 'Cross Site Test',
          departmentId: null,
          siteId: otherSiteId,
          pbxId: pbx.id,
          extensionNumber: '7410',
        }),
      });
      expect(createMismatch.status).toBe(400);
      expect(((await createMismatch.json()) as { error: string }).error).toMatch(/different site/i);

      const createOk = await fetch(`${baseUrl}/api/v1/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'P41-OK',
          fullName: 'Same Site User',
          departmentId: null,
          siteId: otherSiteId,
        }),
      });
      expect(createOk.status).toBe(201);
      const { id: empId } = (await createOk.json()) as { id: number };

      const updateMismatch = await fetch(`${baseUrl}/api/v1/organization/employees/${empId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          employeeCode: 'P41-OK',
          fullName: 'Same Site User',
          departmentId: null,
          siteId: otherSiteId,
          pbxId: pbx.id,
          extensionNumber: '7411',
        }),
      });
      expect(updateMismatch.status).toBe(400);
      expect(((await updateMismatch.json()) as { error: string }).error).toMatch(/different site/i);

      const importMismatch = await fetch(`${baseUrl}/api/v1/organization/employees/import`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          siteId: otherSiteId,
          pbxId: pbx.id,
          rowsText: 'P41-IMP,Import Mismatch,,,7412',
        }),
      });
      expect(importMismatch.status).toBe(400);
      expect(((await importMismatch.json()) as { error: string }).error).toMatch(/different site/i);
    });
  });

  it('keeps duplicate and reference checks inside immediate transactions and returns 409/404 cleanly', async () => {
    const adminToken = createAuthToken('pass41super', 'Super Administrator');
    const pbx = db.prepare('SELECT id, site_id FROM pbx_systems LIMIT 1').get() as { id: number; site_id: number };

    await withServer(async (baseUrl) => {
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      };

      const dupUser = await fetch(`${baseUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          username: 'pass41super',
          fullName: 'Duplicate Admin',
          email: 'dup@example.com',
          role: 'Report Viewer',
          password: 'AnotherPassword123!',
        }),
      });
      expect(dupUser.status).toBe(409);

      const firstEmp = await fetch(`${baseUrl}/api/v1/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'P41-DUP',
          fullName: 'First Employee',
          departmentId: null,
          siteId: pbx.site_id,
        }),
      });
      expect(firstEmp.status).toBe(201);

      const secondEmp = await fetch(`${baseUrl}/api/v1/organization/employees`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeCode: 'p41-dup',
          fullName: 'Duplicate Employee',
          departmentId: null,
          siteId: pbx.site_id,
        }),
      });
      expect(secondEmp.status).toBe(409);

      const missingEmp = await fetch(`${baseUrl}/api/v1/organization/employees/999999`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          employeeCode: 'P41-MISS',
          fullName: 'Missing Employee',
          departmentId: null,
          siteId: pbx.site_id,
        }),
      });
      expect(missingEmp.status).toBe(404);
    });
  });

  it('surfaces safe sendmail rejection messages in report schedule run receipts', async () => {
    const fakeSendmail = path.join(testDataDir, 'reject-sendmail.sh');
    fs.mkdirSync(testDataDir, { recursive: true });
    fs.writeFileSync(fakeSendmail, '#!/bin/sh\ncat >/dev/null\nexit 1\n', { mode: 0o755 });

    const prevSendmail = process.env.SMDR_REPORT_SENDMAIL;
    const prevFrom = process.env.SMDR_REPORT_FROM;
    process.env.SMDR_REPORT_SENDMAIL = fakeSendmail;
    process.env.SMDR_REPORT_FROM = 'reports@example.com';

    try {
      const scheduleId = Number(
        db
          .prepare(
            `INSERT INTO report_schedules (name, report_type, frequency, format, recipients, enabled)
             VALUES ('Pass41 Reject Test', 'detailed_calls', 'daily', 'csv', 'ops@example.com', 1)`
          )
          .run().lastInsertRowid
      );
      db.prepare(
        `INSERT INTO report_schedule_settings (schedule_id, filters_json, configured, activated_at)
         VALUES (?, '{}', 1, datetime('now', '-2 days'))`
      ).run(scheduleId);

      const runId = await runReportSchedule(scheduleId, true, new Date(), {
        manualKey: 'pass41-sendmail-reject',
        requestedBy: 'audit-pass41-test',
      });
      expect(runId).toBeTruthy();

      const row = db
        .prepare('SELECT status, delivery_json FROM report_schedule_runs WHERE id = ?')
        .get(runId) as { status: string; delivery_json: string };
      expect(row.status).toBe('failed');
      const deliveries = JSON.parse(row.delivery_json) as Array<{ status: string; error?: string }>;
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0].status).toBe('failed');
      expect(deliveries[0].error).toBe('Mail transport rejected the message.');
    } finally {
      if (prevSendmail === undefined) delete process.env.SMDR_REPORT_SENDMAIL;
      else process.env.SMDR_REPORT_SENDMAIL = prevSendmail;
      if (prevFrom === undefined) delete process.env.SMDR_REPORT_FROM;
      else process.env.SMDR_REPORT_FROM = prevFrom;
      fs.rmSync(fakeSendmail, { force: true });
    }
  });

  it('includes in-place retry in ViewErrorBoundary and explicit button types on CallRecordsView pagination', () => {
    const boundarySrc = fs.readFileSync(path.resolve('src/components/ui/ViewErrorBoundary.tsx'), 'utf8');
    expect(boundarySrc).toContain('Try again');
    expect(boundarySrc).toContain('this.setState({ hasError: false, chunkFailed: false })');
    const view = new ViewErrorBoundary({ viewKey: 'accounting', children: null });
    view.state = ViewErrorBoundary.getDerivedStateFromError(new Error('Unexpected private details'));
    const fallback = renderToStaticMarkup(view.render());
    expect(fallback).toContain('MiCAS could not display this view');
    expect(fallback).not.toContain('Unexpected private details');
    expect(fallback).not.toContain('latest version');
    view.state = ViewErrorBoundary.getDerivedStateFromError(new Error('Failed to fetch dynamically imported module'));
    expect(renderToStaticMarkup(view.render())).toContain('latest version');

    const callRecordsSrc = fs.readFileSync(path.resolve('src/views/CallRecordsView.tsx'), 'utf8');
    const paginationLabels = [
      'Previous exception page',
      'Next exception page',
      'Previous zero usage page',
      'Next zero usage page',
    ];
    for (const label of paginationLabels) {
      const idx = callRecordsSrc.indexOf(`aria-label="${label}"`);
      expect(idx).toBeGreaterThan(-1);
      const snippet = callRecordsSrc.slice(Math.max(0, idx - 260), idx);
      expect(snippet).toContain('type="button"');
    }
  });

  it('refuses to save SMTP or webhook secrets in production without SMDR_SECRETS_KEY', async () => {
    const { saveSmtpSettings, createWebhook, updateWebhook } = await import('../src/server/notifications.ts');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() =>
        saveSmtpSettings({
          enabled: true,
          host: 'smtp.example.com',
          port: 587,
          security: 'starttls',
          username: 'mailer',
          password: 'secret-password',
          fromAddress: 'alerts@example.com',
          alertRecipients: 'ops@example.com',
        })
      ).toThrow(/SMDR_SECRETS_KEY/);

      await expect(
        createWebhook(
          {
            name: 'Prod Hook',
            url: 'https://8.8.8.8/hook',
            format: 'json',
            events: ['alert'],
            enabled: true,
            signingSecret: 'hook-secret-1234',
          },
          'admin'
        )
      ).rejects.toThrow(/SMDR_SECRETS_KEY/);

      const created = await createWebhook(
        {
          name: 'Prod Hook No Secret',
          url: 'https://8.8.8.8/hook',
          format: 'json',
          events: ['alert'],
          enabled: false,
        },
        'admin'
      );
      await expect(
        updateWebhook(
          created.id,
          {
            name: 'Prod Hook No Secret',
            url: 'https://8.8.8.8/hook',
            format: 'json',
            events: ['alert'],
            enabled: false,
            signingSecret: 'late-secret-1234',
          },
          'admin'
        )
      ).rejects.toThrow(/SMDR_SECRETS_KEY/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('preserves cross-site employees assigned to a shared department when the department site is deleted', async () => {
    const token = createAuthToken('pass41sitesys', 'System Administrator');
    const pbx = db.prepare('SELECT id, site_id FROM pbx_systems LIMIT 1').get() as { id: number; site_id: number };
    const branchSiteId = Number(
      db
        .prepare(
          `INSERT INTO sites (enterprise_id, name, site_code)
           SELECT enterprise_id, 'Shared Dept Host', 'SDHOST41' FROM sites WHERE id = ?`
        )
        .run(pbx.site_id).lastInsertRowid
    );
    const sharedDeptId = Number(
      db
        .prepare("INSERT INTO departments (site_id, name, division) VALUES (?, 'Shared Services', 'Corporate')")
        .run(branchSiteId).lastInsertRowid
    );
    const crossSiteEmpId = Number(
      db
        .prepare(
          `INSERT INTO employees (employee_code, full_name, department_id, site_id)
           VALUES ('P41-CROSS', 'Cross Site Staff', ?, ?)`
        )
        .run(sharedDeptId, pbx.site_id).lastInsertRowid
    );
    const localEmpId = Number(
      db
        .prepare(
          `INSERT INTO employees (employee_code, full_name, department_id, site_id)
           VALUES ('P41-LOCAL', 'Local Branch Staff', ?, ?)`
        )
        .run(sharedDeptId, branchSiteId).lastInsertRowid
    );
    const extId = Number(
      db
        .prepare("INSERT INTO extensions (pbx_id, extension_number, label) VALUES (?, '7499', 'Cross Site Staff')")
        .run(pbx.id).lastInsertRowid
    );
    db.prepare(
      "INSERT INTO extension_assignments (extension_id, employee_id, effective_from) VALUES (?, ?, '2025-01-01')"
    ).run(extId, crossSiteEmpId);
    const callId = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (correlation_key, pbx_id, site_id, department_id, employee_id, started_at, ended_at, direction, destination_type, outcome, billing_status, calling_party, called_party)
           VALUES ('p41-shared-dept-call', ?, ?, ?, ?, '2025-06-01T08:00:00Z', '2025-06-01T08:01:00Z', 'OUTBOUND', 'LOCAL', 'ANSWERED', 'RATED', '7499', '5550100')`
        )
        .run(pbx.id, pbx.site_id, sharedDeptId, crossSiteEmpId).lastInsertRowid
    );

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/organization/sites/${branchSiteId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
    });

    const preserved = db
      .prepare('SELECT id, site_id, department_id FROM employees WHERE id = ?')
      .get(crossSiteEmpId) as { id: number; site_id: number; department_id: number | null } | undefined;
    expect(preserved).toEqual({ id: crossSiteEmpId, site_id: pbx.site_id, department_id: null });
    expect(db.prepare('SELECT id FROM employees WHERE id = ?').get(localEmpId)).toBeUndefined();
    expect(db.prepare('SELECT employee_id, department_id FROM logical_calls WHERE id = ?').get(callId)).toEqual({
      employee_id: crossSiteEmpId,
      department_id: null,
    });
    expect(db.prepare('SELECT label FROM extensions WHERE id = ?').pluck().get(extId)).toBe('Cross Site Staff');
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('rejects starting server.ts in production without SMDR_SESSION_SECRET', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    await expect(
      promisify(execFile)(process.execPath, ['--import', 'tsx', 'server.ts'], {
        timeout: 8000,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'production',
          SMDR_DATA_DIR: testDataDir,
          DOTENV_CONFIG_PATH: '/dev/null',
        },
      })
    ).rejects.toMatchObject({
      stderr: expect.stringContaining('SMDR_SESSION_SECRET'),
    });
  }, 10_000); // Allow the child process's 8s timeout to report its own failure.
});
