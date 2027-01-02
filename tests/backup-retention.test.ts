import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-backup-retention-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});

import { ARCHIVES_DIR, BACKUPS_DIR, createDatabaseBackup, db, initSchema, restoreDatabaseFromBackupFile, spoolScope } from '../src/server/db.ts';
import { getDataRetentionPolicy, listArchiveFiles, previewDataRetention, runDataRetention } from '../src/server/retention.ts';
import { logAudit } from '../src/server/auth.ts';
import { seedInitialData } from '../src/server/seed.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('rejects orphaned data before a restore can replace the current database', async () => {
  const file = path.join(dir, 'broken.db');
  await db.backup(file);
  const candidate = new Database(file);
  candidate.pragma('foreign_keys = OFF');
  candidate.exec('UPDATE pbx_systems SET site_id = 999999');
  expect(candidate.pragma('quick_check', { simple: true })).toBe('ok');
  candidate.close();
  const scope = spoolScope;
  await expect(restoreDatabaseFromBackupFile(file)).rejects.toThrow(/foreign key/i);
  expect(spoolScope).toBe(scope);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(fs.readdirSync(BACKUPS_DIR)).toEqual([]);
});

it('previews every charge deleted with a call, archives the rows and keeps pending captures', () => {
  db.exec(`
    INSERT INTO raw_smdr_records (pbx_id, raw_text, record_length, received_at)
      VALUES (1, 'pending', 7, '2010-01-01');
    INSERT INTO logical_calls (correlation_key, pbx_id, site_id, started_at, ended_at, direction,
      destination_type, outcome, billing_status, calling_party, called_party)
      VALUES ('expired', 1, 1, '2010-01-01', '2010-01-01', 'OUTBOUND', 'LOCAL', 'ANSWERED', 'RATED', '201', '202');
    INSERT INTO call_charges (logical_call_id, trace_json) VALUES (1, '{}'), (1, '{}');
  `);
  const policy = { rawRecordsDays: 7, callRecordsDays: 30, archiveBeforePurge: true, backupRetentionCount: 0 };
  const preview = previewDataRetention(policy);
  expect(preview).toMatchObject({ totalDatabaseRows: 3, counts: { rawRecords: 0, callRecords: 1, callCharges: 2 } });
  const result = runDataRetention({ policyOverride: policy });
  expect(result.purged).toMatchObject({ rawRecords: 0, callRecords: 1, callCharges: 2 });
  expect(db.prepare('SELECT parse_status FROM raw_smdr_records').pluck().get()).toBe('pending');
  expect(db.prepare('SELECT COUNT(*) FROM call_charges').pluck().get()).toBe(0);
  const archive = JSON.parse(gunzipSync(fs.readFileSync(path.join(ARCHIVES_DIR, result.archiveFileName!))).toString());
  expect(archive.tables.call_charges).toHaveLength(2);
  expect(archive.tables.logical_calls).toHaveLength(1);
});

it('excludes hidden files, empty files and directories from backup rotation', () => {
  const files = ['a.db', 'b.db', 'c.db'].map((name) => path.join(BACKUPS_DIR, name));
  for (const file of files) fs.writeFileSync(file, 'test snapshot');
  fs.writeFileSync(path.join(BACKUPS_DIR, 'empty.db'), '');
  fs.mkdirSync(path.join(BACKUPS_DIR, 'folder.db'));
  fs.writeFileSync(path.join(BACKUPS_DIR, '.staging.db'), 'partial');
  expect(previewDataRetention({ backupRetentionCount: 3 }).counts.backupsToPrune).toBe(0);
});

it('keeps database rows and files intact when recording the purge fails', () => {
  db.exec('SAVEPOINT keepHistory');
  const extra = Array.from({ length: 4 }, (_, index) => path.join(BACKUPS_DIR, 'overflow-' + index + '.db'));
  for (const file of extra) fs.writeFileSync(file, 'overflow');
  const files = fs.readdirSync(BACKUPS_DIR);
  const archives = listArchiveFiles();
  const before = getDataRetentionPolicy();
  try {
    db.exec(`INSERT INTO pbx_connection_events (pbx_id, event_type, message, occurred_at)
      VALUES (1, 'info', 'keep this event', '2010-01-01');
      CREATE TEMP TRIGGER reject_run BEFORE INSERT ON audit_logs WHEN NEW.action = 'RUN_DATA_RETENTION'
        BEGIN SELECT RAISE(ABORT, 'simulated audit failure'); END`);
    const policy = { backupRetentionCount: 3, eventsAndAlertsDays: 7, archiveBeforePurge: true };
    const preview = previewDataRetention(policy);
    expect(preview.counts.backupsToPrune).toBeGreaterThan(0);
    expect(() => runDataRetention({ policyOverride: policy, previewId: preview.previewId })).toThrow(/audit failure/);
    expect(db.prepare("SELECT id FROM pbx_connection_events WHERE message = 'keep this event'").get()).toBeDefined();
    expect(getDataRetentionPolicy()).toEqual(before);
    expect(fs.readdirSync(BACKUPS_DIR)).toEqual(files);
    expect(listArchiveFiles()).toEqual(archives);
  } finally {
    db.exec('ROLLBACK TO keepHistory; RELEASE keepHistory');
    for (const file of extra) fs.rmSync(file, { force: true });
  }
});

it('reports a committed purge separately from incomplete file cleanup', () => {
  db.exec('SAVEPOINT partialCleanup');
  const extra = Array.from({ length: 4 }, (_, index) => path.join(BACKUPS_DIR, 'overflow-' + index + '.db'));
  for (const file of extra) fs.writeFileSync(file, 'overflow');
  const remove = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => { throw new Error('simulated file failure'); });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    db.exec(`INSERT INTO pbx_connection_events (pbx_id, event_type, message, occurred_at)
      VALUES (1, 'info', 'old event', '2010-01-01')`);
    const result = runDataRetention({ policyOverride: { backupRetentionCount: 3, eventsAndAlertsDays: 7, archiveBeforePurge: false } });
    expect(result.warning).toMatch(/incomplete/);
    expect(result.purged).toMatchObject({ pbxEvents: 1, backupsPruned: 0 });
    expect(db.prepare("SELECT id FROM pbx_connection_events WHERE message = 'old event'").get()).toBeUndefined();
    expect(getDataRetentionPolicy().lastRunSummary).toContain('incomplete');
    expect(db.prepare("SELECT details FROM audit_logs WHERE action = 'RETENTION_FILE_CLEANUP' ORDER BY id DESC")
      .pluck().get()).toContain('incomplete');
  } finally {
    remove.mockRestore();
    log.mockRestore();
    db.exec('ROLLBACK TO partialCleanup; RELEASE partialCleanup');
    for (const file of extra) fs.rmSync(file, { force: true });
  }
});

it('ignores directories and broken symlinks when listing archive files', () => {
  fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  const dirEntry = path.join(ARCHIVES_DIR, 'folder.json');
  const brokenLink = path.join(ARCHIVES_DIR, 'dangling.json.gz');
  fs.mkdirSync(dirEntry, { recursive: true });
  fs.symlinkSync(path.join(ARCHIVES_DIR, 'nonexistent.json.gz'), brokenLink);
  const names = listArchiveFiles().map((entry) => entry.fileName);
  expect(names).not.toContain('folder.json');
  expect(names).not.toContain('dangling.json.gz');
});

it('offers only nonempty downloadable archive names in Administration', () => {
  const rejected = ['.temp.json', 'broken..json.gz', 'bad\\name.json', 'blank.json', 'header\nname.json'];
  for (const name of [...rejected, 'old archive.json']) {
    fs.writeFileSync(path.join(ARCHIVES_DIR, name), name === 'blank.json' ? '' : '{}');
  }
  const names = listArchiveFiles().map(row => row.fileName);
  expect(names).toContain('old archive.json');
  for (const name of rejected) expect(names).not.toContain(name);
});

it('leaves the live database open when a backup cannot be migrated', async () => {
  const file = path.join(dir, 'incompatible.db');
  await db.backup(file);
  const candidate = new Database(file);
  candidate.exec('ALTER TABLE report_schedule_settings RENAME COLUMN filters_json TO invalid_filters');
  candidate.close();
  const current = db;
  const scope = spoolScope;
  await expect(restoreDatabaseFromBackupFile(file)).rejects.toThrow(/report_schedule_settings.filters_json/);
  expect(db).toBe(current);
  expect(db.open).toBe(true);
  expect(spoolScope).toBe(scope);
  expect(db.pragma('quick_check', { simple: true })).toBe('ok');
});

it('does not pause collectors or replace the live database when the staged audit fails', async () => {
  const file = path.join(dir, 'audit-failure.db');
  await db.backup(file);
  const beforeCheckpoint = vi.fn();
  const current = db;
  const scope = spoolScope;
  const before = fs.readdirSync(BACKUPS_DIR);
  await expect(restoreDatabaseFromBackupFile(file, {
    beforeCheckpoint,
    recordAudit(staged) {
      expect(staged).not.toBe(current);
      staged.exec("CREATE TEMP TRIGGER fail_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit failed'); END");
      logAudit('operator', 'RESTORE_BACKUP', 'backup', 'test.db', 'Test restore', staged);
    },
  })).rejects.toThrow('audit failed');
  expect(beforeCheckpoint).not.toHaveBeenCalled();
  expect(db).toBe(current);
  expect(db.open).toBe(true);
  expect(spoolScope).toBe(scope);
  expect(fs.readdirSync(BACKUPS_DIR)).toEqual(before);
  expect(fs.readdirSync(dir).some(name => name.startsWith('.restore-'))).toBe(false);
});

it('restores a legacy snapshot over orphaned data and preserves schedule settings', async () => {
  const file = path.join(dir, 'legacy.db');
  await db.backup(file);
  const candidate = new Database(file);
  candidate.exec(`
    ALTER TABLE report_schedule_settings DROP COLUMN configured;
    ALTER TABLE notification_deliveries DROP COLUMN retired_at;
    ALTER TABLE notification_deliveries DROP COLUMN manual_retries;
    INSERT INTO notification_deliveries(channel, event_type, target, subject, payload_json, status)
      VALUES ('smtp','alert','ops@example.invalid','Previous delivery','{}','sent');
    INSERT INTO report_schedules (name, report_type, frequency, recipients)
      VALUES ('Original', 'monthly_accounting', 'monthly', 'test@example.invalid');
    INSERT INTO report_schedule_settings (schedule_id, filters_json)
      VALUES (last_insert_rowid(), '{"siteId":1}');
  `);
  candidate.close();
  const scope = spoolScope;
  db.pragma('foreign_keys = OFF');
  db.exec('UPDATE pbx_systems SET site_id = 999999');
  db.pragma('foreign_keys = ON');
  const before = fs.readdirSync(BACKUPS_DIR);
  await expect(createDatabaseBackup()).rejects.toThrow(/foreign key/i);
  expect(fs.readdirSync(BACKUPS_DIR)).toEqual(before);
  const { preRestoreFileName } = await restoreDatabaseFromBackupFile(file);
  expect(fs.existsSync(path.join(BACKUPS_DIR, preRestoreFileName))).toBe(true);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(spoolScope).not.toBe(scope);
  expect(db.prepare("SELECT status, retired_at, manual_retries FROM notification_deliveries WHERE subject='Previous delivery'").get())
    .toEqual({status:'sent', retired_at:null, manual_retries:0});
  expect(db.prepare('SELECT configured, filters_json FROM report_schedule_settings').get())
    .toEqual({ configured: 1, filters_json: '{"siteId":1}' });
});

it('publishes separate complete snapshots for simultaneous requests', async () => {
  const pending = [createDatabaseBackup(), createDatabaseBackup()];
  const visible = fs.readdirSync(BACKUPS_DIR).filter((name) => name.startsWith('smdr-insight-backup-'));
  const results = await Promise.all(pending);
  expect(visible).toEqual([]);
  expect(results[0].dest).not.toEqual(results[1].dest);
  for (const { dest } of results) {
    const snapshot = new Database(dest, { readonly: true });
    try {
      expect(snapshot.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(snapshot.pragma('foreign_key_check')).toEqual([]);
    } finally {
      snapshot.close();
    }
  }
  expect(fs.readdirSync(BACKUPS_DIR).filter((name) => name.startsWith('.snapshot-'))).toEqual([]);
});

it('requires a new confirmation if an equally sized set of captures replaces the preview', () => {
  db.exec('SAVEPOINT changedPreview');
  try {
    const policy = { rawRecordsDays: 7, backupRetentionCount: 0, archiveBeforePurge: false };
    const insert = db.prepare(`INSERT INTO raw_smdr_records(pbx_id, raw_text, record_length, parse_status, received_at)
      VALUES (1, 'old', 3, 'parsed', '2010-01-01')`);
    const first = insert.run().lastInsertRowid;
    const before = previewDataRetention(policy);
    db.prepare('DELETE FROM raw_smdr_records WHERE id = ?').run(first);
    const second = insert.run().lastInsertRowid;
    const after = previewDataRetention(policy);
    expect(before.counts).toEqual(after.counts);
    expect(() => runDataRetention({policyOverride: policy, previewId: before.previewId})).toThrow(/preview/i);
    expect(db.prepare('SELECT id FROM raw_smdr_records WHERE id=?').get(second)).toBeDefined();
    expect(() => runDataRetention({policyOverride: {...policy, archiveBeforePurge: true}, previewId: after.previewId})).toThrow(/preview/i);
    expect(runDataRetention({policyOverride: policy, previewId: after.previewId}).purged.rawRecords).toBe(1);
  } finally {
    db.exec('ROLLBACK TO changedPreview; RELEASE changedPreview');
  }
});

it('ignores symlinked .db files during backup pruning and leaves their targets intact', () => {
  const target = path.join(dir, 'external-snapshot.db');
  const link = path.join(BACKUPS_DIR, 'smdr-insight-backup-2000-01-01.db');
  fs.writeFileSync(target, 'external snapshot data');
  fs.symlinkSync(target, link);
  try {
    const beforePreview = previewDataRetention({ backupRetentionCount: 3, archiveBeforePurge: false });
    const regularCount = fs.readdirSync(BACKUPS_DIR).filter((name) => {
      if (name.startsWith('.') || !name.endsWith('.db')) return false;
      const stat = fs.lstatSync(path.join(BACKUPS_DIR, name), { throwIfNoEntry: false });
      return Boolean(stat?.isFile() && stat.size > 0);
    }).length;
    expect(beforePreview.counts.backupsToPrune).toBe(Math.max(0, regularCount - 3));
    runDataRetention({ policyOverride: { backupRetentionCount: 3, archiveBeforePurge: false } });
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(target)).toBe(true);
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmSync(target, { force: true });
  }
});

it('includes encrypted .db.enc snapshots in backup-count retention pruning', () => {
  const created: string[] = [];
  const baseMs = Date.now() - 10 * 86_400_000;
  try {
    for (let i = 0; i < 4; i++) {
      const fullPath = path.join(BACKUPS_DIR, `smdr-insight-2026010${i + 1}T020000Z.db.enc`);
      fs.writeFileSync(fullPath, `encrypted-snapshot-${i}`);
      const mtime = new Date(baseMs + i * 86_400_000);
      fs.utimesSync(fullPath, mtime, mtime);
      created.push(fullPath);
    }
    const preview = previewDataRetention({ backupRetentionCount: 3, archiveBeforePurge: false });
    expect(preview.counts.backupsToPrune).toBeGreaterThanOrEqual(1);
    const result = runDataRetention({ policyOverride: { backupRetentionCount: 3, archiveBeforePurge: false } });
    expect(result.purged.backupsPruned).toBeGreaterThanOrEqual(1);
    const remainingEnc = created.filter((p) => fs.existsSync(p));
    expect(remainingEnc.length).toBeLessThanOrEqual(3);
  } finally {
    for (const p of created) fs.rmSync(p, { force: true });
  }
});


