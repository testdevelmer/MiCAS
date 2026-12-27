import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-pass26-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});

import { db, initSchema } from '../src/server/db.ts';
import { getSmtpSettingsPublic, isSingleEmailAddress, saveSmtpSettings } from '../src/server/notifications.ts';

describe('Audit Pass 26 regression checks', () => {
  const prevSendmail = process.env.SMDR_REPORT_SENDMAIL;
  const prevFrom = process.env.SMDR_REPORT_FROM;

  beforeAll(() => {
    initSchema();
  });

  afterAll(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    if (prevSendmail === undefined) delete process.env.SMDR_REPORT_SENDMAIL;
    else process.env.SMDR_REPORT_SENDMAIL = prevSendmail;
    if (prevFrom === undefined) delete process.env.SMDR_REPORT_FROM;
    else process.env.SMDR_REPORT_FROM = prevFrom;
  });

  it('rejects duplicate or delimited multi-address strings in isSingleEmailAddress', () => {
    expect(isSingleEmailAddress('ops@example.com')).toBe(true);
    expect(isSingleEmailAddress('  Ops@Example.com  ')).toBe(true);
    expect(isSingleEmailAddress('')).toBe(false);
    expect(isSingleEmailAddress('ops@example.com, ops@example.com')).toBe(false);
    expect(isSingleEmailAddress('ops@example.com; ops@example.com')).toBe(false);
    expect(isSingleEmailAddress('ops@example.com,')).toBe(false);
    expect(isSingleEmailAddress('ops@example.com, admin@example.com')).toBe(false);
    expect(isSingleEmailAddress('not-an-email')).toBe(false);
  });

  it('rejects duplicate From address in saveSmtpSettings and getSmtpSettingsPublic sendmail fallback', () => {
    expect(() =>
      saveSmtpSettings({
        enabled: true,
        host: 'smtp.example.com',
        port: 587,
        security: 'starttls',
        username: '',
        fromAddress: 'ops@example.com, ops@example.com',
        alertRecipients: '',
      })
    ).toThrow('From address must be a single valid email address.');

    process.env.SMDR_REPORT_SENDMAIL = '/usr/sbin/sendmail';
    process.env.SMDR_REPORT_FROM = 'ops@example.com, ops@example.com';
    expect(getSmtpSettingsPublic().sendmailFallbackConfigured).toBe(false);

    process.env.SMDR_REPORT_FROM = 'ops@example.com';
    expect(getSmtpSettingsPublic().sendmailFallbackConfigured).toBe(true);
  });
});
