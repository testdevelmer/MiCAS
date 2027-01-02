import { callExtExpr, callIsOpenSql } from './call-attribution.ts';
import { alertDestinationSql } from './alert-rules.ts';
import crypto from 'crypto';
import { snapshotRevision } from './revision.ts';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = process.env.SMDR_DATA_DIR
  ? path.resolve(process.env.SMDR_DATA_DIR)
  : path.resolve(process.cwd(), 'data');

export const SPOOL_DIR = path.join(DATA_DIR, 'spool');
export const IMPORTS_DIR = path.join(DATA_DIR, 'imports');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const REPORTS_DIR = path.join(DATA_DIR, 'reports');
export const ARCHIVES_DIR = path.join(DATA_DIR, 'archives');
export const DB_PATH = path.join(DATA_DIR, 'smdr-insight.db');

const PRIVATE_DIRS = new Set([SPOOL_DIR, IMPORTS_DIR, BACKUPS_DIR, REPORTS_DIR, ARCHIVES_DIR]);

for (const dir of [DATA_DIR, SPOOL_DIR, IMPORTS_DIR, BACKUPS_DIR, REPORTS_DIR, ARCHIVES_DIR]) {
  fs.mkdirSync(dir, PRIVATE_DIRS.has(dir) ? { recursive: true, mode: 0o700 } : { recursive: true });
}

function chmodOwnerOnly(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) return false;
    if ((stat.mode & 0o777) !== 0o600) {
      fs.chmodSync(filePath, 0o600);
      return true;
    }
  } catch {
    // Non-fatal on restricted or read-only mounts
  }
  return false;
}

const BACKUP_DATA_FILE_RE = /\.(?:db|db\.enc|db-wal|db-shm|db-journal|sqlite|sqlite3|tar\.gz)$/i;
const ARCHIVE_DATA_FILE_RE = /\.(?:json\.gz|json)$/i;

/**
 * Tightens permissions on private data subdirectories (0o700) and sensitive
 * database, backup, and archive files (0o600). Skips symlinks and unrelated
 * files; non-fatal on read-only or restricted mounts.
 */
export function hardenDataStoragePermissions(options?: {
  backupsDir?: string;
  archivesDir?: string;
  importsDir?: string;
  dbPath?: string;
}): { dirsHardened: number; filesHardened: number; errors: number } {
  const backupsDir = options?.backupsDir ?? BACKUPS_DIR;
  const archivesDir = options?.archivesDir ?? ARCHIVES_DIR;
  const importsDir = options?.importsDir ?? IMPORTS_DIR;
  const dbPath = options?.dbPath ?? DB_PATH;
  let dirsHardened = 0;
  let filesHardened = 0;
  let errors = 0;

  const hardenDirAndFiles = (dir: string, filePattern: RegExp | null) => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const dirStat = fs.lstatSync(dir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
        errors += 1;
        return;
      }
      if ((dirStat.mode & 0o777) !== 0o700) {
        fs.chmodSync(dir, 0o700);
        dirsHardened += 1;
      }
    } catch (err) {
      errors += 1;
      console.warn('[DB] Unable to tighten storage directory permissions:', err instanceof Error ? err.message : String(err));
      return;
    }

    if (!filePattern) return;
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch (err) {
      errors += 1;
      console.warn('[DB] Unable to read storage directory for permission hardening:', err instanceof Error ? err.message : String(err));
      return;
    }

    for (const name of entries) {
      if (!filePattern.test(name)) continue;
      const fullPath = path.resolve(dir, name);
      if (!fullPath.startsWith(path.resolve(dir) + path.sep)) continue;
      try {
        const stat = fs.lstatSync(fullPath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        if ((stat.mode & 0o777) !== 0o600) {
          fs.chmodSync(fullPath, 0o600);
          filesHardened += 1;
        }
      } catch (err) {
        errors += 1;
        console.warn('[DB] Unable to tighten storage file permissions:', err instanceof Error ? err.message : String(err));
      }
    }
  };

  hardenDirAndFiles(backupsDir, BACKUP_DATA_FILE_RE);
  hardenDirAndFiles(archivesDir, ARCHIVE_DATA_FILE_RE);
  hardenDirAndFiles(importsDir, null);

  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const filePath = `${dbPath}${suffix}`;
    try {
      const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
      if (!stat || !stat.isFile() || stat.isSymbolicLink()) continue;
      if ((stat.mode & 0o777) !== 0o600) {
        fs.chmodSync(filePath, 0o600);
        filesHardened += 1;
      }
    } catch (err) {
      errors += 1;
      console.warn('[DB] Unable to tighten database file permissions:', err instanceof Error ? err.message : String(err));
    }
  }

  return { dirsHardened, filesHardened, errors };
}

function quarantineCorruptedDatabaseFiles(dbPath: string, backupRootDir: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const quarantineDir = path.join(backupRootDir, `corrupted-${stamp}`);
  fs.mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });

  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const src = `${dbPath}${suffix}`;
    if (fs.existsSync(src)) {
      const dest = path.join(quarantineDir, path.basename(src));
      try {
        fs.renameSync(src, dest);
      } catch {
        fs.copyFileSync(src, dest);
        chmodOwnerOnly(dest);
        fs.rmSync(src, { force: true });
      }
    }
  }
  return quarantineDir;
}

class DatabaseIntegrityError extends Error {}

function configureVerifiedDatabase(targetPath: string): Database.Database {
  const instance = new Database(targetPath);
  try {
    instance.pragma('busy_timeout = 5000');
    const check = instance.pragma('quick_check', { simple: true });
    if (check !== 'ok') {
      throw new DatabaseIntegrityError(`SQLite integrity check returned: ${String(check)}`);
    }
    instance.pragma('journal_mode = WAL');
    instance.pragma('synchronous = NORMAL');
    instance.pragma('wal_autocheckpoint = 100');
    instance.pragma('foreign_keys = ON');
    instance.function('snapshot_revision', { deterministic: true, directOnly: true }, snapshotRevision);
    return instance;
  } catch (err) {
    try {
      instance.close();
    } catch {
      // Ignore close error on malformed handle
    }
    throw err;
  }
}

export function openVerifiedDatabase(
  targetPath: string = DB_PATH,
  backupRootDir: string = BACKUPS_DIR
): Database.Database {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  try {
    return configureVerifiedDatabase(targetPath);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (!(err instanceof DatabaseIntegrityError) && code !== 'SQLITE_NOTADB' && !code?.startsWith('SQLITE_CORRUPT')) {
      throw err;
    }
    const quarantineDir = quarantineCorruptedDatabaseFiles(targetPath, backupRootDir);
    console.error(
      `[DB] Detected corrupted SQLite database (${err instanceof Error ? err.message : String(err)}). Quarantined files to ${quarantineDir} and recreating clean database.`
    );
    return configureVerifiedDatabase(targetPath);
  }
}

export let db = openVerifiedDatabase();

// A replacement database can reuse PBX IDs. Never automatically post a capture
// from another installation or from before an intentional reset.
export let spoolScope: string | undefined;

export function refreshSpoolScope(): void {
  spoolScope = db.prepare("SELECT value FROM system_settings WHERE key = 'spool_scope'").pluck().get() as string;
}

// The raw capture may expire before its correlated call. Keep its immutable
// identifier for provenance while retaining structured legs with the call.
const CALL_LEGS_SCHEMA = `(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      raw_record_id INTEGER NOT NULL UNIQUE,
      logical_call_id INTEGER REFERENCES logical_calls(id) ON DELETE SET NULL,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id),
      parser_profile TEXT NOT NULL,
      record_type TEXT NOT NULL DEFAULT 'call',
      started_at TEXT NOT NULL,
      year_inferred INTEGER NOT NULL DEFAULT 1,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      time_to_answer_sec INTEGER,
      long_call_flag INTEGER NOT NULL DEFAULT 0,
      calling_party TEXT NOT NULL,
      called_party TEXT NOT NULL,
      dialed_digits TEXT,
      trunk_number TEXT,
      completion_status TEXT NOT NULL,
      transfer_flag TEXT,
      third_party TEXT,
      account_code TEXT,
      system_id TEXT,
      ani TEXT,
      dnis TEXT,
      call_identifier TEXT,
      call_sequence_id TEXT,
      associated_call_id TEXT,
      network_oli TEXT,
      calling_location TEXT,
      called_location TEXT,
      parsed_fields_json TEXT NOT NULL,
      diagnostics_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`;

const CALL_LEGS_INDEXES = `CREATE INDEX IF NOT EXISTS idx_call_legs_logical ON call_legs(logical_call_id);
    CREATE INDEX IF NOT EXISTS idx_call_legs_occurrence ON call_legs(pbx_id, trim(started_at));
    CREATE INDEX IF NOT EXISTS idx_call_legs_callid ON call_legs(call_identifier);
    CREATE INDEX IF NOT EXISTS idx_call_legs_associated_callid ON call_legs(associated_call_id);`;

// Keep the lookup expression identical to the index. Legacy jobs may contain invalid JSON.
export const REPORT_JOB_DEPARTMENT_SQL =
  "CASE WHEN json_valid(filters_json) THEN json_extract(filters_json, '$.departmentId') END";

export function initSchema(): void {
  initializeSchema(db);
  refreshSpoolScope();
}

function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS enterprises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'PHP',
      timezone TEXT NOT NULL DEFAULT 'Asia/Manila',
      commissioned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      enterprise_id INTEGER NOT NULL REFERENCES enterprises(id),
      name TEXT NOT NULL,
      site_code TEXT NOT NULL UNIQUE,
      home_area_code TEXT NOT NULL DEFAULT '02',
      timezone TEXT NOT NULL DEFAULT 'Asia/Manila',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pbx_systems (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER NOT NULL REFERENCES sites(id),
      name TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      smdr_port INTEGER NOT NULL DEFAULT 1752,
      system_id TEXT NOT NULL,
      software_version TEXT NOT NULL DEFAULT '10.6',
      parser_profile TEXT NOT NULL DEFAULT 'auto',
      connection_mode TEXT NOT NULL DEFAULT 'tcp_client',
      collection_enabled INTEGER NOT NULL DEFAULT 1,
      home_area_code TEXT NOT NULL DEFAULT '02',
      trunk_access_code TEXT NOT NULL DEFAULT '9',
      digit_input_mode TEXT NOT NULL DEFAULT 'smdr',
      default_tariff_plan_id INTEGER,
      initial_reconnect_sec INTEGER NOT NULL DEFAULT 5,
      max_reconnect_sec INTEGER NOT NULL DEFAULT 60,
      status TEXT NOT NULL DEFAULT 'disconnected',
      last_record_at TEXT,
      last_connected_at TEXT,
      records_received INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      smdr_options_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pbx_connection_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_pbx_events_occurred ON pbx_connection_events(occurred_at);

    CREATE TABLE IF NOT EXISTS parser_profiles (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      record_length INTEGER NOT NULL,
      description TEXT NOT NULL,
      config_requirements TEXT NOT NULL,
      fields_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS raw_smdr_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
      received_at TEXT NOT NULL DEFAULT (datetime('now')),
      source_type TEXT NOT NULL DEFAULT 'tcp',
      source_file TEXT,
      source_checksum TEXT,
      content_fingerprint TEXT,
      resolved_dates_signature TEXT,
      spool_entry_id TEXT,
      import_year INTEGER,
      import_start_date TEXT,
      import_end_date TEXT,
      import_batch_id TEXT,
      source_line INTEGER,
      raw_text TEXT NOT NULL,
      record_length INTEGER NOT NULL,
      detected_profile TEXT,
      parse_status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_pbx_received ON raw_smdr_records(pbx_id, received_at);
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_status ON raw_smdr_records(parse_status);
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_source ON raw_smdr_records(source_type, id);
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_pbx_source ON raw_smdr_records(pbx_id, source_type, id);
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_pbx_checksum ON raw_smdr_records(pbx_id, source_checksum);

    -- Retain just the capture identity while a replayable disk copy can
    -- outlive its raw data. No phone numbers or record contents are kept here.
    CREATE TABLE IF NOT EXISTS retired_spool_entries (
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
      spool_entry_id TEXT NOT NULL,
      PRIMARY KEY (pbx_id, spool_entry_id)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS smdr_parse_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      raw_record_id INTEGER NOT NULL REFERENCES raw_smdr_records(id) ON DELETE CASCADE,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
      error_code TEXT NOT NULL,
      error_message TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      record_length INTEGER NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolved_at TEXT,
      resolution_status TEXT,
      superseded_by_raw_record_id INTEGER REFERENCES raw_smdr_records(id) ON DELETE SET NULL,
      superseded_by_logical_call_id INTEGER REFERENCES logical_calls(id) ON DELETE SET NULL,
      resolution_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_smdr_review_order ON smdr_parse_errors(resolved, id DESC);
    CREATE INDEX IF NOT EXISTS idx_smdr_parse_errors_raw ON smdr_parse_errors(raw_record_id, resolved, id);

    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER REFERENCES sites(id),
      name TEXT NOT NULL,
      division TEXT NOT NULL DEFAULT 'Operations',
      manager_name TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cost_centers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      department_id INTEGER REFERENCES departments(id)
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT,
      department_id INTEGER REFERENCES departments(id),
      cost_center_id INTEGER REFERENCES cost_centers(id),
      site_id INTEGER REFERENCES sites(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS extensions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
      extension_number TEXT NOT NULL,
      label TEXT,
      extension_type TEXT NOT NULL DEFAULT 'station',
      UNIQUE(pbx_id, extension_number)
    );

    CREATE TABLE IF NOT EXISTS extension_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      extension_id INTEGER NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      effective_from TEXT NOT NULL,
      effective_to TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ext_assign_dates ON extension_assignments(extension_id, effective_from, effective_to);
    CREATE INDEX IF NOT EXISTS idx_employee_assignments ON extension_assignments(employee_id, effective_from, effective_to);

    CREATE TABLE IF NOT EXISTS tariff_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      currency TEXT NOT NULL DEFAULT 'PHP',
      is_default INTEGER NOT NULL DEFAULT 0,
      local_calls_free INTEGER NOT NULL DEFAULT 1,
      tax_percent INTEGER NOT NULL DEFAULT 12,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS trunk_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
      group_code TEXT NOT NULL,
      name TEXT NOT NULL,
      trunk_type TEXT NOT NULL DEFAULT 'public',
      tariff_plan_id INTEGER REFERENCES tariff_plans(id),
      sip_host TEXT NOT NULL DEFAULT '',
      pilot_did TEXT NOT NULL DEFAULT '',
      channel_count INTEGER NOT NULL DEFAULT 30,
      transport TEXT NOT NULL DEFAULT 'UDP',
      notes TEXT NOT NULL DEFAULT '',
      UNIQUE(pbx_id, group_code)
    );

    CREATE TABLE IF NOT EXISTS trunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
      trunk_group_id INTEGER REFERENCES trunk_groups(id),
      trunk_identifier TEXT NOT NULL,
      description TEXT,
      UNIQUE(pbx_id, trunk_identifier)
    );

    CREATE TABLE IF NOT EXISTS account_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      cost_center_id INTEGER REFERENCES cost_centers(id),
      billable INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS idx_account_codes_normalized ON account_codes(LOWER(TRIM(code)));

    CREATE TABLE IF NOT EXISTS area_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      country TEXT NOT NULL DEFAULT 'Philippines',
      country_code TEXT NOT NULL DEFAULT '63',
      area_code TEXT NOT NULL,
      area_name TEXT NOT NULL,
      region TEXT NOT NULL,
      subscriber_length INTEGER NOT NULL,
      verified INTEGER NOT NULL DEFAULT 1,
      source_reference TEXT NOT NULL DEFAULT 'NTC Numbering Plan',
      status TEXT NOT NULL DEFAULT 'active',
      UNIQUE(country_code, area_code)
    );

    CREATE TABLE IF NOT EXISTS rate_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tariff_plan_id INTEGER NOT NULL REFERENCES tariff_plans(id) ON DELETE CASCADE,
      version_name TEXT NOT NULL,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS digit_patterns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rate_version_id INTEGER NOT NULL REFERENCES rate_versions(id) ON DELETE CASCADE,
      rate_name TEXT NOT NULL,
      call_type TEXT NOT NULL,
      pattern TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 10,
      initial_charge_centavos INTEGER NOT NULL,
      initial_interval_sec INTEGER NOT NULL DEFAULT 60,
      subsequent_charge_centavos INTEGER NOT NULL,
      subsequent_interval_sec INTEGER NOT NULL DEFAULT 60,
      subscriber_markup_pct INTEGER NOT NULL DEFAULT 15,
      min_duration_sec INTEGER NOT NULL DEFAULT 0,
      connection_fee_centavos INTEGER NOT NULL DEFAULT 0,
      rounding_mode TEXT NOT NULL DEFAULT 'ceil',
      time_band TEXT NOT NULL DEFAULT 'all',
      tax_percent INTEGER NOT NULL DEFAULT 12,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS billing_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_code TEXT NOT NULL UNIQUE,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      locked_at TEXT,
      locked_by TEXT
    );

    CREATE TABLE IF NOT EXISTS logical_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      correlation_key TEXT NOT NULL UNIQUE,
      pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id),
      site_id INTEGER NOT NULL REFERENCES sites(id),
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      total_duration_sec INTEGER NOT NULL DEFAULT 0,
      billable_duration_sec INTEGER NOT NULL DEFAULT 0,
      time_to_answer_sec INTEGER,
      direction TEXT NOT NULL,
      destination_type TEXT NOT NULL,
      outcome TEXT NOT NULL,
      billing_status TEXT NOT NULL,
      calling_party TEXT NOT NULL,
      called_party TEXT NOT NULL,
      dialed_digits TEXT,
      normalized_number TEXT,
      classification_reason TEXT,
      extension_number TEXT,
      employee_id INTEGER REFERENCES employees(id),
      department_id INTEGER REFERENCES departments(id),
      cost_center_id INTEGER REFERENCES cost_centers(id),
      trunk_identifier TEXT,
      trunk_group_id INTEGER REFERENCES trunk_groups(id),
      account_code TEXT,
      ani TEXT,
      dnis TEXT,
      call_identifier TEXT,
      associated_call_id TEXT,
      leg_count INTEGER NOT NULL DEFAULT 1,
      has_transfer INTEGER NOT NULL DEFAULT 0,
      has_conference INTEGER NOT NULL DEFAULT 0,
      base_cost_centavos INTEGER NOT NULL DEFAULT 0,
      subscriber_charge_centavos INTEGER NOT NULL DEFAULT 0,
      tax_centavos INTEGER NOT NULL DEFAULT 0,
      billing_period_id INTEGER REFERENCES billing_periods(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_logical_calls_started ON logical_calls(started_at);
    CREATE INDEX IF NOT EXISTS idx_logical_calls_period_start ON logical_calls(billing_period_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_logical_calls_ext ON logical_calls(extension_number);
    CREATE INDEX IF NOT EXISTS idx_logical_calls_dir ON logical_calls(direction, destination_type);
    CREATE INDEX IF NOT EXISTS idx_logical_calls_callid ON logical_calls(call_identifier);
    CREATE INDEX IF NOT EXISTS idx_logical_calls_assoc ON logical_calls(associated_call_id);

    CREATE TABLE IF NOT EXISTS call_legs ${CALL_LEGS_SCHEMA}
    ${CALL_LEGS_INDEXES}

    CREATE TABLE IF NOT EXISTS call_charges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      logical_call_id INTEGER NOT NULL REFERENCES logical_calls(id) ON DELETE CASCADE,
      tariff_plan_id INTEGER REFERENCES tariff_plans(id),
      rate_version_id INTEGER REFERENCES rate_versions(id),
      digit_pattern_id INTEGER REFERENCES digit_patterns(id),
      base_cost_centavos INTEGER NOT NULL DEFAULT 0,
      subscriber_charge_centavos INTEGER NOT NULL DEFAULT 0,
      tax_centavos INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'PHP',
      trace_json TEXT NOT NULL,
      rated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS billing_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      billing_period_id INTEGER NOT NULL REFERENCES billing_periods(id),
      department_id INTEGER REFERENCES departments(id),
      employee_id INTEGER REFERENCES employees(id),
      amount_centavos INTEGER NOT NULL,
      reason TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS report_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      report_type TEXT NOT NULL,
      frequency TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'pdf',
      recipients TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS report_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      report_type TEXT NOT NULL,
      format TEXT NOT NULL,
      filters_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      file_name TEXT,
      row_count INTEGER NOT NULL DEFAULT 0,
      generated_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_report_jobs_department_recent
      ON report_jobs (${REPORT_JOB_DEPARTMENT_SQL}, id DESC);

    CREATE INDEX IF NOT EXISTS idx_pbx_site ON pbx_systems(site_id);

    CREATE TABLE IF NOT EXISTS rerate_receipts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_key TEXT NOT NULL,
      signature TEXT NOT NULL,
      rerated INTEGER NOT NULL,
      override_count INTEGER NOT NULL,
      PRIMARY KEY(user_id, request_key)
    );

    CREATE TABLE IF NOT EXISTS report_export_receipts (
      request_key TEXT PRIMARY KEY,
      signature TEXT NOT NULL,
      job_id INTEGER NOT NULL UNIQUE REFERENCES report_jobs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS saved_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      report_type TEXT NOT NULL,
      filters_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner_id, name COLLATE NOCASE)
    );

    CREATE TABLE IF NOT EXISTS report_schedule_settings (
      schedule_id INTEGER PRIMARY KEY REFERENCES report_schedules(id) ON DELETE CASCADE,
      filters_json TEXT NOT NULL,
      configured INTEGER NOT NULL DEFAULT 1,
      activated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS report_schedule_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule_id INTEGER NOT NULL REFERENCES report_schedules(id) ON DELETE CASCADE,
      run_key TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      job_id INTEGER REFERENCES report_jobs(id) ON DELETE SET NULL,
      delivery_json TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT,
      UNIQUE(schedule_id, run_key)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_report_schedule_running_once
      ON report_schedule_runs (schedule_id) WHERE finished_at IS NULL;

    CREATE TABLE IF NOT EXISTS alert_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      rule_type TEXT NOT NULL,
      threshold_value INTEGER NOT NULL,
      severity TEXT NOT NULL DEFAULT 'warning',
      enabled INTEGER NOT NULL DEFAULT 1,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alert_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_rule_id INTEGER REFERENCES alert_rules(id) ON DELETE SET NULL,
      pbx_id INTEGER REFERENCES pbx_systems(id) ON DELETE SET NULL,
      logical_call_id INTEGER REFERENCES logical_calls(id) ON DELETE SET NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      details TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      acknowledged_by TEXT,
      acknowledged_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_alert_events_call_rule ON alert_events(logical_call_id, alert_rule_id);
    CREATE INDEX IF NOT EXISTS idx_alert_events_feed ON alert_events(acknowledged, id DESC);

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      department_id INTEGER REFERENCES departments(id),
      password_hash TEXT NOT NULL,
      token_version INTEGER NOT NULL DEFAULT 1,
      password_changed_at TEXT,
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      mfa_secret_enc TEXT,
      mfa_pending_secret_enc TEXT,
      mfa_last_step INTEGER,
      mfa_enrolled_at TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user ON user_mfa_recovery_codes(user_id, used_at);

    CREATE TABLE IF NOT EXISTS login_throttle (
      kind TEXT NOT NULL,
      digest TEXT NOT NULL,
      failures TEXT NOT NULL,
      expires_ms INTEGER NOT NULL,
      PRIMARY KEY (kind, digest)
    );
    CREATE INDEX IF NOT EXISTS idx_login_throttle_expiry ON login_throttle(expires_ms);
    CREATE INDEX IF NOT EXISTS idx_login_throttle_kind ON login_throttle(kind);

    CREATE TABLE IF NOT EXISTS session_activity (
      sid TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      last_seen_at_ms INTEGER NOT NULL,
      auth_time_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_session_activity_expiry ON session_activity(expires_at_ms);

    CREATE TABLE IF NOT EXISTS revoked_sessions (
      token_digest TEXT PRIMARY KEY,
      expires_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expiry ON revoked_sessions(expires_at_ms);

    CREATE TABLE IF NOT EXISTS user_appearance (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      settings_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_username ON audit_logs(username);

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS carrier_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      billing_period_id INTEGER NOT NULL REFERENCES billing_periods(id) ON DELETE CASCADE,
      provider_name TEXT NOT NULL,
      invoice_number TEXT NOT NULL,
      invoice_date TEXT,
      source_filename TEXT NOT NULL,
      source_checksum TEXT NOT NULL,
      column_mapping_json TEXT NOT NULL,
      time_tolerance_sec INTEGER NOT NULL DEFAULT 120,
      duration_tolerance_sec INTEGER NOT NULL DEFAULT 10,
      amount_tolerance_centavos INTEGER NOT NULL DEFAULT 50,
      total_lines INTEGER NOT NULL DEFAULT 0,
      skipped_lines INTEGER,
      review_version INTEGER NOT NULL DEFAULT 0,
      matched_count INTEGER NOT NULL DEFAULT 0,
      variance_count INTEGER NOT NULL DEFAULT 0,
      carrier_only_count INTEGER NOT NULL DEFAULT 0,
      smdr_only_count INTEGER NOT NULL DEFAULT 0,
      carrier_total_centavos INTEGER NOT NULL DEFAULT 0,
      smdr_total_centavos INTEGER NOT NULL DEFAULT 0,
      variance_total_centavos INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'reconciled',
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      reconciled_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(billing_period_id, source_checksum)
    );
    CREATE INDEX IF NOT EXISTS idx_carrier_invoices_period ON carrier_invoices(billing_period_id);

    CREATE TABLE IF NOT EXISTS carrier_invoice_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES carrier_invoices(id) ON DELETE CASCADE,
      line_number INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      started_at_ms INTEGER NOT NULL,
      called_number_raw TEXT NOT NULL,
      called_number_norm TEXT NOT NULL,
      calling_number TEXT,
      trunk_identifier TEXT,
      call_type TEXT,
      external_ref TEXT,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      charge_centavos INTEGER NOT NULL DEFAULT 0,
      raw_row_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_carrier_invoice_lines_invoice ON carrier_invoice_lines(invoice_id);

    CREATE TABLE IF NOT EXISTS carrier_reconciliation_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES carrier_invoices(id) ON DELETE CASCADE,
      invoice_line_id INTEGER REFERENCES carrier_invoice_lines(id) ON DELETE CASCADE,
      logical_call_id INTEGER REFERENCES logical_calls(id) ON DELETE SET NULL,
      evidence_revision TEXT,
      match_status TEXT NOT NULL,
      time_delta_sec INTEGER,
      duration_delta_sec INTEGER,
      carrier_charge_centavos INTEGER NOT NULL DEFAULT 0,
      smdr_base_cost_centavos INTEGER NOT NULL DEFAULT 0,
      amount_delta_centavos INTEGER NOT NULL DEFAULT 0,
      match_score REAL,
      match_reason TEXT NOT NULL,
      resolution_status TEXT NOT NULL DEFAULT 'open',
      resolution_note TEXT NOT NULL DEFAULT '',
      resolved_by TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_carrier_recon_items_invoice_status ON carrier_reconciliation_items(invoice_id, match_status, resolution_status);
    CREATE INDEX IF NOT EXISTS idx_carrier_recon_items_call ON carrier_reconciliation_items(logical_call_id);

    CREATE TABLE IF NOT EXISTS notification_webhooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'json',
      events_json TEXT NOT NULL DEFAULT '["alert","collector","report"]',
      signing_secret_enc TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      webhook_id INTEGER REFERENCES notification_webhooks(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL,
      source_id TEXT,
      target TEXT NOT NULL,
      subject TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      attachment_filename TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_error TEXT,
      response_code INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      sent_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_notification_deliveries_source ON notification_deliveries(source_id);
    CREATE INDEX IF NOT EXISTS idx_notification_deliveries_queue ON notification_deliveries(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_notification_channel_event ON notification_deliveries(channel, event_type, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notification_deliveries_created ON notification_deliveries(created_at DESC);
  `);

  // Existing and legacy API adjustments have no retry key.
  if (!hasColumn(db, 'billing_adjustments', 'request_key')) {
    db.exec('ALTER TABLE billing_adjustments ADD COLUMN request_key TEXT');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_adjustments_retry ON billing_adjustments(created_by, request_key)
      WHERE request_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_adjustments_period_department ON billing_adjustments(billing_period_id, department_id);
  `);

  // Older uploads did not persist how many rows the parser rejected.
  // Older decisions have no reliable record of which call leg was reviewed.
  if (!hasColumn(db, 'carrier_reconciliation_items', 'evidence_revision')) {
    db.exec('ALTER TABLE carrier_reconciliation_items ADD COLUMN evidence_revision TEXT');
  }
  if (!hasColumn(db, 'carrier_invoices', 'skipped_lines')) {
    db.exec('ALTER TABLE carrier_invoices ADD COLUMN skipped_lines INTEGER');
  }
  if (!hasColumn(db, 'carrier_invoices', 'review_version')) {
    db.exec('ALTER TABLE carrier_invoices ADD COLUMN review_version INTEGER NOT NULL DEFAULT 0');
  }
  // Manual retries reset attempts and can reproduce the same outcome within a second.
  if (!hasColumn(db, 'notification_deliveries', 'manual_retries')) {
    db.exec('ALTER TABLE notification_deliveries ADD COLUMN manual_retries INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'notification_deliveries', 'retired_at')) {
    db.exec('ALTER TABLE notification_deliveries ADD COLUMN retired_at TEXT');
  }
  // Prior versions only stored settings once execution had been activated.
  if (!hasColumn(db, 'report_schedule_settings', 'configured')) {
    db.exec('ALTER TABLE report_schedule_settings ADD COLUMN configured INTEGER NOT NULL DEFAULT 1');
  }
  // Only new, keyed requests have creation receipts. Keep them with the schedule.
  if (!hasColumn(db, 'report_schedule_settings', 'creation_key')) {
    db.exec('ALTER TABLE report_schedule_settings ADD COLUMN creation_key TEXT');
  }
  if (!hasColumn(db, 'report_schedule_settings', 'creation_signature')) {
    db.exec('ALTER TABLE report_schedule_settings ADD COLUMN creation_signature TEXT');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_schedule_creation_key
      ON report_schedule_settings(creation_key) WHERE creation_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_schedule_recent_runs ON report_schedule_runs(schedule_id, id DESC);
  `);
  migrateToCarrierNeutralTariffs(db);
  db.exec('CREATE INDEX IF NOT EXISTS idx_call_charges_logical ON call_charges(logical_call_id)');
  migrateToSingleHqTopology(db);
  migrateUiThemeDefaults(db);
  migrateTariffVersioningFields(db);
  migrateSipTrunkFields(db);
  migrateAlertRuleDefaults(db);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_trunks_normalized ON trunks(pbx_id, UPPER(TRIM(trunk_identifier)));
    CREATE INDEX IF NOT EXISTS idx_calls_trunk_mapping ON logical_calls(pbx_id, UPPER(TRIM(trunk_identifier)))
      WHERE trunk_identifier IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_calls_account_mapping ON logical_calls(LOWER(TRIM(account_code)))
      WHERE account_code IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_outbound_target ON logical_calls(pbx_id, ${alertDestinationSql})
      WHERE direction = 'OUTBOUND';
    CREATE INDEX IF NOT EXISTS idx_calls_directory ON logical_calls(pbx_id, ${callExtExpr.replaceAll('lc.', '')}, substr(started_at, 1, 10));
    CREATE INDEX IF NOT EXISTS idx_extensions_directory ON extensions(pbx_id, TRIM(extension_number));
    CREATE INDEX IF NOT EXISTS idx_centers_department ON cost_centers(department_id);
    CREATE INDEX IF NOT EXISTS idx_department_spend ON logical_calls(department_id, subscriber_charge_centavos);
  `);
  migrateUserSecurityFields(db);
  migrateCallLegRetention(db);
  migrateRawImportFields(db);
  // Raw IDs are never reused. A claim can outlive either capture, but not the posted leg.
  db.exec(`
    CREATE TABLE IF NOT EXISTS smdr_import_matches (
      source_raw_id INTEGER PRIMARY KEY,
      batch_key TEXT NOT NULL,
      leg_id INTEGER NOT NULL REFERENCES call_legs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_import_match_leg ON smdr_import_matches(leg_id, batch_key);
  `);
  separateInternalCalls(db);
  db.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('spool_scope', ?)").run(crypto.randomUUID());
}

// The previous classifier used PRIVATE_NETWORK for three different routes.
// Only relabel open records. Leave charge history and closed periods intact.
function separateInternalCalls(db: Database.Database) {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM system_settings WHERE key='separate_internal_calls_v1'").get()) return;
    const kind = `CASE WHEN lc.direction = 'TRANSIT' THEN 'TRANSIT'
      WHEN lc.classification_reason = 'Routed over private inter-PBX tie trunk.'
        OR (lc.trunk_identifier IS NOT NULL AND
          (lc.calling_party GLOB '[TXCtxc]*' OR lc.called_party GLOB '[TXCtxc]*'))
      THEN 'PRIVATE_TRUNK' ELSE 'INTERNAL' END`;
    db.prepare(`UPDATE logical_calls AS lc SET direction = ${kind}, destination_type = ${kind},
        billable_duration_sec = CASE WHEN (${kind}) = 'PRIVATE_TRUNK' THEN 0 ELSE billable_duration_sec END
      WHERE lc.destination_type = 'PRIVATE_NETWORK' AND lc.direction IN ('INTERNAL','TRANSIT')
        AND ${callIsOpenSql}`).run();
    db.prepare("INSERT INTO system_settings (key,value) VALUES ('separate_internal_calls_v1','1')").run();
  }).immediate();
}

function migrateRawImportFields(db: Database.Database): void {
  if (!tableExists(db, 'raw_smdr_records')) return;

  if (!hasColumn(db, 'raw_smdr_records', 'content_fingerprint')) {
    db.exec('ALTER TABLE raw_smdr_records ADD COLUMN content_fingerprint TEXT');
  }
  if (!hasColumn(db, 'raw_smdr_records', 'resolved_dates_signature')) {
    db.exec('ALTER TABLE raw_smdr_records ADD COLUMN resolved_dates_signature TEXT');
  }
  if (!hasColumn(db, 'raw_smdr_records', 'spool_entry_id')) {
    db.exec('ALTER TABLE raw_smdr_records ADD COLUMN spool_entry_id TEXT');
  }
  if (!hasColumn(db, 'raw_smdr_records', 'import_year')) {
    db.exec('ALTER TABLE raw_smdr_records ADD COLUMN import_year INTEGER');
  }
  if (!hasColumn(db, 'raw_smdr_records', 'import_start_date')) {
    db.exec('ALTER TABLE raw_smdr_records ADD COLUMN import_start_date TEXT');
  }
  if (!hasColumn(db, 'raw_smdr_records', 'import_end_date')) {
    db.exec('ALTER TABLE raw_smdr_records ADD COLUMN import_end_date TEXT');
  }
  if (!hasColumn(db, 'raw_smdr_records', 'import_batch_id')) {
    db.exec('ALTER TABLE raw_smdr_records ADD COLUMN import_batch_id TEXT');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_pbx_checksum ON raw_smdr_records(pbx_id, source_checksum);
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_pbx_fingerprint ON raw_smdr_records(pbx_id, content_fingerprint);
    CREATE INDEX IF NOT EXISTS idx_raw_smdr_pbx_fp_dates ON raw_smdr_records(pbx_id, content_fingerprint, resolved_dates_signature);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_raw_smdr_pbx_spool_entry ON raw_smdr_records(pbx_id, spool_entry_id) WHERE spool_entry_id IS NOT NULL;
  `);

  if (tableExists(db, 'smdr_parse_errors')) {
    if (!hasColumn(db, 'smdr_parse_errors', 'resolution_status')) {
      db.exec('ALTER TABLE smdr_parse_errors ADD COLUMN resolution_status TEXT');
    }
    if (!hasColumn(db, 'smdr_parse_errors', 'superseded_by_raw_record_id')) {
      db.exec('ALTER TABLE smdr_parse_errors ADD COLUMN superseded_by_raw_record_id INTEGER REFERENCES raw_smdr_records(id) ON DELETE SET NULL');
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_smdr_error_match
      ON smdr_parse_errors(superseded_by_raw_record_id) WHERE superseded_by_raw_record_id IS NOT NULL`);
    if (!hasColumn(db, 'smdr_parse_errors', 'superseded_by_logical_call_id')) {
      db.exec('ALTER TABLE smdr_parse_errors ADD COLUMN superseded_by_logical_call_id INTEGER REFERENCES logical_calls(id) ON DELETE SET NULL');
    }
    if (!hasColumn(db, 'smdr_parse_errors', 'resolution_note')) {
      db.exec('ALTER TABLE smdr_parse_errors ADD COLUMN resolution_note TEXT');
    }
  }

  const legacyRows = db
    .prepare(
      `SELECT id, pbx_id, source_checksum, received_at, COALESCE(import_year, 0) as iy,
              COALESCE(import_start_date, '') as isd, COALESCE(import_end_date, '') as ied,
              raw_text, content_fingerprint
       FROM raw_smdr_records
       WHERE source_type = 'import'
         AND resolved_dates_signature IS NULL
         AND source_checksum IS NOT NULL
       ORDER BY pbx_id ASC, source_checksum ASC, received_at ASC, COALESCE(source_line, id) ASC, id ASC`
    )
    .all() as Array<{
    id: number;
    pbx_id: number;
    source_checksum: string;
    received_at: string;
    iy: number;
    isd: string;
    ied: string;
    raw_text: string;
    content_fingerprint: string | null;
  }>;

  if (legacyRows.length === 0) return;

  const grouped = new Map<
    string,
    { pbxId: number; sourceChecksum: string; lines: string[]; ids: number[]; fingerprints: Set<string | null>; needsUpdate: boolean }
  >();
  for (const row of legacyRows) {
    const key = `${row.pbx_id}:${row.source_checksum}:${row.received_at}:${row.iy}:${row.isd}:${row.ied}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        pbxId: row.pbx_id,
        sourceChecksum: row.source_checksum,
        lines: [],
        ids: [],
        fingerprints: new Set(),
        needsUpdate: false,
      };
      grouped.set(key, entry);
    }
    entry.lines.push(row.raw_text);
    entry.ids.push(row.id);
    entry.fingerprints.add(row.content_fingerprint);
    if (!row.content_fingerprint) {
      entry.needsUpdate = true;
    }
  }

  const updateStmt = db.prepare('UPDATE raw_smdr_records SET content_fingerprint = ? WHERE id = ?');
  db.transaction(() => {
    for (const group of grouped.values()) {
      const nonEmpty = group.lines.filter((l) => l.length > 0);
      if (nonEmpty.length === 0) continue;
      const fingerprint = crypto.createHash('sha256').update(nonEmpty.join('\n'), 'utf8').digest('hex');
      if (group.needsUpdate || group.fingerprints.size > 1 || !group.fingerprints.has(fingerprint)) {
        for (const id of group.ids) {
          updateStmt.run(fingerprint, id);
        }
      }
    }
  }).immediate();
}

function migrateCallLegRetention(db: Database.Database): void {
  const foreignKeys = db.pragma('foreign_key_list(call_legs)') as Array<{ from: string; table: string }>;
  if (!foreignKeys.some((key) => key.from === 'raw_record_id' && key.table === 'raw_smdr_records')) return;

  db.transaction(() => {
    db.exec(`
      CREATE TABLE call_legs_independent ${CALL_LEGS_SCHEMA}
      INSERT INTO call_legs_independent SELECT * FROM call_legs;
      DROP TABLE call_legs;
      ALTER TABLE call_legs_independent RENAME TO call_legs;
      ${CALL_LEGS_INDEXES}
    `);
  }).immediate();
}

function migrateUserSecurityFields(db: Database.Database): void {
  if (!hasColumn(db, 'users', 'token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1');
  }
  if (!hasColumn(db, 'users', 'password_changed_at')) {
    db.exec('ALTER TABLE users ADD COLUMN password_changed_at TEXT');
  }
  if (!hasColumn(db, 'users', 'mfa_enabled')) {
    db.exec('ALTER TABLE users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'users', 'mfa_secret_enc')) {
    db.exec('ALTER TABLE users ADD COLUMN mfa_secret_enc TEXT');
  }
  if (!hasColumn(db, 'users', 'mfa_pending_secret_enc')) {
    db.exec('ALTER TABLE users ADD COLUMN mfa_pending_secret_enc TEXT');
  }
  if (!hasColumn(db, 'users', 'mfa_last_step')) {
    db.exec('ALTER TABLE users ADD COLUMN mfa_last_step INTEGER');
  }
  if (!hasColumn(db, 'users', 'mfa_enrolled_at')) {
    db.exec('ALTER TABLE users ADD COLUMN mfa_enrolled_at TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user ON user_mfa_recovery_codes(user_id, used_at);
    CREATE TABLE IF NOT EXISTS session_activity (
      sid TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      last_seen_at_ms INTEGER NOT NULL,
      auth_time_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_session_activity_expiry ON session_activity(expires_at_ms);
  `);
}

function hasColumn(db: Database.Database, table: string, col: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === col);
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  );
}

function migrateToCarrierNeutralTariffs(db: Database.Database): void {
  const needsLegacyMigration =
    tableExists(db, 'carriers') ||
    tableExists(db, 'carrier_plans') ||
    hasColumn(db, 'pbx_systems', 'default_carrier_plan_id') ||
    hasColumn(db, 'logical_calls', 'carrier_cost_centavos');

  if (!needsLegacyMigration) return;

  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      // 1. Copy carrier_plans into tariff_plans if tariff_plans is empty
      const existingPlanCount = (db.prepare('SELECT COUNT(*) as c FROM tariff_plans').get() as { c: number }).c;
      if (existingPlanCount === 0 && tableExists(db, 'carrier_plans')) {
        const legacyPlans = db
          .prepare('SELECT id, name, description, is_default, tax_percent FROM carrier_plans ORDER BY id ASC')
          .all() as Array<{ id: number; name: string; description: string | null; is_default: number; tax_percent: number }>;

        for (const lp of legacyPlans) {
          const neutralName = lp.name.includes('PLDT')
            ? 'Standard Corporate Outbound Plan'
            : lp.name.includes('Globe')
            ? 'Regional Branch Outbound Plan'
            : lp.name;
          const neutralDesc = lp.name.includes('PLDT')
            ? 'Carrier-neutral outbound rate plan for Long Distance (NDD), Mobile, International (IDD), and optional Local calls'
            : lp.name.includes('Globe')
            ? 'Secondary branch outbound tariff plan for NDD, Mobile, IDD, and optional Local calls'
            : lp.description || 'Carrier-neutral outbound tariff plan';
          db.prepare(
            'INSERT INTO tariff_plans (id, name, description, currency, is_default, local_calls_free, tax_percent) VALUES (?, ?, ?, ?, ?, 1, ?)'
          ).run(lp.id, neutralName, neutralDesc, 'PHP', lp.is_default, lp.tax_percent);
        }
      }

      // 2. Rename columns on pbx_systems & logical_calls
      if (hasColumn(db, 'pbx_systems', 'default_carrier_plan_id')) {
        db.exec('ALTER TABLE pbx_systems RENAME COLUMN default_carrier_plan_id TO default_tariff_plan_id');
      }
      if (hasColumn(db, 'logical_calls', 'carrier_cost_centavos')) {
        db.exec('ALTER TABLE logical_calls RENAME COLUMN carrier_cost_centavos TO base_cost_centavos');
      }

      // 3. Rebuild trunk_groups so FK points cleanly to tariff_plans
      if (hasColumn(db, 'trunk_groups', 'carrier_plan_id')) {
        db.exec(`
          CREATE TABLE trunk_groups_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pbx_id INTEGER NOT NULL REFERENCES pbx_systems(id) ON DELETE CASCADE,
            group_code TEXT NOT NULL,
            name TEXT NOT NULL,
            trunk_type TEXT NOT NULL DEFAULT 'public',
            tariff_plan_id INTEGER REFERENCES tariff_plans(id),
            UNIQUE(pbx_id, group_code)
          );
          INSERT INTO trunk_groups_new (id, pbx_id, group_code, name, trunk_type, tariff_plan_id)
          SELECT id, pbx_id, group_code,
                 CASE
                   WHEN name = 'PLDT Enterprise SIP' THEN 'Primary Public SIP Trunk'
                   WHEN name = 'Globe Mobile Breakout' THEN 'Secondary Public Breakout'
                   WHEN name = 'Cebu Globe PRI' THEN 'Cebu Public PRI'
                   ELSE name
                 END,
                 trunk_type, carrier_plan_id
          FROM trunk_groups;
          DROP TABLE trunk_groups;
          ALTER TABLE trunk_groups_new RENAME TO trunk_groups;
        `);
      }

      // 4. Rebuild rate_versions so FK points cleanly to tariff_plans
      if (hasColumn(db, 'rate_versions', 'carrier_plan_id')) {
        db.exec(`
          CREATE TABLE rate_versions_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tariff_plan_id INTEGER NOT NULL REFERENCES tariff_plans(id) ON DELETE CASCADE,
            version_name TEXT NOT NULL,
            effective_from TEXT NOT NULL,
            effective_to TEXT,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          INSERT INTO rate_versions_new (id, tariff_plan_id, version_name, effective_from, effective_to, is_active, created_at)
          SELECT id, carrier_plan_id,
                 CASE WHEN version_name LIKE '%Globe%' THEN '2026 Regional Branch Tariff v1' ELSE version_name END,
                 effective_from, effective_to, is_active, created_at
          FROM rate_versions;
          DROP TABLE rate_versions;
          ALTER TABLE rate_versions_new RENAME TO rate_versions;
        `);
      }

      // 5. Rebuild call_charges so FK and cost column are carrier-neutral
      if (hasColumn(db, 'call_charges', 'carrier_plan_id') || hasColumn(db, 'call_charges', 'carrier_cost_centavos')) {
        db.exec(`
          CREATE TABLE call_charges_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            logical_call_id INTEGER NOT NULL REFERENCES logical_calls(id) ON DELETE CASCADE,
            tariff_plan_id INTEGER REFERENCES tariff_plans(id),
            rate_version_id INTEGER REFERENCES rate_versions(id),
            digit_pattern_id INTEGER REFERENCES digit_patterns(id),
            base_cost_centavos INTEGER NOT NULL DEFAULT 0,
            subscriber_charge_centavos INTEGER NOT NULL DEFAULT 0,
            tax_centavos INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'PHP',
            trace_json TEXT NOT NULL,
            rated_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          INSERT INTO call_charges_new (
            id, logical_call_id, tariff_plan_id, rate_version_id, digit_pattern_id,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos, currency, trace_json, rated_at
          )
          SELECT id, logical_call_id, carrier_plan_id, rate_version_id, digit_pattern_id,
                 carrier_cost_centavos, subscriber_charge_centavos, tax_centavos, currency, trace_json, rated_at
          FROM call_charges;
          DROP TABLE call_charges;
          ALTER TABLE call_charges_new RENAME TO call_charges;
        `);
      }

      // 6. Clean up carrier names in trunks & digit_patterns
      db.exec(`
        UPDATE trunks SET description = 'Public SIP Channel 1' WHERE description = 'PLDT SIP Channel 1';
        UPDATE trunks SET description = 'Public SIP Channel 2' WHERE description = 'PLDT SIP Channel 2';
        UPDATE trunks SET description = 'Secondary Public PRI' WHERE description = 'Globe Mobile PRI';
        UPDATE trunks SET description = 'Cebu Public PRI 1' WHERE description = 'Cebu Globe PRI 1';

        UPDATE digit_patterns SET rate_name = 'Local Landline (Optional)' WHERE rate_name = 'Metro Local Landline';
        UPDATE digit_patterns SET rate_name = 'Domestic Long Distance (NDD)', pattern = '^0[2-8]' WHERE rate_name = 'Domestic NDD Landline';
        UPDATE digit_patterns SET rate_name = 'Philippine Mobile Outbound' WHERE rate_name = 'Philippine Mobile (PLDT Outbound)';
        UPDATE digit_patterns SET rate_name = 'Branch Local Landline (Optional)' WHERE rate_name = 'Globe Local Landline';
        UPDATE digit_patterns SET rate_name = 'Regional NDD Landline' WHERE rate_name = 'Globe NDD';
        UPDATE digit_patterns SET rate_name = 'Regional Mobile Outbound' WHERE rate_name = 'Globe Preferred Mobile';
        UPDATE digit_patterns SET rate_name = 'Regional IDD Standard' WHERE rate_name = 'Globe IDD Standard';

        UPDATE logical_calls
        SET billing_status = 'FREE',
            base_cost_centavos = 0,
            subscriber_charge_centavos = 0,
            tax_centavos = 0
        WHERE direction = 'OUTBOUND'
          AND destination_type = 'LOCAL'
          AND outcome = 'ANSWERED';
      `);

      db.exec('DROP TABLE IF EXISTS carrier_plans; DROP TABLE IF EXISTS carriers;');
    }).immediate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function migrateToSingleHqTopology(db: Database.Database): void {
  const alreadyDone = db
    .prepare("SELECT value FROM system_settings WHERE key = 'single_hq_topology_migrated'")
    .get() as { value: string } | undefined;
  if (alreadyDone?.value === '1') return;

  db.transaction(() => {
    const branchSites = db
      .prepare("SELECT id FROM sites WHERE site_code IN ('CEB-BR', 'DVO-RG')")
      .all() as Array<{ id: number }>;
    const siteIds = branchSites.map((s) => s.id);

    const pbxQuery =
      siteIds.length > 0
        ? `SELECT id FROM pbx_systems WHERE name IN ('MiVB-Cebu', 'MiVB-Davao (Legacy 90)') OR site_id IN (${siteIds.map(() => '?').join(',')})`
        : `SELECT id FROM pbx_systems WHERE name IN ('MiVB-Cebu', 'MiVB-Davao (Legacy 90)')`;
    const branchPbxes = db.prepare(pbxQuery).all(...siteIds) as Array<{ id: number }>;
    const pbxIds = branchPbxes.map((p) => p.id);

    if (pbxIds.length > 0) {
      const pPh = pbxIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM alert_events WHERE pbx_id IN (${pPh}) OR logical_call_id IN (SELECT id FROM logical_calls WHERE pbx_id IN (${pPh}))`).run(...pbxIds, ...pbxIds);
      db.prepare(`DELETE FROM call_legs WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM call_charges WHERE logical_call_id IN (SELECT id FROM logical_calls WHERE pbx_id IN (${pPh}))`).run(...pbxIds);
      db.prepare(`DELETE FROM logical_calls WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM smdr_parse_errors WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM raw_smdr_records WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM pbx_connection_events WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM trunks WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM trunk_groups WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM extension_assignments WHERE extension_id IN (SELECT id FROM extensions WHERE pbx_id IN (${pPh}))`).run(...pbxIds);
      db.prepare(`DELETE FROM extensions WHERE pbx_id IN (${pPh})`).run(...pbxIds);
      db.prepare(`DELETE FROM pbx_systems WHERE id IN (${pPh})`).run(...pbxIds);
    }

    if (siteIds.length > 0) {
      const sPh = siteIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM alert_events WHERE logical_call_id IN (SELECT id FROM logical_calls WHERE site_id IN (${sPh}))`).run(...siteIds);
      db.prepare(`DELETE FROM call_charges WHERE logical_call_id IN (SELECT id FROM logical_calls WHERE site_id IN (${sPh}))`).run(...siteIds);
      db.prepare(`DELETE FROM logical_calls WHERE site_id IN (${sPh})`).run(...siteIds);
      db.prepare(`DELETE FROM billing_adjustments WHERE department_id IN (SELECT id FROM departments WHERE site_id IN (${sPh})) OR employee_id IN (SELECT id FROM employees WHERE site_id IN (${sPh}))`).run(...siteIds, ...siteIds);
      db.prepare(`DELETE FROM employees WHERE site_id IN (${sPh})`).run(...siteIds);
      db.prepare(`DELETE FROM cost_centers WHERE department_id IN (SELECT id FROM departments WHERE site_id IN (${sPh}))`).run(...siteIds);
      db.prepare(`DELETE FROM departments WHERE site_id IN (${sPh})`).run(...siteIds);
      db.prepare(`DELETE FROM sites WHERE id IN (${sPh})`).run(...siteIds);
    }

    db.prepare("UPDATE trunk_groups SET name = 'Inter-Office SIP Tie Trunk' WHERE name = 'MNL-CEB SIP Tie Trunk'").run();
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('single_hq_topology_migrated', '1')").run();
  }).immediate();
}

function migrateUiThemeDefaults(db: Database.Database): void {
  const defaults = [
    ['ui_design_style', 'glass'], ['ui_color_mode', 'light'], ['ui_glass_blur', '20'],
    ['ui_glass_tint', '78'], ['ui_accent_hue', 'burgundy'], ['ui_phone_sound_enabled', '1'],
  ];
  const insert = db.prepare(
    "INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))"
  );
  db.transaction(() => {
    // Keep every existing preference except the retired surface styles, including on older backups.
    for (const [key, value] of defaults) insert.run(key, value);
    db.prepare("UPDATE system_settings SET value = 'glass', updated_at = datetime('now') WHERE key = 'ui_design_style' AND value <> 'glass'").run();
    db.prepare("UPDATE system_settings SET value = 'purple', updated_at = datetime('now') WHERE key = 'ui_accent_hue' AND value = 'indigo'").run();
    if (tableExists(db, 'user_appearance')) {
      db.prepare("UPDATE user_appearance SET settings_json = json_set(settings_json, '$.accentHue', 'purple') WHERE json_extract(settings_json, '$.accentHue') = 'indigo'").run();
    }
  }).immediate();
}

function migrateTariffVersioningFields(db: Database.Database): void {
  if (tableExists(db, 'digit_patterns')) {
    if (!hasColumn(db, 'digit_patterns', 'minimum_charge_centavos')) {
      db.exec('ALTER TABLE digit_patterns ADD COLUMN minimum_charge_centavos INTEGER NOT NULL DEFAULT 0');
    }
    if (!hasColumn(db, 'digit_patterns', 'fixed_fee_centavos')) {
      db.exec('ALTER TABLE digit_patterns ADD COLUMN fixed_fee_centavos INTEGER NOT NULL DEFAULT 0');
    }
  }
  if (tableExists(db, 'rate_versions')) {
    if (!hasColumn(db, 'rate_versions', 'note')) {
      db.exec("ALTER TABLE rate_versions ADD COLUMN note TEXT NOT NULL DEFAULT ''");
    }
    if (!hasColumn(db, 'rate_versions', 'created_by')) {
      db.exec("ALTER TABLE rate_versions ADD COLUMN created_by TEXT NOT NULL DEFAULT 'system'");
    }
    if (!hasColumn(db, 'rate_versions', 'status')) {
      db.exec("ALTER TABLE rate_versions ADD COLUMN status TEXT NOT NULL DEFAULT 'published'");
    }
  }
}

function migrateSipTrunkFields(db: Database.Database): void {
  if (!tableExists(db, 'trunk_groups')) return;
  if (!hasColumn(db, 'trunk_groups', 'sip_host')) {
    db.exec("ALTER TABLE trunk_groups ADD COLUMN sip_host TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn(db, 'trunk_groups', 'pilot_did')) {
    db.exec("ALTER TABLE trunk_groups ADD COLUMN pilot_did TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn(db, 'trunk_groups', 'channel_count')) {
    db.exec('ALTER TABLE trunk_groups ADD COLUMN channel_count INTEGER NOT NULL DEFAULT 30');
  }
  if (!hasColumn(db, 'trunk_groups', 'transport')) {
    db.exec("ALTER TABLE trunk_groups ADD COLUMN transport TEXT NOT NULL DEFAULT 'UDP'");
  }
  if (!hasColumn(db, 'trunk_groups', 'notes')) {
    db.exec("ALTER TABLE trunk_groups ADD COLUMN notes TEXT NOT NULL DEFAULT ''");
  }
}

function migrateAlertRuleDefaults(db: Database.Database): void {
  if (!tableExists(db, 'alert_rules')) return;
  const defaults: Array<[string, string, number, string, number, string]> = [
    [
      'High-cost call',
      'high_cost_centavos',
      15000,
      'warning',
      1,
      'Outbound or billed calls costing at least this amount.',
    ],
    [
      'Excessive duration',
      'long_duration_sec',
      900,
      'warning',
      1,
      'Calls connected for at least this many minutes.',
    ],
    [
      'International IDD call',
      'idd_call',
      1,
      'info',
      1,
      'Outbound international direct-dialed calls.',
    ],
    [
      'Outside business hours',
      'after_hours',
      1,
      'warning',
      1,
      'Outbound calls before 07:00, from 20:00 onward, or on weekends.',
    ],
    [
      'Repeated destination',
      'repeated_destination',
      3,
      'warning',
      1,
      'Same external number called at least this many times.',
    ],
    [
      'Department spending limit',
      'dept_spend_limit',
      20000,
      'warning',
      1,
      'Billed price per department against the configured spending limit.',
    ],
    [
      'Unrated call exception',
      'unrated_call',
      1,
      'warning',
      0,
      'Answered outbound calls with no applicable tariff.',
    ],
  ];

  const existsStmt = db.prepare('SELECT 1 FROM alert_rules WHERE rule_type = ? LIMIT 1');
  const insertStmt = db.prepare(
    'INSERT INTO alert_rules (name, rule_type, threshold_value, severity, enabled, description) VALUES (?, ?, ?, ?, ?, ?)'
  );
  db.transaction(() => {
    db.exec(`
      DELETE FROM alert_rules
      WHERE id NOT IN (SELECT MIN(id) FROM alert_rules GROUP BY rule_type);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_rules_rule_type ON alert_rules(rule_type);
    `);
    for (const [name, ruleType, threshold, severity, enabled, description] of defaults) {
      if (!existsStmt.get(ruleType)) {
        insertStmt.run(name, ruleType, threshold, severity, enabled, description);
      }
    }
  }).immediate();
}

const REQUIRED_BACKUP_TABLES = ['enterprises', 'sites', 'pbx_systems', 'users', 'logical_calls', 'alert_rules'];

export class BackupValidationError extends Error {}

export function validateBackupDatabaseFile(candidatePath: string): void {
  try {
    checkSnapshot(candidatePath, true);
  } catch (err) {
    if (['SQLITE_NOTADB', 'SQLITE_CORRUPT', 'SQLITE_ERROR'].includes((err as { code?: string }).code ?? '')) {
      throw new BackupValidationError('The uploaded SQLite database is unreadable.');
    }
    throw err;
  }
}

function checkSnapshot(candidatePath: string, checkReferences: boolean): void {
  const headerBuf = Buffer.alloc(16);
  const fd = fs.openSync(candidatePath, 'r');
  try {
    const bytesRead = fs.readSync(fd, headerBuf, 0, 16, 0);
    if (bytesRead < 16 || headerBuf.toString('utf8') !== 'SQLite format 3\0') {
      throw new BackupValidationError('Uploaded file is not a valid SQLite 3 database backup.');
    }
  } finally {
    fs.closeSync(fd);
  }

  const candidate = new Database(candidatePath, { readonly: true, fileMustExist: true });
  try {
    const integrity = candidate.pragma('quick_check', { simple: true });
    if (integrity !== 'ok') {
      throw new BackupValidationError(`Backup integrity verification failed (${String(integrity)}).`);
    }
    if (checkReferences && candidate.prepare('PRAGMA foreign_key_check').get()) {
      throw new BackupValidationError('Backup integrity verification failed (foreign key violation).');
    }
    const tables = candidate
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableSet = new Set(tables.map((t) => t.name));
    const missing = REQUIRED_BACKUP_TABLES.filter((reqName) => !tableSet.has(reqName));
    if (missing.length > 0) {
      throw new BackupValidationError(`Uploaded database is missing required MiCAS tables (${missing.join(', ')}).`);
    }
  } finally {
    candidate.close();
  }
}

let restoreInProgress = false;
let activeDatabaseTasks = 0;

export function isDatabaseRestoreInProgress(): boolean {
  return restoreInProgress;
}

export function hasActiveDatabaseTasks(): boolean {
  return activeDatabaseTasks > 0;
}

export async function runDatabaseTask<T>(task: () => Promise<T>): Promise<T> {
  if (restoreInProgress) throw Object.assign(new Error('A database restore is in progress.'), { status: 409 });
  activeDatabaseTasks++;
  try {
    return await task();
  } finally {
    activeDatabaseTasks--;
  }
}

// Publish only complete snapshots. A partial file must never be available for
// download or count towards the retention limit, even if the process stops.
function snapshotName(kind: 'backup' | 'pre-restore') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `smdr-insight-${kind}-${stamp}-${crypto.randomUUID()}.db`;
}

async function writeSnapshot(kind: 'backup' | 'pre-restore', fileName = snapshotName(kind)) {
  const dest = path.join(BACKUPS_DIR, fileName);
  const staging = fs.mkdtempSync(path.join(BACKUPS_DIR, '.snapshot-'));
  try {
    const temp = path.join(staging, 'snapshot.db');
    await db.backup(temp);
    chmodOwnerOnly(temp);
    // A recovery checkpoint must also preserve a live DB with broken references.
    checkSnapshot(temp, kind === 'backup');
    fs.renameSync(temp, dest);
    return { fileName, dest };
  } finally {
    cleanStagingDirectory(staging);
  }
}

// Cleanup must not turn an already installed database or published snapshot into a failed operation.
function cleanStagingDirectory(directory: string) {
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch (err) {
    console.error('[DB] Could not remove temporary snapshot directory', { directory, code: (err as NodeJS.ErrnoException).code });
  }
}

export function createDatabaseBackup() {
  return runDatabaseTask(() => writeSnapshot('backup'));
}

interface RestoreResult {
  preRestoreFileName: string;
  counts: { calls: number; pbxSystems: number; users: number };
}

interface RestoreHooks {
  recordAudit?: (staged: Database.Database, result: RestoreResult) => void;
  beforeCheckpoint?: () => void;
}

export async function restoreDatabaseFromBackupFile(candidatePath: string, hooks: RestoreHooks = {}) {
  if (restoreInProgress || activeDatabaseTasks > 0) {
    throw Object.assign(new Error('Wait for active database backups, report exports, or scheduled deliveries to finish.'), { status: 409 });
  }
  restoreInProgress = true;
  try {
    return await replaceDatabaseFromBackup(candidatePath, hooks);
  } finally {
    restoreInProgress = false;
  }
}

// Check the migrated copy against a clean schema. CREATE TABLE IF NOT EXISTS
// alone doesn't detect missing columns in an existing table.
function verifyMigratedSchema(candidate: Database.Database) {
  const reference = new Database(':memory:');
  try {
    initializeSchema(reference);
    const columns = reference.prepare(`SELECT s.name AS tbl, col.name AS field
      FROM sqlite_schema s JOIN pragma_table_info(s.name) col
      WHERE s.type = 'table' AND s.name NOT LIKE 'sqlite_%'`).all() as Array<{ tbl: string; field: string }>;
    const present = candidate.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?');
    for (const { tbl, field } of columns) {
      if (!present.get(tbl, field)) throw new Error(`Missing required column ${tbl}.${field}`);
    }
  } finally {
    reference.close();
  }
  if (candidate.prepare('PRAGMA foreign_key_check').get()) throw new Error('Foreign key violation after migration');
}

function prepareRestoredDatabase(candidatePath: string, stagedPath: string, hooks: RestoreHooks): RestoreResult {
  fs.copyFileSync(candidatePath, stagedPath);
  chmodOwnerOnly(stagedPath);
  const staged = configureVerifiedDatabase(stagedPath);
  try {
    try {
      initializeSchema(staged);
      verifyMigratedSchema(staged);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code && !['SQLITE_ERROR', 'SQLITE_CORRUPT', 'SQLITE_NOTADB'].includes(code) && !code.startsWith('SQLITE_CONSTRAINT')) throw err;
      throw new BackupValidationError(`Backup integrity verification failed (${err instanceof Error ? err.message : 'schema migration'}).`);
    }
    const result = {
      preRestoreFileName: snapshotName('pre-restore'),
      counts: {
        calls: staged.prepare('SELECT COUNT(*) FROM logical_calls').pluck().get() as number,
        pbxSystems: staged.prepare('SELECT COUNT(*) FROM pbx_systems').pluck().get() as number,
        users: staged.prepare('SELECT COUNT(*) FROM users').pluck().get() as number,
      },
    };
    // The audit and new session scope travel with the atomic replacement.
    staged.prepare("UPDATE system_settings SET value = ? WHERE key = 'spool_scope'").run(crypto.randomUUID());
    hooks.recordAudit?.(staged, result);
    if (staged.pragma('wal_checkpoint(TRUNCATE)', { simple: true }) !== 0) {
      throw new Error('Unable to checkpoint the staged database.');
    }
    return result;
  } finally {
    staged.close();
  }
}

export function removeSqliteSidecars(dbPath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

async function replaceDatabaseFromBackup(candidatePath: string, hooks: RestoreHooks) {
  validateBackupDatabaseFile(candidatePath);
  // Stage on the same filesystem so the final rename is atomic. No failed
  // migration or interrupted upload can truncate the running database.
  const staging = fs.mkdtempSync(path.join(DATA_DIR, '.restore-'));
  const stagedPath = path.join(staging, 'replacement.db');
  try {
    const result = prepareRestoredDatabase(candidatePath, stagedPath, hooks);
    hooks.beforeCheckpoint?.();
    const { dest: preRestorePath } = await writeSnapshot('pre-restore', result.preRestoreFileName);
    if (db.pragma('wal_checkpoint(TRUNCATE)', { simple: true }) !== 0) {
      throw Object.assign(new Error('Database is busy. Retry the restore shortly.'), { status: 409 });
    }
    db.close();
    let installed = false;
    try {
      if (['-wal', '-shm', '-journal'].some((suffix) => fs.existsSync(DB_PATH + suffix))) {
        throw Object.assign(new Error('Database files are still in use. Retry the restore shortly.'), { status: 409 });
      }
      fs.renameSync(stagedPath, DB_PATH);
      installed = true;
      db = configureVerifiedDatabase(DB_PATH);
      refreshSpoolScope();
    } catch (err) {
      if (db.open) db.close();
      if (installed) {
        removeSqliteSidecars(DB_PATH);
        fs.copyFileSync(preRestorePath, stagedPath);
        chmodOwnerOnly(stagedPath);
        fs.renameSync(stagedPath, DB_PATH);
      }
      db = configureVerifiedDatabase(DB_PATH);
      refreshSpoolScope();
      throw err;
    }

    return result;
  } finally {
    cleanStagingDirectory(staging);
  }
}
