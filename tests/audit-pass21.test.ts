import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-audit21-${process.pid}-${Date.now()}`;
  process.env.SMDR_SECRETS_KEY = 'audit-pass21-secrets-key-32-bytes';
  return process.env.SMDR_DATA_DIR;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import {
  enqueueDelivery,
  parseEmailList,
  processDeliveryById,
  saveSmtpSettings,
  sendTestWebhook,
  setNotificationTransportsForTest,
} from '../src/server/notifications.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';

let server: http.Server;
let base: string;
let adminToken: string;

beforeAll(async () => {
  initSchema();
  seedInitialData();
  const id = Number(
    db
      .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash) VALUES ('p21-admin', 'P21 Admin', '', 'System Administrator', NULL, '')")
      .run().lastInsertRowid
  );
  adminToken = signToken({ id, username: 'p21-admin', fullName: 'P21 Admin', email: '', role: 'System Administrator', departmentId: null });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

beforeEach(() => {
  setNotificationTransportsForTest({ smtp: null, webhook: null });
  db.exec('SAVEPOINT p21_fixture');
});

afterEach(() => {
  setNotificationTransportsForTest({ smtp: null, webhook: null });
  db.exec('ROLLBACK TO p21_fixture; RELEASE p21_fixture');
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('audit pass 21 notification hardening', () => {
  it('enforces RFC 5321 length limits and rejects malformed local-part dots in parseEmailList', () => {
    expect(parseEmailList('')).toEqual([]);
    expect(parseEmailList('Ops.Team+1@Example.COM; ops.team+1@example.com, billing@example.org')).toEqual([
      'ops.team+1@example.com',
      'billing@example.org',
    ]);
    expect(parseEmailList('.leading@example.com')).toBeNull();
    expect(parseEmailList('trailing.@example.com')).toBeNull();
    expect(parseEmailList('double..dot@example.com')).toBeNull();
    expect(parseEmailList(`${'a'.repeat(65)}@example.com`)).toBeNull();
    expect(parseEmailList(`${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`)).toBeNull();
  });

  it('returns HTTP 404 when testing a missing webhook endpoint', async () => {
    await expect(sendTestWebhook(999999)).rejects.toMatchObject({
      message: 'Webhook endpoint not found.',
      status: 404,
    });
    const res = await fetch(`${base}/notifications/webhooks/999999/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ error: 'Webhook endpoint not found.' });
  });

  it('uses a channel-appropriate error message when a non-webhook delivery is retired in flight', async () => {
    saveSmtpSettings({
      enabled: true,
      host: 'smtp.example.com',
      port: 587,
      security: 'starttls',
      username: '',
      fromAddress: 'micas@example.com',
      alertRecipients: 'ops@example.com',
    });
    const deliveryId = enqueueDelivery({
      channel: 'smtp',
      eventType: 'report',
      target: 'removed@example.com',
      subject: 'Scheduled Report',
      payload: {
        eventType: 'report',
        severity: 'info',
        title: 'Scheduled Report',
        message: 'Report delivery test.',
        occurredAt: new Date().toISOString(),
      },
      maxAttempts: 2,
    });

    setNotificationTransportsForTest({
      smtp: async () => {
        db.prepare("UPDATE notification_deliveries SET retired_at = datetime('now'), last_error = NULL WHERE id = ?").run(deliveryId);
        throw new Error('temporary smtp failure');
      },
      webhook: null,
    });

    const result = await processDeliveryById(deliveryId);
    expect(result?.status).toBe('failed');
    expect(result?.last_error).toBe('Delivery recipient was removed.');
  });
});
