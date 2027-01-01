import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-report-workflows-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema, REPORTS_DIR, restoreDatabaseFromBackupFile, runDatabaseTask } from '../src/server/db.ts';
import { getReportSchedulePeriod, runReportSchedule } from '../src/server/report-scheduler.ts';
import { previewDataRetention, runDataRetention } from '../src/server/retention.ts';
import { buildReportDataset, resolveReportLayout, REPORT_CATALOG, writeReportExportFile } from '../src/server/reports.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { ingestRawSmdrLine } from '../src/server/smdr/collector.ts';
import { encodeFixedWidthRecord } from '../src/server/smdr/profiles.ts';
import { measureTrunkLoad } from '../src/server/trunk-concurrency.ts';

let server: http.Server;
let base: string;
let headers: Record<string, string>;
let pbx: { id: number; site_id: number };

beforeAll(async () => {
  initSchema();
  seedInitialData();
  pbx = db.prepare('SELECT id, site_id FROM pbx_systems').get() as typeof pbx;
  const id = Number(db.prepare(`INSERT INTO users (username, full_name, email, role, password_hash)
    VALUES ('report-test', 'Report Test', 'report-test@example.invalid', 'Super Administrator', '')`).run().lastInsertRowid);
  const token = signToken({ id, username: 'report-test', fullName: 'Report Test', email: 'report-test@example.invalid',
    role: 'Super Administrator', departmentId: null });
  headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const post = (url: string, body: object) => fetch(base + url, {
  method: 'POST', headers, body: JSON.stringify(body),
});

function captureRaw(raw: string, source: 'tcp' | 'import' = 'import') {
  vi.setSystemTime(new Date('2026-09-12T00:00:00Z'));
  try {
    return ingestRawSmdrLine(pbx.id, raw, source);
  } finally {
    vi.useRealTimers();
  }
}

function capture(fields: Record<string, string>) {
  return captureRaw(encodeFixedWidthRecord('level2_207', {
    date: '09/10', start_time: '08:31:00', duration: '00:00:20',
    calling_party: '4000', called_party: 'T011', completion_status: 'A',
    ...fields,
  }));
}

describe('Report workflows', () => {
  it('rejects inverted ranges and unsupported filters consistently before exporting or querying', async () => {
    for (const endpoint of ['preview', 'drilldown', 'generate']) {
      for (const invalid of [
        { startDate: '2026-09-06', endDate: '2026-09-01' }, { direction: 'typo' },
        { destinationType: 'typo' }, { trunkKey: 'TG:0' }, { search: 'x'.repeat(81) },
      ]) {
        const response = await post('/reports/' + endpoint, { reportType: 'detailed_calls', format: 'csv', ...invalid });
        expect(response.status, endpoint + JSON.stringify(invalid)).toBe(400);
      }
    }
    expect((await fetch(base + '/calls?reportType=missing', { headers })).status).toBe(400);
  });

  it('separates reused trunk identifiers by PBX through exports, drill-down and Call Records', async () => {
    db.exec('SAVEPOINT reused_trunk');
    try {
      const other = Number(db.prepare(`INSERT INTO pbx_systems (site_id, name, ip_address, system_id, collection_enabled)
        SELECT site_id, name, '192.0.2.11', '299', 0 FROM pbx_systems WHERE id = ?`).run(pbx.id).lastInsertRowid);
      const insert = db.prepare(`INSERT INTO logical_calls (pbx_id, site_id, correlation_key, started_at, ended_at,
        calling_party, called_party, direction, destination_type, outcome, billing_status,
        trunk_identifier, subscriber_charge_centavos)
        VALUES (?, ?, ?, '2023-07-03T12:00:00Z', '2023-07-03T12:01:00Z',
        '1000', '84226888', 'OUTBOUND', 'LOCAL', 'ANSWERED', 'RATED', ?, ?)`);
      insert.run(pbx.id, pbx.site_id, 'first', 'T099', 200);
      insert.run(other, pbx.site_id, 'second', ' t099 ', 300);
      const filters = { startDate: '2023-07-03', endDate: '2023-07-03', trunkKey: 'ID:T099' };
      db.exec(`INSERT INTO call_legs (raw_record_id, logical_call_id, pbx_id, parser_profile, started_at,
        duration_sec, calling_party, called_party, trunk_number, completion_status, parsed_fields_json)
        SELECT 9000 + id, id, pbx_id, 'level2_207', started_at, 60, calling_party, called_party, trunk_identifier, 'A', '[]'
        FROM logical_calls WHERE started_at = '2023-07-03T12:00:00Z'`);
      const peaks = buildReportDataset('trunk_concurrency', filters);
      expect(new Set(peaks.summaryPeaks?.map(row => row.label)).size).toBe(2);
      expect(new Set(peaks.rows.map(row => row[0])).size).toBe(2);
      const dataset = buildReportDataset('detailed_calls', { ...filters, viewMode: 'cost' }, { fullExport: true });
      const { byTrunk, combined, totals } = dataset.reconciliation;
      expect(totals.subscriberChargeCentavos).toBe(500);
      expect(byTrunk).toHaveLength(2);
      expect(combined).toHaveLength(2);
      expect(new Set(dataset.rows.map(row => row[1])).size).toBe(2);
      for (const row of [...byTrunk, ...combined]) {
        const pbxId = row.subscriberChargeCentavos === 200 ? pbx.id : other;
        expect(row.drillFilter).toMatchObject({ pbxId, trunkKey: 'ID:T099' });
        const drill = await (await post('/reports/drilldown', row.drillFilter)).json();
        const query = new URLSearchParams(JSON.parse(JSON.stringify(row.drillFilter)));
        const calls = await (await fetch(base + '/calls?' + query, { headers })).json();
        for (const data of [drill, calls]) {
          expect(data.total).toBe(1);
          expect(data.items[0].pbx_id).toBe(pbxId);
        }
      }
      expect((await post('/reports/drilldown', { ...byTrunk[0].drillFilter, pbxId: 0 })).status).toBe(400);
    } finally {
      db.exec('ROLLBACK TO reused_trunk; RELEASE reused_trunk');
    }
  });

  it('keeps report conditions, ANI search and paging consistent through Call Records for every template', async () => {
    db.exec('SAVEPOINT report_drill');
    try {
      const insert = db.prepare(`INSERT INTO logical_calls (pbx_id, site_id, correlation_key, started_at, ended_at,
        calling_party, called_party, direction, destination_type, outcome, billing_status,
        ani, call_identifier, account_code, leg_count, total_duration_sec, subscriber_charge_centavos)
        VALUES (?, ?, ?, '2026-09-01T08:30:00Z', '2026-09-01T08:31:00Z', '1000', '2000',
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const id = insert.run(pbx.id, pbx.site_id, 'a', 'OUTBOUND', 'IDD', 'ANSWERED', 'RATED',
        'needle', 'A', 'AC01', 2, 1050, 9000).lastInsertRowid;
      insert.run(pbx.id, pbx.site_id, 'b', 'INTERNAL', 'PRIVATE_NETWORK', 'FAILED', 'FREE',
        'needle', 'B', '', 1, 30, 0);
      insert.run(pbx.id, pbx.site_id, 'c', 'INBOUND', 'MOBILE', 'ANSWERED', 'UNRATED',
        'needle', 'C', null, 1, 60, 0);
      insert.run(pbx.id, pbx.site_id, 'd', 'OUTBOUND', 'IDD', 'ANSWERED', 'RATED',
        'different', 'needle', 'AC02', 3, 1500, 10000);
      db.prepare('INSERT INTO call_charges (logical_call_id, trace_json) VALUES (?, ?)')
        .run(id, JSON.stringify({ matchedRateName: 'Superseded rate' }));
      db.prepare("INSERT INTO call_charges (logical_call_id, trace_json) VALUES (?, 'bad historical trace')").run(id);
      for (const { id: reportType } of REPORT_CATALOG) {
        const filters = { reportType, search: 'needle', startDate: '2026-09-01', endDate: '2026-09-01' };
        const preview = await (await post('/reports/preview', { ...filters, viewMode: 'usage' })).json();
        const summary = buildReportDataset(reportType, filters);
        expect(summary.reconciliation.totals.calls, reportType).toBe(preview.totalCalls);
        if (reportType === 'trunk_concurrency') {
          expect(summary.summaryPeaks).toEqual([]); // No SMDR legs in this fixture.
        } else {
          const series = summary.groupBy === 'call' ? summary.reconciliation.byTrunk : summary.summaryGroups!;
          for (const field of ['calls', 'answeredCalls', 'durationSec', 'baseCostCentavos', 'totalWithTaxCentavos'] as const) {
            expect(series.reduce((sum, row) => sum + row[field], 0), reportType).toBe(preview.reconciliation.totals[field]);
          }
        }
        const drill = await (await post('/reports/drilldown', { ...filters, page: 900 })).json();
        const calls = await fetch(base + '/calls?' + new URLSearchParams(filters), { headers }).then(res => res.json());
        expect(drill.page).toBe(1);
        expect(drill.total, reportType).toBe(preview.totalCalls);
        expect(calls.total, reportType).toBe(drill.total);
        expect(calls.directionSummary.ALL.count).toBe(drill.total);
        expect(calls.items.map((r: { id: number }) => r.id), reportType)
          .toEqual(drill.items.map((r: { id: number }) => r.id));
        if (reportType === 'toll_fraud_exceptions') {
          expect(drill.items).toMatchObject([{ id, matched_rule_name: null }]);
        }
      }
    } finally {
      db.exec('ROLLBACK TO report_drill; RELEASE report_drill');
    }
  });

  it('includes the last fractional second of the requested day across reports and Call Records', async () => {
    db.exec('SAVEPOINT final_second');
    try {
      const call = capture({ date: '09/01', called_party: 'T099' });
      db.prepare("UPDATE logical_calls SET started_at='9999-12-31T23:59:59.900Z' WHERE id=?").run(call.logicalCallId);
      const dates = { startDate: '9999-12-31', endDate: '9999-12-31' };
      expect(buildReportDataset('detailed_calls', dates).totalCalls).toBe(1);
      const response = await fetch(base + '/calls?' + new URLSearchParams(dates), { headers });
      expect((await response.json()).total).toBe(1);
    } finally { db.exec('ROLLBACK TO final_second; RELEASE final_second'); }
  });

  it('checks saved and scheduled columns without reading call data', async () => {
    const prepare = vi.spyOn(db, 'prepare');
    try {
      const reportType = 'trunk_concurrency';
      const filters = { columns: ['Peak occupied channels', 'Controller / trunk'] };
      const schedule = { name: 'Peak channels', reportType, frequency: 'weekly', format: 'csv',
        recipients: 'scope@example.invalid', filters, enabled: false };
      expect((await post('/reports/saved', { name: schedule.name, reportType, filters })).status).toBe(201);
      expect((await post('/reports/schedules', schedule)).status).toBe(201);
      for (const columns of [['Calls'], ['Controller / trunk', 'Controller / trunk']]) {
        expect((await post('/reports/schedules', { ...schedule, filters: { columns } })).status).toBe(400);
      }
      expect(prepare.mock.calls.some(([sql]) => /\b(logical_calls|call_legs|call_charges)\b/i.test(sql))).toBe(false);
    } finally {
      prepare.mockRestore();
    }
    for (const viewMode of ['usage', 'cost', 'standard'] as const) {
      for (const reportType of ['trunk_concurrency', 'detailed_calls', 'monthly_accounting']) {
        const { columns } = resolveReportLayout(reportType, { viewMode });
        const projection = [columns.at(-1)!, columns[0]];
        const data = buildReportDataset(reportType, { viewMode, columns: projection });
        expect(data.columns).toEqual(projection);
        expect(data.rows.every(row => row.length === projection.length)).toBe(true);
      }
    }
  });

  it('projects saved columns and compares equal date ranges with exact metric drill-downs', async () => {
    const filters = {
      startDate: '2026-09-08', endDate: '2026-09-10', siteId: pbx.site_id,
      groupBy: 'dept', columns: ['Calls'],
    };
    const saved = await post('/reports/saved', { name: 'Chargeback', reportType: 'monthly_accounting', filters });
    expect(saved.status).toBe(201);
    const list = await fetch(base + '/reports/saved', { headers }).then((res) => res.json());
    expect(list.reports[0].filters).toEqual(filters);
    const preview = await post('/reports/preview', { reportType: 'monthly_accounting', ...filters }).then((res) => res.json());
    expect(preview.columns).toEqual(['Calls']);

    const answered = capture({ date: '09/10', dialed_digits: '09175550123', call_identifier: 'A3210123' });
    const unanswered = capture({ date: '09/08', completion_status: 'U', duration: '00:00:00' });
    capture({ date: '09/07', completion_status: 'B', duration: '00:00:00' });
    const daily = buildReportDataset('daily_usage', { ...filters, groupBy: 'day' });
    expect(daily.columns).toEqual(['Calls']);
    expect(daily.summaryGroups?.map(row => [row.label, row.calls, row.answeredCalls])).toEqual([
      ['2026-09-08', 1, 0], ['2026-09-10', 1, 1],
    ]);
    expect(buildReportDataset('daily_usage', { ...filters, groupBy: 'day' }, { fullExport: true }).summaryGroups).toBeUndefined();
    const compare = await post('/reports/compare', { filters }).then((res) => res.json());
    expect(compare.current.totals).toMatchObject({ calls: 2, unanswered: 1 });
    expect(compare.current.totals.carrierCost).toBeGreaterThan(0);
    expect(compare.current.totals.internalCharges).toBeGreaterThan(0);
    expect(compare.previous).toMatchObject({ startDate: '2026-09-05', endDate: '2026-09-07', totals: { calls: 1, unanswered: 0 } });
    const drill = await post('/reports/compare', { filters, metric: 'unanswered' }).then((res) => res.json());
    expect(drill.items.map((item: { id: number }) => item.id)).toEqual([unanswered.logicalCallId]);

    const previous = await post('/reports/compare', { filters, metric: 'calls', period: 'previous', page: 50 });
    expect(await previous.json()).toMatchObject({ total: 1, page: 1, items: [
      { started_at: expect.stringMatching(/^2026-09-07/) },
    ] });
    const detail = await fetch(base + '/calls/' + answered.logicalCallId, { headers }).then((res) => res.json());
    expect(detail.timeline).toMatchObject({ origin: '4000', chargeLegId: detail.legs[0].id });
    expect(detail.legs[0]).toMatchObject({ outcome: 'ANSWERED', trunk_number: 'T011' });
  });

  it('uses closed Manila calendar periods, saves exports, and records mail submission per recipient', async () => {
    const due = new Date('2026-12-01T00:00:00Z');
    expect(getReportSchedulePeriod('monthly', due, 'Asia/Manila')).toMatchObject({ startDate: '2026-11-01', endDate: '2026-11-30' });
    expect(getReportSchedulePeriod('weekly', due, 'Asia/Manila')).toMatchObject({ startDate: '2026-11-23', endDate: '2026-11-29' });

    const response = await post('/reports/schedules', {
      name: 'Chargeback', reportType: 'monthly_accounting', frequency: 'monthly', format: 'csv', activateExecution: true,
      recipients: 'finance@example.invalid, audit@example.invalid', filters: { columns: ['Calls'] },
    });
    expect(response.status).toBe(201);
    const schedule = await response.json();
    db.prepare("UPDATE report_schedule_settings SET activated_at = '2026-11-01 00:00:00' WHERE schedule_id = ?").run(schedule.id);

    const mail = path.join(dataDir, 'mail.log');
    const transport = path.join(dataDir, 'fake-sendmail');
    fs.writeFileSync(transport, '#!/bin/sh\ncat >> "$MICAS_TEST_TRANSPORT_LOG"\n', { mode: 0o700 });
    vi.stubEnv('SMDR_REPORT_SENDMAIL', transport);
    vi.stubEnv('SMDR_REPORT_FROM', 'micas@example.invalid');
    vi.stubEnv('MICAS_TEST_TRANSPORT_LOG', mail);
    try {
      expect(await runReportSchedule(schedule.id, false, due)).toBeTypeOf('number');
      expect(await runReportSchedule(schedule.id, false, due)).toBeNull();
      const history = await fetch(base + `/reports/schedules/${schedule.id}/runs`, { headers }).then((res) => res.json());
      expect(history.runs).toHaveLength(1);
      expect(history.runs[0]).toMatchObject({ status: 'completed', deliveries: [
        { recipient: 'finance@example.invalid', status: 'submitted' },
        { recipient: 'audit@example.invalid', status: 'submitted' },
      ] });
      const job = db.prepare('SELECT file_name FROM report_jobs WHERE id = ?').get(history.runs[0].job_id) as { file_name: string };
      expect(history.runs[0].file_name).toBe(job.file_name);
      expect(fs.readFileSync(path.join(REPORTS_DIR, job.file_name), 'utf8').split('\r\n')[0]).toBe('\uFEFFCalls');
      expect(fs.readFileSync(mail, 'utf8')).toContain('Content-Transfer-Encoding: base64');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps draft schedule restrictions through activation and rejects unknown filters', async () => {
    const config = {
      name: 'Draft', reportType: 'monthly_accounting', frequency: 'monthly', format: 'csv',
      recipients: 'draft@example.invalid', filters: { siteId: pbx.site_id, departmentId: 'unassigned', columns: ['Calls'] },
    };
    const { id } = await (await post('/reports/schedules', config)).json();
    const catalog = await fetch(base + '/reports/catalog', { headers }).then((res) => res.json());
    expect(catalog.schedules).toContainEqual(expect.objectContaining({ id, configured: 0, missing_settings: 0 }));
    expect(await runReportSchedule(id, true)).toBeNull();
    const activation = await fetch(base + '/reports/schedules/' + id, {
      method: 'PUT', headers, body: JSON.stringify({ activateExecution: true }),
    });
    expect(activation.status).toBe(200);
    vi.stubEnv('SMDR_REPORT_SENDMAIL', '');
    try {
      const runId = await runReportSchedule(id, true);
      const stored = db.prepare(`SELECT j.filters_json FROM report_schedule_runs r
        JOIN report_jobs j ON j.id = r.job_id WHERE r.id = ?`).pluck().get(runId);
      expect(JSON.parse(String(stored))).toMatchObject({ siteId: pbx.site_id, departmentUnassigned: true, columns: ['Calls'] });
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await post('/reports/schedules', { ...config, filters: { departmentID: 1 } })).status).toBe(400);
  });

  it('allows a new cadence with the same start date and honors legacy automatic runs', async () => {
    const { id } = await (await post('/reports/schedules', {
      name: 'New cadence', reportType: 'monthly_accounting', frequency: 'daily', format: 'csv',
      recipients: 'finance@example.invalid', activateExecution: true,
    })).json();
    db.prepare("UPDATE report_schedule_settings SET activated_at = '2026-10-01' WHERE schedule_id = ?").run(id);
    db.prepare(`INSERT INTO report_schedule_runs (schedule_id, run_key, start_date, end_date, status, finished_at)
      VALUES (?, '2026-11-01', '2026-11-01', '2026-11-01', 'completed', datetime('now'))`).run(id);
    vi.stubEnv('SMDR_REPORT_SENDMAIL', '');
    try {
      expect(await runReportSchedule(id, false, new Date('2026-11-02T00:00:00Z'))).toBeNull();
      db.prepare("UPDATE report_schedules SET frequency = 'monthly' WHERE id = ?").run(id);
      const due = new Date('2026-12-01T00:00:00Z');
      expect(await runReportSchedule(id, false, due)).toBeTypeOf('number');
      expect(await runReportSchedule(id, false, due)).toBeNull();
      const running = runReportSchedule(id, true);
      expect(await runReportSchedule(id, true)).toBeNull();
      await running;
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('exports all detail rows while keeping the interactive preview capped', async () => {
    db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < 501)
      INSERT INTO logical_calls (pbx_id, site_id, correlation_key, started_at, ended_at,
        calling_party, called_party, direction, destination_type, outcome, billing_status)
      SELECT ?, ?, 'large-export-' || i, '2026-08-01T08:30:00Z', '2026-08-01T08:31:00Z',
        '1000', '2000', 'INTERNAL', 'PRIVATE', 'ANSWERED', 'FREE' FROM seq`).run(pbx.id, pbx.site_id);
    const filters = { startDate: '2026-08-01', endDate: '2026-08-01', columns: ['Extension'] };
    const detail = buildReportDataset('detailed_calls', filters);
    expect(detail.rows).toHaveLength(500);
    expect(detail.totalCalls).toBe(501);
    expect(detail.reconciliation.byTrunk[0].calls).toBe(501);
    expect(detail.reconciliation.byDestination[0].calls).toBe(501);
    const result = await writeReportExportFile({ reportType: 'detailed_calls', format: 'csv', filters, generatedBy: 'test' });
    expect(result.rowCount).toBe(501);
    expect(fs.readFileSync(path.join(REPORTS_DIR, result.fileName), 'utf8').split('\n')).toHaveLength(502);
    const workbook = await writeReportExportFile({
      reportType: 'detailed_calls', format: 'xlsx', filters, generatedBy: 'test',
    });
    expect(workbook.rowCount).toBe(501);
    expect(fs.readFileSync(path.join(REPORTS_DIR, workbook.fileName)).subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
  });

  it('correlates chained transfers without merging distant calls with reused Call IDs', () => {
    const first = capture({ date: '09/02', call_identifier: 'A3210551' });
    const second = capture({ date: '09/02', start_time: '08:31:20', call_identifier: 'A3210552',
      associated_call_id: 'A3210551', transfer_flag: 'x' });
    const third = capture({ date: '09/02', start_time: '08:31:40', call_identifier: 'A3210553',
      associated_call_id: 'A3210552' });
    const reused = capture({ date: '09/03', call_identifier: 'A3210551' });
    expect(first.logicalCallId).not.toBeNull();
    expect(second.logicalCallId).toBe(first.logicalCallId);
    expect(third.logicalCallId).toBe(first.logicalCallId);
    expect(reused.logicalCallId).not.toBe(first.logicalCallId);
  });

  it('rejects restores while report tasks are in progress and uses the last closed week for manual runs', async () => {
    const monday = new Date('2026-12-06T20:00:00Z');
    expect(getReportSchedulePeriod('weekly', monday, 'Asia/Manila').endDate).toBe('2026-11-29');
    expect(getReportSchedulePeriod('weekly', monday, 'Asia/Manila', true).endDate).toBe('2026-12-06');
    await runDatabaseTask(async () => {
      await expect(restoreDatabaseFromBackupFile('unused.db')).rejects.toThrow(/active database backups/);
    });
  });

  it('does not count endpoint ties or repeated transfer legs as an additional occupied channel', () => {
    const measured = measureTrunkLoad([
      { callId: 1, trunk: 'T011', start: 0, end: 20_000 },
      { callId: 1, trunk: 'T011', start: 10_000, end: 30_000 },
      { callId: 1, trunk: 'T012', start: 15_000, end: 20_000 },
      { callId: 2, trunk: 'T013', start: 20_000, end: 25_000 },
    ], 2);
    expect(measured).toMatchObject({ peakCalls: 2, peakChannels: 2, nearCapacitySec: 10 });
  });

  it('uses the reported trunk and transfer targets from the MiVB guide legacy example', () => {
    // MiVB 10.5 Data Interface Specification Guide, §6 / multiple extension
    // unsupervised transfers to a path. Use native byte offsets for the
    // reported transfer records alongside a separate synthetic trunk call.
    const group = Number(db.prepare(`INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, channel_count)
      VALUES (?, 'TEST-LOAD', 'Transfer verification', 'public', 2)`).run(pbx.id).lastInsertRowid);
    for (const trunk of ['T011', 'T012']) {
      db.prepare('INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier) VALUES (?, ?, ?)').run(pbx.id, group, trunk);
    }
    for (const [called, target, duration] of [
      ['4000', '5000', '00:00:20'], ['5000', 'P002', '00:00:20'], ['P002', '', '00:01:55'],
    ]) {
      const columns = Array<string>(90).fill(' ');
      const fields: Array<[number, string]> = [
        [2, '09/11'], [8, '08:31'], [15, duration], [24, 'T011'], [30, '005'],
        [34, called], [62, called], [66, target ? 'X' : ' '], [68, target], [86, '001'],
      ];
      for (const [column, value] of fields) columns.splice(column - 1, value.length, ...value);
      expect(captureRaw(columns.join(''), 'tcp').parseStatus).toBe('parsed');
    }
    capture({ date: '09/11', called_party: 'T012', start_time: '08:31:10', duration: '00:00:10' });
    const result = buildReportDataset('trunk_concurrency', {
      startDate: '2026-09-11', endDate: '2026-09-11', trunkKey: `TG:${group}`,
    });
    expect(result.rows[0].slice(1, 5)).toEqual([2, 2, 2, '00:00:10']);
    expect(result.summaryPeaks).toEqual([{ label: result.rows[0][0], calls: 2, channels: 2, capacity: 2 }]);
  });
  it('retains parsed legs after raw expiration and removes them when their parent call expires', async () => {
    const retained = capture({ date: '09/04', call_identifier: 'A3210554' });
    db.prepare("UPDATE raw_smdr_records SET received_at = '2026-09-04T08:40:00Z' WHERE id = ?").run(retained.rawRecordId);
    const policy = { rawRecordsDays: 7, callRecordsDays: 0, archiveBeforePurge: false };
    const now = Date.parse('2026-10-20T00:00:00Z');
    runDataRetention({ policyOverride: policy, now });
    expect(db.prepare('SELECT id FROM raw_smdr_records WHERE id = ?').get(retained.rawRecordId)).toBeUndefined();
    const response = await fetch(base + '/calls/' + retained.logicalCallId, { headers });
    expect(response.status).toBe(200);
    const detail = await response.json();
    expect(detail.legs).toMatchObject([{ raw_record_id: retained.rawRecordId, raw_text: null }]);
    runDataRetention({ policyOverride: { ...policy, callRecordsDays: 30 }, now });
    expect(db.prepare('SELECT id FROM call_legs WHERE raw_record_id = ?').get(retained.rawRecordId)).toBeUndefined();
  });



  it('keeps the receiving extension separate from withheld or available inbound ANI', async () => {
    const incoming = capture({ date: '09/01', calling_party: 'T011', called_party: '4210' });
    const filters = { startDate: '2026-09-01', endDate: '2026-09-01' };
    db.prepare("UPDATE logical_calls SET extension_number = NULL WHERE id = ?").run(incoming.logicalCallId);
    expect(buildReportDataset('inbound_detail', filters).rows[0].slice(2, 4)).toEqual(['4210', '-']);
    expect((await (await post('/reports/drilldown', { reportType: 'inbound_detail', ...filters })).json()).items)
      .toMatchObject([{ resolved_extension: '4210', other_party: '-' }]);
    expect(buildReportDataset('inbound_detail', { ...filters, groupBy: 'dest' }).rows[0][0]).toBe('Unknown');
    expect(buildReportDataset('extension_summary', filters).rows[0][0]).toBe('4210');
    db.prepare("UPDATE logical_calls SET ani = '09171234567' WHERE id = ?").run(incoming.logicalCallId);
    expect(buildReportDataset('inbound_detail', filters).rows[0][3]).toBe('09171234567');
    expect((await (await post('/reports/drilldown', { reportType: 'inbound_detail', ...filters })).json()).items)
      .toMatchObject([{ resolved_extension: '4210', other_party: '09171234567' }]);
    expect(buildReportDataset('inbound_detail', { ...filters, search: '09171234567' }).totalCalls).toBe(1);
  });

  it('protects quarantine and recently resolved errors when raw SMDR expires first', () => {
    const raw = captureRaw('invalid SMDR line');
    const id = raw.rawRecordId;
    db.prepare("UPDATE raw_smdr_records SET received_at = '2020-01-01' WHERE id = ?").run(id);
    const policy = { rawRecordsDays: 7, callRecordsDays: 0, eventsAndAlertsDays: 30, archiveBeforePurge: false };
    const now = Date.parse('2020-03-01T00:00:00Z');
    const error = db.prepare('SELECT resolved FROM smdr_parse_errors WHERE raw_record_id = ?');
    expect(error.get(id)).toEqual({ resolved: 0 });
    expect(previewDataRetention(policy, now).counts.rawRecords).toBe(0);
    runDataRetention({ policyOverride: policy, now });
    expect(error.get(id)).toEqual({ resolved: 0 });
    db.prepare("UPDATE smdr_parse_errors SET resolved = 1, resolved_at = '2020-02-28' WHERE raw_record_id = ?").run(id);
    runDataRetention({ policyOverride: policy, now });
    expect(error.get(id)).toEqual({ resolved: 1 });
    const later = Date.parse('2020-05-01T00:00:00Z');
    expect(previewDataRetention({ ...policy, eventsAndAlertsDays: 0 }, later).counts.rawRecords).toBe(0);
    expect(previewDataRetention(policy, later).counts.rawRecords).toBe(1);
    runDataRetention({ policyOverride: policy, now: later });
    expect(error.get(id)).toBeUndefined();
    expect(db.prepare('SELECT id FROM raw_smdr_records WHERE id = ?').get(id)).toBeUndefined();
  });

  it('stops a broken schedule before export and retains the file if mail submission fails', async () => {
    const config = {
      name: 'Daily calls', reportType: 'detailed_calls', frequency: 'daily', format: 'csv',
      activateExecution: true, recipients: 'finance@example.invalid',
    };
    expect((await post('/reports/schedules', { ...config, filters: { direction: 'typo' } })).status).toBe(400);
    const { id } = await (await post('/reports/schedules', config)).json();
    const update = db.prepare('UPDATE report_schedule_settings SET filters_json = ? WHERE schedule_id = ?');
    const run = db.prepare('SELECT * FROM report_schedule_runs WHERE id = ?');
    vi.stubEnv('SMDR_REPORT_SENDMAIL', '/bin/false');
    vi.stubEnv('SMDR_REPORT_FROM', 'micas@example.invalid');
    try {
      for (const broken of ['{', 'null', '{"siteId":"oops"}', '{"department":10}']) {
        update.run(broken, id);
        const result = run.get(await runReportSchedule(id, true));
        expect(result).toMatchObject({ status: 'failed', job_id: null, delivery_json: '[]' });
      }
      update.run('{}', id);
      const failure = run.get(await runReportSchedule(id, true)) as { delivery_json: string };
      expect(failure).toMatchObject({ status: 'failed', job_id: expect.any(Number) });
      expect(JSON.parse(failure.delivery_json)).toMatchObject([{ status: 'failed' }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

it('protects locked call history on controller deletion and shows disabled collection immediately', async () => {
  const id = db.prepare(`INSERT INTO pbx_systems (site_id, name, ip_address, smdr_port, system_id, collection_enabled, status)
    VALUES (?, 'Protected PBX', '127.0.0.1', 1752, '099', 1, 'connected')`).run(pbx.site_id).lastInsertRowid;
  const toggle = await post('/pbx/' + id + '/toggle', {});
  expect(toggle.status).toBe(200);
  expect(db.prepare('SELECT status FROM pbx_systems WHERE id = ?').pluck().get(id)).toBe('disabled');
  const period = db.prepare(`INSERT INTO billing_periods (period_code, start_date, end_date, status)
    VALUES ('2023-01', '2023-01-01', '2023-01-31', 'locked')`).run().lastInsertRowid;
  db.prepare(`INSERT INTO logical_calls (pbx_id, site_id, correlation_key, started_at, ended_at,
    calling_party, called_party, direction, destination_type, outcome, billing_status)
    VALUES (?, ?, 'locked-test', '2023-01-14T09:00:00Z', '2023-01-14T09:01:00Z',
    '1234', 'T001', 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED')`).run(id, pbx.site_id);
  const remove = () => fetch(base + '/pbx/' + id, { method: 'DELETE', headers });
  expect((await remove()).status).toBe(409);
  db.prepare("UPDATE logical_calls SET billing_period_id = ?, started_at = '2022-12-31T23:59:00Z' WHERE pbx_id = ?").run(period, id);
  expect((await remove()).status).toBe(409);
  expect(db.prepare('SELECT count(*) FROM logical_calls WHERE pbx_id = ?').pluck().get(id)).toBe(1);
});

it('requires a session for the SMDR reference guide', async () => {
  const url = base + '/docs/smdr-options';
  expect((await fetch(url)).status).toBe(401);
  const guide = await fetch(url, { headers });
  expect(guide.status).toBe(200);
  expect(guide.headers.get('content-type')).toBe('application/pdf');
  expect(Buffer.from(await guide.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
});

it('keeps distinct people, departments, sites, extensions and routes separate when labels match', () => {
  db.exec('SAVEPOINT namesakes');
  try {
    for (const code of ['EAST', 'WEST']) {
      const site = db.prepare("INSERT INTO sites(enterprise_id,site_code,name) VALUES (1,?,'Office')").run(code).lastInsertRowid;
      const controller = db.prepare("INSERT INTO pbx_systems(site_id,name,ip_address,system_id,collection_enabled) VALUES (?,?,'192.0.2.1',?,0)")
        .run(site, code, code).lastInsertRowid;
      const dept = db.prepare("INSERT INTO departments(site_id,name) VALUES (?,'Service')").run(site).lastInsertRowid;
      const emp = db.prepare("INSERT INTO employees(site_id,department_id,employee_code,full_name) VALUES (?,?,?,'Alex Cruz')")
        .run(site, dept, code).lastInsertRowid;
      const trunk = db.prepare("INSERT INTO trunk_groups(pbx_id,group_code,name) VALUES (?,'01','Carrier')").run(controller).lastInsertRowid;
      db.prepare(`INSERT INTO logical_calls(pbx_id,site_id,department_id,employee_id,trunk_group_id,extension_number,
        correlation_key,started_at,ended_at,direction,destination_type,outcome,billing_status,calling_party,called_party,base_cost_centavos)
        VALUES (?,?,?,?,?,'3100',?,'2021-02-12','2021-02-12','OUTBOUND','MOBILE','ANSWERED','RATED','3100','T001',?)`)
        .run(controller, site, dept, emp, trunk, code, code === 'EAST' ? 100 : 200);
    }
    for (const groupBy of ['emp', 'dept', 'site', 'ext', 'tg'] as const) {
      const filters = { startDate: '2021-02-12', endDate: '2021-02-12', groupBy };
      const data = buildReportDataset('custom_builder', filters);
      expect(data.rows, groupBy).toHaveLength(2);
      expect(data.summaryGroups?.map(row => row.baseCostCentavos)).toEqual([200, 100]);
      expect(new Set(data.rows.map(row => row[0])).size).toBe(2);
      expect(data.rows.map(row => row[0])).toEqual(data.summaryGroups?.map(g => g.label));
      expect(buildReportDataset('custom_builder', filters, {fullExport:true}).rows).toEqual(data.rows);
    }
  } finally {
    db.exec('ROLLBACK TO namesakes; RELEASE namesakes');
  }
});

it('counts each call once with legacy duplicate account mappings and unifies case variants', async () => {
  db.exec('SAVEPOINT legacy_codes');
  try {
    db.exec(`INSERT INTO account_codes(code,description) VALUES ('ABC','First project'),(' abc ','Old alias');
      INSERT INTO logical_calls(pbx_id,site_id,correlation_key,started_at,ended_at,direction,destination_type,
        outcome,billing_status,calling_party,called_party,account_code,subscriber_charge_centavos)
      VALUES (1,1,'acct-A','2021-03-09','2021-03-09','OUTBOUND','LOCAL','ANSWERED','RATED','301','T001','ABC',123),
             (1,1,'acct-B','2021-03-09','2021-03-09','OUTBOUND','LOCAL','ANSWERED','RATED','302','T001','abc',234)`);
    const filters = { startDate: '2021-03-09', endDate: '2021-03-09' };
    const data = buildReportDataset('account_code_accounting', filters);
    expect(data.totalCalls).toBe(2);
    expect(data.rows).toHaveLength(1);
    expect(data.summaryGroups?.[0]).toMatchObject({label:'ABC — First project', subscriberChargeCentavos:357});
    const drill = await (await post('/reports/drilldown', {reportType:'account_code_accounting', ...filters})).json();
    const list = await fetch(base + '/calls?' + new URLSearchParams(filters), {headers}).then(r => r.json());
    for (const result of [drill, list]) {
      expect(result.total).toBe(2);
      expect(result.items).toHaveLength(2);
      expect(result.items[0].account_code_description).toBe('First project');
    }
  } finally {
    db.exec('ROLLBACK TO legacy_codes; RELEASE legacy_codes');
  }
});

it('keeps PDF page numbers on their data page', async () => {
  const job = await writeReportExportFile({reportType:'detailed_calls',format:'pdf',
    filters:{startDate:'2002-01-01',endDate:'2002-01-01'},generatedBy:'test'});
  const pdf = fs.readFileSync(path.join(REPORTS_DIR, job.fileName), 'latin1');
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
});

describe('Trunk occupancy scope', () => {
  const reportType = 'trunk_concurrency';
  const dates = { startDate: '2026-08-20', endDate: '2026-08-20' };
  const request = async (path: string, body: object) => {
    const res = await post('/reports/' + path, { reportType, ...body });
    expect(res.status).toBe(200);
    return res.json();
  };

  it('counts only public channels occupied for positive time inside the window, including carry-in', async () => {
    db.exec('SAVEPOINT occupancy');
    try {
      const group = db.prepare(`INSERT INTO trunk_groups(pbx_id,group_code,name,trunk_type)
        VALUES (?, 'PRIVATE80','Private tie','private')`).run(pbx.id).lastInsertRowid;
      db.prepare("INSERT INTO trunks (pbx_id,trunk_group_id,trunk_identifier) VALUES (?,?,'T082')").run(pbx.id, group);
      const carry = capture({ date: '08/19', start_time: '23:59:50', called_party: 'T080' });
      capture({ date: '08/19', start_time: '23:59:40', called_party: 'T081' });
      capture({ date: '08/20', called_party: 'T082' });
      capture({ date: '08/20', called_party: '4030' });
      capture({ date: '08/20', called_party: 'T083', duration: '00:00:00' });
      capture({ date: '08/21', start_time: '00:00:00', called_party: 'T084' });
      const summary = await request('preview', dates);
      expect(summary.rows).toHaveLength(1);
      expect(summary.rows[0].slice(5, 7)).toEqual(['2026-08-20T00:00:00.000Z', '2026-08-20T00:00:10.000Z']);
      expect(summary.totalCalls).toBe(1);
      expect((await request('preview', { ...dates, siteId: pbx.site_id + 1000 })).summaryPeaks).toEqual([]);
      expect((await request('preview', { ...dates, departmentId: 99999 })).totalCalls).toBe(0);
      expect((await request('preview', { ...dates, trunkKey: 'NONE' })).totalCalls).toBe(0);
      for (const viewMode of ['usage', 'cost'] as const) {
        expect(buildReportDataset(reportType, { ...dates, viewMode }, { fullExport: true }).totalCalls).toBe(1);
      }
      expect((await request('compare', { filters: dates })).current.totals.calls).toBe(1);
      expect((await request('drilldown', dates)).items).toMatchObject([{ id: carry.logicalCallId }]);
      const calls = await fetch(base + '/calls?' + new URLSearchParams({ reportType, ...dates }), { headers });
      expect((await calls.json()).items).toMatchObject([{ id: carry.logicalCallId }]);
    } finally { db.exec('ROLLBACK TO occupancy; RELEASE occupancy'); }
  });

  it('counts a transfer once and keeps both occupied and primary trunk filters during drill-through', async () => {
    db.exec('SAVEPOINT transfers');
    try {
      const first = capture({ date: '08/20', called_party: 'T080' });
      capture({ date: '08/20', start_time: '09:30:00', called_party: 'T080' });
      const second = capture({ date: '08/20', start_time: '10:00:00', called_party: 'T081' });
      for (const seconds of [5, 12]) {
        db.prepare(`INSERT INTO call_legs(raw_record_id, logical_call_id, pbx_id, parser_profile, started_at,
          duration_sec, calling_party, called_party, trunk_number, completion_status, parsed_fields_json)
          VALUES (?, ?, ?, 'level2_207', ?, 10, '4000', 'T081', 'T081', 'A', '[]')`)
          .run(9000 + seconds, first.logicalCallId, pbx.id, '2026-08-20T08:31:' + String(seconds).padStart(2, '0') + 'Z');
      }
      const filters = { ...dates, trunkKey: 'ID:T081' };
      const summary = await request('preview', filters);
      expect(summary.totalCalls).toBe(2);
      expect(summary.summaryPeaks).toMatchObject([{ calls: 1, channels: 1 }]);
      const rows = summary.reconciliation.byTrunk;
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        const id = row.trunkKey === 'ID:T080' ? first.logicalCallId : second.logicalCallId;
        expect((await request('drilldown', row.drillFilter)).items).toMatchObject([{ id }]);
        const calls = await fetch(base + '/calls?' + new URLSearchParams(row.drillFilter), { headers });
        expect((await calls.json()).items).toMatchObject([{ id }]);
      }
    } finally { db.exec('ROLLBACK TO transfers; RELEASE transfers'); }
  });
});

it('requires review of changed schedule settings even when the recipients match', async () => {
  const recipients = 'same@example.invalid';
  const { id } = await (await post('/reports/schedules', {
    name: 'Reviewed weekly', reportType: 'daily_usage', frequency: 'weekly', format: 'csv',
    recipients, enabled: false, activateExecution: true,
  })).json();
  const url = '/reports/schedules/' + id;
  async function latest() {
    const catalog = await (await fetch(base + '/reports/catalog', { headers })).json();
    return catalog.schedules.find((s: { id: number }) => s.id === id);
  }
  const update = (body: object) => fetch(base + url, { method: 'PUT', headers, body: JSON.stringify(body) });
  const before = await latest();
  const review = { expectedRecipients: recipients, expectedRevision: before.revision };
  expect(before.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(before).not.toHaveProperty('filters_json');
  expect((await update({ ...review, frequency: 'monthly' })).status).toBe(200);
  expect((await post(url + '/run', review)).status).toBe(409);
  expect((await update({ ...review, enabled: true })).status).toBe(409);
  expect((await update({ ...review, recipients: 'stale@example.invalid' })).status).toBe(409);
  const month = await latest();
  expect(month).toMatchObject({ frequency: 'monthly', enabled: 0, recipients });
  db.prepare("UPDATE report_schedule_settings SET filters_json='broken' WHERE schedule_id=?").run(id);
  expect((await latest()).invalid_settings).toBe(true);
  expect((await post(url + '/run', { expectedRevision: month.revision })).status).toBe(409);
  expect(db.prepare('SELECT 1 FROM report_schedule_runs WHERE schedule_id=?').get(id)).toBeUndefined();
});

it('rejects stale schedule recipients before overwriting, reactivating or generating a report', async () => {
  const expectedRecipients = 'old@example.invalid';
  const recipients = 'updated@example.invalid';
  const { id } = await (await post('/reports/schedules', {
    name: 'Recipient check', reportType: 'daily_usage', frequency: 'daily', format: 'csv',
    recipients: expectedRecipients, enabled: false, activateExecution: true,
  })).json();
  const url = '/reports/schedules/' + id;
  const update = (body: object) => fetch(base + url, { method: 'PUT', headers, body: JSON.stringify(body) });
  expect((await update({ expectedRecipients, recipients })).status).toBe(200);
  expect((await update({ expectedRecipients, recipients: 'stale@example.invalid' })).status).toBe(409);
  expect((await update({ expectedRecipients, enabled: true })).status).toBe(409);
  expect((await post(url + '/run', { expectedRecipients })).status).toBe(409);
  expect(db.prepare('SELECT recipients, enabled FROM report_schedules WHERE id=?').get(id)).toEqual({ recipients, enabled: 0 });
  expect(db.prepare('SELECT 1 FROM report_schedule_runs WHERE schedule_id=?').get(id)).toBeUndefined();

  db.prepare("UPDATE report_schedule_settings SET filters_json='broken' WHERE schedule_id=?").run(id);
  const run = await post(url + '/run', { expectedRecipients: recipients });
  expect(run.status).toBe(201);
  expect(await run.json()).toMatchObject({ runId: expect.any(Number), status: 'failed', error: 'Cannot read scheduled report filters.' });
});

it('rolls back schedule edits, manual runs and export files when audit logging fails', async () => {
  const schedule = { name: 'Audit test', reportType: 'daily_usage', frequency: 'daily', format: 'csv',
    recipients: 'finance@example.invalid', enabled: false, activateExecution: true };
  const { id } = await (await post('/reports/schedules', schedule)).json();
  const url = '/reports/schedules/' + id;
  const exportRequest = { reportType: schedule.reportType, format: 'csv', requestKey: 'c'.repeat(32) };
  const files = fs.readdirSync(REPORTS_DIR).sort();
  const jobs = () => db.prepare('SELECT COUNT(*) FROM report_jobs').pluck().get();
  const before = jobs();
  db.exec(`CREATE TEMP TRIGGER reject_report_audit BEFORE INSERT ON audit_logs
    WHEN NEW.entity_type IN ('report_jobs', 'report_schedules')
    BEGIN SELECT RAISE(ABORT, 'Audit unavailable'); END`);
  try {
    expect((await post('/reports/schedules', { ...schedule, name: 'Rollback schedule' })).status).toBe(500);
    expect(db.prepare("SELECT id FROM report_schedules WHERE name='Rollback schedule'").get()).toBeUndefined();
    const update = await fetch(base + url, { method: 'PUT', headers,
      body: JSON.stringify({ enabled: true, recipients: 'other@example.invalid' }) });
    expect(update.status).toBe(500);
    expect(db.prepare('SELECT enabled, recipients FROM report_schedules WHERE id=?').get(id))
      .toEqual({ enabled: 0, recipients: schedule.recipients });
    expect((await post(url + '/run', {})).status).toBe(500);
    expect(db.prepare('SELECT id FROM report_schedule_runs WHERE schedule_id=?').get(id)).toBeUndefined();
    expect((await post('/reports/generate', exportRequest)).status).toBe(500);
    expect(jobs()).toBe(before);
    expect(fs.readdirSync(REPORTS_DIR).sort()).toEqual(files);
  } finally {
    db.exec('DROP TRIGGER reject_report_audit');
  }
  const generated = await post('/reports/generate', exportRequest);
  expect(generated.status).toBe(200);
  const { jobId } = await generated.json();
  expect(db.prepare("SELECT username FROM audit_logs WHERE action='GENERATE_REPORT' AND entity_id=?")
    .pluck().get(String(jobId))).toBe('report-test');
});

it('deduplicates overlapping manual exports and rejects changed settings on retry', async () => {
  const body = { reportType: 'daily_usage', format: 'xlsx', requestKey: 'a'.repeat(32) };
  const generate = (changes = {}) => post('/reports/generate', { ...body, ...changes });
  const files = new Set(fs.readdirSync(REPORTS_DIR));
  const [first, second] = await Promise.all([generate(), generate()]);
  expect([first.status, second.status]).toEqual([200, 200]);
  const { jobId, fileName } = await first.json();
  expect(await second.json()).toMatchObject({ jobId, fileName });
  expect(await (await generate()).json()).toMatchObject({ jobId, fileName, replayed: true });
  expect((await generate({ format: 'pdf' })).status).toBe(409);
  expect((await generate({ requestKey: 'invalid' })).status).toBe(400);
  expect(fs.readdirSync(REPORTS_DIR).filter(name => !files.has(name))).toEqual([fileName]);
  expect(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE action='GENERATE_REPORT' AND entity_id=?")
    .pluck().get(String(jobId))).toBe(1);
});

it('replays a lost manual receipt without submitting mail, exporting or auditing twice', async () => {
  const { id } = await (await post('/reports/schedules', {
    name: 'Receipt test', reportType: 'daily_usage', frequency: 'daily', format: 'csv',
    recipients: 'receipt@example.invalid', enabled: false, activateExecution: true,
  })).json();
  const url = '/reports/schedules/' + id + '/run';
  const mail = path.join(dataDir, 'receipt.log');
  const transport = path.join(dataDir, 'capture-receipts');
  fs.writeFileSync(transport, '#!/bin/sh\ncat >> "$MICAS_TEST_TRANSPORT_LOG"\n', { mode: 0o700 });
  vi.stubEnv('SMDR_REPORT_SENDMAIL', transport);
  vi.stubEnv('SMDR_REPORT_FROM', 'micas@example.invalid');
  vi.stubEnv('MICAS_TEST_TRANSPORT_LOG', mail);
  try {
    const request = { requestKey: 'ab'.repeat(16) };
    const first = await post(url, request);
    expect(first.status).toBe(201);
    const receipt = await first.json();
    expect(receipt.status).toBe('completed');
    const retry = await post(url, request);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ...receipt, replayed: true });
    expect((await post(url, { requestKey: 'invalid' })).status).toBe(400);
    expect((await post(url, { ...request, expectedRecipients: 'old@example.invalid' })).status).toBe(409);
    expect(fs.readFileSync(mail, 'utf8').match(/^To: receipt@example.invalid/gm)).toHaveLength(1);
    expect(db.prepare('SELECT job_id FROM report_schedule_runs WHERE schedule_id=?').all(id)).toHaveLength(1);
    expect(db.prepare("SELECT id FROM audit_logs WHERE action='RUN_REPORT_SCHEDULE' AND entity_id=?").all(String(id))).toHaveLength(1);
    expect((await post(url, { requestKey: 'cd'.repeat(16) })).status).toBe(201);
    expect(fs.readFileSync(mail, 'utf8').match(/^To: receipt@example.invalid/gm)).toHaveLength(2);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('reports missing schedules consistently for manual runs and history', async () => {
  const missing = '/reports/schedules/999999';
  expect((await fetch(base + missing + '/runs', { headers })).status).toBe(404);
  expect((await post(missing + '/run', {})).status).toBe(404);
});

it('keeps unavailable exports in archive and history without offering a download', async () => {
  const { id } = await (await post('/reports/schedules', {
    name: 'Archived report', reportType: 'daily_usage', frequency: 'daily', format: 'csv',
    recipients: 'archive@example.invalid', enabled: false, activateExecution: true,
  })).json();
  const fileName = 'restored_report.csv';
  const jobId = db.prepare(`INSERT INTO report_jobs (report_type, format, filters_json, file_name, generated_by)
    VALUES ('daily_usage', 'csv', '{}', ?, 'archive')`).run(fileName).lastInsertRowid;
  db.prepare(`INSERT INTO report_schedule_runs (schedule_id, run_key, start_date, end_date, job_id, status, finished_at)
    VALUES (?, 'restored', '2026-01-01', '2026-01-01', ?, 'completed', datetime('now'))`).run(id, jobId);
  const check = async (available: boolean) => {
    const catalog = await (await fetch(base + '/reports/catalog', { headers })).json();
    const history = await (await fetch(base + '/reports/schedules/' + id + '/runs', { headers })).json();
    expect(catalog.jobs[0]).toMatchObject({ id: jobId, file_name: fileName, file_available: available });
    expect(history.runs[0]).toMatchObject({ job_id: jobId, file_name: fileName, file_available: available });
    const response = await fetch(base + '/reports/' + jobId + '/download', { headers });
    expect(response.status).toBe(available ? 200 : 404);
    if (available) expect(await response.text()).toBe('Report content');
  };
  await check(false);
  const file = path.join(REPORTS_DIR, fileName);
  fs.writeFileSync(file, 'Report content');
  await check(true);
  fs.renameSync(file, file + '.old');
  fs.symlinkSync(file + '.old', file);
  await check(false);
});

it('replays creation once, even after edits, and rejects conflicting schedule requests', async () => {
  const path = '/reports/schedules';
  const body = { name: 'Recurring statement', reportType: 'daily_usage', frequency: 'daily',
    activateExecution: true, recipients: 'schedule@example.invalid', requestKey: 'ca'.repeat(16),
    filters: { siteId: pbx.site_id } };
  const [a, b] = await Promise.all([post(path, body), post(path, body)]);
  expect([a.status, b.status].sort()).toEqual([200, 201]);
  const { id } = await a.json();
  expect((await b.json()).id).toBe(id);
  expect((await fetch(base + path + '/' + id, { method: 'PUT', headers, body: JSON.stringify({ enabled: false }) })).ok).toBe(true);
  const replay = await post(path, body);
  expect(await replay.json()).toEqual({ id, replayed: true });
  expect((await post(path, { ...body, recipients: 'changed@example.invalid' })).status).toBe(409);
  expect((await post(path, { ...body, requestKey: 'bad' })).status).toBe(400);
  expect(db.prepare('SELECT id, enabled FROM report_schedules WHERE name=?').all(body.name)).toEqual([{ id, enabled: 0 }]);
  expect(db.prepare("SELECT id FROM audit_logs WHERE action='CREATE_REPORT_SCHEDULE' AND entity_id=?").all(String(id))).toHaveLength(1);
  const catalog = await (await fetch(base + '/reports/catalog', { headers })).json();
  expect(JSON.stringify(catalog.schedules)).not.toContain('creation_key');
  for (const filters of [{ departmentId: 999999 }, { siteId: 999999 }]) {
    expect((await post(path, { ...body, requestKey: undefined, filters })).status).toBe(409);
  }
});

it('blocks a missing schedule scope before export while retaining history and pause controls', async () => {
  const siteId = Number(db.prepare("INSERT INTO sites(enterprise_id,name,site_code) SELECT enterprise_id,'Temporary','TEMP' FROM sites WHERE id=?")
    .run(pbx.site_id).lastInsertRowid);
  const body = { name: 'Temporary site', reportType: 'daily_usage', frequency: 'daily', format: 'csv',
    recipients: 'review@example.invalid', activateExecution: true, filters: { siteId } };
  const { id } = await (await post('/reports/schedules', body)).json();
  const path = '/reports/schedules/' + id;
  const update = (enabled: boolean) => fetch(base + path, { method: 'PUT', headers, body: JSON.stringify({ enabled }) });
  const catalog = async () => (await (await fetch(base + '/reports/catalog', { headers })).json()).schedules
    .find((row: { id: number }) => row.id === id);
  expect((await catalog()).invalid_settings).toBe(false);
  db.prepare('DELETE FROM sites WHERE id=?').run(siteId);
  expect(await catalog()).toMatchObject({ invalid_settings: true, scope_error: expect.stringContaining('site') });
  expect((await post('/reports/schedules', body)).status).toBe(409);
  const failed = await post(path + '/run', {});
  expect(await failed.json()).toMatchObject({ status: 'failed', error: expect.stringContaining('site') });
  expect(db.prepare('SELECT job_id,delivery_json FROM report_schedule_runs WHERE schedule_id=?').get(id))
    .toEqual({ job_id: null, delivery_json: '[]' });
  expect((await update(false)).status).toBe(200);
  const set = db.prepare('UPDATE report_schedule_settings SET filters_json=? WHERE schedule_id=?');
  for (const invalid of ['{', '{"departmentId":9999999}', '{"trunkKey":"TG:9999999"}', '{"columns":["Removed column"]}']) {
    set.run(invalid, id);
    expect((await catalog()).invalid_settings).toBe(true);
    expect((await update(true)).status).toBe(409);
  }
  set.run('{"trunkKey":"ID:T01"}', id);
  expect((await catalog()).invalid_settings).toBe(false);
  expect((await update(true)).status).toBe(200);
  expect((await update(false)).status).toBe(200);
});
