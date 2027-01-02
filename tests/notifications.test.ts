import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-notif-${process.pid}-${Date.now()}`;
  process.env.SMDR_SECRETS_KEY = 'unit-test-secrets-key-32-bytes-ok';
  return process.env.SMDR_DATA_DIR;
});

import { signToken } from '../src/server/auth.ts';
import { db, hasActiveDatabaseTasks, initSchema } from '../src/server/db.ts';
import {
  buildWebhookBody,
  decryptSecret,
  encryptSecret,
  enqueueEventNotifications, getSmtpSettingsPublic, listWebhooks,
  isPrivateOrBlockedIp,
  notifyCollectorEvent,
  processDeliveryById,
  processDueNotificationDeliveries, saveSmtpSettings, enqueueDelivery, retryDeliveryManually,
  resetCollectorCooldownForTest,
  setNotificationTransportsForTest,
  signWebhookBody,
  validateWebhookUrl,
} from '../src/server/notifications.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

let server: http.Server;
let base: string;
let sysAdminToken: string;
let auditorToken: string;
let deptMgrToken: string;
let pbxId: number;

function makeOperator(role: UserRole, username: string, departmentId: number | null = null) {
  const id = Number(
    db
      .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash) VALUES (?, ?, '', ?, ?, '')")
      .run(username, username, role, departmentId).lastInsertRowid
  );
  return signToken({ id, username, fullName: username, email: '', role, departmentId });
}

beforeAll(async () => {
  initSchema();
  seedInitialData();
  const siteId = Number(db.prepare('SELECT id FROM sites').pluck().get());
  pbxId = Number(db.prepare('SELECT id FROM pbx_systems').pluck().get());
  const deptId = Number(db.prepare("INSERT INTO departments (site_id, name) VALUES (?, 'Ops')").run(siteId).lastInsertRowid);
  sysAdminToken = makeOperator('System Administrator', 'sysadmin-test');
  auditorToken = makeOperator('Auditor', 'auditor-test');
  deptMgrToken = makeOperator('Department Manager', 'deptmgr-test', deptId);

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

beforeEach(() => {
  resetCollectorCooldownForTest();
  setNotificationTransportsForTest({ smtp: null, webhook: null });
  const realLookup = dns.lookup.bind(dns);
  vi.spyOn(dns, 'lookup').mockImplementation(((hostname: string, options?: unknown) => {
    const clean = hostname.toLowerCase().replace(/\.+$/, '');
    if (clean === 'hooks.example.com' || clean === 'example.invalid' || clean.endsWith('.example.invalid')) {
      if (options && typeof options === 'object' && 'all' in options && (options as { all?: boolean }).all) {
        return Promise.resolve([{ address: '10.0.0.25', family: 4 }]);
      }
      return Promise.resolve({ address: '10.0.0.25', family: 4 });
    }
    return realLookup(hostname, options as never);
  }) as typeof dns.lookup);
  db.exec('SAVEPOINT notif_fixture');
});

afterEach(() => {
  vi.restoreAllMocks();
  setNotificationTransportsForTest({ smtp: null, webhook: null });
  delete process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS;
  delete process.env.SMDR_SMTP_PASSWORD;
  db.exec('ROLLBACK TO notif_fixture; RELEASE notif_fixture');
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('notification security & formatting helpers', () => {
  it('encrypts and decrypts stored secrets with AES-256-GCM', () => {
    const raw = 'super-secret-smtp-pass-!@#';
    const enc = encryptSecret(raw);
    expect(enc).not.toContain(raw);
    expect(decryptSecret(enc)).toBe(raw);
    expect(decryptSecret('invalid.ciphertext')).toBeNull();
  });

  it('blocks loopback, private, link-local, metadata, and non-HTTP webhook URLs by default', async () => {
    for (const badUrl of [
      'http://localhost:8080/hook',
      'http://127.0.0.1/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.5/hook',
      'http://192.168.1.10/hook',
      'http://[::1]/hook',
      'http://[::ffff:127.0.0.1]/hook',
      'http://[::ffff:7f00:1]/hook',
      'http://[64:ff9b::169.254.169.254]/hook',
      'http://[::127.0.0.1]/hook',
      'http://[::7f00:1]/hook',
      'http://[2002:7f00:1::]/hook',
      'http://[2001:db8::1]/hook',
      'http://[2001::1]/hook',
      'http://[100::1]/hook',
      'file:///etc/passwd',
      'https://user:pass@example.com/hook',
    ]) {
      await expect(validateWebhookUrl(badUrl)).rejects.toThrow();
    }
    expect(isPrivateOrBlockedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrBlockedIp('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateOrBlockedIp('::127.0.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('2002:7f00:0001::')).toBe(true);
    expect(isPrivateOrBlockedIp('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('::ffff:0808:0808')).toBe(false);
  });

  it('formats Slack, Teams, and HMAC-signed generic JSON payloads', () => {
    const payload = {
      eventType: 'collector' as const,
      severity: 'critical' as const,
      title: 'PBX Collector Disconnected',
      message: 'TCP socket closed unexpectedly.',
      occurredAt: '2026-12-18T12:00:00Z',
      details: { PBX: 'MiVB-HQ' },
    };

    const slack = buildWebhookBody('slack', payload);
    expect(String(slack.text)).toContain('[CRITICAL]');
    expect(Array.isArray(slack.blocks)).toBe(true);

    const teams = buildWebhookBody('teams', payload);
    expect(teams['@type']).toBe('MessageCard');
    expect(teams.themeColor).toBe('DC2626');

    const jsonBody = JSON.stringify(buildWebhookBody('json', payload));
    const sig = signWebhookBody(jsonBody, 'my-signing-secret');
    const expected = `sha256=${crypto.createHmac('sha256', 'my-signing-secret').update(jsonBody, 'utf8').digest('hex')}`;
    expect(sig).toBe(expected);
  });
});

describe('notification API, retries, cooldown, and RBAC', () => {
  it('saves encrypted SMTP/webhook secrets without exposing them, enforces RBAC, retries with backoff, and supports manual retry', async () => {
    process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS = 'true';

    // RBAC checks
    expect(
      (await fetch(`${base}/notifications/settings`, { headers: { Authorization: `Bearer ${deptMgrToken}` } })).status
    ).toBe(403);
    expect(
      (
        await fetch(`${base}/notifications/smtp`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${auditorToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: true,
            host: 'smtp.example.com',
            port: 587,
            security: 'starttls',
            username: 'u',
            fromAddress: 'micas@example.com',
            alertRecipients: 'ops@example.com',
          }),
        })
      ).status
    ).toBe(403);

    // Save SMTP config with secret
    const saveSmtpRes = await fetch(`${base}/notifications/smtp`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sysAdminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        host: 'smtp.example.com',
        port: 587,
        security: 'starttls',
        username: 'mailer',
        password: 'smtp-secret-value',
        fromAddress: 'micas@example.com',
        alertRecipients: 'ops@example.com',
      }),
    });
    expect(saveSmtpRes.status).toBe(200);
    const savedSmtpText = await saveSmtpRes.text();
    expect(savedSmtpText).not.toContain('smtp-secret-value');
    const savedSmtp = JSON.parse(savedSmtpText).smtp;
    expect(savedSmtp.hasPassword).toBe(true);
    expect(savedSmtp.passwordSource).toBe('stored');

    // Create HMAC-signed JSON webhook
    const whRes = await fetch(`${base}/notifications/webhooks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sysAdminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'NOC Webhook',
        url: 'https://hooks.example.com/micas',
        format: 'json',
        events: ['collector', 'alert'],
        enabled: true,
        signingSecret: 'wh-secret-xyz',
      }),
    });
    expect(whRes.status).toBe(201);
    const whText = await whRes.text();
    expect(whText).not.toContain('wh-secret-xyz');
    const webhookId = JSON.parse(whText).webhook.id as number;

    // Test webhook verifies HMAC signature header
    let capturedSig = '';
    let capturedBody = '';
    setNotificationTransportsForTest({
      webhook: async ({ headers, body }) => {
        capturedSig = headers['X-MiCAS-Signature'] || '';
        capturedBody = body;
        return { status: 200, ok: true };
      },
    });
    const testWhRes = await fetch(`${base}/notifications/webhooks/${webhookId}/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sysAdminToken}` },
    });
    expect(testWhRes.status).toBe(200);
    expect(capturedSig).toBe(signWebhookBody(capturedBody, 'wh-secret-xyz'));

    // Collector disconnect enqueues both SMTP and webhook, and cooldown blocks duplicate burst
    const firstIds = notifyCollectorEvent(pbxId, 'disconnected', 'Connection refused');
    expect(firstIds.length).toBe(2);
    const duplicateIds = notifyCollectorEvent(pbxId, 'disconnected', 'Connection refused again');
    expect(duplicateIds.length).toBe(0);

    // Simulate 3 consecutive SMTP failures -> retrying -> retrying -> failed
    const smtpRow = db
      .prepare("SELECT id FROM notification_deliveries WHERE channel = 'smtp' AND event_type = 'collector'")
      .get() as { id: number };
    setNotificationTransportsForTest({
      smtp: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect((await processDeliveryById(smtpRow.id))?.status).toBe('retrying');
    expect((await processDeliveryById(smtpRow.id))?.status).toBe('retrying');
    const failedRow = await processDeliveryById(smtpRow.id);
    expect(failedRow?.status).toBe('failed');
    expect(failedRow?.attempts).toBe(3);

    // Auditor can view failed delivery log but cannot retry
    const listRes = await fetch(`${base}/notifications/deliveries?status=failed`, {
      headers: { Authorization: `Bearer ${auditorToken}` },
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.counts.failed).toBe(1);

    const deniedRetry = await fetch(`${base}/notifications/deliveries/${smtpRow.id}/retry`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auditorToken}` },
    });
    expect(deniedRetry.status).toBe(403);

    // SMTP recovers -> System Administrator triggers manual retry -> sent!
    setNotificationTransportsForTest({
      smtp: async () => {},
    });
    const retryRes = await fetch(`${base}/notifications/deliveries/${smtpRow.id}/retry`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sysAdminToken}` },
    });
    expect(retryRes.status).toBe(200);
    const retried = (await retryRes.json()).delivery;
    expect(retried.status).toBe('sent');
    expect(retried.attempts).toBe(1);

    // Concurrent processDeliveryById calls on the same pending row only send once.
    const whDeliveryRow = db
      .prepare("SELECT id FROM notification_deliveries WHERE channel = 'webhook' AND event_type = 'collector'")
      .get() as { id: number };
    let webhookSendCount = 0;
    setNotificationTransportsForTest({
      webhook: async () => {
        webhookSendCount++;
        await new Promise((r) => setTimeout(r, 40));
        return { status: 200, ok: true };
      },
    });
    // Disabling the webhook blocks queued non-test deliveries.
    db.prepare('UPDATE notification_webhooks SET enabled = 0 WHERE id = ?').run(webhookId);
    const disabledAttempt = await processDeliveryById(whDeliveryRow.id);
    expect(disabledAttempt?.status).toBe('retrying');
    expect(disabledAttempt?.last_error).toContain('disabled');
    expect(webhookSendCount).toBe(0);

    // Re-enable and fire two concurrent dispatches; only one HTTP call runs.
    db.prepare('UPDATE notification_webhooks SET enabled = 1 WHERE id = ?').run(webhookId);
    await Promise.all([processDeliveryById(whDeliveryRow.id), processDeliveryById(whDeliveryRow.id)]);
    expect(webhookSendCount).toBe(1);
  });
});

function queueMail(target: string, sourceId?: string) {
  saveSmtpSettings({
    enabled: true, host: 'mail.example.invalid', port: 587, security: 'starttls', username: '',
    fromAddress: 'operator@example.invalid', alertRecipients: '',
  });
  return enqueueDelivery({
    channel: 'smtp', eventType: 'report', target, sourceId, subject: 'Example report',
    payload: { eventType: 'report', severity: 'info', title: 'Example report', message: 'Generated', occurredAt: new Date().toISOString() },
  });
}

it('protects a manual send from database replacement and overlapping retries', async () => {
  const id = queueMail('a@example.invalid');
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let sends = 0;
  setNotificationTransportsForTest({ smtp: async () => { sends++; await blocked; } });
  const sending = retryDeliveryManually(id);
  try {
    expect(hasActiveDatabaseTasks()).toBe(true);
    const retry = await fetch(base + '/notifications/deliveries/' + id + '/retry', {
      method: 'POST', headers: { Authorization: 'Bearer ' + sysAdminToken },
    });
    expect(retry.status).toBe(409);
    expect(sends).toBe(1);
  } finally {
    release();
    await sending;
  }
  expect(hasActiveDatabaseTasks()).toBe(false);
});

it('rechecks backoff for a due item manually retried while another item was sending', async () => {
  queueMail('slow@example.invalid');
  const later = queueMail('later@example.invalid');
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let laterAttempts = 0;
  setNotificationTransportsForTest({ smtp: async ({ to }) => {
    if (to === 'slow@example.invalid') return blocked;
    laterAttempts++;
    throw new Error('Temporary failure');
  } });
  const batch = processDueNotificationDeliveries();
  try {
    expect((await retryDeliveryManually(later))?.status).toBe('retrying');
  } finally { release(); await batch; }
  expect(laterAttempts).toBe(1);
});

it('shows current delivery outcomes in schedule history and excludes payloads from log rows', async () => {
  const recipient = 'staff@example.invalid';
  const schedule = db.prepare("INSERT INTO report_schedules (name,report_type,frequency,recipients) VALUES ('Test','department_summary','daily',?)").run(recipient).lastInsertRowid;
  const run = db.prepare(`INSERT INTO report_schedule_runs (schedule_id,run_key,start_date,end_date,status,delivery_json)
    VALUES (?,'key','2026-05-01','2026-05-01','completed',?)`).run(schedule, JSON.stringify([{recipient, status:'retrying', error:'outdated'}])).lastInsertRowid;
  const id = queueMail(recipient, 'schedule-run:' + run);
  setNotificationTransportsForTest({ smtp: async () => {} });
  await processDeliveryById(id);
  const headers = { Authorization: 'Bearer ' + sysAdminToken };
  const history = await fetch(base + '/reports/schedules/' + schedule + '/runs', { headers }).then(res => res.json());
  expect(history.runs[0].deliveries[0]).toMatchObject({ recipient, status: 'submitted' });
  expect(history.runs[0].deliveries[0].error).toBeUndefined();
  const log = await fetch(base + '/notifications/deliveries', { headers }).then(res => res.json());
  expect(log.items[0]).not.toHaveProperty('payload_json');
});

it('finishes the active send and leaves subsequent deliveries pending when a batch stops', async () => {
  const first = queueMail('first@example.invalid');
  const second = queueMail('second@example.invalid');
  const controller = new AbortController();
  setNotificationTransportsForTest({ smtp: async () => { controller.abort(); } });
  expect(await processDueNotificationDeliveries(25, controller.signal)).toBe(1);
  const status = db.prepare('SELECT status FROM notification_deliveries WHERE id = ?').pluck();
  expect(status.get(first)).toBe('sent');
  expect(status.get(second)).toBe('pending');
});

it('scopes status counts to the filtered delivery log across pages', async () => {
  queueMail('one@example.invalid');
  queueMail('two@example.invalid');
  const sent = queueMail('sent@example.invalid');
  db.prepare("UPDATE notification_deliveries SET status='sent' WHERE id=?").run(sent);
  const res = await fetch(base + '/notifications/deliveries?channel=smtp&eventType=report&status=pending&pageSize=1&page=2',
    { headers: { Authorization: 'Bearer ' + auditorToken } });
  const log = await res.json();
  expect(log.total).toBe(2);
  expect(log.items).toHaveLength(1);
  expect(log.counts).toEqual({ sent: 0, pending: 2, retrying: 0, failed: 0 });
});

it.each(['change', 'remove', 'unsubscribe'])('stops queued webhook deliveries after endpoint %s', async action => {
  process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS = 'true';
  const id = db.prepare("INSERT INTO notification_webhooks(name,url) VALUES ('Ops','https://example.invalid/old')").run().lastInsertRowid;
  const queued = notifyCollectorEvent(pbxId, 'disconnected', 'offline')[0];
  const webhook = vi.fn(async () => ({ status: 200, ok: true }));
  setNotificationTransportsForTest({ webhook });
  const res = await fetch(base + '/notifications/webhooks/' + id, {
    method: action === 'remove' ? 'DELETE' : 'PUT',
    headers: { Authorization: 'Bearer ' + sysAdminToken, 'Content-Type': 'application/json' },
    body: action === 'remove' ? undefined : JSON.stringify({ name: 'Ops', format: 'json', enabled: true,
      url: action === 'change' ? 'https://example.invalid/new' : 'https://example.invalid/old',
      events: action === 'unsubscribe' ? ['alert'] : ['alert', 'collector'] }),
  });
  expect(res.ok).toBe(true);
  await processDueNotificationDeliveries();
  expect(webhook).not.toHaveBeenCalled();
  expect(db.prepare("SELECT status FROM notification_deliveries WHERE id=?").pluck().get(queued)).toBe('failed');
  await expect(retryDeliveryManually(queued)).rejects.toMatchObject({ status: 409 });
  expect(webhook).not.toHaveBeenCalled();
});

it('keeps webhook paths out of read-only settings and new delivery log entries', async () => {
  const url = 'https://example.invalid/private/path?key=hidden';
  db.prepare("INSERT INTO notification_webhooks(name,url) VALUES ('Ops',?)").run(url);
  const settings = async (token: string) => (await fetch(base + '/notifications/settings', {
    headers: { Authorization: 'Bearer ' + token }
  })).json();
  expect((await settings(sysAdminToken)).webhooks[0].url).toBe(url);
  expect((await settings(auditorToken)).webhooks[0].url).toBe('https://example.invalid');
  const queued = notifyCollectorEvent(pbxId, 'disconnected', 'offline')[0];
  expect(db.prepare('SELECT target FROM notification_deliveries WHERE id=?').pluck().get(queued)).toBe('Ops (https://example.invalid)');
});

function fixtureSchedule(recipients = 'ops@example.invalid') {
  const id = db.prepare(`INSERT INTO report_schedules(name,report_type,frequency,recipients,format)
    VALUES ('Branch daily','department_summary','daily',?,'csv')`).run(recipients).lastInsertRowid;
  db.prepare("INSERT INTO report_schedule_settings(schedule_id,filters_json) VALUES (?, '{}')").run(id);
  return id;
}

const scheduleHeaders = () => ({ Authorization: 'Bearer ' + sysAdminToken, 'Content-Type': 'application/json' });
async function latestRun(id: number | bigint) {
  return (await (await fetch(base + '/reports/schedules/' + id + '/runs', { headers: scheduleHeaders() })).json()).runs[0];
}

it('keeps an export available but never labels unconfigured email as completed', async () => {
  vi.stubEnv('SMDR_REPORT_SENDMAIL', '');
  try {
    const id = fixtureSchedule();
    const result = await fetch(base + '/reports/schedules/' + id + '/run', { method: 'POST', headers: scheduleHeaders() });
    expect(result.status).toBe(201);
    expect(await latestRun(id)).toMatchObject({ status: 'unconfigured', job_id: expect.any(Number),
      deliveries: [{status: 'unconfigured'}] });
  } finally { vi.unstubAllEnvs(); }
});

it('shows report retries, exhausted attempts and successful recovery in run history', async () => {
  const id = fixtureSchedule();
  saveSmtpSettings({ enabled: true, host: 'mail.example.invalid', port: 587, security: 'starttls', username: '',
    fromAddress: 'operator@example.invalid', alertRecipients: '' });
  setNotificationTransportsForTest({ smtp: async () => { throw new Error('Temporary error'); } });
  const request = () => fetch(base + '/reports/schedules/' + id + '/run', {
    method: 'POST', headers: scheduleHeaders(), body: JSON.stringify({ requestKey: 'ba'.repeat(16) }),
  });
  const result = await request();
  const { runId } = await result.json();
  const delivery = db.prepare("SELECT id FROM notification_deliveries WHERE source_id=? AND channel='smtp'")
    .pluck().get('schedule-run:' + runId) as number;
  expect(await latestRun(id)).toMatchObject({ status: 'retrying', deliveries: [{status: 'retrying'}] });
  await processDeliveryById(delivery);
  await processDeliveryById(delivery);
  expect(await latestRun(id)).toMatchObject({ status: 'failed', deliveries: [{status: 'failed'}] });
  expect(await (await request()).json()).toMatchObject({ runId, status: 'failed', replayed: true });
  setNotificationTransportsForTest({ smtp: async () => {} });
  await retryDeliveryManually(delivery);
  expect(await latestRun(id)).toMatchObject({ status: 'completed', error: null, deliveries: [{status: 'submitted'}] });
  expect(await (await request()).json()).toMatchObject({ runId, status: 'completed', error: null, replayed: true });
});

it('retires outstanding reports only for removed recipients, even after they are added back', async () => {
  const original = 'old@example.invalid, keep@example.invalid';
  const id = fixtureSchedule(original);
  const run = db.prepare(`INSERT INTO report_schedule_runs(schedule_id,run_key,start_date,end_date,status,finished_at)
    VALUES (?,'run','2026-02-01','2026-02-01','completed',datetime('now'))`).run(id).lastInsertRowid;
  const removed = queueMail('old@example.invalid', 'schedule-run:' + run);
  const retained = queueMail('keep@example.invalid', 'schedule-run:' + run);
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({ smtp });
  for (const recipients of ['KEEP@example.invalid', original]) {
    const result = await fetch(base + '/reports/schedules/' + id, {
      method: 'PUT', headers: scheduleHeaders(), body: JSON.stringify({ recipients }),
    });
    expect(result.status).toBe(200);
  }
  await processDueNotificationDeliveries();
  expect(smtp).toHaveBeenCalledTimes(1);
  expect(smtp).toHaveBeenCalledWith(expect.objectContaining({to:'keep@example.invalid'}));
  await expect(retryDeliveryManually(removed)).rejects.toMatchObject({ status: 409 });
  expect(db.prepare('SELECT status FROM notification_deliveries WHERE id=?').pluck().get(retained)).toBe('sent');
});

it('rejects recipient replacement during a running export and leaves its settings intact', async () => {
  const id = fixtureSchedule();
  db.prepare(`INSERT INTO report_schedule_runs(schedule_id,run_key,start_date,end_date)
    VALUES (?,'active','2026-02-01','2026-02-01')`).run(id);
  const result = await fetch(base + '/reports/schedules/' + id, { method: 'PUT', headers: scheduleHeaders(),
    body: JSON.stringify({ recipients:'new@example.invalid' }) });
  expect(result.status).toBe(409);
  expect(db.prepare('SELECT recipients FROM report_schedules WHERE id=?').pluck().get(id)).toBe('ops@example.invalid');
});

it('rechecks legacy queued report addresses before automatic and manual delivery', async () => {
  const id = fixtureSchedule();
  const run = db.prepare(`INSERT INTO report_schedule_runs(schedule_id,run_key,start_date,end_date,status,finished_at)
    VALUES (?,'old','2026-03-01','2026-03-01','completed',datetime('now'))`).run(id).lastInsertRowid;
  const stale = queueMail('removed@example.invalid', 'schedule-run:' + run);
  const manual = queueMail('old@example.invalid', 'schedule-run:' + run);
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({smtp});
  await expect(retryDeliveryManually(manual)).rejects.toMatchObject({status:409});
  await processDueNotificationDeliveries();
  expect(smtp).not.toHaveBeenCalled();
  expect(db.prepare('SELECT status,retired_at FROM notification_deliveries WHERE id=?').get(stale))
    .toMatchObject({status:'failed',retired_at:expect.any(String)});
});

const alertMail = {
  enabled: true, host: 'mail.example.invalid', port: 587, security: 'starttls' as const, username: 'ops',
  fromAddress: 'alerts@example.invalid', alertRecipients: 'old@example.invalid,keep@example.invalid',
};
const testAlert = { eventType: 'alert' as const, title: 'High cost', severity: 'warning' as const,
  message: 'Test', occurredAt: '2026-01-01T00:00:00Z' };

it.each(['alert', 'collector'] as const)('retires removed %s recipients permanently without affecting tests or retained addresses', async eventType => {
  saveSmtpSettings(alertMail);
  const [removed, kept] = enqueueEventNotifications({ ...testAlert, eventType });
  const test = enqueueDelivery({ channel: 'smtp', eventType: 'test', target: 'old@example.invalid',
    subject: 'Test', payload: { ...testAlert, eventType: 'test' } });
  db.prepare("UPDATE notification_deliveries SET status='retrying' WHERE id=?").run(removed);
  saveSmtpSettings({ ...alertMail, alertRecipients: 'KEEP@example.invalid' });
  saveSmtpSettings(alertMail);
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({ smtp });
  await processDueNotificationDeliveries();
  await expect(retryDeliveryManually(removed)).rejects.toMatchObject({ status: 409 });
  expect(await processDeliveryById(removed)).toMatchObject({ status: 'failed', retired_at: expect.any(String), attempts: 0 });
  expect(smtp).toHaveBeenCalledTimes(2);
  for (const id of [kept, test]) expect((await processDeliveryById(id))?.status).toBe('sent');
});

it('blocks legacy alert jobs for unlisted addresses on both retry paths', async () => {
  saveSmtpSettings({ ...alertMail, alertRecipients: '' });
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({ smtp });
  const legacy = () => enqueueDelivery({ channel: 'smtp', eventType: 'alert', target: 'old@example.invalid',
    subject: 'Test', payload: testAlert });
  await expect(retryDeliveryManually(legacy())).rejects.toMatchObject({ status: 409 });
  expect(await processDeliveryById(legacy())).toMatchObject({ status: 'failed', retired_at: expect.any(String) });
  expect(smtp).not.toHaveBeenCalled();
});

it('blocks unsigned or fallback webhook sends until an unreadable endpoint secret is repaired', async () => {
  const id = db.prepare("INSERT INTO notification_webhooks(name,url,signing_secret_enc) VALUES ('Ops','https://example.invalid','unreadable')").run().lastInsertRowid;
  const [delivery] = enqueueEventNotifications(testAlert);
  const webhook = vi.fn(async () => ({status: 200, ok: true}));
  setNotificationTransportsForTest({ webhook });
  vi.stubEnv('SMDR_WEBHOOK_SECRET', 'global');
  try {
    expect(await processDeliveryById(delivery)).toMatchObject({status:'retrying', last_error: expect.stringContaining('signing secret')});
    expect(listWebhooks()[0].secretSource).toBe('unavailable');
    expect(webhook).not.toHaveBeenCalled();
    db.prepare('UPDATE notification_webhooks SET signing_secret_enc=? WHERE id=?').run(encryptSecret('new'), id);
    expect((await retryDeliveryManually(delivery))?.status).toBe('sent');
    expect(webhook).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllEnvs(); }
});

it('does not try an empty SMTP password when the stored password cannot be read', async () => {
  saveSmtpSettings({ ...alertMail, password: 'example' });
  db.exec("UPDATE system_settings SET value='unreadable' WHERE key='notif_smtp_password_enc'");
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({ smtp });
  const [delivery] = enqueueEventNotifications(testAlert);
  expect(await processDeliveryById(delivery)).toMatchObject({status:'retrying', last_error: expect.stringContaining('password')});
  expect(getSmtpSettingsPublic().passwordSource).toBe('unavailable');
  expect(smtp).not.toHaveBeenCalled();
  saveSmtpSettings({ ...alertMail, password: 'new' });
  expect((await retryDeliveryManually(delivery))?.status).toBe('sent');
});

it('rejects stale SMTP settings and rolls back recipient retirement if audit logging fails', async () => {
  const initial = saveSmtpSettings(alertMail);
  const [old, kept] = enqueueEventNotifications(testAlert);
  const update = (alertRecipients: string, expectedRevision: string) => fetch(base + '/notifications/smtp', {
    method: 'PUT', headers: scheduleHeaders(), body: JSON.stringify({ ...alertMail, alertRecipients, expectedRevision }),
  });
  const keep = 'keep@example.invalid';
  const saved = await update(keep, initial.revision);
  expect(saved.status).toBe(200);
  const {smtp} = await saved.json();
  expect(smtp.revision).not.toBe(initial.revision);
  expect((await update(alertMail.alertRecipients, initial.revision)).status).toBe(409);
  db.exec(`CREATE TEMP TRIGGER stop_smtp_audit BEFORE INSERT ON audit_logs WHEN NEW.action='UPDATE_SMTP_SETTINGS'
    BEGIN SELECT RAISE(ABORT,'private storage error'); END;`);
  const failed = await update('', smtp.revision);
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain('private storage error');
  expect(getSmtpSettingsPublic()).toMatchObject({ alertRecipients: keep, revision: smtp.revision });
  const status = db.prepare('SELECT status FROM notification_deliveries WHERE id=?').pluck();
  expect(status.get(old)).toBe('failed');
  expect(status.get(kept)).toBe('pending');
});

it('checks the webhook an operator reviewed before editing, deleting or sending a test', async () => {
  process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS = 'true';
  const send = vi.fn(async () => ({ status: 200, ok: true }));
  setNotificationTransportsForTest({ webhook: send });
  const data = { name: 'Ops', url: 'https://example.invalid/old', events: ['collector'], format: 'json' };
  const call = (suffix: string, method: string, body: object) => fetch(base + '/notifications/webhooks' + suffix,
    { method, headers: scheduleHeaders(), body: JSON.stringify(body) });
  const { webhook: original } = await (await call('', 'POST', data)).json();
  expect(original.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(listWebhooks()[0].revision).toBeUndefined();
  const path = '/' + original.id;
  const stale = { expectedRevision: original.revision };
  const { webhook: current } = await (await call(path, 'PUT',
    { ...data, ...stale, signingSecret: 'replacement' })).json();
  expect(current.revision).not.toBe(original.revision);
  const queued = notifyCollectorEvent(pbxId, 'disconnected', 'offline')[0];
  expect((await call(path, 'PUT', { ...data, ...stale, url: 'https://example.invalid/new' })).status).toBe(409);
  expect((await call(path, 'DELETE', stale)).status).toBe(409);
  expect((await call(path + '/test', 'POST', stale)).status).toBe(409);
  expect(send).not.toHaveBeenCalled();
  expect(db.prepare('SELECT webhook_id, status FROM notification_deliveries WHERE id=?').get(queued))
    .toEqual({ webhook_id: original.id, status: 'pending' });
  const reviewed = { expectedRevision: current.revision };
  expect((await call(path + '/test', 'POST', reviewed)).status).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
  expect((await call(path, 'DELETE', reviewed)).status).toBe(200);
});

it('rolls back webhook edits, queue retirement and test sends when auditing fails', async () => {
  process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS = 'true';
  const send = vi.fn(async () => ({ status: 200, ok: true }));
  setNotificationTransportsForTest({ webhook: send });
  const id = db.prepare("INSERT INTO notification_webhooks(name,url) VALUES ('Ops','https://example.invalid/old')").run().lastInsertRowid;
  notifyCollectorEvent(pbxId, 'disconnected', 'offline');
  const snapshot = () => [listWebhooks(true), db.prepare('SELECT * FROM notification_deliveries').all()];
  const before = snapshot();
  db.exec(`CREATE TEMP TRIGGER reject_webhook_audit BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT, 'Internal audit issue'); END`);
  const path = '/' + id;
  for (const [suffix, method] of [['', 'POST'], [path, 'PUT'], [path, 'DELETE'], [path + '/test', 'POST']]) {
    const response = await fetch(base + '/notifications/webhooks' + suffix, { method, headers: scheduleHeaders(),
      body: JSON.stringify({ name: 'Other', url: 'https://example.invalid/new', events: ['report'], format: 'json' }) });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('Internal audit issue');
    expect(snapshot()).toEqual(before);
  }
  expect(send).not.toHaveBeenCalled();
});

it('rejects stale threshold and switch edits while retaining unrelated settings', async () => {
  const rule = db.prepare("SELECT * FROM alert_rules WHERE rule_type='high_cost_centavos'").get() as
    { id: number; enabled: number; threshold_value: number };
  const edit = (body: object) => fetch(base + '/alerts/rules/' + rule.id,
    { method: 'PUT', headers: scheduleHeaders(), body: JSON.stringify(body) });
  const initial = { expectedThresholdValue: rule.threshold_value };
  expect((await edit({ ...initial, thresholdValue: 725 })).status).toBe(200);
  expect((await edit({ ...initial, thresholdValue: 75 })).status).toBe(409);
  expect((await edit({ expectedEnabled: true, enabled: false })).status).toBe(200);
  expect((await edit({ expectedEnabled: true, enabled: false })).status).toBe(409);
  expect((await edit({ expectedThresholdValue: 725, thresholdValue: 75 })).status).toBe(200);
  expect((await edit({ expectedThresholdValue: 75 })).status).toBe(400);
  expect(db.prepare('SELECT enabled,threshold_value FROM alert_rules WHERE id=?').get(rule.id))
    .toEqual({ enabled: 0, threshold_value: 75 });
  expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='UPDATE_ALERT_RULE'").pluck().get()).toBe(3);
});

it('leaves rules and acknowledgements unchanged if the audit write fails', async () => {
  const event = db.prepare("INSERT INTO alert_events(severity,title,details) VALUES ('warning','Test','Details')").run().lastInsertRowid;
  const rule = db.prepare('SELECT id, enabled FROM alert_rules LIMIT 1').get() as { id: number; enabled: number };
  db.exec(`CREATE TEMP TRIGGER reject_alert_audit BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT, 'Audit unavailable'); END`);
  for (const [url, method] of [[`/alerts/rules/${rule.id}`, 'PUT'],
    [`/alerts/${event}/acknowledge`, 'POST'], ['/alerts/acknowledge-all', 'POST']]) {
    const response = await fetch(base + url, {
      method, headers: scheduleHeaders(), body: JSON.stringify({ enabled: !rule.enabled }),
    });
    expect(response.status).toBe(500);
    expect(db.prepare('SELECT acknowledged, acknowledged_by, acknowledged_at FROM alert_events WHERE id=?').get(event))
      .toEqual({ acknowledged: 0, acknowledged_by: null, acknowledged_at: null });
    expect(db.prepare('SELECT enabled FROM alert_rules WHERE id=?').pluck().get(rule.id)).toBe(rule.enabled);
  }
});

it('tests only the reviewed SMTP revision and records the request before handing it to the transport', async () => {
  const first = saveSmtpSettings(alertMail);
  const latest = saveSmtpSettings({ ...alertMail, host: 'other.example.invalid' });
  const audit = () => db.prepare("SELECT entity_id FROM audit_logs WHERE action='TEST_SMTP_DELIVERY'").pluck().all();
  const smtp = vi.fn(async () => { expect(audit()).toHaveLength(1); });
  setNotificationTransportsForTest({ smtp });
  const test = (expectedRevision: string) => fetch(base + '/notifications/smtp/test', {
    method: 'POST', headers: scheduleHeaders(), body: JSON.stringify({ recipient: 'test@example.invalid', expectedRevision }),
  });
  expect((await test('x'.repeat(37))).status).toBe(400);
  expect((await test(first.revision)).status).toBe(409);
  expect(smtp).not.toHaveBeenCalled();
  expect(audit()).toHaveLength(0);
  expect(db.prepare('SELECT COUNT(*) FROM notification_deliveries').pluck().get()).toBe(0);
  const sent = await test(latest.revision);
  expect(sent.status).toBe(200);
  const {delivery} = await sent.json();
  expect(delivery).not.toHaveProperty('payload_json');
  expect(audit().map(Number)).toEqual([delivery.id]);
  expect(smtp).toHaveBeenCalledTimes(1);
});

it('rolls back test sends and retry resets if the audit cannot be written', async () => {
  const settings = saveSmtpSettings(alertMail);
  const [id] = enqueueEventNotifications(testAlert);
  db.prepare("UPDATE notification_deliveries SET status='failed', attempts=3 WHERE id=?").run(id);
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({ smtp });
  const snapshot = () => db.prepare('SELECT * FROM notification_deliveries ORDER BY id').all();
  const before = snapshot();
  db.exec(`CREATE TEMP TRIGGER stop_delivery_audit BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT,'internal storage error'); END`);
  const log = await (await fetch(base + '/notifications/deliveries', { headers: scheduleHeaders() })).json();
  for (const [path, body] of [
    ['/smtp/test', { recipient: 'test@example.invalid', expectedRevision: settings.revision }],
    ['/deliveries/' + id + '/retry', { expectedRevision: log.items.find((row: { id: number }) => row.id === id).revision }],
  ] as const) {
    const result = await fetch(base + '/notifications' + path, { method: 'POST', headers: scheduleHeaders(),
      body: JSON.stringify(body) });
    expect(result.status).toBe(500);
    expect(await result.text()).not.toContain('internal storage error');
    expect(snapshot()).toEqual(before);
  }
  expect(smtp).not.toHaveBeenCalled();
});

it('rejects ambiguous delivery filters instead of returning unrelated rows', async () => {
  queueMail('queued@example.invalid');
  const list = (query: string) => fetch(base + '/notifications/deliveries?' + query, {headers: scheduleHeaders()});
  for (const query of ['status=sent&status=failed', 'status=unknown', 'channel=email', 'eventType=invalid', 'page=0', 'pageSize=1.5']) {
    expect((await list(query)).status, query).toBe(400);
  }
  expect(await (await list('channel=all&status=all&eventType=all&page=9')).json()).toMatchObject({ total: 1, page: 1 });
});

it('rechecks a webhook after asynchronous resolution and before sending', async () => {
  const id = db.prepare("INSERT INTO notification_webhooks(name,url) VALUES ('Ops','https://example.invalid')").run().lastInsertRowid;
  const queued = notifyCollectorEvent(pbxId, 'disconnected', 'offline')[0];
  const webhook = vi.fn(async () => ({ status: 200, ok: true }));
  setNotificationTransportsForTest({ webhook });
  const sending = processDeliveryById(queued);
  db.prepare('UPDATE notification_webhooks SET enabled=0 WHERE id=?').run(id);
  expect(await sending).toMatchObject({ status: 'retrying' });
  expect(webhook).not.toHaveBeenCalled();
});

it('detaches restored queue entries for unsubscribed events while retaining active subscriptions', async () => {
  const id = db.prepare("INSERT INTO notification_webhooks(name,url) VALUES ('Ops','https://example.invalid')").run().lastInsertRowid;
  const stale = notifyCollectorEvent(pbxId, 'disconnected', 'offline')[0];
  const [kept] = enqueueEventNotifications(testAlert);
  const webhook = vi.fn(async () => ({ status: 200, ok: true }));
  setNotificationTransportsForTest({ webhook });
  db.prepare('UPDATE notification_webhooks SET events_json=? WHERE id=?').run('["alert"]', id);
  expect(await processDeliveryById(stale)).toMatchObject({ status: 'failed', webhook_id: null });
  expect(webhook).not.toHaveBeenCalled();
  await expect(retryDeliveryManually(stale)).rejects.toMatchObject({ status: 409 });
  expect(await processDeliveryById(kept)).toMatchObject({ status: 'sent' });
  expect(webhook).toHaveBeenCalledOnce();
});

it.each([
  ['channel', 'unknown'],
  ['payload_json', '{invalid'],
  ['payload_json', '{}'],
  ['payload_json', JSON.stringify(testAlert)],
  ['target', 'bad-address'],
])('permanently rejects malformed queue data in %s (%s)', async (column, value) => {
  const id = queueMail('team@example.invalid');
  db.prepare(`UPDATE notification_deliveries SET ${column}=? WHERE id=?`).run(value, id);
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({ smtp });
  expect(await processDeliveryById(id)).toMatchObject({
    status: 'failed', sent_at: null, retired_at: expect.any(String), attempts: 0,
  });
  await expect(retryDeliveryManually(id)).rejects.toMatchObject({ status: 409 });
  expect(await processDueNotificationDeliveries()).toBe(0);
  expect(smtp).not.toHaveBeenCalled();
});

it('does not expose installation paths when a scheduled attachment is gone', async () => {
  const id = queueMail('team@example.invalid');
  db.prepare("UPDATE notification_deliveries SET attachment_filename='removed.csv' WHERE id=?").run(id);
  const smtp = vi.fn(async () => {});
  setNotificationTransportsForTest({ smtp });
  const result = await processDeliveryById(id);
  expect(result?.last_error).toContain('Report attachment unavailable');
  expect(result?.last_error).not.toContain(dir);
  expect(smtp).not.toHaveBeenCalled();
});

it('refuses stale retries after automatic attempts and repeated identical manual failures', async () => {
  const id = queueMail('team@example.invalid');
  const smtp = vi.fn(async () => { throw new Error('Mail temporarily unavailable'); });
  setNotificationTransportsForTest({ smtp });
  const latest = async () => (await (await fetch(base + '/notifications/deliveries', { headers: scheduleHeaders() })).json()).items[0];
  const retry = (expectedRevision: string) => fetch(base + '/notifications/deliveries/' + id + '/retry', {
    method: 'POST', headers: scheduleHeaders(), body: JSON.stringify({ expectedRevision }),
  });
  const pending = await latest();
  expect(pending.revision).toMatch(/^[a-f0-9]{64}$/);
  expect((await retry('invalid')).status).toBe(400);
  await processDueNotificationDeliveries();
  expect((await retry(pending.revision)).status).toBe(409);
  const automatic = await latest();
  expect(automatic).toMatchObject({ status: 'retrying', attempts: 1, manual_retries: 0 });
  expect((await retry(automatic.revision)).status).toBe(200);
  const manual = await latest();
  expect(manual).toMatchObject({ status: 'retrying', attempts: 1, manual_retries: 1 });
  expect((await retry(automatic.revision)).status).toBe(409);
  expect(await latest()).toEqual(manual);
  expect(smtp).toHaveBeenCalledTimes(2);
  expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='RETRY_NOTIFICATION_DELIVERY'").pluck().get()).toBe(1);
});

it('never confirms malformed delivery history or hides an interrupted run', async () => {
  const schedule = fixtureSchedule();
  const insert = db.prepare(`INSERT INTO report_schedule_runs(schedule_id,run_key,start_date,end_date,status,delivery_json,finished_at)
    VALUES (?,?,'2026-01-01','2026-01-01',?,?,datetime('now'))`);
  for (const raw of ['[', '[]', '[{"recipient":"ops","status":"bogus"}]',
    '[{"recipient":"ops","status":"submitted","error":{"nested":"unsafe to render"}}]']) {
    insert.run(schedule, raw, 'completed', raw);
    expect(await latestRun(schedule)).toMatchObject({ status: 'unknown', error: expect.stringContaining('verified'), deliveries: [] });
  }
  insert.run(schedule, 'crash', 'interrupted', '[{"recipient":"ops","status":"submitted"}]');
  expect(await latestRun(schedule)).toMatchObject({ status: 'interrupted' });
});
