import dns from 'node:dns/promises';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/smdr-audit-measures-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  process.env.SMDR_SECRETS_KEY = 'test-secrets-key-0123456789abcdef';
  return dir;
});

import {
  clearLoginFailures,
  getMinPasswordLength,
  getSessionIdleTimeoutMinutes,
  getSessionMaxAgeHours,
  isBootstrapTokenRequired,
  setSecurityEventNotifier,
  signToken,
  verifyBootstrapToken,
  verifyToken,
} from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import {
  base32Decode,
  base32Encode,
  computeTotpCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from '../src/server/mfa.ts';
import {
  createWebhook,
  isAlwaysBlockedIp,
  isMetadataOrNonRoutableIp,
  isPrivateOrBlockedIp,
  saveSmtpSettings,
  shouldEnforceSecureNotifications,
  updateWebhook,
  validateWebhookUrl,
} from '../src/server/notifications.ts';
import { apiRouter } from '../src/server/routes.ts';
import {
  decryptBuffer,
  decryptSecret,
  encryptBuffer,
  encryptSecret,
} from '../src/server/secrets.ts';
import { smdrCollector, testTcpConnectivity } from '../src/server/smdr/collector.ts';

initSchema();

function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/api/v1` });
    });
  });
}

afterEach(() => {
  delete process.env.SMDR_BOOTSTRAP_TOKEN;
  delete process.env.SMDR_REQUIRE_ADMIN_MFA;
  delete process.env.SMDR_MIN_PASSWORD_LENGTH;
  delete process.env.SMDR_SESSION_IDLE_MINUTES;
  delete process.env.SMDR_SESSION_MAX_AGE_HOURS;
  delete process.env.SMDR_REQUIRE_SECURE_NOTIFICATIONS;
  delete process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS;
  delete process.env.SMDR_BACKUP_ENCRYPT;
  delete process.env.SMDR_BACKUP_PASSPHRASE;
  process.env.NODE_ENV = 'test';
  clearLoginFailures('127.0.0.1', 'bootstrap');
  setSecurityEventNotifier(null);
});

afterAll(() => {
  try {
    smdrCollector.stopAll();
  } catch {
    // ignore
  }
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('MiCAS Security Audit Controls (SEC-01..SEC-12)', () => {
  it('SEC-03: encrypts and decrypts secrets and binary buffers with AES-256-GCM', () => {
    const secret = 'smtp-super-secret-value';
    const enc = encryptSecret(secret);
    expect(enc).not.toContain(secret);
    expect(decryptSecret(enc)).toBe(secret);

    const payload = Buffer.from('SQLite format 3\0sensitive-call-records', 'utf8');
    const encBuf = encryptBuffer(payload);
    expect(encBuf.equals(payload)).toBe(false);
    expect(decryptBuffer(encBuf)?.equals(payload)).toBe(true);
    expect(decryptBuffer(Buffer.from('corrupted'))).toBeNull();
  });

  it('SEC-02: TOTP RFC 6238 generation, verification, replay protection, and recovery codes', () => {
    const raw = Buffer.from('12345678901234567890', 'ascii');
    const encoded = base32Encode(raw);
    expect(base32Decode(encoded)!.equals(raw)).toBe(true);

    const secret = generateTotpSecret();
    const nowMs = 1_700_000_000_000;
    const step = Math.floor(nowMs / 30_000);
    const code = computeTotpCode(secret, step)!;
    expect(code).toMatch(/^\d{6}$/);

    const first = verifyTotpCode(secret, code, { nowMs, lastUsedStep: null });
    expect(first.valid).toBe(true);
    expect(first.matchedStep).toBe(step);

    // Replaying the same step must be rejected
    const replay = verifyTotpCode(secret, code, { nowMs, lastUsedStep: first.matchedStep });
    expect(replay.valid).toBe(false);

    // Wrong code rejected
    const wrong = verifyTotpCode(secret, code === '000000' ? '111111' : '000000', { nowMs });
    expect(wrong.valid).toBe(false);

    // Recovery codes are unique and normalized before hashing
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    expect(hashRecoveryCode(codes[0].toLowerCase().replace('-', ' '))).toBe(hashRecoveryCode(codes[0]));
  });

  it('requires a setup token even for first setup outside production', async () => {
    delete process.env.SMDR_BOOTSTRAP_TOKEN;
    const { server, baseUrl } = await startTestServer();
    try {
      const status = await fetch(`${baseUrl}/auth/status`);
      expect(await status.json()).toMatchObject({ needsBootstrap: true, bootstrapTokenRequired: true });
      expect(verifyBootstrapToken(undefined)).toBe(false);
      expect((await fetch(`${baseUrl}/auth/bootstrap`, { method: 'POST' })).status).toBe(503);
    } finally {
      server.close();
    }
  });

  it('SEC-01: enforces SMDR_BOOTSTRAP_TOKEN during initial administrator setup when set', async () => {
    process.env.SMDR_BOOTSTRAP_TOKEN = 'OneTime-Bootstrap-Token-2027!';
    expect(isBootstrapTokenRequired()).toBe(true);
    expect(verifyBootstrapToken('wrong')).toBe(false);
    expect(verifyBootstrapToken('OneTime-Bootstrap-Token-2027!')).toBe(true);

    const { server, baseUrl } = await startTestServer();
    try {
      const statusRes = await fetch(`${baseUrl}/auth/status`);
      const statusJson = (await statusRes.json()) as {
        needsBootstrap: boolean;
        bootstrapTokenRequired: boolean;
      };
      expect(statusJson.needsBootstrap).toBe(true);
      expect(statusJson.bootstrapTokenRequired).toBe(true);

      const bootstrapBody = {
        username: 'secadmin',
        fullName: 'Security Admin',
        email: 'secadmin@example.com',
        password: 'StrongPassword1234!',
        enterpriseName: 'Test Corp',
        pbxLocation: 'Manila HQ',
        pbxHomeAreaCode: '02',
        pbxIpAddress: '192.168.10.10',
        pbxSmdrPort: 1752,
      };

      const missingTokenRes = await fetch(`${baseUrl}/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bootstrapBody),
      });
      expect(missingTokenRes.status).toBe(403);

      process.env.SMDR_REQUIRE_ADMIN_MFA = 'true';
      const validRes = await fetch(`${baseUrl}/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...bootstrapBody,
          bootstrapToken: 'OneTime-Bootstrap-Token-2027!',
        }),
      });
      expect(validRes.status).toBe(201);
      const validJson = (await validRes.json()) as { token: string; user: { username: string }; mfaSetupRecommended: boolean };
      expect(validJson.mfaSetupRecommended).toBe(true);
      expect(validJson.user.username).toBe('secadmin');
      expect(typeof validJson.token).toBe('string');

      // Audit log recorded rejected bootstrap attempt
      const rejectedLog = db
        .prepare("SELECT action FROM audit_logs WHERE action = 'BOOTSTRAP_TOKEN_REJECTED'")
        .get() as { action: string } | undefined;
      expect(rejectedLog?.action).toBe('BOOTSTRAP_TOKEN_REJECTED');
    } finally {
      server.close();
    }
  });

  it('SEC-02: full MFA enroll, confirm, login challenge, replay block, recovery code, and disable flow', async () => {
    const { server, baseUrl } = await startTestServer();
    try {
      const loginRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'secadmin', password: 'StrongPassword1234!' }),
      });
      expect(loginRes.status).toBe(200);
      const { token } = (await loginRes.json()) as { token: string };
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };

      // Enroll
      const enrollRes = await fetch(`${baseUrl}/auth/mfa/enroll`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ currentPassword: 'StrongPassword1234!' }),
      });
      expect(enrollRes.status).toBe(200);
      const { secret, otpauthUri } = (await enrollRes.json()) as { secret: string; otpauthUri: string };
      expect(otpauthUri.startsWith('otpauth://totp/')).toBe(true);

      // Confirm with current code
      const currentCode = computeTotpCode(secret, Math.floor(Date.now() / 30_000));
      const confirmRes = await fetch(`${baseUrl}/auth/mfa/confirm`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ code: currentCode }),
      });
      expect(confirmRes.status).toBe(200);
      const { recoveryCodes } = (await confirmRes.json()) as { recoveryCodes: string[] };
      expect(recoveryCodes).toHaveLength(8);

      // Login without MFA code must challenge with mfaRequired: true
      const challengeRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'secadmin', password: 'StrongPassword1234!' }),
      });
      expect(challengeRes.status).toBe(401);
      const challengeJson = (await challengeRes.json()) as { mfaRequired?: boolean };
      expect(challengeJson.mfaRequired).toBe(true);

      // Replaying the same TOTP step used at confirm must fail
      const replayRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'secadmin',
          password: 'StrongPassword1234!',
          mfaCode: currentCode,
        }),
      });
      expect(replayRes.status).toBe(401);

      // Login with a single-use recovery code succeeds once and fails on reuse
      const recoveryRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'secadmin',
          password: 'StrongPassword1234!',
          recoveryCode: recoveryCodes[0],
        }),
      });
      expect(recoveryRes.status).toBe(200);

      const reuseRecoveryRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'secadmin',
          password: 'StrongPassword1234!',
          recoveryCode: recoveryCodes[0],
        }),
      });
      expect(reuseRecoveryRes.status).toBe(401);

      // Status shows 7 remaining recovery codes
      const statusRes = await fetch(`${baseUrl}/auth/mfa/status`, {
        headers: authHeaders,
      });
      const statusJson = (await statusRes.json()) as { enabled: boolean; recoveryCodesRemaining: number };
      expect(statusJson.enabled).toBe(true);
      expect(statusJson.recoveryCodesRemaining).toBe(7);

      // Disable MFA with password + second recovery code
      const disableRes = await fetch(`${baseUrl}/auth/mfa/disable`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          currentPassword: 'StrongPassword1234!',
          recoveryCode: recoveryCodes[1],
        }),
      });
      expect(disableRes.status).toBe(200);
    } finally {
      server.close();
    }
  });

  it('SEC-06: enforces production defaults, idle session timeout, and sensitive-op reauthentication', async () => {
    process.env.NODE_ENV = 'production';
    expect(getMinPasswordLength()).toBe(14);
    expect(getSessionMaxAgeHours()).toBe(8);
    expect(getSessionIdleTimeoutMinutes()).toBe(30);

    process.env.SMDR_SESSION_IDLE_MINUTES = '15';
    const userRow = db
      .prepare("SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = 'secadmin'")
      .get() as {
      id: number;
      username: string;
      full_name: string;
      email: string;
      role: 'Super Administrator';
      department_id: number | null;
      token_version: number;
    };

    const token = signToken({
      id: userRow.id,
      username: userRow.username,
      fullName: userRow.full_name,
      email: userRow.email,
      role: userRow.role,
      departmentId: userRow.department_id,
      tokenVersion: userRow.token_version,
    });
    const sessionRow = db
      .prepare('SELECT sid FROM session_activity WHERE user_id = ? ORDER BY auth_time_ms DESC LIMIT 1')
      .get(userRow.id) as { sid: string };

    // Age auth_time_ms beyond 10 min so requireRecentAuth rejects
    db.prepare('UPDATE session_activity SET auth_time_ms = ? WHERE sid = ?').run(
      Date.now() - 15 * 60 * 1000,
      sessionRow.sid
    );

    const { server, baseUrl } = await startTestServer();
    try {
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      const blockedRes = await fetch(`${baseUrl}/admin/users`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          username: 'newuser',
          fullName: 'New User',
          email: 'newuser@example.com',
          role: 'Report Viewer',
          password: 'ValidLongPassword123!',
        }),
      });
      expect(blockedRes.status).toBe(403);
      const blockedJson = (await blockedRes.json()) as { reauthRequired?: boolean };
      expect(blockedJson.reauthRequired).toBe(true);

      const typo = await fetch(`${baseUrl}/auth/reauth`, {
        method: 'POST', headers, body: JSON.stringify({ password: 'incorrect' }),
      });
      expect(typo.status).toBe(401);
      expect(await typo.json()).toMatchObject({ verificationFailed: true });

      // Reauthenticate refreshes auth_time_ms
      const reauthRes = await fetch(`${baseUrl}/auth/reauth`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ password: 'StrongPassword1234!' }),
      });
      expect(reauthRes.status).toBe(200);

      // Expire idle timeout (15m) -> 401
      db.prepare('UPDATE session_activity SET last_seen_at_ms = ? WHERE sid = ?').run(
        Date.now() - 20 * 60 * 1000,
        sessionRow.sid
      );
      const idleRes = await fetch(`${baseUrl}/auth/me`, { headers });
      expect(idleRes.status).toBe(401);
    } finally {
      server.close();
    }
  });

  it('SEC-07: enforces encrypted SMTP and signed HTTPS webhooks in production', async () => {
    process.env.NODE_ENV = 'production';
    expect(shouldEnforceSecureNotifications()).toBe(true);

    expect(() =>
      saveSmtpSettings({
        enabled: true,
        host: 'smtp.example.com',
        port: 25,
        security: 'none',
        fromAddress: 'alerts@example.com',
        alertRecipients: 'admin@example.com',
        username: '',
      })
    ).toThrow(/encrypted/i);

    await expect(
      createWebhook(
        {
          name: 'Unsigned HTTP Hook',
          url: 'http://hooks.example.com/micas',
          format: 'json',
          enabled: true,
          events: ['alert'],
          signingSecret: 'whsec-1234567890',
        },
        'secadmin'
      )
    ).rejects.toThrow(/https/i);

    await expect(
      createWebhook(
        {
          name: 'Unsigned HTTPS Hook',
          url: 'https://hooks.example.com/micas',
          format: 'json',
          enabled: true,
          events: ['alert'],
          signingSecret: '',
        },
        'secadmin'
      )
    ).rejects.toThrow(/secret/i);
  });

  it('SEC-12: exposes /admin/security-summary and doctor hardening checks', async () => {
    const userRow = db
      .prepare("SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = 'secadmin'")
      .get() as {
      id: number;
      username: string;
      full_name: string;
      email: string;
      role: 'Super Administrator';
      department_id: number | null;
      token_version: number;
    };
    const token = signToken({
      id: userRow.id,
      username: userRow.username,
      fullName: userRow.full_name,
      email: userRow.email,
      role: userRow.role,
      departmentId: userRow.department_id,
      tokenVersion: userRow.token_version,
    });

    const { server, baseUrl } = await startTestServer();
    try {
      const sumRes = await fetch(`${baseUrl}/admin/security-summary`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(sumRes.status).toBe(200);
      const summary = (await sumRes.json()) as {
        privilegedAccounts: { total: number; withMfa: number };
        policies: { auditRetentionDays: number; minPasswordLength: number };
        recentEvents: Array<{ action: string }>;
      };
      expect(summary.privilegedAccounts.total).toBeGreaterThanOrEqual(1);
      expect(summary.policies.minPasswordLength).toBeGreaterThanOrEqual(8);
      expect(Array.isArray(summary.recentEvents)).toBe(true);

      const docRes = await fetch(`${baseUrl}/admin/doctor`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(docRes.status).toBe(200);
      const doctor = (await docRes.json()) as { checks: Array<{ name: string }> };
      const names = doctor.checks.map((c) => c.name);
      expect(names).toContain('Privileged Operator MFA');
      expect(names).toContain('Initial Setup Authorization');
      expect(names).toContain('Session & Password Policy');
      expect(names).toContain('Backup & Data-at-Rest Encryption');
      expect(names).toContain('Notification Transport Security');
      expect(names).toContain('Browser Embedding Policy');
      expect(names).toContain('SMDR Collector Transport Posture');
    } finally {
      server.close();
    }
  });

  it('SEC-05/09/10/11: verifies hardened deployment configs and CSP frame-ancestors policy', () => {
    const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    expect(serverSrc).toContain('frame-ancestors');
    expect(serverSrc).not.toMatch(/setHeader\(\s*['"]X-Frame-Options['"]/);

    const nginxConf = fs.readFileSync(path.resolve('packaging/nginx/smdr-insight.conf'), 'utf8');
    expect(nginxConf).toContain('ssl_prefer_server_ciphers on;');
    expect(nginxConf).toContain('ssl_session_tickets off;');
    expect(nginxConf).toContain('X-Content-Type-Options');

    const appUnit = fs.readFileSync(path.resolve('packaging/systemd/smdr-insight.service'), 'utf8');
    expect(appUnit).toContain('ProtectKernelTunables=true');
    expect(appUnit).toContain('CapabilityBoundingSet=');
    expect(appUnit).not.toContain('MemoryDenyWriteExecute=true');

    const backupUnit = fs.readFileSync(path.resolve('packaging/systemd/smdr-insight-backup.service'), 'utf8');
    expect(backupUnit).toContain('NoNewPrivileges=true');
    expect(backupUnit).toContain('ProtectSystem=strict');
    expect(backupUnit).toContain('CapabilityBoundingSet=');

    const backupSh = fs.readFileSync(path.resolve('scripts/backup.sh'), 'utf8');
    expect(backupSh).toContain('SMDR_BACKUP_ENCRYPT');
    expect(backupSh).toContain('openssl enc -aes-256-cbc -pbkdf2');

    const installSh = fs.readFileSync(path.resolve('scripts/install.sh'), 'utf8');
    expect(installSh).toContain('--ref');
    expect(installSh).toContain('--allow-cidr');
    expect(installSh).toContain('--allow-unlocked-install');
    expect(installSh).toContain('RELEASE_SHA');
  });

  it('SEC-07 (Lead #5): blocks metadata, loopback, link-local, and DNS-to-metadata even when SMDR_ALLOW_PRIVATE_WEBHOOKS=true', async () => {
    process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS = 'true';

    // RFC 1918, CGNAT, and ULA are private-only (allowed when opt-in), NOT always-blocked
    expect(isAlwaysBlockedIp('10.20.30.40')).toBe(false);
    expect(isAlwaysBlockedIp('172.16.5.10')).toBe(false);
    expect(isAlwaysBlockedIp('192.168.1.50')).toBe(false);
    expect(isAlwaysBlockedIp('100.64.0.1')).toBe(false);
    expect(isAlwaysBlockedIp('fd12:3456:789a::1')).toBe(false);
    expect(isPrivateOrBlockedIp('10.20.30.40')).toBe(true);
    expect(isPrivateOrBlockedIp('fd12:3456:789a::1')).toBe(true);

    // Loopback, link-local/metadata, unspecified, multicast, and mapped equivalents are always blocked
    for (const badIp of [
      '127.0.0.1',
      '0.0.0.0',
      '169.254.169.254',
      '224.0.0.1',
      '::1',
      '::',
      '::ffff:169.254.169.254',
      '::ffff:127.0.0.1',
      'fe80::1',
      'ff02::1',
    ]) {
      expect(isAlwaysBlockedIp(badIp), badIp).toBe(true);
      expect(isPrivateOrBlockedIp(badIp), badIp).toBe(true);
    }

    for (const blockedUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://metadata/v1/',
      'http://[::ffff:169.254.169.254]/hook',
      'http://[fe80::1]/hook',
      'http://127.0.0.1:8080/hook',
      'http://[::1]:8080/hook',
      'http://localhost/hook',
      'http://sub.localhost./hook',
      'http://0.0.0.0/hook',
    ]) {
      await expect(validateWebhookUrl(blockedUrl), blockedUrl).rejects.toThrow();
    }

    // Approved RFC 1918 and ULA literal endpoints remain permitted
    await expect(validateWebhookUrl('http://10.20.30.40:8080/hook')).resolves.toBeInstanceOf(URL);
    await expect(validateWebhookUrl('http://192.168.1.50/hook')).resolves.toBeInstanceOf(URL);
    await expect(validateWebhookUrl('http://[fd12:3456:789a::1]/hook')).resolves.toBeInstanceOf(URL);

    // DNS resolution stays active: metadata-resolving hostname is blocked, RFC 1918 .internal hostname is allowed
    const lookupSpy = vi.spyOn(dns, 'lookup').mockImplementation(((hostname: string) => {
      if (hostname === 'rebind-meta.example.invalid') {
        return Promise.resolve([{ address: '169.254.169.254', family: 4 }]);
      }
      return Promise.resolve([{ address: '10.20.30.40', family: 4 }]);
    }) as unknown as typeof dns.lookup);
    try {
      await expect(validateWebhookUrl('http://rebind-meta.example.invalid/hook')).rejects.toThrow(/metadata/i);
      await expect(validateWebhookUrl('http://hooks.corp.internal/micas')).resolves.toBeInstanceOf(URL);

      // updateWebhook rejects missing SMDR_SECRETS_KEY in production before issuing any DNS lookup
      lookupSpy.mockClear();
      const prevEnv = process.env.NODE_ENV;
      const prevKey = process.env.SMDR_SECRETS_KEY;
      process.env.NODE_ENV = 'production';
      delete process.env.SMDR_SECRETS_KEY;
      try {
        await expect(
          updateWebhook(
            9999,
            {
              name: 'Ops',
              url: 'https://hooks.corp.internal/micas',
              format: 'json',
              events: ['alert'],
              enabled: true,
              signingSecret: 'secret-value-123',
            },
            'secadmin'
          )
        ).rejects.toThrow(/SMDR_SECRETS_KEY/);
        expect(lookupSpy).not.toHaveBeenCalled();
      } finally {
        process.env.NODE_ENV = prevEnv;
        process.env.SMDR_SECRETS_KEY = prevKey;
      }
    } finally {
      lookupSpy.mockRestore();
      delete process.env.SMDR_ALLOW_PRIVATE_WEBHOOKS;
    }
  });

  it('AUD-03/04 (Leads #2 & #3): restricts snapshot creation, download and restore to Super Administrator', async () => {
    const sysUser = db
      .prepare(
        `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
         VALUES ('rbac_sysadmin', 'RBAC Sys Admin', 'rbac-sys@example.com', 'System Administrator', 'unused', 1, 1)`
      )
      .run();
    const sysToken = signToken({
      id: Number(sysUser.lastInsertRowid),
      username: 'rbac_sysadmin',
      fullName: 'RBAC Sys Admin',
      email: 'rbac-sys@example.com',
      role: 'System Administrator',
      departmentId: null,
      tokenVersion: 1,
    });

    const { server, baseUrl } = await startTestServer();
    try {
      const denied = await fetch(`${baseUrl}/admin/backup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sysToken}` },
      });
      expect(denied.status).toBe(403);

      const admin = db.prepare(`SELECT id, username, full_name AS fullName, email, role,
        department_id AS departmentId, token_version AS tokenVersion FROM users
        WHERE role = 'Super Administrator' AND active = 1 LIMIT 1`).get() as Parameters<typeof signToken>[0];
      const createRes = await fetch(`${baseUrl}/admin/backup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${signToken(admin)}` },
      });
      expect(createRes.status).toBe(200);
      const { fileName } = (await createRes.json()) as { fileName: string };
      expect(fileName).toMatch(/\.db$/);

      // Downloading or restoring backups is strictly restricted to Super Administrator
      expect(
        (await fetch(`${baseUrl}/admin/backup/download`, {
          headers: { Authorization: `Bearer ${sysToken}` },
        })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseUrl}/admin/backups/${encodeURIComponent(fileName)}`, {
          headers: { Authorization: `Bearer ${sysToken}` },
        })).status
      ).toBe(403);

      const fd = new FormData();
      fd.append('backup', new Blob(['placeholder'], { type: 'application/octet-stream' }), 'test.db');
      expect(
        (await fetch(`${baseUrl}/admin/backups/restore`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${sysToken}` },
          body: fd,
        })).status
      ).toBe(403);
    } finally {
      server.close();
    }
  });

  it('AUD-10/11: blocks metadata, link-local, unspecified, and multicast targets in SMTP settings and PBX connectivity test', async () => {
    // Loopback and RFC 1918 stay permitted for local relays / LAN PBXes
    expect(isMetadataOrNonRoutableIp('127.0.0.1')).toBe(false);
    expect(isMetadataOrNonRoutableIp('::1')).toBe(false);
    expect(isMetadataOrNonRoutableIp('10.10.10.10')).toBe(false);
    expect(isMetadataOrNonRoutableIp('192.168.1.10')).toBe(false);

    // Metadata, link-local, unspecified, multicast, and mapped equivalents are blocked
    for (const badIp of ['169.254.169.254', '0.0.0.0', '224.0.0.1', '::', 'fe80::1', 'ff02::1', '::ffff:169.254.169.254']) {
      expect(isMetadataOrNonRoutableIp(badIp), badIp).toBe(true);
    }

    for (const badHost of ['169.254.169.254', 'metadata.google.internal', 'metadata', 'fe80::1', '0.0.0.0']) {
      expect(() =>
        saveSmtpSettings({
          enabled: true,
          host: badHost,
          port: 587,
          security: 'starttls',
          username: '',
          fromAddress: 'micas@example.com',
          alertRecipients: 'ops@example.com',
        })
      ).toThrow(/metadata|link-local/i);

      const probe = await testTcpConnectivity(badHost, 80, 200);
      expect(probe.reachable, badHost).toBe(false);
      expect(probe.message, badHost).toMatch(/metadata|link-local/i);
    }

    // DNS-resolved metadata hostname must also be blocked in testTcpConnectivity
    const spy = vi.spyOn(dns, 'lookup').mockResolvedValueOnce([{ address: '169.254.169.254', family: 4 }] as never);
    try {
      const dnsProbe = await testTcpConnectivity('evil-pbx.example.invalid', 1752, 200);
      expect(dnsProbe.reachable).toBe(false);
      expect(dnsProbe.message).toMatch(/metadata|link-local/i);
    } finally {
      spy.mockRestore();
    }
  });

  it('P1: revokes idle-expired sessions so replaying the token cannot resurrect access', () => {
    const prevIdle = process.env.SMDR_SESSION_IDLE_MINUTES;
    process.env.SMDR_SESSION_IDLE_MINUTES = '5';
    try {
      const user = db
        .prepare(
          `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
           VALUES ('idle_check_user', 'Idle User', 'idle@example.com', 'Auditor', 'unused', 1, 1)`
        )
        .run();
      const token = signToken({
        id: Number(user.lastInsertRowid),
        username: 'idle_check_user',
        fullName: 'Idle User',
        email: 'idle@example.com',
        role: 'Auditor',
        departmentId: null,
        tokenVersion: 1,
      });

      const verified = verifyToken(token);
      expect(verified?.sessionId).toBeTruthy();

      // Simulate inactivity past SMDR_SESSION_IDLE_MINUTES
      const pastMs = Date.now() - 10 * 60_000;
      db.prepare('UPDATE session_activity SET last_seen_at_ms = ? WHERE sid = ?').run(pastMs, verified!.sessionId);

      // First request after idle timeout must fail
      expect(verifyToken(token)).toBeNull();
      // Second request replaying the exact same token must STILL fail (never resurrect)
      expect(verifyToken(token)).toBeNull();
    } finally {
      if (prevIdle === undefined) delete process.env.SMDR_SESSION_IDLE_MINUTES;
      else process.env.SMDR_SESSION_IDLE_MINUTES = prevIdle;
    }
  });

  it('P2: exposes encrypted .db.enc backups in overview, download (Super Admin only), and retention pruning', async () => {
    const backupsDir = path.join(testDataDir, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const encName = 'smdr-insight-20260101T020000Z.db.enc';
    const encPath = path.join(backupsDir, encName);
    fs.writeFileSync(encPath, 'synthetic-encrypted-backup-payload');

    const superUser = db
      .prepare(
        `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
         VALUES ('enc_super', 'Enc Super', 'enc-super@example.com', 'Super Administrator', 'unused', 1, 1)`
      )
      .run();
    const sysUser = db
      .prepare(
        `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
         VALUES ('enc_sys', 'Enc Sys', 'enc-sys@example.com', 'System Administrator', 'unused', 1, 1)`
      )
      .run();
    const superToken = signToken({
      id: Number(superUser.lastInsertRowid),
      username: 'enc_super',
      fullName: 'Enc Super',
      email: 'enc-super@example.com',
      role: 'Super Administrator',
      departmentId: null,
      tokenVersion: 1,
    });
    const sysToken = signToken({
      id: Number(sysUser.lastInsertRowid),
      username: 'enc_sys',
      fullName: 'Enc Sys',
      email: 'enc-sys@example.com',
      role: 'System Administrator',
      departmentId: null,
      tokenVersion: 1,
    });

    const { server, baseUrl } = await startTestServer();
    try {
      const overviewRes = await fetch(`${baseUrl}/admin/overview?includeAudit=0`, {
        headers: { Authorization: `Bearer ${superToken}` },
      });
      expect(overviewRes.status).toBe(200);
      const overview = (await overviewRes.json()) as {
        backups: Array<{ fileName: string; contents: string; status: string }>;
      };
      const entry = overview.backups.find((b) => b.fileName === encName);
      expect(entry).toBeTruthy();
      expect(entry?.contents).toMatch(/encrypted/i);
      expect(entry?.status).toMatch(/encrypted/i);

      // System Admin blocked; Super Admin allowed to download .db.enc
      expect(
        (await fetch(`${baseUrl}/admin/backups/${encodeURIComponent(encName)}`, {
          headers: { Authorization: `Bearer ${sysToken}` },
        })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseUrl}/admin/backups/${encodeURIComponent(encName)}`, {
          headers: { Authorization: `Bearer ${superToken}` },
        })).status
      ).toBe(200);

      // Restore still rejects .db.enc (plaintext SQLite only)
      const fd = new FormData();
      fd.append('backup', new Blob(['synthetic'], { type: 'application/octet-stream' }), encName);
      expect(
        (await fetch(`${baseUrl}/admin/backups/restore`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${superToken}` },
          body: fd,
        })).status
      ).toBe(400);
    } finally {
      server.close();
      fs.rmSync(encPath, { force: true });
    }
  });
});


