import { createHash, randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { activeImportMatches } from './smdr/import-matches.ts';
import { snapshotRevision } from './revision.ts';
import { logAudit } from './auth.ts';
import { ARCHIVES_DIR, BACKUPS_DIR, db, isDatabaseRestoreInProgress } from './db.ts';
import { listExpiredCommittedSpoolSegments, listSpoolSegments, listUncommittedSpoolEntries, pruneExpiredCommittedSpoolSegments, readSpoolSegment } from './smdr/spool.ts';

export interface DataRetentionPolicy {
  enabled: boolean;
  rawRecordsDays: number;
  callRecordsDays: number;
  eventsAndAlertsDays: number;
  auditLogsDays: number;
  spoolRetentionDays: number;
  backupRetentionCount: number;
  archiveBeforePurge: boolean;
  lastRunAt: string | null;
  lastRunSummary: string | null;
}

export interface DataRetentionPreview {
  previewId: string;
  checkedAt: string;
  policy: DataRetentionPolicy;
  counts: {
    rawRecords: number;
    callLegs: number;
    callCharges: number;
    callRecords: number;
    skippedOpenPeriodCalls: number;
    parseErrors: number;
    pbxEvents: number;
    acknowledgedAlerts: number;
    auditLogs: number;
    backupsToPrune: number;
    spoolSegmentsToPrune: number;
    spoolBytesToPrune: number;
  };
  totalDatabaseRows: number;
}

export interface DataRetentionRunResult {
  executedAt: string;
  archiveFileName: string | null;
  archiveSizeBytes: number;
  purged: {
    rawRecords: number;
    callLegs: number;
    callCharges: number;
    callRecords: number;
    parseErrors: number;
    pbxEvents: number;
    acknowledgedAlerts: number;
    auditLogs: number;
    backupsPruned: number;
    spoolSegmentsPruned: number;
    spoolBytesPruned: number;
  };
  skippedOpenPeriodCalls: number;
  summary: string;
  warning?: string;
}

const SETTINGS_KEY = 'data_retention_policy';

export const DEFAULT_DATA_RETENTION_POLICY: DataRetentionPolicy = {
  enabled: false,
  rawRecordsDays: 90,
  callRecordsDays: 0,
  eventsAndAlertsDays: 180,
  auditLogsDays: 0,
  spoolRetentionDays: 14,
  backupRetentionCount: 14,
  archiveBeforePurge: true,
  lastRunAt: null,
  lastRunSummary: null,
};

function clampDays(value: unknown, fallback: number, minNonZero: number, max = 3650): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.trunc(num);
  if (rounded <= 0) return 0;
  return Math.max(minNonZero, Math.min(max, rounded));
}

function clampBackupCount(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.trunc(num);
  if (rounded <= 0) return 0;
  return Math.max(3, Math.min(365, rounded));
}

export function normalizeRetentionPolicy(
  input: Partial<DataRetentionPolicy> | null | undefined,
  base: DataRetentionPolicy = DEFAULT_DATA_RETENTION_POLICY
): DataRetentionPolicy {
  const src = input ?? {};
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : base.enabled,
    rawRecordsDays: clampDays(src.rawRecordsDays, base.rawRecordsDays, 7),
    callRecordsDays: clampDays(src.callRecordsDays, base.callRecordsDays, 30),
    eventsAndAlertsDays: clampDays(src.eventsAndAlertsDays, base.eventsAndAlertsDays, 7),
    auditLogsDays: clampDays(src.auditLogsDays, base.auditLogsDays, 90),
    spoolRetentionDays: clampDays(src.spoolRetentionDays, base.spoolRetentionDays, 1),
    backupRetentionCount: clampBackupCount(src.backupRetentionCount, base.backupRetentionCount),
    archiveBeforePurge:
      typeof src.archiveBeforePurge === 'boolean' ? src.archiveBeforePurge : base.archiveBeforePurge,
    lastRunAt: typeof src.lastRunAt === 'string' || src.lastRunAt === null ? src.lastRunAt : base.lastRunAt,
    lastRunSummary:
      typeof src.lastRunSummary === 'string' || src.lastRunSummary === null
        ? src.lastRunSummary
        : base.lastRunSummary,
  };
}

export function getDataRetentionPolicy(): DataRetentionPolicy {
  try {
    const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(SETTINGS_KEY) as
      | { value: string }
      | undefined;
    if (!row?.value) return { ...DEFAULT_DATA_RETENTION_POLICY };
    const parsed = JSON.parse(row.value) as Partial<DataRetentionPolicy>;
    return normalizeRetentionPolicy(parsed, DEFAULT_DATA_RETENTION_POLICY);
  } catch {
    return { ...DEFAULT_DATA_RETENTION_POLICY };
  }
}

export function saveDataRetentionPolicy(patch: Partial<DataRetentionPolicy>): DataRetentionPolicy {
  return db.transaction(() => {
    const current = getDataRetentionPolicy();
    const next = normalizeRetentionPolicy(patch, current);
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(
      SETTINGS_KEY,
      JSON.stringify(next)
    );
    return next;
  }).immediate();
}

export function listArchiveFiles(): Array<{ fileName: string; sizeBytes: number; createdAt: string }> {
  if (!fs.existsSync(ARCHIVES_DIR)) return [];
  return fs
    .readdirSync(ARCHIVES_DIR)
    .filter((f) => f.endsWith('.json.gz') || f.endsWith('.json'))
    .map((fileName) => {
      const fullPath = path.resolve(ARCHIVES_DIR, fileName);
      if (!fullPath.startsWith(ARCHIVES_DIR + path.sep)) return null;
      const st = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!st?.isFile()) return null;
      return {
        fileName,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString(),
      };
    })
    .filter((x): x is { fileName: string; sizeBytes: number; createdAt: string } => x !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

interface BackupCandidate {
  fullPath: string;
  size: number;
  mtimeMs: number;
  ino: number;
}

function listBackupsToPrune(retainCount: number): BackupCandidate[] {
  if (retainCount <= 0 || !fs.existsSync(BACKUPS_DIR)) return [];
  const files = fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => !f.startsWith('.') && f.endsWith('.db'))
    .map((fileName) => {
      const fullPath = path.resolve(BACKUPS_DIR, fileName);
      if (!fullPath.startsWith(BACKUPS_DIR + path.sep)) return null;
      const st = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!st?.isFile() || !st.size) return null;
      return { fullPath, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino };
    })
    .filter((x): x is BackupCandidate => x !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.fullPath.localeCompare(b.fullPath));

  if (files.length <= retainCount) return [];
  return files.slice(retainCount);
}

function cutoffSqlTimestamp(days: number, now = Date.now()): string {
  const dt = new Date(now - days * 86_400_000);
  return dt.toISOString().replace('T', ' ').slice(0, 19);
}

interface EligibleRetentionIds {
  rawRecordIds: number[];
  callLegIds: number[];
  callChargeIds: number[];
  logicalCallIds: number[];
  skippedOpenPeriodCalls: number;
  parseErrorIds: number[];
  pbxEventIds: number[];
  acknowledgedAlertIds: number[];
  auditLogIds: number[];
  backupsToPrune: BackupCandidate[];
}

function collectEligibleIds(policy: DataRetentionPolicy, now = Date.now()): EligibleRetentionIds {
  const eventCutoff = policy.eventsAndAlertsDays > 0 ? cutoffSqlTimestamp(policy.eventsAndAlertsDays, now) : null;
  const expiredError = "resolved = 1 AND substr(replace(COALESCE(resolved_at, created_at), 'T', ' '), 1, 19) < ?";
  // Retain both ends of a live match. Deleting its source cascades the
  // error, while deleting its target silently nulls the link.
  const matches = eventCutoff || policy.rawRecordsDays > 0 ? activeImportMatches() : [];
  const protectedErrors = new Set(matches.map(m => m.errorId));
  const protectedRecords = new Set(matches.flatMap(m => [m.sourceId, m.targetId]));
  let rawRecordIds: number[] = [];
  if (policy.rawRecordsDays > 0) {
    const cutoff = cutoffSqlTimestamp(policy.rawRecordsDays, now);
    rawRecordIds = (
      db
        // Raw deletion cascades to parse errors. Keep the source while any error is retained.
        .prepare(`SELECT raw.id FROM raw_smdr_records raw
                  WHERE raw.parse_status IN ('parsed', 'quarantined', 'dismissed', 'superseded')
                    AND substr(replace(raw.received_at, 'T', ' '), 1, 19) < ?
                    AND NOT EXISTS (
                      SELECT 1 FROM smdr_parse_errors
                      WHERE raw_record_id = raw.id AND COALESCE((${expiredError}), 0) = 0
                    )`)
        .all(cutoff, eventCutoff) as Array<{ id: number }>
    ).map((r) => r.id).filter(id => !protectedRecords.has(id));

    // If SQLite committed but the acknowledgement failed, this row is the
    // proof that replay must not post a second leg.
    if (rawRecordIds.length) {
      const entries = listUncommittedSpoolEntries();
      const pending = new Set<number>();
      for (let i = 0; i < entries.length; i += SQLITE_CHUNK_SIZE) {
        const chunk = entries.slice(i, i + SQLITE_CHUNK_SIZE);
        const matches = db.prepare(`SELECT id FROM raw_smdr_records
          WHERE spool_entry_id IS NOT NULL AND (pbx_id, spool_entry_id) IN (VALUES ${chunk.map(() => '(?, ?)').join(',')})`)
          .pluck().all(...chunk.flatMap(entry => [entry.pbxId, entry.entryId])) as number[];
        for (const id of matches) pending.add(id);
      }
      if (pending.size) rawRecordIds = rawRecordIds.filter((id) => !pending.has(id));
    }
  }

  let logicalCallIds: number[] = [];
  let skippedOpenPeriodCalls = 0;
  if (policy.callRecordsDays > 0) {
    const cutoff = cutoffSqlTimestamp(policy.callRecordsDays, now);
    logicalCallIds = (
      db
        .prepare(
          `SELECT lc.id
           FROM logical_calls lc
           WHERE substr(replace(lc.started_at, 'T', ' '), 1, 19) < ?
             AND NOT EXISTS (
               SELECT 1 FROM billing_periods bp
               WHERE bp.status = 'open'
                 AND (
                   bp.id = lc.billing_period_id
                   OR (substr(lc.started_at, 1, 10) >= bp.start_date AND substr(lc.started_at, 1, 10) <= bp.end_date)
                 )
             )`
        )
        .all(cutoff) as Array<{ id: number }>
    ).map((r) => r.id);

    skippedOpenPeriodCalls = (
      db
        .prepare(
          `SELECT COUNT(*) as c
           FROM logical_calls lc
           WHERE substr(replace(lc.started_at, 'T', ' '), 1, 19) < ?
             AND EXISTS (
               SELECT 1 FROM billing_periods bp
               WHERE bp.status = 'open'
                 AND (
                   bp.id = lc.billing_period_id
                   OR (substr(lc.started_at, 1, 10) >= bp.start_date AND substr(lc.started_at, 1, 10) <= bp.end_date)
                 )
             )`
        )
        .get(cutoff) as { c: number }
    ).c;
  }

  const callLegIds = [
    ...selectByForeignColumn<{ id: number }>('call_legs', 'logical_call_id', logicalCallIds, 'id'),
    ...selectByForeignColumn<{ id: number }>('call_legs', 'raw_record_id', rawRecordIds, 'id', 'logical_call_id IS NULL'),
  ].map((leg) => leg.id);

  // Deleting a call cascades to every charge, including earlier ratings.
  const callChargeIds = selectByForeignColumn<{ id: number }>(
    'call_charges', 'logical_call_id', logicalCallIds, 'id'
  ).map((row) => row.id);

  let parseErrorIds: number[] = [];
  let pbxEventIds: number[] = [];
  let acknowledgedAlertIds: number[] = [];
  if (eventCutoff) {
    const cutoff = eventCutoff;
    parseErrorIds = (
      db
        .prepare(
          `SELECT id FROM smdr_parse_errors WHERE ${expiredError}`
        )
        .all(cutoff) as Array<{ id: number }>
    ).map((r) => r.id).filter(id => !protectedErrors.has(id));

    pbxEventIds = (
      db
        .prepare("SELECT id FROM pbx_connection_events WHERE substr(replace(occurred_at, 'T', ' '), 1, 19) < ?")
        .all(cutoff) as Array<{ id: number }>
    ).map((r) => r.id);

    acknowledgedAlertIds = (
      db
        .prepare(
          "SELECT id FROM alert_events WHERE acknowledged = 1 AND substr(replace(COALESCE(acknowledged_at, created_at), 'T', ' '), 1, 19) < ?"
        )
        .all(cutoff) as Array<{ id: number }>
    ).map((r) => r.id);
  }

  let auditLogIds: number[] = [];
  if (policy.auditLogsDays > 0) {
    const cutoff = cutoffSqlTimestamp(policy.auditLogsDays, now);
    auditLogIds = (
      db
        .prepare("SELECT id FROM audit_logs WHERE substr(replace(created_at, 'T', ' '), 1, 19) < ?")
        .all(cutoff) as Array<{ id: number }>
    ).map((r) => r.id);
  }

  const backupsToPrune = listBackupsToPrune(policy.backupRetentionCount);

  return {
    rawRecordIds,
    callLegIds,
    callChargeIds,
    logicalCallIds,
    skippedOpenPeriodCalls,
    parseErrorIds,
    pbxEventIds,
    acknowledgedAlertIds,
    auditLogIds,
    backupsToPrune,
  };
}

function databaseRowCount(eligible: EligibleRetentionIds) {
  return eligible.rawRecordIds.length + eligible.logicalCallIds.length + eligible.callLegIds.length +
    eligible.callChargeIds.length + eligible.parseErrorIds.length + eligible.pbxEventIds.length +
    eligible.acknowledgedAlertIds.length + eligible.auditLogIds.length;
}

// Updating run history does not change the schedule an administrator edited.
export function retentionPolicyRevision({ lastRunAt, lastRunSummary, ...settings }: DataRetentionPolicy) {
  return snapshotRevision(settings);
}

export class RetentionPreviewChanged extends Error {
  constructor() {
    super('The retention policy or eligible records have changed. Review a fresh preview before confirming.');
  }
}

// Counts alone cannot distinguish a changed selection of the same size.
// Compare the normalized policy and deletion targets without exposing row IDs.
function retentionPreviewId(
  saved: DataRetentionPolicy,
  policy: DataRetentionPolicy,
  eligible: EligibleRetentionIds,
  spool: ReturnType<typeof listExpiredCommittedSpoolSegments>
): string {
  const hash = createHash('sha256').update(retentionPolicyRevision(saved)).update(JSON.stringify(policy));
  for (const [key, values] of Object.entries(eligible)) {
    hash.update(key).update(JSON.stringify(values));
  }
  return hash.update(JSON.stringify(spool.segments)).digest('hex');
}

export function previewDataRetention(
  policyOverride?: Partial<DataRetentionPolicy>,
  now = Date.now()
): DataRetentionPreview {
  const base = getDataRetentionPolicy();
  const policy = policyOverride ? normalizeRetentionPolicy(policyOverride, base) : base;
  const eligible = collectEligibleIds(policy, now);
  const expiredSpool = listExpiredCommittedSpoolSegments(policy.spoolRetentionDays, now);
  return {
    previewId: retentionPreviewId(base, policy, eligible, expiredSpool),
    checkedAt: new Date(now).toISOString(),
    policy,
    counts: {
      rawRecords: eligible.rawRecordIds.length,
      callLegs: eligible.callLegIds.length,
      callCharges: eligible.callChargeIds.length,
      callRecords: eligible.logicalCallIds.length,
      skippedOpenPeriodCalls: eligible.skippedOpenPeriodCalls,
      parseErrors: eligible.parseErrorIds.length,
      pbxEvents: eligible.pbxEventIds.length,
      acknowledgedAlerts: eligible.acknowledgedAlertIds.length,
      auditLogs: eligible.auditLogIds.length,
      backupsToPrune: eligible.backupsToPrune.length,
      spoolSegmentsToPrune: expiredSpool.segments.length,
      spoolBytesToPrune: expiredSpool.totalBytes,
    },
    totalDatabaseRows: databaseRowCount(eligible),
  };
}

const SQLITE_CHUNK_SIZE = 400;
const ARCHIVE_BUFFER_BYTES = 256 * 1024;

function* iterateRowsByIds(table: string, ids: number[]): Generator<unknown[]> {
  for (let i = 0; i < ids.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + SQLITE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    yield db.prepare(`SELECT * FROM ${table} WHERE id IN (${placeholders})`).all(...chunk);
  }
}

function* iterateByForeignColumn<T = unknown>(
  table: string, column: string, fkIds: number[], projection = '*', condition = '1=1'
): Generator<T[]> {
  for (let i = 0; i < fkIds.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = fkIds.slice(i, i + SQLITE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    yield db.prepare(`SELECT ${projection} FROM ${table} WHERE ${column} IN (${placeholders}) AND ${condition}`).all(...chunk) as T[];
  }
}

function selectByForeignColumn<T = unknown>(
  table: string, column: string, fkIds: number[], projection = '*', condition = '1=1'
): T[] {
  const rows: T[] = [];
  for (const chunk of iterateByForeignColumn<T>(table, column, fkIds, projection, condition)) {
    rows.push(...chunk);
  }
  return rows;
}

// Writes a valid RFC 1952 multi-member gzip JSON archive using bounded chunks so
// large retention runs never materialize the entire JSON string or gzip buffer in RAM.
function writeArchiveGzipChunked(
  tmpPath: string,
  meta: {
    archivedAt: string;
    triggeredBy: string;
    policy: DataRetentionPolicy;
    counts: Record<string, number>;
  },
  tables: Array<[string, () => Generator<unknown[]>]>
): void {
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  let pending = '';
  const flush = (force = false) => {
    if (!pending || (!force && pending.length < ARCHIVE_BUFFER_BYTES)) return;
    const gzChunk = zlib.gzipSync(Buffer.from(pending, 'utf8'));
    fs.writeSync(fd, gzChunk);
    pending = '';
  };
  const write = (text: string) => {
    pending += text;
    if (pending.length >= ARCHIVE_BUFFER_BYTES) flush(true);
  };
  try {
    write(
      `{"format":${JSON.stringify('smdr-insight-archive-v1')}` +
      `,"archivedAt":${JSON.stringify(meta.archivedAt)}` +
      `,"triggeredBy":${JSON.stringify(meta.triggeredBy)}` +
      `,"policy":${JSON.stringify(meta.policy)}` +
      `,"counts":${JSON.stringify(meta.counts)}` +
      `,"tables":{`
    );
    tables.forEach(([tableName, nextChunks], tableIdx) => {
      if (tableIdx > 0) write(',');
      write(`${JSON.stringify(tableName)}:[`);
      let firstRow = true;
      for (const chunk of nextChunks()) {
        for (const row of chunk) {
          write(firstRow ? JSON.stringify(row) : `,${JSON.stringify(row)}`);
          firstRow = false;
        }
      }
      write(']');
    });
    write('}}');
    flush(true);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function deleteRowsByIds(table: string, ids: number[]) {
  let totalChanges = 0;
  for (let i = 0; i < ids.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + SQLITE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const res = db.prepare(`DELETE FROM ${table} WHERE id IN (${placeholders})`).run(...chunk);
    totalChanges += res.changes;
  }
  if (totalChanges !== ids.length) throw new RetentionPreviewChanged();
}

// The acknowledgment file may be lost after the raw record expires. Save
// the ID in the same transaction as deletion, then discard it once the
// capture is no longer present on disk, regardless of segment rotation.
function rememberRetiredCaptures(ids: number[]) {
  for (let i = 0; i < ids.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + SQLITE_CHUNK_SIZE);
    db.prepare(`INSERT OR IGNORE INTO retired_spool_entries (pbx_id, spool_entry_id)
      SELECT pbx_id, spool_entry_id FROM raw_smdr_records
      WHERE spool_entry_id IS NOT NULL AND id IN (${chunk.map(() => '?').join(',')})`).run(...chunk);
  }
}

function forgetRemovedCaptures() {
  const expired = new Map<number, Set<string>>();
  for (const row of db.prepare('SELECT pbx_id, spool_entry_id FROM retired_spool_entries').iterate() as
      Iterable<{ pbx_id: number; spool_entry_id: string }>) {
    const ids = expired.get(row.pbx_id) ?? new Set<string>();
    ids.add(row.spool_entry_id);
    expired.set(row.pbx_id, ids);
  }
  if (!expired.size) return;
  for (const segment of listSpoolSegments()) {
    const ids = expired.get(segment.pbxId);
    if (!ids?.size) continue;
    for (const entry of readSpoolSegment(segment)) ids.delete(entry.id);
  }
  const remove = db.prepare('DELETE FROM retired_spool_entries WHERE pbx_id = ? AND spool_entry_id = ?');
  db.transaction(() => {
    for (const [pbxId, ids] of expired) {
      for (const id of ids) remove.run(pbxId, id);
    }
  }).immediate();
}

let retentionRunInProgress = false;

export function runDataRetention(options?: {
  previewId?: string;
  triggeredBy?: string;
  policyOverride?: Partial<DataRetentionPolicy>;
  now?: number;
}): DataRetentionRunResult {
  if (isDatabaseRestoreInProgress()) {
    throw new Error('Cannot run data retention while a database restore is in progress.');
  }
  if (retentionRunInProgress) {
    throw new Error('A data retention and archival job is already running.');
  }
  retentionRunInProgress = true;
  try {
    const now = options?.now ?? Date.now();
    const executedAt = new Date(now).toISOString();
    const actor = options?.triggeredBy || 'scheduler';
    const dataVersion = db.pragma('data_version', { simple: true });
    const currentPolicy = getDataRetentionPolicy();
    const policy = options?.policyOverride
      ? normalizeRetentionPolicy(options.policyOverride, currentPolicy)
      : currentPolicy;

    const eligible = collectEligibleIds(policy, now);
    const spool = listExpiredCommittedSpoolSegments(policy.spoolRetentionDays, now);
    if (options?.previewId !== undefined) {
      if (retentionPreviewId(currentPolicy, policy, eligible, spool) !== options.previewId) {
        throw new RetentionPreviewChanged();
      }
    }
    const totalRows = databaseRowCount(eligible);

    let archiveFileName: string | null = null;
    let archiveSizeBytes = 0;

    if (policy.archiveBeforePurge && totalRows > 0) {
      fs.mkdirSync(ARCHIVES_DIR, { recursive: true, mode: 0o700 });
      const stamp = executedAt.replace(/[:.]/g, '-');
      archiveFileName = `smdr-archive-${stamp}-${randomUUID()}.json.gz`;
      const destPath = path.resolve(ARCHIVES_DIR, archiveFileName);
      if (!destPath.startsWith(ARCHIVES_DIR + path.sep)) {
        throw new Error('Invalid archive destination path');
      }

      const tmpPath = `${destPath}.tmp`;
      try {
        writeArchiveGzipChunked(
          tmpPath,
          {
            archivedAt: executedAt,
            triggeredBy: actor,
            policy,
            counts: {
              rawRecords: eligible.rawRecordIds.length,
              callLegs: eligible.callLegIds.length,
              callRecords: eligible.logicalCallIds.length,
              callCharges: eligible.callChargeIds.length,
              parseErrors: eligible.parseErrorIds.length,
              pbxEvents: eligible.pbxEventIds.length,
              acknowledgedAlerts: eligible.acknowledgedAlertIds.length,
              auditLogs: eligible.auditLogIds.length,
            },
          },
          [
            ['raw_smdr_records', () => iterateRowsByIds('raw_smdr_records', eligible.rawRecordIds)],
            ['call_legs', () => iterateRowsByIds('call_legs', eligible.callLegIds)],
            ['logical_calls', () => iterateRowsByIds('logical_calls', eligible.logicalCallIds)],
            ['call_charges', () => iterateRowsByIds('call_charges', eligible.callChargeIds)],
            ['smdr_parse_errors', () => iterateRowsByIds('smdr_parse_errors', eligible.parseErrorIds)],
            ['linked_smdr_parse_errors', () => iterateByForeignColumn('smdr_parse_errors', 'raw_record_id', eligible.rawRecordIds)],
            ['pbx_connection_events', () => iterateRowsByIds('pbx_connection_events', eligible.pbxEventIds)],
            ['alert_events', () => iterateRowsByIds('alert_events', eligible.acknowledgedAlertIds)],
            ['audit_logs', () => iterateRowsByIds('audit_logs', eligible.auditLogIds)],
          ]
        );
        fs.renameSync(tmpPath, destPath);
        archiveSizeBytes = fs.statSync(destPath).size;
        if (archiveSizeBytes === 0) {
          throw new Error('Archive file verification failed (empty output).');
        }
      } catch (err) {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // Ignore temp cleanup error
        }
        throw err;
      }
    }

    const needsCleanup = eligible.backupsToPrune.length > 0 || spool.segments.length > 0;
    const databaseSummary = totalRows === 0
      ? 'No database rows met the retention cutoff.'
      : `Purged ${eligible.rawRecordIds.length} raw SMDR, ${eligible.callLegIds.length} legs, ${eligible.logicalCallIds.length} calls, ${eligible.callChargeIds.length} charges, ${eligible.parseErrorIds.length} errors, ${eligible.pbxEventIds.length} events, ${eligible.acknowledgedAlertIds.length} alerts, ${eligible.auditLogIds.length} audit rows.` +
        (archiveFileName ? ` Archived to ${archiveFileName}.` : '');
    let summary = databaseSummary + (needsCleanup
      ? ` File cleanup pending for ${eligible.backupsToPrune.length} backup(s) and ${spool.segments.length} spool segment(s).`
      : '');

    // Files cannot participate in a SQLite rollback. Record the committed
    // database outcome before removing a single backup or spool segment.
    try {
      db.transaction(() => {
        // Another connection may have committed while the archive was being written.
        if (db.pragma('data_version', { simple: true }) !== dataVersion) throw new RetentionPreviewChanged();
        deleteRowsByIds('smdr_parse_errors', eligible.parseErrorIds);
        deleteRowsByIds('pbx_connection_events', eligible.pbxEventIds);
        deleteRowsByIds('alert_events', eligible.acknowledgedAlertIds);
        deleteRowsByIds('call_legs', eligible.callLegIds);
        rememberRetiredCaptures(eligible.rawRecordIds);
        deleteRowsByIds('raw_smdr_records', eligible.rawRecordIds);
        deleteRowsByIds('logical_calls', eligible.logicalCallIds);
        deleteRowsByIds('audit_logs', eligible.auditLogIds);
        saveDataRetentionPolicy({ lastRunAt: executedAt, lastRunSummary: summary });
        logAudit(actor, 'RUN_DATA_RETENTION', 'system_settings', SETTINGS_KEY, summary);
      }).immediate();
    } catch (err) {
      if (archiveFileName) {
        try {
          fs.rmSync(path.join(ARCHIVES_DIR, archiveFileName), { force: true });
        } catch (cleanupError) {
          console.error('[Retention] Could not remove unused archive', cleanupError);
        }
      }
      throw err;
    }

    let backupsPruned = 0;
    let spoolSegmentsPruned = 0;
    let spoolBytesPruned = 0;
    let warning: string | undefined;
    try {
      for (const { fullPath: backupPath, size, mtimeMs, ino } of eligible.backupsToPrune) {
        if (!backupPath.startsWith(BACKUPS_DIR + path.sep)) continue;
        const stat = fs.lstatSync(backupPath, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.ino === ino && stat.mtimeMs === mtimeMs && stat.size === size) {
          fs.rmSync(backupPath);
          backupsPruned++;
        }
      }
      if (spool.segments.length) {
        pruneExpiredCommittedSpoolSegments(policy.spoolRetentionDays, now, spool.segments, size => {
          spoolSegmentsPruned++;
          spoolBytesPruned += size;
        });
      }
      forgetRemovedCaptures();
      if (backupsPruned !== eligible.backupsToPrune.length || spoolSegmentsPruned !== spool.segments.length) {
        warning = 'Some files changed during cleanup. Review a fresh preview before retrying.';
      }
    } catch (err) {
      console.error('[Retention] File cleanup incomplete', err);
      warning = 'File cleanup was incomplete. Check storage and permissions before previewing again.';
    }
    if (needsCleanup || warning) {
      summary = databaseSummary + ` Pruned ${backupsPruned} backup(s) and ${spoolSegmentsPruned} spool segment(s).` +
        (warning ? ' ' + warning : '');
      try {
        db.transaction(() => {
          saveDataRetentionPolicy({ lastRunSummary: summary });
          logAudit(actor, 'RETENTION_FILE_CLEANUP', 'system_settings', SETTINGS_KEY, summary);
        }).immediate();
      } catch (err) {
        console.error('[Retention] Could not record cleanup outcome', err);
        warning = 'Cleanup status could not be recorded. Verify the remaining files before retrying.';
      }
    }

    return {
      executedAt,
      archiveFileName,
      archiveSizeBytes,
      purged: {
        rawRecords: eligible.rawRecordIds.length,
        callLegs: eligible.callLegIds.length,
        callCharges: eligible.callChargeIds.length,
        callRecords: eligible.logicalCallIds.length,
        parseErrors: eligible.parseErrorIds.length,
        pbxEvents: eligible.pbxEventIds.length,
        acknowledgedAlerts: eligible.acknowledgedAlertIds.length,
        auditLogs: eligible.auditLogIds.length,
        backupsPruned,
        spoolSegmentsPruned,
        spoolBytesPruned,
      },
      skippedOpenPeriodCalls: eligible.skippedOpenPeriodCalls,
      summary,
      warning,
    };
  } finally {
    retentionRunInProgress = false;
  }
}

let retentionTimer: ReturnType<typeof setInterval> | null = null;
let retentionInitialTimer: ReturnType<typeof setTimeout> | null = null;

export function startRetentionScheduler(): void {
  if (retentionTimer) return;
  const checkAndRun = () => {
    if (isDatabaseRestoreInProgress()) return;
    try {
      const policy = getDataRetentionPolicy();
      if (!policy.enabled) return;
      if (policy.lastRunAt) {
        const lastMs = Date.parse(policy.lastRunAt);
        if (Number.isFinite(lastMs) && Date.now() - lastMs < 24 * 60 * 60 * 1000) {
          return;
        }
      }
      runDataRetention({ triggeredBy: 'scheduler' });
    } catch (err) {
      console.error('[Retention] Scheduled archival run failed:', err instanceof Error ? err.message : String(err));
    }
  };

  // Run initial check 60s after boot, then hourly
  retentionInitialTimer = setTimeout(checkAndRun, 60_000);
  retentionInitialTimer.unref();
  retentionTimer = setInterval(checkAndRun, 60 * 60 * 1000);
  retentionTimer.unref();
}

export function stopRetentionScheduler(): void {
  if (retentionInitialTimer) {
    clearTimeout(retentionInitialTimer);
    retentionInitialTimer = null;
  }
  if (retentionTimer) {
    clearInterval(retentionTimer);
    retentionTimer = null;
  }
}
