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
import { runDataRetention } from '../src/server/retention.ts';
import { buildReportDataset, writeReportExportFile } from '../src/server/reports.ts';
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
  seedInitialData({ cleanProduction: true });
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
    const compare = await post('/reports/compare', { filters }).then((res) => res.json());
    expect(compare.current.totals).toMatchObject({ calls: 2, unanswered: 1 });
    expect(compare.current.totals.carrierCost).toBeGreaterThan(0);
    expect(compare.current.totals.internalCharges).toBeGreaterThan(0);
    expect(compare.previous).toMatchObject({ startDate: '2026-09-05', endDate: '2026-09-07', totals: { calls: 1, unanswered: 0 } });
    const drill = await post('/reports/compare', { filters, metric: 'unanswered' }).then((res) => res.json());
    expect(drill.items.map((item: { id: number }) => item.id)).toEqual([unanswered.logicalCallId]);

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
      expect(fs.readFileSync(path.join(REPORTS_DIR, job.file_name), 'utf8').split('\n')[0]).toBe('Calls');
      expect(fs.readFileSync(mail, 'utf8')).toContain('Content-Transfer-Encoding: base64');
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
    expect(buildReportDataset('detailed_calls', filters).rows).toHaveLength(500);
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


});
