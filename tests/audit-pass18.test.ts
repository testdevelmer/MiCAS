import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass18-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { isSafeRegexPattern as clientIsSafeRegexPattern } from '../src/lib/regex-safety.ts';
import { hashPassword, signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { isSafeRegexPattern as serverIsSafeRegexPattern } from '../src/server/regex-safety.ts';
import { apiRouter } from '../src/server/routes.ts';
import { rateClassifiedCall } from '../src/server/smdr/rating.ts';
import { seedTestData } from './seed-test-data.ts';

let server: http.Server | undefined;
let baseUrl = '';
let adminToken = '';

beforeAll(async () => {
  initSchema();
  seedTestData();
  const ins = db
    .prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active)
       VALUES ('pass18admin', 'Pass 18 Admin', 'pass18@example.com', 'System Administrator', ?, 1)`
    )
    .run(hashPassword('Pass18!StrongPassword'));
  adminToken = signToken({
    id: Number(ins.lastInsertRowid),
    username: 'pass18admin',
    fullName: 'Pass 18 Admin',
    email: 'pass18@example.com',
    departmentId: null,
    role: 'System Administrator',
    tokenVersion: 1,
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server!.once('listening', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Pass 18 regression tests', () => {
  it('shares identical regex safety validation between client and server', () => {
    expect(clientIsSafeRegexPattern).toBe(serverIsSafeRegexPattern);
    expect(clientIsSafeRegexPattern('(a|aa)+').ok).toBe(false);
    expect(clientIsSafeRegexPattern('(0)\\1+').ok).toBe(false);
    expect(clientIsSafeRegexPattern('(?=0081)0081').ok).toBe(false);
    expect(clientIsSafeRegexPattern('^0081').ok).toBe(true);
    expect(clientIsSafeRegexPattern(' * ').ok).toBe(true);
  });

  it('trims whitespace-padded wildcard patterns when rating calls', () => {
    const result = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'IDD',
      outcome: 'ANSWERED',
      durationSec: 60,
      normalizedDigits: '0081355501234',
      patterns: [
        {
          id: 1,
          rateName: 'IDD Default',
          callType: 'IDD',
          pattern: '  *  ',
          priority: 10,
          initialChargeCentavos: 1200,
          initialIntervalSec: 60,
          subsequentChargeCentavos: 1200,
          subsequentIntervalSec: 60,
          subscriberMarkupPct: 0,
          minDurationSec: 0,
          connectionFeeCentavos: 0,
          roundingMode: 'ceil',
          timeBand: 'all',
          taxPercent: 12,
          enabled: true,
        },
      ],
    });
    expect(result.status).toBe('RATED');
    expect(result.matchedPatternId).toBe(1);
    expect(result.matchedRateName).toBe('IDD Default');
  });

  it('rejects encoded path traversal segments on archive download with 400', async () => {
    for (const badName of ['..%2Fsecret.json.gz', 'subdir%2Farchive.json', '..%5Carchive.json.gz']) {
      const res = await fetch(`${baseUrl}/api/v1/admin/archives/${badName}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(res.status, badName).toBe(400);
    }
  });

  it('exports audit logs CSV with UTF-8 BOM, CRLF line endings, and business timezone date stamp', async () => {
    const enterpriseId = Number(db.prepare('SELECT id FROM enterprises ORDER BY id LIMIT 1').pluck().get());
    const prevTz = String(db.prepare('SELECT timezone FROM enterprises WHERE id = ?').pluck().get(enterpriseId) ?? '');
    db.prepare("UPDATE enterprises SET timezone = 'Asia/Manila' WHERE id = ?").run(enterpriseId);
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-31T23:00:00Z')); // 2027-01-01 in Asia/Manila
      const user = db.prepare('SELECT id, username, full_name, email, department_id, role, token_version FROM users WHERE username = ?').get('pass18admin') as {
        id: number;
        username: string;
        full_name: string;
        email: string;
        department_id: number | null;
        role: 'System Administrator';
        token_version: number;
      };
      const boundaryToken = signToken({
        id: user.id,
        username: user.username,
        fullName: user.full_name,
        email: user.email,
        departmentId: user.department_id,
        role: user.role,
        tokenVersion: user.token_version,
      });

      db.prepare(
        `INSERT INTO audit_logs (username, action, entity_type, entity_id, details)
         VALUES (?, ?, ?, ?, ?)`
      ).run('pass18admin', 'TEST_EXPORT', 'audit_logs', '1', '₱120.50 — Niño test');

      const res = await fetch(`${baseUrl}/api/v1/audit-logs/export`, {
        headers: { Authorization: `Bearer ${boundaryToken}` },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toBe('attachment; filename="smdr-audit-logs-2027-01-01.csv"');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const body = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
      expect(body.startsWith('\uFEFF')).toBe(true);
      expect(body).toContain('\r\n');
      expect(body).toContain('₱120.50 — Niño test');
    } finally {
      db.prepare('UPDATE enterprises SET timezone = ? WHERE id = ?').run(prevTz, enterpriseId);
    }
  });
});
