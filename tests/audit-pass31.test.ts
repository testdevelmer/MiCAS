import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-pass31-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { BACKUPS_DIR, db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { appendToDiskSpool, listSpoolSegments } from '../src/server/smdr/spool.ts';
import type { UserRole } from '../src/types/smdr.ts';

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Audit Pass 31 regressions', () => {
  it('rotates spool segments using epoch 0 instead of falling back to Date.now()', () => {
    appendToDiskSpool(1, 'first-record', {
      sourceType: 'tcp',
      ts: '1970-01-01T00:00:00.000Z',
      maxSegmentBytes: 1000,
    });
    appendToDiskSpool(1, 'second-record-forces-rotation', {
      sourceType: 'tcp',
      ts: '1970-01-01T00:00:00.000Z',
      maxSegmentBytes: 10,
    });

    const segments = listSpoolSegments(1);
    const rotated = segments.find((seg) => !seg.isActive);
    expect(rotated?.fileName).toBe('pbx_1.19700101T000000.001.spool');
  });

  it('rejects malformed backup download filenames containing backslashes or double dots', async () => {
    initSchema();
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('p31admin', 'Pass 31 Admin', 'p31admin@example.com', 'System Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('p31admin') as {
      id: number;
      username: string;
      full_name: string;
      email: string;
      role: UserRole;
      department_id: number | null;
      token_version: number;
    };

    const backupFile = 'valid-backup.db';
    fs.writeFileSync(path.join(BACKUPS_DIR, backupFile), 'sqlite-placeholder', 'utf8');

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
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');
      const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
      const headers = { Authorization: `Bearer ${token}` };

      for (const bad of ['foo\\..\\valid-backup.db', 'bad..backup.db', 'sub\\valid-backup.db']) {
        const res = await fetch(`${baseUrl}/admin/backups/${encodeURIComponent(bad)}`, { headers });
        expect(res.status, `Expected 400 for ${bad}`).toBe(400);
        const body = (await res.json()) as { error?: string };
        expect(body.error).toBe('Invalid backup filename');
      }

      const okRes = await fetch(`${baseUrl}/admin/backups/${encodeURIComponent(backupFile)}`, { headers });
      expect(okRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
