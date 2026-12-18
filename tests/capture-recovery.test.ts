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
  seedInitialData({ cleanProduction: true });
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
