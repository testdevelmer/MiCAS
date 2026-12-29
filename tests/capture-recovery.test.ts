import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-recovery-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});
import { db, initSchema, SPOOL_DIR, spoolScope } from '../src/server/db.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';
import {
  appendToDiskSpool, importHistoricalSmdrContent, ingestRawSmdrLine, inspectBillingAndRecoveryDiscrepancies,
  listUncommittedSpoolEntries, markSpoolEntryCommitted, recoverStartupCaptures, replayUncommittedSpoolEntries,
  reprocessQuarantinedRecords, dismissQuarantinedOverlapRecords, smdrCollector,
} from '../src/server/smdr/collector.ts';
import { runDataRetention } from '../src/server/retention.ts';

const receivedAt = new Date('2026-12-18T00:00:00Z');
const options = { importYear: 2026, receivedAt };
function call(id: string, time = '10:00:00A') {
  return encodeFixedWidthRecord('mivb_level2_207', {
    date: '12/14', start_time: time, duration: '0000:01:00', calling_party: '1234',
    called_party: 'T001', completion_status: 'A', dialed_digits: '09175550199', call_identifier: id,
  });
}
const a = call('RECOV001');
const b = call('RECOV002');
const batch = a + '\n' + b;
const abortSecond = `CREATE TRIGGER abort_second BEFORE INSERT ON raw_smdr_records
  WHEN NEW.source_line = 2 BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`;
const ackPath = path.join(SPOOL_DIR, 'pbx_1.acks');
function pending() { return listUncommittedSpoolEntries(1); }

beforeEach(() => {
  initSchema();
  seedInitialData();
  db.exec(`DROP TRIGGER IF EXISTS abort_second;
    DELETE FROM alert_events; DELETE FROM call_charges; DELETE FROM call_legs;
    DELETE FROM logical_calls; DELETE FROM raw_smdr_records; DELETE FROM billing_periods;
    UPDATE pbx_systems SET last_record_at = NULL;`);
  for (const file of fs.readdirSync(SPOOL_DIR)) fs.unlinkSync(path.join(SPOOL_DIR, file));
});

afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('rolls back a failed import audit, then audits the recovered batch exactly once', () => {
  db.exec(`CREATE TEMP TRIGGER reject_import_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action IN ('IMPORT_SMDR','RECOVER_SMDR_IMPORT')
    BEGIN SELECT RAISE(ABORT, 'audit offline'); END`);
  try {
    expect(() => importHistoricalSmdrContent(1, 'audit.log', batch, { ...options, requestedBy: 'fixture-admin' }))
      .toThrow('audit offline');
    expect(pending()).toHaveLength(2);
    expect(recoverStartupCaptures().failed).toBe(2);
    for (const table of ['raw_smdr_records', 'call_legs', 'logical_calls', 'call_charges']) {
      expect(db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
    }
  } finally {
    db.exec('DROP TRIGGER reject_import_audit');
  }
  expect(recoverStartupCaptures()).toMatchObject({ recovered: 2, failed: 0 });
  expect(recoverStartupCaptures().entries).toHaveLength(0);
  expect(db.prepare("SELECT details FROM audit_logs WHERE action='RECOVER_SMDR_IMPORT' AND details LIKE '%fixture-admin%'")
    .all()).toHaveLength(1);
  expect(db.prepare('SELECT COUNT(*) FROM call_legs').pluck().get()).toBe(2);
});

it('reports a committed import with pending acknowledgments and recovers without duplicating calls', () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  fs.mkdirSync(ackPath);
  try {
    const result = importHistoricalSmdrContent(1, 'pending.log', batch, { ...options, requestedBy: 'capture-admin' });
    expect(result).toMatchObject({ imported: 2, acknowledgementPending: true });
    expect(pending()).toHaveLength(2);
    expect(db.prepare("SELECT username FROM audit_logs WHERE action='IMPORT_SMDR' ORDER BY id DESC")
      .pluck().get()).toBe('capture-admin');
    expect(recoverStartupCaptures()).toMatchObject({ failed: 2, acknowledged: 0 });
  } finally {
    fs.rmdirSync(ackPath);
    logged.mockRestore();
  }
  expect(recoverStartupCaptures()).toMatchObject({ failed: 0, recovered: 0, acknowledged: 2 });
  expect(db.prepare('SELECT COUNT(*) FROM call_legs').pluck().get()).toBe(2);
  expect(pending()).toHaveLength(0);
});

it('keeps every row recoverable if the second row fails again during replay', () => {
  db.exec(abortSecond);
  expect(() => importHistoricalSmdrContent(1, 'batch.log', batch, options)).toThrow('interrupted');
  expect(replayUncommittedSpoolEntries().failed).toBe(2);
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(0);
  expect(pending()).toHaveLength(2);
  db.exec('DROP TRIGGER abort_second');
  expect(replayUncommittedSpoolEntries()).toMatchObject({ recovered: 2, failed: 0, quarantined: 0 });
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(2);
  expect(pending()).toHaveLength(0);
});

it('checks for overlapping exports during replay, including a file uploaded since the failure', () => {
  db.exec(abortSecond);
  expect(() => importHistoricalSmdrContent(1, 'batch.log', batch, options)).toThrow('interrupted');
  db.exec('DROP TRIGGER abort_second');
  importHistoricalSmdrContent(1, 'later.log', a, options);
  expect(replayUncommittedSpoolEntries()).toMatchObject({ recovered: 2, quarantined: 1 });
  expect(db.prepare('SELECT sum(total_duration_sec) AS seconds FROM logical_calls').get()).toEqual({ seconds: 120 });
});

it('does not bill a retained leg twice after the raw import expires', () => {
  importHistoricalSmdrContent(1, 'first.log', a, options);
  runDataRetention({ now: Date.parse('2027-01-01'), policyOverride: {
    rawRecordsDays: 7, callRecordsDays: 0, archiveBeforePurge: false,
  } });
  expect(db.prepare('SELECT id FROM raw_smdr_records').all()).toHaveLength(0);
  expect(importHistoricalSmdrContent(1, 'second.log', batch, options)).toMatchObject({ imported: 1, quarantined: 1 });
  expect(db.prepare('SELECT error_code FROM smdr_parse_errors').get()).toEqual({ error_code: 'OVERLAP_DUPLICATE_REVIEW' });
});

it('respects a dismissed overlap even after an acknowledgment file is lost', () => {
  importHistoricalSmdrContent(1, 'a.log', a, options);
  importHistoricalSmdrContent(1, 'ab.log', batch, options);
  const error = db.prepare('SELECT id FROM smdr_parse_errors').get() as { id: number };
  expect(dismissQuarantinedOverlapRecords([error.id]).dismissed).toBe(1);
  fs.writeFileSync(ackPath, '');
  expect(replayUncommittedSpoolEntries()).toMatchObject({ acknowledged: 3, recovered: 0 });
  expect(db.prepare('SELECT id FROM call_legs').all()).toHaveLength(2);
});

it('does not join new spool records or acknowledgments to torn lines', () => {
  fs.writeFileSync(path.join(SPOOL_DIR, 'pbx_1.spool'), '{"id":"unfinished');
  fs.writeFileSync(ackPath, 'partial');
  const id = appendToDiskSpool(1, a);
  expect(pending().map((e) => e.entryId)).toEqual([id]);
  markSpoolEntryCommitted(1, id);
  expect(pending()).toHaveLength(0);
});

it('replays one capture once without moving controller activity backwards', () => {
  const id = appendToDiskSpool(1, a, { ts: '2026-12-15T00:00:00Z' });
  ingestRawSmdrLine(1, b, 'tcp', { receivedAt });
  expect(replayUncommittedSpoolEntries().recovered).toBe(1);
  expect(fs.readFileSync(ackPath, 'utf8').split('\n').filter((line) => line === id)).toHaveLength(1);
  expect(db.prepare('SELECT last_record_at FROM pbx_systems WHERE id=1').pluck().get()).toBe(receivedAt.toISOString());
});

it('raises exactly one duration alert when a later leg takes a call across the limit', () => {
  db.prepare("UPDATE alert_rules SET threshold_value = 90 WHERE rule_type = 'long_duration_sec'").run();
  for (const time of ['10:00:00A', '10:01:00A', '10:02:00A']) {
    ingestRawSmdrLine(1, call('RECOV003', time), 'tcp', { receivedAt });
  }
  expect(db.prepare('SELECT total_duration_sec FROM logical_calls').pluck().get()).toBe(180);
  expect(db.prepare(`SELECT details FROM alert_events JOIN alert_rules ON alert_rule_id = alert_rules.id
    WHERE rule_type = 'long_duration_sec'`).all()).toHaveLength(1);
});

it('recovers only this database’s captures on startup and enforces period locks', () => {
  const file = path.join(SPOOL_DIR, 'pbx_1.spool');
  const entries = [
    { id: 'foreign', raw: a, scope: 'another-database' },
    { id: 'unbound', raw: a },
  ];
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  appendToDiskSpool(1, b, { ts: receivedAt.toISOString() });
  db.exec(`INSERT INTO billing_periods (period_code, start_date, end_date, status)
    VALUES ('2026-12', '2026-12-01', '2026-12-31', 'locked')`);
  initSchema();
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(recoverStartupCaptures()).toMatchObject({ recovered: 1, quarantined: 1 });
    expect(recoverStartupCaptures().entries).toHaveLength(0);
    expect(warning).toHaveBeenCalled();
  } finally {
    warning.mockRestore();
  }
  expect(pending().map((entry) => entry.entryId)).toEqual(['foreign', 'unbound']);
  expect(inspectBillingAndRecoveryDiscrepancies().uncommittedSpoolFindings.map((entry) => entry.issue))
    .toEqual(['UNVERIFIED_DATABASE', 'UNVERIFIED_DATABASE']);
  expect(db.prepare('SELECT error_code FROM smdr_parse_errors').pluck().get()).toBe('LOCKED_BILLING_PERIOD');
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(0);
});

it('preserves SQLite evidence for a lost acknowledgment until recovery', () => {
  ingestRawSmdrLine(1, a, 'tcp', { receivedAt });
  fs.writeFileSync(ackPath, '');
  const retention = { now: Date.parse('2027-01-01'), policyOverride: {
    rawRecordsDays: 7, callRecordsDays: 0, archiveBeforePurge: false,
  } };
  runDataRetention(retention);
  expect(recoverStartupCaptures()).toMatchObject({ acknowledged: 1, recovered: 0 });
  expect(db.prepare('SELECT leg_count FROM logical_calls').pluck().get()).toBe(1);
  runDataRetention(retention);
  expect(db.prepare('SELECT id FROM raw_smdr_records').all()).toHaveLength(0);
});

it('requires explicit overlap review when a retry matches a leg whose raw source expired', () => {
  importHistoricalSmdrContent(1, 'a.log', a, options);
  ingestRawSmdrLine(1, a, 'import', {
    ...options, forceQuarantine: { errorCode: 'PARSE_ERROR', errorMessage: 'Needs review' },
  });
  runDataRetention({ now: Date.parse('2027-01-01'), policyOverride: {
    rawRecordsDays: 7, callRecordsDays: 0, archiveBeforePurge: false,
  } });
  const id = db.prepare('SELECT id FROM smdr_parse_errors').pluck().get() as number;
  expect(reprocessQuarantinedRecords([id])).toEqual({ resolved: 0, stillFailing: 1 });
  expect(db.prepare('SELECT error_code FROM smdr_parse_errors').pluck().get()).toBe('OVERLAP_DUPLICATE_REVIEW');
  expect(db.prepare('SELECT id FROM call_legs').all()).toHaveLength(1);
});

it('holds an unfinished TCP record on local shutdown and preserves the hold during replay', async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  db.prepare("UPDATE pbx_systems SET ip_address = '127.0.0.1', smdr_port = ?, collection_enabled = 1 WHERE id = 1").run(port);
  try {
    const ready = new Promise<net.Socket>((resolve) => server.once('connection', resolve));
    smdrCollector.connectController(1);
    const client = await ready;
    client.write(a + '\r\n' + b.slice(0, 90));
    await vi.waitFor(() => expect(db.prepare('SELECT id FROM call_legs').all()).toHaveLength(1));
    db.exec("CREATE TRIGGER stop_insert BEFORE INSERT ON raw_smdr_records BEGIN SELECT RAISE(ABORT, 'offline'); END;");
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      smdrCollector.stopAll();
    } finally {
      log.mockRestore();
      db.exec('DROP TRIGGER stop_insert');
    }
    expect(recoverStartupCaptures()).toMatchObject({ recovered: 1, quarantined: 1 });
    expect(db.prepare('SELECT raw_text, error_code FROM smdr_parse_errors').get()).toEqual({
      raw_text: b.slice(0, 90), error_code: 'INTERRUPTED_TCP_RECORD',
    });
    expect(db.prepare('SELECT id FROM call_legs').all()).toHaveLength(1);
  } finally {
    smdrCollector.stopAll();
    db.exec('UPDATE pbx_systems SET collection_enabled = 0 WHERE id = 1');
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('does not skip an entire pending batch if a retry only posted one of its rows', () => {
  const mixed = a + '\n' + b.replace('12/14', '11/14');
  db.exec(abortSecond);
  expect(() => importHistoricalSmdrContent(1, 'mixed.log', mixed, options)).toThrow('interrupted');
  db.exec('DROP TRIGGER abort_second');
  db.exec(`INSERT INTO billing_periods (period_code, start_date, end_date, status)
    VALUES ('2026-11', '2026-11-01', '2026-11-30', 'locked')`);
  expect(importHistoricalSmdrContent(1, 'retry.log', mixed, options)).toMatchObject({ imported: 1, quarantined: 1 });
  db.exec("UPDATE billing_periods SET status = 'open'");
  expect(recoverStartupCaptures()).toMatchObject({ recovered: 2, quarantined: 1 });
  expect(db.prepare('SELECT id FROM call_legs').all()).toHaveLength(2);
  expect(pending()).toHaveLength(0);
});

it('does not automatically bill a damaged capture using an invented ID, timestamp or source', () => {
  const capture = { scope: spoolScope, raw: a, ts: receivedAt.toISOString(), sourceType: 'tcp' };
  const rows = [capture, { ...capture, id: 'bad-date', ts: 'invalid' }, { ...capture, id: 'bad-source', sourceType: null }];
  fs.writeFileSync(path.join(SPOOL_DIR, 'pbx_1.spool'), rows.map((row) => JSON.stringify(row)).join('\n'));
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(recoverStartupCaptures().entries).toHaveLength(0);
  } finally {
    warning.mockRestore();
  }
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(0);
  expect(inspectBillingAndRecoveryDiscrepancies().uncommittedSpoolFindings.map((entry) => entry.issue))
    .toEqual(Array(3).fill('INVALID_CAPTURE_METADATA'));
});

it('remembers posted captures after raw expiry until the spool is removed', () => {
  ingestRawSmdrLine(1, a, 'tcp', { receivedAt });
  importHistoricalSmdrContent(1, 'export.log', b, options);
  const retention = { now: Date.parse('2027-01-01'), policyOverride: {
    rawRecordsDays: 7, spoolRetentionDays: 30, callRecordsDays: 0, archiveBeforePurge: false,
  } };
  expect(runDataRetention(retention).purged.rawRecords).toBe(2);
  fs.writeFileSync(ackPath, '');
  expect(inspectBillingAndRecoveryDiscrepancies().uncommittedSpoolFindings.map((e) => e.issue))
    .toEqual(['ALREADY_COMMITTED_UNACKED', 'ALREADY_COMMITTED_UNACKED']);
  expect(recoverStartupCaptures()).toMatchObject({ acknowledged: 2, recovered: 0, failed: 0 });
  expect(db.prepare('SELECT sum(total_duration_sec) FROM logical_calls').pluck().get()).toBe(120);
  expect(db.prepare('SELECT count(*) FROM raw_smdr_records').pluck().get()).toBe(0);
  expect(pending()).toEqual([]);
  expect(runDataRetention({ ...retention, now: Date.parse('2027-02-01') }).purged.spoolSegmentsPruned).toBe(1);
  expect(db.prepare('SELECT count(*) FROM retired_spool_entries').pluck().get()).toBe(0);
});

it('ignores the UTF-8 file marker and isolates a complete 207-column record from a damaged line', () => {
  const content = '\uFEFF' + a + '\r\ntruncated line\r\n' + b;
  expect(importHistoricalSmdrContent(1, 'marked.log', content, options)).toMatchObject({ imported: 2, quarantined: 1 });
  expect(db.prepare('SELECT raw_text FROM smdr_parse_errors').pluck().get()).toBe('truncated line');
  expect(db.prepare('SELECT raw_text FROM raw_smdr_records WHERE source_line = 1').pluck().get()).toBe(a);
  expect(importHistoricalSmdrContent(1, 'again.log', content.slice(1), options).skippedDuplicateFile).toBe(true);
});

it('preserves embedded blank lines and keeps ambiguous wraps on hold during reprocessing', () => {
  const broken = [a.slice(0, 80), '', a.slice(80, 160), a.slice(160)].join('\n');
  expect(importHistoricalSmdrContent(1, 'broken.log', broken, options).quarantined).toBe(1);
  const error = db.prepare('SELECT id, raw_text FROM smdr_parse_errors').get() as { id: number; raw_text: string };
  expect(reprocessQuarantinedRecords([error.id])).toEqual({ resolved: 0, stillFailing: 1 });
  expect(error.raw_text).toBe(broken);
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(0);
  expect(importHistoricalSmdrContent(1, 'fixed.log', broken.replace('\n\n', '\n'), options).imported).toBe(1);
});

it('does not create another set of holds on a mixed file until a blocked row can post', () => {
  db.exec(`INSERT INTO billing_periods (period_code, start_date, end_date, status)
    VALUES ('2026-11','2026-11-01','2026-11-30','locked')`);
  const mixed = a + '\n' + b.replace('12/14', '11/14');
  expect(importHistoricalSmdrContent(1, 'mixed.log', mixed, options)).toMatchObject({ imported: 1, quarantined: 1 });
  expect(importHistoricalSmdrContent(1, 'again.log', mixed, options).skippedDuplicateFile).toBe(true);
  expect(db.prepare('SELECT id FROM smdr_parse_errors').all()).toHaveLength(1);
  db.exec("UPDATE billing_periods SET status = 'open'");
  expect(importHistoricalSmdrContent(1, 'unlocked.log', mixed, options)).toMatchObject({ imported: 1, quarantined: 1 });
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(2);
});

it('holds imported copies of live calls, honors dismissals and retires resolved evidence on schedule', () => {
  ingestRawSmdrLine(1, a, 'tcp', { receivedAt });
  expect(importHistoricalSmdrContent(1, 'copy.log', a, options)).toMatchObject({ imported: 0, quarantined: 1 });
  const id = db.prepare('SELECT id FROM smdr_parse_errors').pluck().get() as number;
  expect(dismissQuarantinedOverlapRecords([id]).dismissed).toBe(1);
  expect(importHistoricalSmdrContent(1, 'retry.log', a, options).skippedDuplicateFile).toBe(true);
  ingestRawSmdrLine(1, a, 'import', { ...options, forceQuarantine: { errorCode: 'PARSE_ERROR', errorMessage: 'Retry' } });
  const other = db.prepare('SELECT id FROM smdr_parse_errors WHERE resolved = 0').pluck().get() as number;
  expect(reprocessQuarantinedRecords([other]).resolved).toBe(1);
  expect(db.prepare('SELECT parse_status FROM raw_smdr_records ORDER BY id').pluck().all()).toEqual(['parsed','dismissed','superseded']);
  const expired = runDataRetention({ now: Date.now() + 366 * 86400000, policyOverride: {
    rawRecordsDays: 7, eventsAndAlertsDays: 7, archiveBeforePurge: false,
  } });
  expect(expired.purged).toMatchObject({ rawRecords: 3, parseErrors: 2 });
  expect(db.prepare('SELECT count(*) FROM call_legs').pluck().get()).toBe(1);
});

it('requires a year or date range before reprocessing an import with missing metadata', () => {
  appendToDiskSpool(1, a, { sourceType: 'import', ts: receivedAt.toISOString() });
  expect(recoverStartupCaptures().quarantined).toBe(1);
  const id = db.prepare('SELECT id FROM smdr_parse_errors').pluck().get() as number;
  expect(reprocessQuarantinedRecords([id])).toEqual({ resolved: 0, stillFailing: 1 });
  expect(reprocessQuarantinedRecords([id], 'auto', { importYear: 2025 }).resolved).toBe(1);
  expect(db.prepare('SELECT started_at FROM logical_calls').pluck().get()).toMatch(/^2025-12-14/);
});

it('keeps batch dates independent when two imports share the same timestamp and content', () => {
  db.exec(`INSERT INTO billing_periods (period_code, start_date, end_date, status)
    VALUES ('2025-12','2025-12-01','2025-12-31','locked')`);
  importHistoricalSmdrContent(1, 'prior.log', a, { ...options, importYear: 2025 });
  importHistoricalSmdrContent(1, 'current.log', a, options);
  db.exec("UPDATE billing_periods SET status = 'open'");
  const id = db.prepare('SELECT id FROM smdr_parse_errors').pluck().get() as number;
  expect(reprocessQuarantinedRecords([id]).resolved).toBe(1);
  for (const importYear of [2025, 2026]) {
    expect(importHistoricalSmdrContent(1, 'repeat.log', a, { ...options, importYear }).skippedDuplicateFile).toBe(true);
  }
});

it('checks older standalone import captures for overlap before replaying them', () => {
  ingestRawSmdrLine(1, a, 'tcp', { receivedAt });
  appendToDiskSpool(1, a, {
    ts: receivedAt.toISOString(), sourceType: 'import', meta: { importYear: 2026, sourceFile: 'legacy.log' },
  });
  expect(recoverStartupCaptures()).toMatchObject({ recovered: 1, quarantined: 1 });
  expect(db.prepare('SELECT error_code FROM smdr_parse_errors').pluck().get()).toBe('OVERLAP_DUPLICATE_REVIEW');
  expect(db.prepare('SELECT count(*) FROM call_legs').pluck().get()).toBe(1);
});

it('does not infer a historical year from a file name or partial range on startup', () => {
  for (const meta of [{ sourceFile: 'old.log' }, { hasImportContext: true, importStartDate: '2025-12-01' }]) {
    appendToDiskSpool(1, a, { sourceType: 'import', ts: receivedAt.toISOString(), meta });
  }
  expect(inspectBillingAndRecoveryDiscrepancies().uncommittedSpoolFindings.map((e) => e.issue))
    .toEqual(['MISSING_IMPORT_METADATA', 'MISSING_IMPORT_METADATA']);
  expect(recoverStartupCaptures()).toMatchObject({ recovered: 2, quarantined: 2 });
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(0);
});

it('keeps an interrupted batch together when the stored import years disagree', () => {
  for (const [index, raw] of [a, b].entries()) {
    appendToDiskSpool(1, raw, { sourceType: 'import', ts: receivedAt.toISOString(),
      meta: { batchId: 'mixed-dates', batchIndex: index, batchTotal: 2, importYear: 2025 + index } });
  }
  expect(recoverStartupCaptures()).toMatchObject({ recovered: 2, quarantined: 2 });
  expect(db.prepare('SELECT id FROM logical_calls').all()).toHaveLength(0);
});

it('keeps the original quarantine after an interrupted mixed file was already retried', () => {
  const mixed = a + '\ninvalid';
  db.exec(abortSecond);
  expect(() => importHistoricalSmdrContent(1, 'interrupted.log', mixed, options)).toThrow('interrupted');
  db.exec('DROP TRIGGER abort_second');
  expect(importHistoricalSmdrContent(1, 'retry.log', mixed, options)).toMatchObject({ imported: 1, quarantined: 1 });
  expect(recoverStartupCaptures()).toMatchObject({ recovered: 0, acknowledged: 2 });
  expect(db.prepare('SELECT id FROM smdr_parse_errors').all()).toHaveLength(1);
});

it('refuses to append spool acknowledgements through a symlink', () => {
  const outside = path.join(dir, 'outside.txt');
  fs.writeFileSync(outside, 'keep', 'utf8');
  fs.mkdirSync(SPOOL_DIR, { recursive: true });
  const ackLink = path.join(SPOOL_DIR, 'pbx_1.acks');
  fs.symlinkSync(outside, ackLink);
  expect(() => markSpoolEntryCommitted(1, 'entry-1')).toThrow(/non-regular/i);
  expect(fs.readFileSync(outside, 'utf8')).toBe('keep');
});

it('handles malformed received_at timestamps when inspecting overlap review records', () => {
  const rawId = Number(
    db.prepare(
      `INSERT INTO raw_smdr_records (pbx_id, received_at, source_type, import_year, raw_text, record_length, parse_status)
       VALUES (1, 'not-a-date', 'import', 2026, ?, ?, 'quarantined')`
    ).run(a, a.length).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO smdr_parse_errors (raw_record_id, pbx_id, error_code, error_message, raw_text, record_length)
     VALUES (?, 1, 'OVERLAP_DUPLICATE_REVIEW', 'Overlap review', ?, ?)`
  ).run(rawId, a, a.length);
  const report = inspectBillingAndRecoveryDiscrepancies();
  expect(report.possibleCrossFileDuplicates).toHaveLength(1);
});

it('accepts only the reviewed occurrence, regardless of later parser and year overrides', () => {
  importHistoricalSmdrContent(1, 'a.log', a, options);
  importHistoricalSmdrContent(1, 'ab.log', batch, options);
  const id = db.prepare("SELECT id FROM smdr_parse_errors WHERE error_code='OVERLAP_DUPLICATE_REVIEW'").pluck().get() as number;
  const accepted = reprocessQuarantinedRecords([id], 'mivb_standard_90', {
    acceptOverlapDuplicate: true, importYear: 2025,
  });
  expect(accepted).toEqual({ resolved: 1, stillFailing: 0 });
  expect(db.prepare("SELECT started_at FROM call_legs WHERE call_identifier='RECOV001'").pluck().all())
    .toEqual(['2026-12-14T10:00:00.000Z', '2026-12-14T10:00:00.000Z']);
});

it('saves corrected dates and the detected profile before requesting retained-leg overlap review', () => {
  importHistoricalSmdrContent(1, 'first.log', a, options);
  runDataRetention({ now: Date.parse('2027-01-01'), policyOverride: {
    rawRecordsDays: 7, callRecordsDays: 0, archiveBeforePurge: false,
  } });
  ingestRawSmdrLine(1, a, 'import', {
    receivedAt, importYear: 2025, forceQuarantine: { errorCode: 'PARSE_ERROR', errorMessage: 'Check year' },
  });
  const id = db.prepare('SELECT id FROM smdr_parse_errors').pluck().get() as number;
  expect(reprocessQuarantinedRecords([id], 'auto', { importYear: 2026 }).stillFailing).toBe(1);
  expect(db.prepare('SELECT import_year, detected_profile FROM raw_smdr_records').get())
    .toEqual({ import_year: 2026, detected_profile: 'mivb_level2_207' });
  expect(reprocessQuarantinedRecords([id], undefined, { acceptOverlapDuplicate: true }).resolved).toBe(1);
  expect(db.prepare("SELECT COUNT(*) FROM call_legs WHERE started_at LIKE '2026-12-14%'").pluck().get()).toBe(2);
});

it('retains the repeat decision when a period locks before confirmation', () => {
  importHistoricalSmdrContent(1, 'a.log', a, options);
  importHistoricalSmdrContent(1, 'ab.log', batch, options);
  const id = db.prepare('SELECT id FROM smdr_parse_errors').pluck().get() as number;
  db.exec(`INSERT INTO billing_periods (period_code,start_date,end_date,status)
    VALUES ('2026-12','2026-12-01','2026-12-31','locked')`);
  expect(reprocessQuarantinedRecords([id], undefined, { acceptOverlapDuplicate: true }).stillFailing).toBe(1);
  expect(db.prepare('SELECT error_code, resolved FROM smdr_parse_errors').get())
    .toEqual({ error_code: 'OVERLAP_DUPLICATE_REVIEW', resolved: 0 });
  expect(db.prepare('SELECT COUNT(*) FROM call_legs').pluck().get()).toBe(2);
  expect(dismissQuarantinedOverlapRecords([id]).dismissed).toBe(1);
});

it('captures records and reconnects even when status or connection history cannot be saved', async () => {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const clients: net.Socket[] = [];
  server.on('connection', client => { clients.push(client); });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  db.prepare(`UPDATE pbx_systems SET ip_address='127.0.0.1', smdr_port=?, collection_enabled=1,
    initial_reconnect_sec=1, max_reconnect_sec=5 WHERE id=1`).run(port);
  try {
    db.exec(`CREATE TEMP TRIGGER fail_history BEFORE INSERT ON pbx_connection_events
      BEGIN SELECT RAISE(ABORT, 'history unavailable'); END;
      CREATE TEMP TRIGGER fail_status BEFORE UPDATE OF status ON pbx_systems
      BEGIN SELECT RAISE(ABORT, 'status unavailable'); END;`);
    smdrCollector.connectController(1);
    await vi.waitFor(() => expect(clients).toHaveLength(1));
    clients[0].end(a + '\r\n');
    await vi.waitFor(() => expect(clients).toHaveLength(2), { timeout: 5000 });
    clients[1].write(b + '\r\n');
    await vi.waitFor(() => expect(db.prepare('SELECT id FROM call_legs').all()).toHaveLength(2));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Unable to save status'), expect.anything());
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Unable to save connection event'), expect.anything());
  } finally {
    smdrCollector.stopAll();
    for (const client of clients) client.destroy();
    db.exec(`DROP TRIGGER IF EXISTS fail_history; DROP TRIGGER IF EXISTS fail_status;
      UPDATE pbx_systems SET collection_enabled=0 WHERE id=1`);
    log.mockRestore();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 10000);
