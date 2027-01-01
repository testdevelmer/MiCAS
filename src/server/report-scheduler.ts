import { snapshotRevision } from './revision.ts';
import { logAudit } from './auth.ts';
import { lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { db, isDatabaseRestoreInProgress, REPORTS_DIR, runDatabaseTask } from './db.ts';
import { z } from 'zod';
import { isSendmailConfigured as hasSendmailTransport, submitSendmailMessage } from './sendmail.ts';
import { resolveReportLayout, writeReportExportFile, REPORT_CATALOG, REPORT_GROUP_SET, type ReportGroupBy } from './reports.ts';
import {
  enqueueDelivery,
  enqueueEventNotifications,
  isSmtpEnabled,
  processDeliveryById,
  parseEmailList,
} from './notifications.ts';

export const REPORT_CADENCES = ['daily', 'weekly', 'monthly'] as const;
type Cadence = typeof REPORT_CADENCES[number];

export function normalizeReportCadence(value: string): Cadence | undefined {
  const key = value.trim().toLowerCase();
  if (key === '1st of month, 06:00') return 'monthly';
  return REPORT_CADENCES.find((cadence) => cadence === key);
}

interface Schedule {
  id: number;
  name: string;
  report_type: string;
  frequency: string;
  recipients: string;
  format: 'pdf' | 'xlsx' | 'csv';
  enabled: number;
  configured: number;
  filters_json: string | null;
  activated_at: string | null;
}

const scheduleQuery = `SELECT s.*, COALESCE(c.configured, 0) AS configured, c.filters_json, c.activated_at
  FROM report_schedules s LEFT JOIN report_schedule_settings c ON c.schedule_id = s.id`;

export function getReportSchedule(id: number) {
  return db.prepare(scheduleQuery + ' WHERE s.id = ?').get(id) as Schedule | undefined;
}

// Running a schedule changes its history, not the settings an operator reviewed.
export function scheduleRevision(s: Schedule) {
  return snapshotRevision([s.id, s.name, s.report_type, s.frequency, s.recipients, s.format,
    s.enabled, s.configured, s.filters_json]);
}

type ScheduleFilters = z.infer<typeof scheduleFilters>;

// Check the whole catalog in one indexed join. Inline identifiers (ID:...) and
// unassigned calls are valid selections even without a directory mapping.
export function scheduleScopeErrors(filters: (ScheduleFilters | undefined)[]) {
  const keys = filters.map(f => [f?.siteId, f?.departmentId,
    f?.trunkKey?.startsWith('TG:') ? f.trunkKey.slice(3) : undefined]);
  const rows = db.prepare(`SELECT f.key AS idx, CASE
    WHEN json_extract(f.value,'$[0]') IS NOT NULL AND s.id IS NULL THEN 'site'
    WHEN json_extract(f.value,'$[1]') IS NOT NULL AND d.id IS NULL THEN 'department'
    WHEN json_extract(f.value,'$[2]') IS NOT NULL AND t.id IS NULL THEN 'trunk group'
    END AS missing
    FROM json_each(?) f
    LEFT JOIN sites s ON s.id=json_extract(f.value,'$[0]')
    LEFT JOIN departments d ON d.id=json_extract(f.value,'$[1]')
    LEFT JOIN trunk_groups t ON t.id=json_extract(f.value,'$[2]')`).all(JSON.stringify(keys)) as
    Array<{ idx: number; missing: string | null }>;
  const errors = new Map<number, string>();
  for (const { idx, missing } of rows) {
    if (missing) errors.set(idx, `The selected ${missing} is no longer available. Choose another ${missing}.`);
  }
  return errors;
}

function readScheduleFilters(schedule: Schedule): ScheduleFilters {
  if (!REPORT_CATALOG.some(report => report.id === schedule.report_type)) {
    throw new Error('The scheduled report type is unavailable.');
  }
  let stored: unknown;
  try {
    stored = JSON.parse(schedule.filters_json ?? '{}');
  } catch {
    throw new Error('Cannot read scheduled report filters.');
  }
  const parsed = scheduleFilters.safeParse(stored);
  if (!parsed.success) throw new Error('Invalid scheduled report filters.');
  if (parsed.data.columns) resolveReportLayout(schedule.report_type, parsed.data);
  return parsed.data;
}

export function scheduleActivationError(schedule: Schedule) {
  try {
    return scheduleScopeErrors([readScheduleFilters(schedule)]).get(0);
  } catch {
    return 'The scheduled report or its saved filters are invalid. Recreate the schedule.';
  }
}

export function listReportSchedules() {
  const rows = db.prepare(scheduleQuery + ' ORDER BY s.id DESC').all() as Schedule[];
  const settings = rows.map(row => {
    try { return readScheduleFilters(row); }
    catch { return undefined; }
  });
  const scopeErrors = scheduleScopeErrors(settings);
  return rows.map((row, index) => {
    const { filters_json, activated_at, ...schedule } = row;
    const filters = settings[index];
    return {
      ...schedule,
      revision: scheduleRevision(row),
      reportName: REPORT_CATALOG.find(report => report.id === row.report_type)?.name ?? row.report_type,
      missing_settings: Number(filters_json === null),
      invalid_settings: !filters || scopeErrors.has(index),
      scope_error: scopeErrors.get(index),
      site_id: filters?.siteId ?? null,
      department_id: filters?.departmentId ?? null,
      department_unassigned: filters?.departmentUnassigned == null ? null : Number(filters.departmentUnassigned),
    };
  });
}

// Never send an unrestricted report when saved filters cannot be read.
export const scheduleFilters = z.strictObject({
  siteId: z.number().int().positive().optional(),
  departmentId: z.number().int().positive().optional(),
  departmentUnassigned: z.boolean().optional(),
  direction: z.string().toUpperCase().pipe(z.enum(['OUTBOUND', 'INBOUND', 'INTERNAL', 'PRIVATE_TRUNK', 'TRANSIT', 'UNKNOWN'])).optional(),
  destinationType: z.string().toUpperCase().pipe(z.enum([
    'LOCAL', 'NDD', 'MOBILE', 'IDD', 'TOLL_FREE', 'PRIVATE_NETWORK', 'INTERNAL', 'PRIVATE_TRUNK', 'TRANSIT', 'SPECIAL_SERVICE', 'INVALID', 'UNKNOWN',
  ])).optional(),
  trunkKey: z.string().regex(/^(NONE|TG:[1-9]\d*|ID:\S.*)$/).optional(),
  search: z.string().max(80).optional(),
  groupBy: z.custom<ReportGroupBy>((v) => typeof v === 'string' && REPORT_GROUP_SET.has(v)).optional(),
  viewMode: z.enum(['standard', 'usage', 'cost']).optional(),
  columns: z.array(z.string().min(1).max(100)).min(1).max(30).optional(),
}).refine((filters) => !(filters.departmentId && filters.departmentUnassigned));

function daysFrom(day: string, days: number) {
  return new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);
}

export function getReportSchedulePeriod(cadence: Cadence, now: Date, timezone: string, manual = false) {
  const wallTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(now);
  const today = wallTime.slice(0, 10);
  const monday = daysFrom(today, -((new Date(today).getUTCDay() + 6) % 7));
  let boundary = cadence === 'monthly' ? today.slice(0, 7) + '-01' : cadence === 'weekly' ? monday : today;
  const previousStart = (end: string) => cadence === 'monthly'
    ? daysFrom(end, -1).slice(0, 7) + '-01'
    : daysFrom(end, cadence === 'weekly' ? -7 : -1);
  if (!manual && wallTime < `${boundary} 06:00:00`) boundary = previousStart(boundary);
  return { startDate: previousStart(boundary), endDate: daysFrom(boundary, -1), dueAt: `${boundary} 06:00:00` };
}

export function reportRecipients(value: string) {
  const addresses = parseEmailList(value);
  return addresses?.length ? addresses : null;
}

// The export can finish before its mail. Use the same outcome for the
// initial run and for history after automatic or operator retries.
export function scheduleMailOutcome(deliveries: Array<{ status: string }>) {
  if (!deliveries.length || deliveries.some(item => !['submitted', 'failed', 'unconfigured', 'retrying', 'pending'].includes(item.status))) {
    return { status: 'unknown', error: 'Delivery could not be verified. Check the delivery log before sending again.' };
  }
  const failures = deliveries.filter(item => item.status === 'failed').length;
  if (failures) return { status: 'failed', error: `Mail submission failed for ${failures} of ${deliveries.length} recipients.` };
  if (deliveries.some(item => item.status === 'unconfigured')) return { status: 'unconfigured', error: null };
  if (deliveries.some(item => item.status === 'retrying' || item.status === 'pending')) return { status: 'retrying', error: null };
  return { status: 'completed', error: null };
}

const storedDeliveries = z.array(z.object({
  recipient: z.string().trim().min(1),
  status: z.enum(['submitted', 'failed', 'unconfigured', 'retrying', 'pending']),
  at: z.string().optional(),
  error: z.string().nullish(),
}));

interface RunRecord {
  id: number;
  delivery_json: string;
  status: string;
  error: string | null;
  finished_at: string | null;
}

// Reconcile one receipt or a whole history page in one outbox query. Never let a
// successful email hide a failed export or an interrupted scheduler process.
export function withScheduleDeliveries<T extends RunRecord>(rows: T[]) {
  const outcomes = db.prepare(`SELECT source_id, target, status, last_error, updated_at
    FROM notification_deliveries WHERE channel = 'smtp' AND event_type = 'report'
      AND source_id IN (SELECT value FROM json_each(?)) ORDER BY id`)
    .all(JSON.stringify(rows.map(row => `schedule-run:${row.id}`))) as Array<{
      source_id: string; target: string; status: string; last_error: string | null; updated_at: string;
    }>;
  const latest = new Map(outcomes.map(item => [`${item.source_id}:${item.target}`, item]));
  return rows.map(({ delivery_json, ...row }) => {
    let stored: unknown;
    try {
      stored = JSON.parse(delivery_json);
    } catch {
      // An unreadable legacy receipt cannot confirm delivery.
    }
    const parsed = storedDeliveries.safeParse(stored);
    const deliveries = (parsed.data ?? []).map(item => {
      const current = latest.get(`schedule-run:${row.id}:${item.recipient}`);
      if (!current) return { ...item, error: item.error ?? undefined };
      const status = current.status === 'sent' ? 'submitted' : current.status;
      return { recipient: current.target, status, at: current.updated_at, error: current.last_error ?? undefined };
    });
    const mailResult = ['completed', 'retrying', 'unconfigured'].includes(row.status) ||
      (row.status === 'failed' && row.error?.startsWith('Mail submission failed for '));
    return { ...row, ...(mailResult ? scheduleMailOutcome(deliveries) : {}), deliveries };
  });
}

export function scheduleRunReceipt(scheduleId: number, manualKey: string) {
  const row = db.prepare(`SELECT id, status, error, finished_at, delivery_json FROM report_schedule_runs
    WHERE schedule_id = ? AND run_key = ?`).get(scheduleId, manualKey) as RunRecord | undefined;
  if (!row) return;
  const [{ status, error }] = withScheduleDeliveries([row]);
  return { finished: !!row.finished_at, receipt: { runId: row.id, status, error, replayed: true } };
}

const isValidReportFrom = (from: string) => reportRecipients(from)?.[0] === from.toLowerCase().trim();

function isSendmailConfigured(): boolean {
  return hasSendmailTransport(isValidReportFrom);
}

async function submitReportMail(recipient: string, name: string, fileName: string, file: Buffer) {
  const sent = await submitSendmailMessage(
    {
      to: recipient,
      subject: name,
      text: 'Your scheduled MiCAS report is attached.',
      attachment: { filename: fileName, content: file },
      transportLabel: 'Mail transport',
    },
    isValidReportFrom
  );
  return sent ? 'submitted' : 'unconfigured';
}

function scheduleTimezone() {
  const enterprise = db.prepare('SELECT timezone FROM enterprises ORDER BY id LIMIT 1').get() as { timezone: string } | undefined;
  try {
    const zone = enterprise?.timezone || 'Asia/Manila';
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    return zone;
  } catch {
    return 'Asia/Manila';
  }
}

export const SCHEDULE_CONFLICT = 'Schedule settings changed. Review the latest schedule before trying again.';
export const RECIPIENT_CONFLICT = 'The recipients changed. Review the latest list before trying again.';

interface ScheduleReview {
  expectedRecipients?: string;
  expectedRevision?: string;
  requestedBy?: string;
  manualKey?: string;
}

export function runReportSchedule(
  scheduleId: number, manual = false, now = new Date(), review: ScheduleReview = {},
) {
  return runDatabaseTask(() => executeReportSchedule(scheduleId, manual, now, review));
}

async function executeReportSchedule(
  scheduleId: number, manual: boolean, now: Date, { expectedRecipients, expectedRevision, requestedBy, manualKey }: ScheduleReview,
) {
  const schedule = getReportSchedule(scheduleId);
  if (!schedule) return null;
  if (expectedRecipients !== undefined && schedule.recipients !== expectedRecipients) {
    throw Object.assign(new Error(RECIPIENT_CONFLICT), { status: 409 });
  }
  const revision = scheduleRevision(schedule);
  if (expectedRevision && expectedRevision !== revision) {
    throw Object.assign(new Error(SCHEDULE_CONFLICT), { status: 409 });
  }
  if (!schedule.configured || (!manual && !schedule.enabled) || schedule.filters_json === null || schedule.activated_at === null) return null;
  const cadence = normalizeReportCadence(schedule.frequency);
  if (!cadence) return null;

  const zone = scheduleTimezone();
  const period = getReportSchedulePeriod(cadence, now, zone, manual);
  const activatedRaw = schedule.activated_at.includes('T')
    ? schedule.activated_at
    : `${schedule.activated_at.replace(' ', 'T')}Z`;
  const activatedDate = new Date(activatedRaw);
  const activated = Number.isFinite(activatedDate.getTime())
    ? new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      }).format(activatedDate)
    : '';
  if (!manual && activated && activated > period.dueAt) return null;
  // Older automatic runs used just the start date. Two cadences can share
  // that date, so honor legacy claims only for exactly the same period.
  const runKey = manual ? (manualKey ?? randomUUID()) : `${period.startDate}/${period.endDate}`;
  if (!manual && db.prepare(`SELECT 1 FROM report_schedule_runs
    WHERE schedule_id = ? AND run_key IN (?, ?) AND end_date = ?`)
    .get(schedule.id, runKey, period.startDate, period.endDate)) return null;
  // Record the operator's request before any non-reversible delivery work.
  const id = db.transaction(() => {
    const current = getReportSchedule(schedule.id);
    if (!current || scheduleRevision(current) !== revision) {
      if (!manual) return null;
      throw Object.assign(new Error(SCHEDULE_CONFLICT), { status: 409 });
    }
    const claim = db.prepare(
      `INSERT OR IGNORE INTO report_schedule_runs (schedule_id, run_key, start_date, end_date) VALUES (?, ?, ?, ?)`
    ).run(schedule.id, runKey, period.startDate, period.endDate);
    if (!claim.changes) return null;
    const runId = Number(claim.lastInsertRowid);
    if (manual && requestedBy) {
      logAudit(requestedBy, 'RUN_REPORT_SCHEDULE', 'report_schedules', schedule.id, `Requested report schedule run #${runId}`);
    }
    return runId;
  }).immediate();
  if (id === null) return null;

  const deliveries: Array<{ recipient: string; status: string; at: string; error?: string }> = [];
  try {
    const recipients = reportRecipients(schedule.recipients);
    if (!recipients) throw new Error('The schedule has invalid recipient addresses.');
    const filters = readScheduleFilters(schedule);
    const scopeError = scheduleScopeErrors([filters]).get(0);
    if (scopeError) throw new Error(scopeError);
    const job = await writeReportExportFile({
      reportType: schedule.report_type, format: schedule.format,
      filters: { ...filters, startDate: period.startDate, endDate: period.endDate },
      generatedBy: 'Report Scheduler',
    });
    db.prepare("UPDATE report_schedule_runs SET status = 'exported', job_id = ? WHERE id = ?").run(job.jobId, id);
    const reportsRoot = path.resolve(REPORTS_DIR);
    const safePath = path.resolve(reportsRoot, path.basename(job.fileName));
    if (!safePath.startsWith(reportsRoot + path.sep) || !lstatSync(safePath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('Invalid report export file path.');
    }
    const smtpActive = isSmtpEnabled();
    const reportPayload = {
      eventType: 'report' as const,
      severity: 'info' as const,
      title: `Scheduled Report: ${schedule.name}`,
      message: `Generated ${schedule.format.toUpperCase()} report for ${period.startDate} to ${period.endDate}.`,
      occurredAt: new Date().toISOString(),
      details: {
        Report: schedule.name,
        Period: `${period.startDate} to ${period.endDate}`,
        Format: schedule.format.toUpperCase(),
        File: job.fileName,
        RecipientCount: recipients.length,
      },
    };
    const sendmailReady = !smtpActive && isSendmailConfigured();
    const sendmailFile = sendmailReady ? await readFile(safePath) : null;

    for (const recipient of recipients) {
      if (smtpActive) {
        const deliveryId = enqueueDelivery({
          channel: 'smtp',
          eventType: 'report',
          sourceId: `schedule-run:${id}`,
          target: recipient,
          subject: `[MiCAS] ${schedule.name}`,
          payload: reportPayload,
          attachmentFilename: job.fileName,
        });
        const outcome = await processDeliveryById(deliveryId);
        const deliveryStatus =
          outcome?.status === 'sent'
            ? 'submitted'
            : outcome?.status === 'retrying'
              ? 'retrying'
              : !outcome || outcome.status === 'pending'
                ? 'pending'
                : 'failed';
        deliveries.push({
          recipient,
          status: deliveryStatus,
          at: new Date().toISOString(),
          ...(outcome?.last_error ? { error: outcome.last_error } : {}),
        });
      } else {
        try {
          const status = sendmailFile
            ? await submitReportMail(recipient, schedule.name, job.fileName, sendmailFile)
            : 'unconfigured';
          deliveries.push({ recipient, status, at: new Date().toISOString() });
        } catch (error) {
          const safeError = error instanceof Error
            ? ('code' in error && error.code ? String(error.code) : error.message.slice(0, 200) || 'Mail transport failed')
            : 'Mail transport failed';
          deliveries.push({ recipient, status: 'failed', at: new Date().toISOString(), error: safeError });
        }
      }
      db.prepare('UPDATE report_schedule_runs SET delivery_json = ? WHERE id = ?').run(JSON.stringify(deliveries), id);
    }

    const webhookIds = enqueueEventNotifications(reportPayload, { sourceId: `schedule-run:${id}`, skipEmail: true });
    for (const whDeliveryId of webhookIds) {
      await processDeliveryById(whDeliveryId);
    }

    const outcome = scheduleMailOutcome(deliveries);
    db.prepare("UPDATE report_schedule_runs SET status = ?, error = ?, finished_at = datetime('now') WHERE id = ?")
      .run(outcome.status, outcome.error, id);
  } catch (error) {
    db.prepare("UPDATE report_schedule_runs SET status = 'failed', error = ?, finished_at = datetime('now') WHERE id = ?")
      .run(error instanceof Error ? error.message : 'Report run failed.', id);
  }
  db.prepare("UPDATE report_schedules SET last_run_at = datetime('now') WHERE id = ?").run(schedule.id);
  return id;
}

let timer: ReturnType<typeof setInterval> | undefined;
let running = false;
export function startReportScheduler() {
  if (timer) return;
  const tick = async () => {
    if (running || isDatabaseRestoreInProgress()) return;
    running = true;
    try {
      db.prepare(`UPDATE report_schedule_runs SET status = 'interrupted', finished_at = datetime('now')
        WHERE finished_at IS NULL AND status IN ('running','exported') AND started_at < datetime('now','-30 minutes')`).run();
      const schedules = db.prepare(`SELECT s.id FROM report_schedules s
        JOIN report_schedule_settings c ON c.schedule_id = s.id WHERE s.enabled = 1 AND c.configured = 1`).all() as Array<{ id: number }>;
      for (const { id } of schedules) {
        if (!timer || isDatabaseRestoreInProgress()) break;
        await runReportSchedule(id);
      }
    } catch (error) {
      console.error('Scheduled report check failed:', error);
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  void tick();
}

export function stopReportScheduler() {
  clearInterval(timer);
  timer = undefined;
}
