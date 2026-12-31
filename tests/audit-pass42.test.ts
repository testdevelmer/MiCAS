import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass42-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { hashPassword, signToken } from '../src/server/auth.ts';
import { db, initSchema, SPOOL_DIR } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { reprocessQuarantinedRecords, testTcpConnectivity } from '../src/server/smdr/collector.ts';
import { selectParserProfile } from '../src/server/smdr/parser.ts';
import {
  appendToDiskSpool,
  markSpoolEntryCommitted,
  pruneExpiredCommittedSpoolSegments,
  rotateSpoolSegment,
} from '../src/server/smdr/spool.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT audit_pass42_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO audit_pass42_fixture; RELEASE audit_pass42_fixture');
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

describe('Audit Pass 42 backend integrity, durability, and safety regressions', () => {
  it('rejects duplicate cost center codes case-insensitively when creating a department', async () => {
    const token = createAuthToken('pass42sys', 'System Administrator');
    const site = db.prepare('SELECT id FROM sites LIMIT 1').get() as { id: number };
    db.prepare('INSERT INTO cost_centers (code, name) VALUES (?, ?)').run('cc-legacy-42', 'Legacy Mixed Case');

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/organization/departments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          siteId: site.id,
          name: 'Finance Duplicate Check',
          division: 'Corporate',
          costCenterCode: 'CC-LEGACY-42',
        }),
      });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/already exists/i);
    });
  });

  it('keeps reprocessQuarantinedRecords idempotent across repeated IDs and already-resolved rows', () => {
    const pbx = db.prepare('SELECT id, records_received, error_count FROM pbx_systems LIMIT 1').get() as {
      id: number;
      records_received: number;
      error_count: number;
    };
    const rawId = Number(
      db
        .prepare(
          `INSERT INTO raw_smdr_records (pbx_id, source_type, received_at, raw_text, record_length, parse_status)
           VALUES (?, 'tcp', datetime('now'), 'BADLINE_PASS42', 14, 'quarantined')`
        )
        .run(pbx.id).lastInsertRowid
    );
    const errId = Number(
      db
        .prepare(
          `INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length, resolved, resolution_status, resolution_note)
           VALUES (?, ?, 'PARSE_ERROR', 'Already resolved fixture', 'BADLINE_PASS42', 14, 1, 'dismissed', 'Keep this note')`
        )
        .run(rawId, pbx.id).lastInsertRowid
    );

    const res = reprocessQuarantinedRecords([errId, errId]);
    expect(res).toEqual({ resolved: 0, stillFailing: 0 });

    const afterErr = db
      .prepare('SELECT resolved, resolution_status, resolution_note FROM smdr_parse_errors WHERE id = ?')
      .get(errId) as { resolved: number; resolution_status: string; resolution_note: string };
    expect(afterErr).toEqual({
      resolved: 1,
      resolution_status: 'dismissed',
      resolution_note: 'Keep this note',
    });

    const afterPbx = db
      .prepare('SELECT records_received, error_count FROM pbx_systems WHERE id = ?')
      .get(pbx.id) as { records_received: number; error_count: number };
    expect(afterPbx.records_received).toBe(pbx.records_received);
    expect(afterPbx.error_count).toBe(pbx.error_count);
  });

  it('creates SMDR spool and acknowledgment files with owner-only 0o600 permissions', () => {
    const pbxId = 9421;
    const oldTs = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const oldEntryId = appendToDiskSpool(pbxId, 'OLD_SPOOL_LINE_PASS42', { sourceType: 'tcp', ts: oldTs });
    markSpoolEntryCommitted(pbxId, oldEntryId);
    const rotated = rotateSpoolSegment(pbxId, new Date(Date.now() - 10 * 86_400_000));
    expect(rotated).not.toBeNull();
    // Backdate mtime on the rotated segment so retention expires it
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
    fs.utimesSync(rotated!.fullPath, tenDaysAgo, tenDaysAgo);

    const freshEntryId = appendToDiskSpool(pbxId, 'FRESH_SPOOL_LINE_PASS42', { sourceType: 'tcp' });
    markSpoolEntryCommitted(pbxId, freshEntryId);

    const spoolPath = path.join(SPOOL_DIR, `pbx_${pbxId}.spool`);
    const ackPath = path.join(SPOOL_DIR, `pbx_${pbxId}.acks`);

    expect(fs.statSync(spoolPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(ackPath).mode & 0o777).toBe(0o600);

    // Pruning the expired rotated segment compacts the ack file via temp+rename
    const pruned = pruneExpiredCommittedSpoolSegments(1, Date.now());
    expect(pruned.prunedSegments).toBe(1);
    expect(fs.statSync(ackPath).mode & 0o777).toBe(0o600);
    const ackContents = fs.readFileSync(ackPath, 'utf8');
    expect(ackContents).toContain(freshEntryId);
    expect(ackContents).not.toContain(oldEntryId);
  });

  it('handles synchronous socket.connect errors in testTcpConnectivity and ignores prototype keys in selectParserProfile', async () => {
    const probe = await testTcpConnectivity('127.0.0.1', 99999, 500);
    expect(probe.reachable).toBe(false);
    expect(probe.message.length).toBeGreaterThan(0);

    const protoResult = selectParserProfile('invalid line', 'constructor');
    expect(protoResult.profile).toBeNull();
    const toStringResult = selectParserProfile('invalid line', 'toString');
    expect(toStringResult.profile).toBeNull();
  });
});
