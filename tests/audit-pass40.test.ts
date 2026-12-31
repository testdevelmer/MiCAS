import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass40-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { hashPassword, signToken } from '../src/server/auth.ts';
import { ARCHIVES_DIR, db, initSchema } from '../src/server/db.ts';
import { decryptSecret, encryptSecret } from '../src/server/notifications.ts';
import { runDataRetention } from '../src/server/retention.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { sanitizeAttachmentFilename } from '../src/server/sendmail.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT audit_pass40_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO audit_pass40_fixture; RELEASE audit_pass40_fixture');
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

describe('Audit Pass 40 security, validation, and UI regressions', () => {
  it('enforces 12-byte IV and 16-byte auth tag length in decryptSecret', () => {
    const encoded = encryptSecret('top-secret-value');
    expect(decryptSecret(encoded)).toBe('top-secret-value');

    const [ivB64, tagB64, dataB64] = encoded.split('.');
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    expect(iv.length).toBe(12);
    expect(tag.length).toBe(16);

    const shortIv = iv.subarray(0, 8).toString('base64');
    const shortTag = tag.subarray(0, 12).toString('base64');
    expect(decryptSecret(`${shortIv}.${tagB64}.${dataB64}`)).toBeNull();
    expect(decryptSecret(`${ivB64}.${shortTag}.${dataB64}`)).toBeNull();
  });

  it('rate-limits repeated wrong currentPassword attempts on PUT /api/v1/auth/password', async () => {
    const pwHash = hashPassword('CorrectPass123!');
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('pass40user', 'Pass40 User', 'pass40@example.com', 'Billing Administrator', ?, 1, 1)`
    ).run(pwHash);
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('pass40user') as {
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

    await withServer(async (baseUrl) => {
      for (let i = 0; i < 10; i++) {
        const res = await fetch(`${baseUrl}/api/v1/auth/password`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ currentPassword: `WrongPass${i}!`, newPassword: 'NewStrongPassword1!' }),
        });
        expect(res.status).toBe(400);
      }

      const blocked = await fetch(`${baseUrl}/api/v1/auth/password`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ currentPassword: 'CorrectPass123!', newPassword: 'NewStrongPassword1!' }),
      });
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('retry-after')).toBeTruthy();
    });
  });

  it('defaults blank multipart reconciliation tolerance fields instead of coercing them to 0', async () => {
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('pass40billing', 'Pass40 Billing', 'pass40billing@example.com', 'Billing Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('pass40billing') as {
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

    const periodInfo = db
      .prepare(
        `INSERT INTO billing_periods (period_code, start_date, end_date, status)
         VALUES ('2099-01', '2099-01-01', '2099-01-31', 'open')`
      )
      .run();
    const periodId = Number(periodInfo.lastInsertRowid);

    const csv = [
      'started_at,called_number,duration,charge',
      '2099-01-05 09:00:00,09171234567,60,1.50',
    ].join('\n');

    const form = new FormData();
    form.set('file', new Blob([csv], { type: 'text/csv' }), 'invoice.csv');
    form.set('billingPeriodId', String(periodId));
    form.set('providerName', 'TestCarrier');
    form.set('invoiceNumber', 'INV-PASS40-001');
    form.set('timeToleranceSec', '');
    form.set('durationToleranceSec', '');
    form.set('amountTolerancePhp', '');
    form.set(
      'mapping',
      JSON.stringify({
        startedAtColumn: 'started_at',
        calledNumberColumn: 'called_number',
        durationColumn: 'duration',
        chargeColumn: 'charge',
      })
    );

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/accounting/reconciliation/invoices`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { invoice: { id: number } };
      const saved = db
        .prepare(
          'SELECT time_tolerance_sec, duration_tolerance_sec, amount_tolerance_centavos FROM carrier_invoices WHERE id = ?'
        )
        .get(body.invoice.id) as {
        time_tolerance_sec: number;
        duration_tolerance_sec: number;
        amount_tolerance_centavos: number;
      };
      expect(saved).toEqual({
        time_tolerance_sec: 120,
        duration_tolerance_sec: 10,
        amount_tolerance_centavos: 50,
      });
    });
  });

  it('delegates sendmail formatting through the shared helper and keeps report breakdown table action explicit and aligned', () => {
    const sendmailSrc = fs.readFileSync(path.resolve('src/server/sendmail.ts'), 'utf8');
    const notificationsSrc = fs.readFileSync(path.resolve('src/server/notifications.ts'), 'utf8');
    const schedulerSrc = fs.readFileSync(path.resolve('src/server/report-scheduler.ts'), 'utf8');
    const reportsViewSrc = fs.readFileSync(path.resolve('src/views/ReportsAlertsView.tsx'), 'utf8');

    expect(sendmailSrc).toContain('replace(/[\\x00-\\x1f\\x7f"\\\\;]/g, \'_\')');
    expect(sendmailSrc).toContain('`Date: ${new Date().toUTCString()}`');
    expect(notificationsSrc).toContain('submitSendmailMessage');
    expect(schedulerSrc).toContain('submitSendmailMessage');
    expect(reportsViewSrc).toContain('{breakdown && (');
    expect(reportsViewSrc).toContain('e.stopPropagation();\n                                          inspect?.();');
  });

  it('sanitizes sendmail attachment filenames against traversal, control chars, quotes, backslashes, and semicolons', () => {
    expect(sanitizeAttachmentFilename('../../bad\r\n"file;x.csv')).toBe('bad___file_x.csv');
    expect(sanitizeAttachmentFilename('folder\\report\t"2026";v1.pdf')).toBe('folder_report__2026__v1.pdf');
    expect(sanitizeAttachmentFilename('normal-report_2026.csv')).toBe('normal-report_2026.csv');
  });

  it('streams multi-chunk retention archives as valid multi-member gzip JSON matching exact row counts', () => {
    const rowCount = 450;
    const payload = 'x'.repeat(800);
    const insert = db.prepare(
      `INSERT INTO pbx_connection_events (pbx_id, event_type, message, occurred_at)
       VALUES (1, 'info', ?, '2010-01-01 00:00:00')`
    );
    const insertMany = db.transaction(() => {
      for (let i = 0; i < rowCount; i++) {
        insert.run(`evt-${i}-${payload}`);
      }
    });
    insertMany();

    let archivePath: string | null = null;
    try {
      const result = runDataRetention({
        policyOverride: {
          eventsAndAlertsDays: 7,
          archiveBeforePurge: true,
          backupRetentionCount: 0,
        },
        triggeredBy: 'audit-pass40-test',
      });
      expect(result.purged.pbxEvents).toBe(rowCount);
      expect(result.archiveFileName).toBeTruthy();

      archivePath = path.join(ARCHIVES_DIR, result.archiveFileName!);
      const rawBytes = fs.readFileSync(archivePath);
      const decompressed = gunzipSync(rawBytes).toString('utf8');
      expect(decompressed.length).toBeGreaterThan(256 * 1024);

      const archive = JSON.parse(decompressed) as {
        format: string;
        triggeredBy: string;
        counts: { pbxEvents: number };
        tables: { pbx_connection_events: Array<{ message: string }> };
      };
      expect(archive.format).toBe('smdr-insight-archive-v1');
      expect(archive.triggeredBy).toBe('audit-pass40-test');
      expect(archive.counts.pbxEvents).toBe(rowCount);
      expect(archive.tables.pbx_connection_events).toHaveLength(rowCount);
      expect(archive.tables.pbx_connection_events[0].message).toBe(`evt-0-${payload}`);
      expect(archive.tables.pbx_connection_events[rowCount - 1].message).toBe(`evt-${rowCount - 1}-${payload}`);

      const remaining = db
        .prepare("SELECT COUNT(*) FROM pbx_connection_events WHERE occurred_at = '2010-01-01 00:00:00'")
        .pluck()
        .get();
      expect(remaining).toBe(0);
    } finally {
      if (archivePath) {
        fs.rmSync(archivePath, { force: true });
      }
    }
  });
});
