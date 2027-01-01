import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-quarantine-delete-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});

import { signToken, type UserRole } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { importHistoricalSmdrContent, inspectBillingAndRecoveryDiscrepancies, reprocessQuarantinedRecords } from '../src/server/smdr/collector.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';
import { previewDataRetention, runDataRetention } from '../src/server/retention.ts';
import { seedInitialData } from '../src/server/seed.ts';

let server: http.Server;
let base: string;
let pbxId: number;
let siteId: number;

function makeUser(role: UserRole) {
  const username = `qd_${role.replace(/\s+/g, '_').toLowerCase()}`;
  const email = `${username}@example.test`;
  const id = Number(
    db
      .prepare('INSERT INTO users (username, full_name, email, role, password_hash) VALUES (?, ?, ?, ?, ?)')
      .run(username, role, email, role, '').lastInsertRowid
  );
  const bearer = signToken({ id, username, fullName: role, role, departmentId: null, email });
  const request = (url: string, body?: object) =>
    fetch(base + url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { id, username, request };
}

function insertQuarantine(opts: {
  rawText: string;
  errorCode?: string;
  parseStatus?: string;
  resolved?: number;
  spoolEntryId?: string | null;
  withCallLeg?: boolean;
}) {
  const rawId = Number(
    db
      .prepare(
        `INSERT INTO raw_smdr_records (pbx_id, source_type, raw_text, record_length, parse_status, spool_entry_id)
         VALUES (?, 'tcp', ?, ?, ?, ?)`
      )
      .run(
        pbxId,
        opts.rawText,
        opts.rawText.length,
        opts.parseStatus ?? 'quarantined',
        opts.spoolEntryId ?? null
      ).lastInsertRowid
  );
  const errorId = Number(
    db
      .prepare(
        `INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length, resolved)
         VALUES (?, ?, ?, 'test error', ?, ?, ?)`
      )
      .run(
        rawId,
        pbxId,
        opts.errorCode ?? 'INVALID_LENGTH',
        opts.rawText,
        opts.rawText.length,
        opts.resolved ?? 0
      ).lastInsertRowid
  );
  if (!opts.resolved) {
    db.prepare('UPDATE pbx_systems SET error_count = error_count + 1 WHERE id = ?').run(pbxId);
  }
  if (opts.withCallLeg) {
    db.prepare(
      `INSERT INTO call_legs (raw_record_id, pbx_id, parser_profile, started_at, calling_party, called_party, completion_status, parsed_fields_json)
       VALUES (?, ?, 'mivb_level2_207', '2026-04-12T10:00:00Z', '2001', '909171234567', 'ANSWERED', '{}')`
    ).run(rawId, pbxId);
  }
  return { rawId, errorId };
}

let superAdmin: ReturnType<typeof makeUser>;
let sysAdmin: ReturnType<typeof makeUser>;
let auditor: ReturnType<typeof makeUser>;
let billingAdmin: ReturnType<typeof makeUser>;

beforeAll(async () => {
  initSchema();
  seedInitialData();
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;

  const pbx = db.prepare('SELECT id, site_id FROM pbx_systems LIMIT 1').get() as { id: number; site_id: number };
  pbxId = pbx.id;
  siteId = pbx.site_id;
  superAdmin = makeUser('Super Administrator');
  sysAdmin = makeUser('System Administrator');
  auditor = makeUser('Auditor');
  billingAdmin = makeUser('Billing Administrator');
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('enforces authentication, role permissions, and payload validation', async () => {
  expect((await fetch(base + '/smdr/quarantine/delete', { method: 'POST' })).status).toBe(401);
  expect((await auditor.request('/smdr/quarantine/delete', { errorIds: [1] })).status).toBe(403);
  expect((await billingAdmin.request('/smdr/quarantine/delete', { errorIds: [1] })).status).toBe(403);
  expect((await sysAdmin.request('/smdr/quarantine/delete', { errorIds: [] })).status).toBe(400);
  expect((await sysAdmin.request('/smdr/quarantine/delete', { errorIds: [-1] })).status).toBe(400);
  expect(
    (await sysAdmin.request('/smdr/quarantine/delete', { errorIds: Array.from({ length: 201 }, (_, i) => i + 1) }))
      .status
  ).toBe(400);
  expect(
    (await sysAdmin.request('/smdr/quarantine/delete', { errorIds: [1], expectedRevisions: { '1': 'not-a-hash' } }))
      .status
  ).toBe(400);
});

it('deletes an open quarantined record, retires its spool id, updates error_count, and logs audit', async () => {
  const { rawId, errorId } = insertQuarantine({
    rawText: 'bad-open-record-1',
    spoolEntryId: 'spool-entry-del-1',
  });
  const countBefore = (db.prepare('SELECT error_count FROM pbx_systems WHERE id = ?').get(pbxId) as { error_count: number }).error_count;
  const list = await (await sysAdmin.request(`/smdr/errors?siteId=${siteId}&view=quarantine`)).json();
  const entry = list.errors.find((e: { id: number }) => e.id === errorId);
  expect(entry).toBeTruthy();

  const res = await sysAdmin.request('/smdr/quarantine/delete', {
    siteId,
    errorIds: [errorId, errorId], // duplicate IDs should delete cleanly once
    expectedRevisions: { [errorId]: entry.revision },
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    deleted: 1,
    unresolvedDeleted: 1,
    deletedRaw: 1,
    preservedRaw: 0,
  });

  expect(db.prepare('SELECT 1 FROM smdr_parse_errors WHERE id = ?').get(errorId)).toBeUndefined();
  expect(db.prepare('SELECT 1 FROM raw_smdr_records WHERE id = ?').get(rawId)).toBeUndefined();
  expect(
    db.prepare('SELECT 1 FROM retired_spool_entries WHERE pbx_id = ? AND spool_entry_id = ?').get(pbxId, 'spool-entry-del-1')
  ).toBeTruthy();
  const countAfter = (db.prepare('SELECT error_count FROM pbx_systems WHERE id = ?').get(pbxId) as { error_count: number }).error_count;
  expect(countAfter).toBe(countBefore - 1);

  const audit = db
    .prepare("SELECT action, entity_id FROM audit_logs WHERE action = 'DELETE_QUARANTINE_SMDR' ORDER BY id DESC LIMIT 1")
    .get() as { action: string; entity_id: string | null };
  expect(audit).toEqual({ action: 'DELETE_QUARANTINE_SMDR', entity_id: String(errorId) });
});

it('rejects stale revision or mismatched siteId with 409 and preserves data', async () => {
  const { rawId, errorId } = insertQuarantine({ rawText: 'conflict-record-1' });
  const staleRes = await superAdmin.request('/smdr/quarantine/delete', {
    siteId,
    errorIds: [errorId],
    expectedRevisions: { [errorId]: '0'.repeat(64) },
  });
  expect(staleRes.status).toBe(409);

  const wrongSiteRes = await superAdmin.request('/smdr/quarantine/delete', {
    siteId: siteId + 9999,
    errorIds: [errorId],
  });
  expect(wrongSiteRes.status).toBe(409);

  expect(db.prepare('SELECT 1 FROM smdr_parse_errors WHERE id = ?').get(errorId)).toBeTruthy();
  expect(db.prepare('SELECT 1 FROM raw_smdr_records WHERE id = ?').get(rawId)).toBeTruthy();

  // Clean up
  expect((await superAdmin.request('/smdr/quarantine/delete', { siteId, errorIds: [errorId] })).status).toBe(200);
});

it('preserves raw capture when linked to a call leg or another quarantine error', async () => {
  const linked = insertQuarantine({
    rawText: 'resolved-with-leg',
    parseStatus: 'parsed',
    resolved: 1,
    withCallLeg: true,
  });
  const countBefore = (db.prepare('SELECT error_count FROM pbx_systems WHERE id = ?').get(pbxId) as { error_count: number }).error_count;

  const delLinked = await (
    await superAdmin.request('/smdr/quarantine/delete', { siteId, errorIds: [linked.errorId] })
  ).json();
  expect(delLinked).toEqual({
    deleted: 1,
    unresolvedDeleted: 0,
    deletedRaw: 0,
    preservedRaw: 1,
  });
  expect(db.prepare('SELECT 1 FROM smdr_parse_errors WHERE id = ?').get(linked.errorId)).toBeUndefined();
  expect(db.prepare('SELECT 1 FROM raw_smdr_records WHERE id = ?').get(linked.rawId)).toBeTruthy();
  expect(db.prepare('SELECT 1 FROM call_legs WHERE raw_record_id = ?').get(linked.rawId)).toBeTruthy();
  const countAfter = (db.prepare('SELECT error_count FROM pbx_systems WHERE id = ?').get(pbxId) as { error_count: number }).error_count;
  expect(countAfter).toBe(countBefore);

  // Two error rows pointing to the same raw record
  const shared = insertQuarantine({ rawText: 'shared-raw-record' });
  const secondErrorId = Number(
    db
      .prepare(
        `INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length, resolved)
         VALUES (?, ?, 'AMBIGUOUS_LINE_BREAK', 'second error', 'shared-raw-record', 17, 0)`
      )
      .run(shared.rawId, pbxId).lastInsertRowid
  );
  db.prepare('UPDATE pbx_systems SET error_count = error_count + 1 WHERE id = ?').run(pbxId);

  const firstDel = await (
    await sysAdmin.request('/smdr/quarantine/delete', { siteId, errorIds: [shared.errorId] })
  ).json();
  expect(firstDel).toMatchObject({ deleted: 1, deletedRaw: 0, preservedRaw: 1 });
  expect(db.prepare('SELECT 1 FROM raw_smdr_records WHERE id = ?').get(shared.rawId)).toBeTruthy();

  const secondDel = await (
    await sysAdmin.request('/smdr/quarantine/delete', { siteId, errorIds: [secondErrorId] })
  ).json();
  expect(secondDel).toMatchObject({ deleted: 1, deletedRaw: 1, preservedRaw: 0 });
  expect(db.prepare('SELECT 1 FROM raw_smdr_records WHERE id = ?').get(shared.rawId)).toBeUndefined();
});

it('bulk deletes overlap, missing-metadata, and ambiguous records and rolls back on audit failure', async () => {
  const overlap = insertQuarantine({ rawText: 'overlap-1', errorCode: 'OVERLAP_DUPLICATE_REVIEW' });
  const meta = insertQuarantine({ rawText: 'meta-1', errorCode: 'MISSING_IMPORT_METADATA' });
  const ambig = insertQuarantine({ rawText: 'ambig-1', errorCode: 'AMBIGUOUS_LINE_BREAK' });
  const ids = [overlap.errorId, meta.errorId, ambig.errorId];

  db.exec(`CREATE TEMP TRIGGER reject_delete_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action = 'DELETE_QUARANTINE_SMDR' BEGIN SELECT RAISE(ABORT, 'audit offline'); END`);
  try {
    expect((await sysAdmin.request('/smdr/quarantine/delete', { siteId, errorIds: ids })).status).toBe(500);
    for (const id of ids) {
      expect(db.prepare('SELECT 1 FROM smdr_parse_errors WHERE id = ?').get(id)).toBeTruthy();
    }
  } finally {
    db.exec('DROP TRIGGER reject_delete_audit');
  }

  const ok = await sysAdmin.request('/smdr/quarantine/delete', { siteId, errorIds: ids });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({
    deleted: 3,
    unresolvedDeleted: 3,
    deletedRaw: 3,
    preservedRaw: 0,
  });
});

describe('one-to-one historical matches', () => {
  beforeEach(() => { db.exec('SAVEPOINT match_cleanup'); });
  afterEach(() => { db.exec('ROLLBACK TO match_cleanup; RELEASE match_cleanup'); });

  const now = Date.parse('2025-09-01');
  const claims = () => db.prepare('SELECT COUNT(*) FROM smdr_import_matches').pluck().get();
  const calls = () => db.prepare("SELECT COUNT(*) FROM logical_calls WHERE started_at LIKE '2025-07-12%'").pluck().get();
  const remove = (...errorIds: number[]) => sysAdmin.request('/smdr/quarantine/delete', { siteId, errorIds });
  const match = (id: number) => db.prepare(
    "SELECT raw_record_id FROM smdr_parse_errors WHERE id=? AND resolution_status='superseded'"
  ).pluck().get(id);

  function preparePair(withPriorCall = true) {
    const line = encodeFixedWidthRecord('mivb_level2_207', {
      date: '07/12', start_time: '04:53:02P', duration: '0000:05:15', calling_party: '1001',
      dialed_digits: '09175550199', completion_status: 'A', called_party: 'T001', call_identifier: '        ',
    });
    const options = { importYear: 2025, receivedAt: new Date('2025-07-15T12:00:00Z') };
    db.exec("INSERT INTO billing_periods(period_code,start_date,end_date,status) VALUES ('2025-07','2025-07-01','2025-07-31','locked')");
    expect(importHistoricalSmdrContent(pbxId, 'original.log', [line, line].join('\n'), options).quarantined).toBe(2);
    const [first, second] = db.prepare("SELECT id FROM smdr_parse_errors WHERE resolved=0 ORDER BY id DESC LIMIT 2")
      .pluck().all() as number[];
    db.exec("UPDATE billing_periods SET status='open' WHERE period_code='2025-07'");
    if (withPriorCall) expect(importHistoricalSmdrContent(pbxId, 'partial.log', line, options).imported).toBe(1);
    expect(reprocessQuarantinedRecords([first]).resolved).toBe(1);
    if (withPriorCall) expect(match(first)).toBeTruthy();
    expect(calls()).toBe(1);
    return { first, second };
  }

  it('removes all claims when clearing the entire batch', async () => {
    const { first, second } = preparePair();
    expect(await (await remove(first, second)).json()).toMatchObject({ deleted: 2, unresolvedDeleted: 1 });
    expect(calls()).toBe(1);
    expect(claims()).toBe(0);
  });

  it('recognizes an already posted sibling after its raw capture expires', () => {
    const { first, second } = preparePair(false);
    db.prepare("UPDATE smdr_parse_errors SET resolved_at='2025-07-16' WHERE id=?").run(first);
    const result = runDataRetention({ now, policyOverride: {
      eventsAndAlertsDays: 7, rawRecordsDays: 7, callRecordsDays: 0, archiveBeforePurge: false,
    } });
    expect(result.purged.rawRecords).toBe(1);
    expect(claims()).toBe(1);
    expect(reprocessQuarantinedRecords([second]).resolved).toBe(1);
    expect(calls()).toBe(2);
    expect(claims()).toBe(0);
  });

  it('drops the reference when the posted leg expires, even if the batch stays open', async () => {
    const { first, second } = preparePair();
    expect((await remove(first)).status).toBe(200);
    expect(claims()).toBe(1);
    db.exec("UPDATE billing_periods SET status='locked' WHERE period_code='2025-07'");
    runDataRetention({ now, policyOverride: {
      eventsAndAlertsDays: 0, rawRecordsDays: 0, callRecordsDays: 30, archiveBeforePurge: false,
    } });
    expect(calls()).toBe(0);
    expect(claims()).toBe(0);
    expect(db.prepare('SELECT resolved FROM smdr_parse_errors WHERE id=?').pluck().get(second)).toBe(0);
  });

  it('releases the reference on deletion of the last pending row', async () => {
    const { first, second } = preparePair();
    expect((await remove(first)).status).toBe(200);
    expect(claims()).toBe(1);
    expect((await remove(second)).status).toBe(200);
    expect(claims()).toBe(0);
    expect(calls()).toBe(1);
  });

  it.each(['delete', 'retention', 'raw only', 'errors only', 'legacy', 'rollback'])('preserves distinct calls during %s', async action => {
    const { first, second } = preparePair();
    if (action === 'legacy') {
      db.exec("UPDATE raw_smdr_records SET import_batch_id=NULL WHERE source_file='original.log'");
    }
    const sourceId = match(first);
    const targetId = db.prepare('SELECT superseded_by_raw_record_id FROM smdr_parse_errors WHERE id=?').pluck().get(first);
    const raw = db.prepare('SELECT id FROM raw_smdr_records WHERE id=?').pluck();
    if (action === 'rollback') {
      db.exec(`CREATE TEMP TRIGGER reject_match_audit BEFORE INSERT ON audit_logs
        WHEN NEW.action = 'DELETE_QUARANTINE_SMDR' BEGIN SELECT RAISE(ABORT, 'audit offline'); END`);
      expect((await remove(first)).status).toBe(500);
      db.exec('DROP TRIGGER reject_match_audit');
      expect(match(first)).toBe(sourceId);
      expect(claims()).toBe(0);
    }
    if (action === 'delete' || action === 'legacy' || action === 'rollback') {
      expect((await remove(first)).status).toBe(200);
      expect(raw.get(sourceId)).toBeUndefined();
      expect(raw.get(targetId)).toBe(targetId);
    } else {
      db.prepare("UPDATE smdr_parse_errors SET resolved_at='2025-07-16' WHERE id=?").run(first);
      const policyOverride = {
        eventsAndAlertsDays: action === 'raw only' ? 0 : 7, rawRecordsDays: action === 'errors only' ? 0 : 7,
        callRecordsDays: 0, archiveBeforePurge: false,
      };
      const preview = previewDataRetention(policyOverride, now);
      expect(preview.counts.parseErrors).toBe(action === 'raw only' ? 0 : 1);
      expect(preview.counts.rawRecords).toBe(action === 'errors only' ? 0 : action === 'raw only' ? 1 : 2);
      runDataRetention({ now, policyOverride });
      expect(raw.get(sourceId)).toBe(action === 'retention' ? undefined : sourceId);
      expect(raw.get(targetId)).toBe(action === 'errors only' ? targetId : undefined);
    }
    expect(match(first)).toBe(action === 'raw only' ? sourceId : undefined);
    if (action === 'raw only') {
      const report = inspectBillingAndRecoveryDiscrepancies();
      const legId = db.prepare('SELECT id FROM call_legs WHERE raw_record_id=?').pluck().get(targetId);
      expect(legId).toBeTruthy();
      expect(report.reprocessedQuarantineImports.find(row => row.errorId === first)).toMatchObject({
        legId, supersededByRawRecordId: null,
      });
    }
    expect(claims()).toBe(1);
    expect(reprocessQuarantinedRecords([second]).resolved).toBe(1);
    expect(calls()).toBe(2);
    expect(claims()).toBe(0);
  });
});
