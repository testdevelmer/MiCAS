import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
  process.env.SMDR_DATA_DIR = `/tmp/micas-recon-${process.pid}-${Date.now()}`;
  return process.env.SMDR_DATA_DIR;
});

import { signToken } from '../src/server/auth.ts';
import {
  normalizePhoneForMatch,
  parseCsvRecords,
  parseCarrierInvoiceLines,
  parseDurationSeconds,
  parseInvoiceTimestamp,
  parseMoneyToCentavos,
  suggestColumnMapping,
} from '../src/server/carrier-reconciliation.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import type { UserRole } from '../src/types/smdr.ts';

let server: http.Server;
let base: string;
let billingToken: string;
let auditorToken: string;
let deptManagerToken: string;
let periodId: number;
let siteId: number;
let pbxId: number;
let deptId: number;
let empId: number;

function makeOperator(role: UserRole, username: string, departmentId: number | null = null) {
  const id = Number(
    db
      .prepare("INSERT INTO users (username, full_name, email, role, department_id, password_hash) VALUES (?, ?, '', ?, ?, '')")
      .run(username, username, role, departmentId).lastInsertRowid
  );
  return signToken({ id, username, fullName: username, email: '', role, departmentId });
}

function insertCall(opts: {
  key: string;
  startedAt: string;
  calledParty: string;
  durationSec: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  taxCentavos?: number;
  destinationType?: string;
  billingStatus?: string;
  direction?: string;
  outcome?: string;
  extensionNumber?: string;
  employeeId?: number | null;
}) {
  return Number(
    db
      .prepare(
        `INSERT INTO logical_calls (
           correlation_key, pbx_id, site_id, department_id, employee_id, extension_number,
           started_at, ended_at, total_duration_sec, billable_duration_sec,
           direction, destination_type, outcome, billing_status,
           calling_party, called_party, normalized_number, billing_period_id,
           base_cost_centavos, subscriber_charge_centavos, tax_centavos
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2004', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        opts.key,
        pbxId,
        siteId,
        deptId,
        opts.employeeId ?? empId,
        opts.extensionNumber ?? '2004',
        opts.startedAt,
        opts.startedAt,
        opts.durationSec,
        opts.durationSec,
        opts.direction ?? 'OUTBOUND',
        opts.destinationType ?? 'MOBILE',
        opts.outcome ?? 'ANSWERED',
        opts.billingStatus ?? 'RATED',
        opts.calledParty,
        opts.calledParty,
        periodId,
        opts.baseCostCentavos,
        opts.subscriberChargeCentavos,
        opts.taxCentavos ?? 0
      ).lastInsertRowid
  );
}

function makeCsvForm(
  csvText: string,
  filename: string,
  extraFields: Record<string, string> = {}
): FormData {
  const form = new FormData();
  form.append('file', new Blob([csvText], { type: 'text/csv' }), filename);
  for (const [k, v] of Object.entries(extraFields)) {
    form.append(k, v);
  }
  return form;
}

beforeAll(async () => {
  initSchema();
  seedInitialData();
  siteId = Number(db.prepare('SELECT id FROM sites').pluck().get());
  pbxId = Number(db.prepare('SELECT id FROM pbx_systems').pluck().get());
  deptId = Number(db.prepare("INSERT INTO departments (site_id, name) VALUES (?, 'Finance')").run(siteId).lastInsertRowid);
  empId = Number(
    db
      .prepare("INSERT INTO employees (employee_code, full_name, department_id, site_id) VALUES ('EMP-2004', 'Rafael Santos', ?, ?)")
      .run(deptId, siteId).lastInsertRowid
  );
  db.exec('DELETE FROM billing_periods');
  periodId = Number(
    db
      .prepare("INSERT INTO billing_periods (period_code, start_date, end_date, status) VALUES ('2026-11', '2026-11-01', '2026-11-30', 'open')")
      .run().lastInsertRowid
  );
  billingToken = makeOperator('Billing Administrator', 'billing-admin');
  auditorToken = makeOperator('Auditor', 'audit-user');
  deptManagerToken = makeOperator('Department Manager', 'dept-mgr', deptId);

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
});

beforeEach(() => {
  db.exec('SAVEPOINT recon_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO recon_fixture; RELEASE recon_fixture');
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('carrier CSV parsing helpers', () => {
  it('parses RFC-4180 CSV with BOM, quoted commas, CRLF, and suggests headers', () => {
    const csv = '\uFEFFCall Start,Called Number,Duration (sec),Charge (PHP),Ref\r\n"2026-11-03 09:00:05","+63 917 123 4567",120,"1,234.50","REF,1"\r\n';
    const parsed = parseCsvRecords(csv);
    expect(parsed.totalRows).toBe(1);
    expect(parsed.rows[0][4]).toBe('REF,1');
    const suggested = suggestColumnMapping(parsed.headers);
    expect(suggested.startedAtColumn).toBe('Call Start');
    expect(suggested.calledNumberColumn).toBe('Called Number');
    expect(suggested.durationColumn).toBe('Duration (sec)');
    expect(suggested.chargeColumn).toBe('Charge (PHP)');
    expect(suggested.externalRefColumn).toBe('Ref');
  });

  it('normalizes Philippine phone numbers and parses timestamps, durations, and amounts', () => {
    expect(normalizePhoneForMatch('+63 917-123-4567')).toBe('9171234567');
    expect(normalizePhoneForMatch('09171234567')).toBe('9171234567');
    expect(normalizePhoneForMatch('00639171234567')).toBe('9171234567');
    expect(parseInvoiceTimestamp('2026-11-05 14:20:30')?.iso).toBe('2026-11-05T14:20:30Z');
    expect(parseInvoiceTimestamp('11/05/2026 02:20 PM', 'mdy')?.iso).toBe('2026-11-05T14:20:00Z');
    expect(parseDurationSeconds('02:15')).toBe(135);
    expect(parseDurationSeconds('01:02:03')).toBe(3723);
    expect(parseDurationSeconds('2.5', 'minutes')).toBe(150);
    expect(parseMoneyToCentavos('₱1,250.75')).toBe(125075);
    expect(parseMoneyToCentavos('(45.20)')).toBe(-4520);
  });
});

describe('carrier invoice reconciliation API end-to-end', () => {
  it('matches against base cost, flags discrepancies, preserves notes on rerun, exports safe CSV, enforces RBAC, and warns on lock', async () => {
    // 1. Exact match within tolerance (base cost 1300c, markup subscriber charge 1560c + tax 187c)
    insertCall({
      key: 'c1',
      startedAt: '2026-11-02T10:00:00Z',
      calledParty: '09171112222',
      durationSec: 120,
      baseCostCentavos: 1300,
      subscriberChargeCentavos: 1560,
      taxCentavos: 187,
    });
    // 2. Variance call (carrier charges 2500c vs SMDR base cost 1300c)
    insertCall({
      key: 'c2',
      startedAt: '2026-11-03T11:00:00Z',
      calledParty: '09173334444',
      durationSec: 120,
      baseCostCentavos: 1300,
      subscriberChargeCentavos: 1560,
    });
    // 3. SMDR-only rated call missing from carrier invoice
    insertCall({
      key: 'c3',
      startedAt: '2026-11-04T12:00:00Z',
      calledParty: '09185556666',
      durationSec: 60,
      baseCostCentavos: 650,
      subscriberChargeCentavos: 780,
    });
    // 4. Free local answered call should NOT flood SMDR-only queue
    insertCall({
      key: 'c4',
      startedAt: '2026-11-05T13:00:00Z',
      calledParty: '0281234567',
      durationSec: 90,
      baseCostCentavos: 0,
      subscriberChargeCentavos: 0,
      destinationType: 'LOCAL',
      billingStatus: 'FREE',
    });

    const csv = [
      'Date,Time,Destination,Duration,Amount,Ref',
      '2026-11-02,10:00:35,+639171112222,02:02,₱13.00,INV-L1',
      '2026-11-03,11:00:10,09173334444,125,25.00,INV-L2',
      '2026-11-06,15:00:00,+639209998888,60,9.50,=CMD|calc',
    ].join('\r\n');

    // Preview CSV with split date/time columns
    const previewRes = await fetch(`${base}/accounting/reconciliation/preview-csv`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${billingToken}` },
      body: makeCsvForm(csv, 'nov-invoice.csv'),
    });
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json();
    expect(preview.totalRows).toBe(3);
    expect(preview.suggestedMapping.dateColumn).toBe('Date');
    expect(preview.suggestedMapping.timeColumn).toBe('Time');

    // Department Manager cannot view summary
    const deniedMgr = await fetch(`${base}/accounting/reconciliation/summary?periodId=${periodId}`, {
      headers: { Authorization: `Bearer ${deptManagerToken}` },
    });
    expect(deniedMgr.status).toBe(403);

    // Auditor cannot upload CSV
    const uploadFormData = () =>
      makeCsvForm(csv, 'nov-invoice.csv', {
        billingPeriodId: String(periodId),
        providerName: 'Primary SIP Provider',
        invoiceNumber: 'INV-2026-1101',
        timeToleranceSec: '120',
        durationToleranceSec: '10',
        amountTolerancePhp: '0.50',
        mapping: JSON.stringify({
          dateColumn: 'Date',
          timeColumn: 'Time',
          calledNumberColumn: 'Destination',
          durationColumn: 'Duration',
          chargeColumn: 'Amount',
          externalRefColumn: 'Ref',
        }),
      });
    const deniedAuditor = await fetch(`${base}/accounting/reconciliation/invoices`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auditorToken}` },
      body: uploadFormData(),
    });
    expect(deniedAuditor.status).toBe(403);

    // Billing Administrator uploads and reconciles
    const uploadRes = await fetch(`${base}/accounting/reconciliation/invoices`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${billingToken}` },
      body: uploadFormData(),
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = await uploadRes.json();
    const invoiceId = uploaded.invoice.id as number;
    expect(uploaded.invoice.matched_count).toBe(1);
    expect(uploaded.invoice.variance_count).toBe(1);
    expect(uploaded.invoice.carrier_only_count).toBe(1);
    expect(uploaded.invoice.smdr_only_count).toBe(1);
    expect(uploaded.invoice.carrier_total_centavos).toBe(4750);
    expect(uploaded.invoice.smdr_total_centavos).toBe(3250);
    expect(uploaded.invoice.variance_total_centavos).toBe(1500);

    // Duplicate upload rejected
    const dupRes = await fetch(`${base}/accounting/reconciliation/invoices`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${billingToken}` },
      body: uploadFormData(),
    });
    expect(dupRes.status).toBe(409);

    // Fetch review queue items
    const itemsRes = await fetch(`${base}/accounting/reconciliation/invoices/${invoiceId}/items?matchStatus=discrepancies`, {
      headers: { Authorization: `Bearer ${auditorToken}` },
    });
    expect(itemsRes.status).toBe(200);
    const itemsData = await itemsRes.json();
    expect(itemsData.total).toBe(3);

    const varianceItem = itemsData.items.find((i: { match_status: string }) => i.match_status === 'variance');
    expect(varianceItem).toBeDefined();
    expect(varianceItem.amount_delta_centavos).toBe(1200);
    expect(varianceItem.smdr_employee_name).toBe('Rafael Santos');

    // Resolve variance item as disputed with note
    const patchRes = await fetch(`${base}/accounting/reconciliation/items/${varianceItem.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${billingToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolutionStatus: 'disputed', resolutionNote: 'Requested carrier credit memo' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json();
    expect(patched.summary.disputedCount).toBe(1);
    expect(patched.summary.openDiscrepancyCount).toBe(2);

    // Re-run matching with wider tolerance preserves prior dispute note on unchanged pair
    const rerunRes = await fetch(`${base}/accounting/reconciliation/invoices/${invoiceId}/rerun`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${billingToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeToleranceSec: 120, durationToleranceSec: 10, amountTolerancePhp: 15 }),
    });
    expect(rerunRes.status).toBe(200);
    const rerun = await rerunRes.json();
    expect(rerun.invoice.matched_count).toBe(2);
    expect(rerun.invoice.variance_count).toBe(0);

    const allAfterRerun = await fetch(`${base}/accounting/reconciliation/invoices/${invoiceId}/items?matchStatus=all`, {
      headers: { Authorization: `Bearer ${billingToken}` },
    });
    const afterData = await allAfterRerun.json();
    const preserved = afterData.items.find((i: { resolution_note: string }) => i.resolution_note === 'Requested carrier credit memo');
    expect(preserved).toBeDefined();
    expect(preserved.resolution_status).toBe('disputed');

    // CSV export escapes formulas and formats employee as "Name (Ext)"
    const exportRes = await fetch(`${base}/accounting/reconciliation/invoices/${invoiceId}/export.csv?filter=all`, {
      headers: { Authorization: `Bearer ${auditorToken}` },
    });
    expect(exportRes.status).toBe(200);
    const csvOut = await exportRes.text();
    expect(csvOut).toContain('Rafael Santos (2004)');
    expect(csvOut).toContain("'=CMD|calc");
    expect(csvOut).toContain("'+639209998888");

    // Lock period returns warning summary and prevents subsequent edits
    const lockRes = await fetch(`${base}/accounting/periods/${periodId}/lock`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${billingToken}` },
    });
    expect(lockRes.status).toBe(200);
    const lockData = await lockRes.json();
    expect(lockData.locked).toBe(true);
    expect(lockData.reconciliationSummary.openDiscrepancyCount).toBe(2);
    expect(lockData.reconciliationSummary.disputedCount).toBe(1);

    const lockedEdit = await fetch(`${base}/accounting/reconciliation/items/${preserved.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${billingToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolutionStatus: 'resolved', resolutionNote: 'Too late' }),
    });
    expect(lockedEdit.status).toBe(409);

    const lockedDelete = await fetch(`${base}/accounting/reconciliation/invoices/${invoiceId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${billingToken}` },
    });
    expect(lockedDelete.status).toBe(409);
  });
});

describe('carrier invoice input integrity', () => {
  it('rejects impossible dates and clock times before timezone conversion', () => {
    expect(parseInvoiceTimestamp('2026-02-29T12:00:00Z')).toBeNull();
    expect(parseInvoiceTimestamp('2026-04-31T10:10:10+08:00')).toBeNull();
    expect(parseInvoiceTimestamp('2026-02-28T24:00:00Z')).toBeNull();
    expect(parseInvoiceTimestamp('2026-02-28 00:30 PM')).toBeNull();
    expect(parseInvoiceTimestamp('2026-02-28 13:00 AM')).toBeNull();
    expect(parseInvoiceTimestamp('2028-02-29T00:30:00+08:00')?.iso).toBe('2028-02-28T16:30:00Z');
  });

  it('skips missing or shifted fields without discarding explicit zeroes and credits', () => {
    const parsed = parseCsvRecords([
      'Date,Time,Called,Duration_min,Amount',
      '2026-02-10,12:30,09175550199,0,0',
      '2026-02-10,12:31,09175550199,2.5,"(1,234.25)"',
      '2026-02-10,12:32,09175550199,,2.00',
      '2026-02-10,12:33,09175550199,2.5,',
      '2026-02-10,12:34,09175550199,60,1,250.00',
      '2026-02-10,,09175550199,1,2.00',
      '2026-02-10,12:36,09175550199,60,"1,50"',
    ].join('\n'));
    const mapping = { dateColumn: 'Date', timeColumn: 'Time', calledNumberColumn: 'Called', durationColumn: 'Duration_min', chargeColumn: 'Amount' };
    const result = parseCarrierInvoiceLines(parsed, mapping);
    expect(result.lines.map(l => [l.durationSec, l.chargeCentavos])).toEqual([[0, 0], [150, -123425]]);
    expect(result.skippedErrors).toHaveLength(5);
    expect(() => parseCarrierInvoiceLines(parsed, { ...mapping, timeColumn: 'Missing' })).toThrow(/time column/i);
  });

  it('checks duration components, digit grouping and numeric limits', () => {
    for (const raw of ['00:60', '00:78:15', '1,5', '0x10', '99999999999999999999m']) {
      expect(parseDurationSeconds(raw), raw).toBeNull();
    }
    expect(parseDurationSeconds('1,200')).toBe(1200);
    expect(parseDurationSeconds('60:00')).toBe(3600);
    expect(parseMoneyToCentavos('1 234.50')).toBe(123450);
    expect(parseMoneyToCentavos('1 2.50')).toBeNull();
  });

  it('enforces the row limit even without a final newline and keeps header names unique', () => {
    expect(() => parseCsvRecords('A\n' + '1\n'.repeat(25000) + '1')).toThrow(/maximum/);
    const { headers } = parseCsvRecords('Amt,Amt,Amt (2)\n5,6,7');
    expect(new Set(headers).size).toBe(3);
  });

  it('stores __proto__ CSV headers as plain JSON keys without mutating prototypes', () => {
    const parsed = parseCsvRecords('Date,Called,Duration,Amount,__proto__\n2026-11-01,09175550199,60,6.50,polluted');
    const { lines } = parseCarrierInvoiceLines(parsed, {
      dateColumn: 'Date',
      calledNumberColumn: 'Called',
      durationColumn: 'Duration',
      chargeColumn: 'Amount',
    });
    expect(lines).toHaveLength(1);
    expect(lines[0].rawRowJson).toContain('"__proto__":"polluted"');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

it('rolls back the upload if matching fails and lets the same invoice be retried', async () => {
  const send = () => fetch(base + '/accounting/reconciliation/invoices', {
    method: 'POST', headers: { Authorization: 'Bearer ' + billingToken },
    body: makeCsvForm('Date,Called,Duration,Amount\n2026-11-01,09175550199,60,6.50', 'retry.csv', {
      billingPeriodId: String(periodId), providerName: 'Test', invoiceNumber: 'retry-1',
      mapping: JSON.stringify({ dateColumn: 'Date', calledNumberColumn: 'Called', durationColumn: 'Duration', chargeColumn: 'Amount' }),
    }),
  });
  db.exec("CREATE TEMP TRIGGER fail_match BEFORE INSERT ON carrier_reconciliation_items BEGIN SELECT RAISE(ABORT,'fixture write failure'); END");
  const failed = await send();
  expect(failed.status).toBe(500);
  expect((await failed.json()).error).not.toContain('fixture write failure');
  expect(db.prepare('SELECT count(*) FROM carrier_invoices').pluck().get()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM carrier_invoice_lines').pluck().get()).toBe(0);
  db.exec('DROP TRIGGER fail_match');
  db.exec("CREATE TEMP TRIGGER fail_upload_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'audit failed'); END");
  expect((await send()).status).toBe(500);
  expect(db.prepare('SELECT count(*) FROM carrier_invoices').pluck().get()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM carrier_reconciliation_items').pluck().get()).toBe(0);
  db.exec('DROP TRIGGER fail_upload_audit');
  expect((await send()).status).toBe(201);
  expect(db.prepare('SELECT count(*) FROM carrier_reconciliation_items').pluck().get()).toBe(1);
});

const reviewHeaders = () => ({ Authorization: 'Bearer ' + billingToken });
async function reconcileLines(lines: string[], invoiceNumber = 'Review') {
  const csv = ['Timestamp,Called,Duration,Amount,Ref,Calling,Trunk', ...lines].join('\n');
  const response = await fetch(base + '/accounting/reconciliation/invoices', {
    method: 'POST', headers: reviewHeaders(),
    body: makeCsvForm(csv, 'test.csv', {
      billingPeriodId: String(periodId), providerName: 'Test', invoiceNumber,
      mapping: JSON.stringify(suggestColumnMapping(parseCsvRecords(csv).headers)),
    }),
  });
  expect(response.status).toBe(201);
  const { invoice } = await response.json();
  return base + '/accounting/reconciliation/invoices/' + invoice.id;
}

it('exports the same resolution, literal search and row order as the review queue', async () => {
  const url = await reconcileLines([
    '2026-11-01 10:00,09175550111,20,3.00,ABC_1,,',
    '2026-11-01 11:00,09175550222,20,3.00,ABCX1,,',
    '2026-11-01 12:00,09175550333,20,3.00,ABC_12,,',
  ]);
  db.exec("UPDATE carrier_reconciliation_items SET resolution_status='accepted' WHERE id=(SELECT max(id) FROM carrier_reconciliation_items)");
  const filters = '?matchStatus=discrepancies&resolutionStatus=open&search=ABC_1';
  const csv = await (await fetch(url + '/export.csv' + filters, { headers: reviewHeaders() })).text();
  expect(parseCsvRecords(csv).rows.map(row => row[7])).toEqual(['ABC_1']);
  const page = await (await fetch(url + '/items' + filters, { headers: reviewHeaders() })).json();
  expect(page.items.map((r: { carrier_ref: string }) => r.carrier_ref)).toEqual(['ABC_1']);
});

it('breaks simultaneous call ties using mapped caller and trunk instead of file order', async () => {
  for (const ext of ['2011', '2022']) {
    const id = insertCall({ key: ext, startedAt: '2026-11-01T10:00:00Z', calledParty: '09175550111',
      durationSec: 20, baseCostCentavos: 300, subscriberChargeCentavos: 400, extensionNumber: ext });
    db.prepare('UPDATE logical_calls SET trunk_identifier=?, calling_party=?, billable_duration_sec=0 WHERE id=?')
      .run('T' + ext, ext, id);
  }
  const url = await reconcileLines([
    '2026-11-01 10:00,09175550111,20,3.00,Second,2022,T2022',
    '2026-11-01 10:00,09175550111,20,3.00,First,2011,T2011',
  ]);
  const { items } = await (await fetch(url + '/items', { headers: reviewHeaders() })).json();
  expect(items).toContainEqual(expect.objectContaining({ carrier_ref: 'Second', smdr_extension: '2022' }));
  expect(items[0].smdr_duration_sec).toBe(20);
});

it('matches and displays the charged external leg of a transfer while retaining the logical billing period', async () => {
  const id = insertCall({ key: 'transfer', startedAt: '2026-11-30T23:50:00Z', calledParty: '2005',
    durationSec: 60, baseCostCentavos: 300, subscriberChargeCentavos: 400 });
  db.prepare("UPDATE logical_calls SET normalized_number='09175550111', total_duration_sec=720, leg_count=2 WHERE id=?").run(id);
  db.prepare(`INSERT INTO call_legs(raw_record_id,logical_call_id,pbx_id,parser_profile,started_at,duration_sec,
    calling_party,called_party,dialed_digits,completion_status,parsed_fields_json)
    VALUES (401,?,?,'test','2026-12-01T00:01:00Z',60,'2005','T001','09175550111','A','[]')`).run(id, pbxId);
  db.prepare(`INSERT INTO call_charges(logical_call_id,trace_json) VALUES (?, '{"sourceRawRecordId":401}')`).run(id);
  const url = await reconcileLines(['2026-12-01 00:01,09175550111,60,3.00,Transfer,2005,T001']);
  const { items } = await (await fetch(url + '/items', { headers: reviewHeaders() })).json();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ match_status: 'matched', smdr_called_number: '09175550111',
    smdr_started_at: '2026-12-01T00:01:00Z', smdr_duration_sec: 60, time_delta_sec: 0 });
});

it('rejects conflicting column mappings and points to the physical CSV line after empty or multiline rows', () => {
  const parsed = parseCsvRecords('Timestamp,Called,Duration,Amount,Ref\n\n2026-11-02,2001,15,1,"two\nlines"\n2026-11-03,2001,60,bad,X');
  const mapping = { startedAtColumn: 'Timestamp', calledNumberColumn: 'Called', durationColumn: 'Duration', chargeColumn: 'Amount' };
  expect(() => parseCarrierInvoiceLines(parsed, { ...mapping, chargeColumn: 'Duration' })).toThrow(/different columns/i);
  const { lines, skippedErrors } = parseCarrierInvoiceLines(parsed, mapping);
  expect(lines[0].lineNumber).toBe(3);
  expect(skippedErrors[0]).toContain('Line 5:');
});

it('counts each SMDR cost once across invoice batches while keeping each review queue intact', async () => {
  for (const phone of ['09175550111', '09175550222']) {
    insertCall({ key: phone, startedAt: '2026-11-01T10:00:00Z', calledParty: phone,
      durationSec: 20, baseCostCentavos: 300, subscriberChargeCentavos: 400 });
    await reconcileLines([`2026-11-01 10:00,${phone},20,3.00,Ref,,`], phone);
  }
  const summaryUrl = base + '/accounting/reconciliation/summary?periodId=' + periodId;
  const { summary, invoices } = await (await fetch(summaryUrl, { headers: reviewHeaders() })).json();
  expect(summary).toMatchObject({ invoiceCount: 2, carrierTotalCentavos: 600, smdrTotalCentavos: 600,
    varianceTotalCentavos: 0, openDiscrepancyCount: 1 });
  expect(invoices.map((i: { smdr_total_centavos: number }) => i.smdr_total_centavos)).toEqual([600, 300]);
});

it('clamps out-of-range page requests on reconciliation invoice items to the last valid page', async () => {
  const url = await reconcileLines([
    '2026-11-01 10:00,09175550111,20,3.00,ClampA,,',
    '2026-11-01 10:05,09175550222,20,3.00,ClampB,,',
  ], 'ClampCheck');
  const res = await fetch(url + '/items?page=99&pageSize=25', { headers: reviewHeaders() });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.page).toBe(1);
  expect(body.total).toBe(2);
  expect(body.items).toHaveLength(2);
});


const billingHeaders = () => ({ ...reviewHeaders(), 'Content-Type': 'application/json' });
const readQueue = async (url: string) =>
  (await fetch(url + '/items', { headers: reviewHeaders() })).json() as Promise<{
    items: Array<{ id: number; reviewRevision: string; resolution_status: string; resolution_note: string }>;
  }>;

it('requires another review when chargebacks or reconciliation warnings change before locking', async () => {
  const api = base + '/accounting';
  const review = async () => {
    const bill = await (await fetch(api + '/chargeback?periodId=' + periodId, { headers: reviewHeaders() })).json();
    const { summary } = await (await fetch(api + '/reconciliation/summary?periodId=' + periodId, { headers: reviewHeaders() })).json();
    return { chargeback: bill.revision, reconciliation: summary.revision };
  };
  const lock = (expectedReview: object) => fetch(api + '/periods/' + periodId + '/lock', {
    method: 'POST', headers: billingHeaders(), body: JSON.stringify({ expectedReview }),
  });
  const original = await review();
  db.prepare("INSERT INTO billing_adjustments (billing_period_id, amount_centavos, reason, created_by) VALUES (?, -500, 'Credit', 'tester')")
    .run(periodId);
  expect((await lock(original)).status).toBe(409);
  const adjusted = await review();
  await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,INV1,,']);
  expect((await lock(adjusted)).status).toBe(409);
  expect(db.prepare('SELECT status FROM billing_periods WHERE id=?').pluck().get(periodId)).toBe('open');
  expect((await lock(await review())).status).toBe(200);
});

it('keeps single and bulk review decisions atomic across concurrent reviewers and replaced rows', async () => {
  const url = await reconcileLines([
    '2026-11-01 10:00,09175550111,20,3.00,One,,',
    '2026-11-01 11:00,09175550222,20,4.00,Two,,',
  ]);
  const { items } = await readQueue(url);
  const patch = (note: string) => fetch(base + '/accounting/reconciliation/items/' + items[0].id, {
    method: 'PATCH', headers: billingHeaders(),
    body: JSON.stringify({ expectedRevision: items[0].reviewRevision, resolutionStatus: 'open', resolutionNote: note }),
  });
  expect((await patch('Review with finance')).status).toBe(200);
  expect((await patch('Overwrite')).status).toBe(409);
  const bulk = (itemIds: number[], expectedRevisions?: Record<number, string>) => fetch(url + '/bulk-resolve', {
    method: 'POST', headers: billingHeaders(), body: JSON.stringify({ itemIds, expectedRevisions, resolutionStatus: 'accepted' }),
  });
  const revisions = (rows: typeof items) => Object.fromEntries(rows.map(row => [row.id, row.reviewRevision]));
  const ids = items.map(item => item.id);
  expect((await bulk(ids, revisions(items))).status).toBe(409);
  expect((await bulk([ids[0], ids[0]])).status).toBe(400);
  expect((await bulk([ids[1], 9999999])).status).toBe(409);
  const current = (await readQueue(url)).items;
  expect(current.map(row => row.resolution_status)).toEqual(['open', 'open']);
  expect(current[0].resolution_note).toBe('Review with finance');
  expect((await bulk(ids, revisions(current))).status).toBe(200);
  expect((await readQueue(url)).items.map(row => row.resolution_status)).toEqual(['accepted', 'accepted']);
});

it('reopens changed approved variances while preserving notes and unchanged approvals', async () => {
  const id = insertCall({ key: 'rerated', startedAt: '2026-11-01T10:00:00Z', calledParty: '09175550111',
    durationSec: 20, baseCostCentavos: 100, subscriberChargeCentavos: 110 });
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,One,,']);
  db.prepare("UPDATE carrier_reconciliation_items SET resolution_status='accepted', resolution_note='Small difference', resolved_by='admin' WHERE logical_call_id=?").run(id);
  const rerun = async () => {
    const res = await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(),
      body: JSON.stringify({ timeToleranceSec: 120, durationToleranceSec: 10, amountTolerancePhp: 0.5 }) });
    expect(res.status).toBe(200);
    return (await readQueue(url)).items[0];
  };
  expect(await rerun()).toMatchObject({ resolution_status: 'accepted' });
  db.prepare('UPDATE logical_calls SET base_cost_centavos=1500 WHERE id=?').run(id);
  expect(await rerun()).toMatchObject({ resolution_status: 'open', resolution_note: 'Small difference', resolved_by: null });
});

it('rejects invalid queue filters instead of silently widening a CSV download', async () => {
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,One,,']);
  for (const endpoint of ['/items', '/export.csv']) {
    for (const query of ['?matchStatus=typo', '?resolutionStatus=done', '?search=A&search=B', '?search=' + 'a'.repeat(101)]) {
      expect((await fetch(url + endpoint + query, { headers: reviewHeaders() })).status, query).toBe(400);
    }
  }
});

it('rejects dense matching before replacing the last complete reconciliation', async () => {
  const url = await reconcileLines(Array(501).fill('2026-11-01 10:00,09175550111,20,3.00,Duplicate,,'));
  const original = (await readQueue(url)).items;
  for (let i = 0; i < 500; i++) {
    insertCall({ key: 'dense-' + i, startedAt: '2026-11-01T10:00:00Z', calledParty: '09175550111',
      durationSec: 20, baseCostCentavos: 100, subscriberChargeCentavos: 110 });
  }
  const res = await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(),
    body: JSON.stringify({ timeToleranceSec: 120, durationToleranceSec: 10, amountTolerancePhp: 0.5 }) });
  expect(res.status).toBe(422);
  expect((await readQueue(url)).items).toEqual(original);
});

const readInvoiceSummary = async () => (await fetch(base + '/accounting/reconciliation/summary?periodId=' + periodId,
  { headers: reviewHeaders() })).json();
const toleranceBody = { timeToleranceSec: 100, durationToleranceSec: 15, amountTolerancePhp: 0.5 };

it('rejects stale deletion, rerun and locking even if an open note left the totals unchanged', async () => {
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,One,,']);
  const { invoices, summary } = await readInvoiceSummary();
  const bill = await (await fetch(base + '/accounting/chargeback?periodId=' + periodId, { headers: reviewHeaders() })).json();
  const { items } = await readQueue(url);
  const edited = await fetch(base + '/accounting/reconciliation/items/' + items[0].id, {
    method: 'PATCH', headers: billingHeaders(), body: JSON.stringify({ resolutionStatus: 'open', resolutionNote: 'Recheck' }),
  });
  expect(edited.status).toBe(200);
  const expectedVersion = invoices[0].review_version;
  const remove = (version: number) => fetch(url, { method: 'DELETE', headers: billingHeaders(),
    body: JSON.stringify({ expectedVersion: version }) });
  expect((await remove(-1)).status).toBe(400);
  expect((await remove(expectedVersion)).status).toBe(409);
  expect((await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(),
    body: JSON.stringify({ ...toleranceBody, expectedVersion }) })).status).toBe(409);
  expect((await fetch(base + '/accounting/periods/' + periodId + '/lock', {
    method: 'POST', headers: billingHeaders(),
    body: JSON.stringify({ expectedReview: { chargeback: bill.revision, reconciliation: summary.revision } }),
  })).status).toBe(409);
  expect((await readQueue(url)).items[0].resolution_note).toBe('Recheck');
  const fresh = (await readInvoiceSummary()).invoices[0].review_version;
  expect((await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(),
    body: JSON.stringify({ ...toleranceBody, expectedVersion: fresh }) })).status).toBe(200);
  expect((await remove(fresh)).status).toBe(409);
  expect((await remove((await readInvoiceSummary()).invoices[0].review_version)).status).toBe(200);
});

it('rolls back decisions, versions, rematching and deletion if their audit cannot be written', async () => {
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,One,,']);
  const queue = await readQueue(url);
  const before = await readInvoiceSummary();
  const itemId = queue.items[0].id;
  db.exec("CREATE TEMP TRIGGER fail_invoice_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'audit failed'); END");
  for (const [method, endpoint, body] of [
    ['PATCH', base + '/accounting/reconciliation/items/' + itemId, { resolutionStatus: 'accepted' }],
    ['POST', url + '/bulk-resolve', { itemIds: [itemId], resolutionStatus: 'disputed' }],
    ['POST', url + '/rerun', toleranceBody],
    ['DELETE', url, { expectedVersion: before.invoices[0].review_version }],
  ] as const) {
    const response = await fetch(endpoint, { method, headers: billingHeaders(), body: JSON.stringify(body) });
    expect(response.status).toBe(500);
    expect(await readQueue(url)).toEqual(queue);
    expect(await readInvoiceSummary()).toEqual(before);
  }
});

it('preserves skipped counts across rematching and warns at lock even after all exceptions are resolved', async () => {
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,One,,', 'bad,09175550112,20,2.00,Two,,']);
  const rerun = await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(), body: JSON.stringify(toleranceBody) });
  expect(rerun.status).toBe(200);
  const itemIds = (await readQueue(url)).items.map(row => row.id);
  expect((await fetch(url + '/bulk-resolve', { method: 'POST', headers: billingHeaders(),
    body: JSON.stringify({ itemIds, resolutionStatus: 'accepted' }) })).status).toBe(200);
  const { invoices, summary } = await readInvoiceSummary();
  expect(invoices[0]).toMatchObject({ skipped_lines: 1, total_lines: 1 });
  expect(summary).toMatchObject({ skippedCount: 1, unknownSkippedBatches: 0, openDiscrepancyCount: 0 });
  expect((await fetch(base + '/accounting/periods/' + periodId + '/lock', { method: 'POST', headers: billingHeaders() })).status).toBe(200);
  expect(db.prepare("SELECT details FROM audit_logs WHERE action='LOCK_BILLING_PERIOD' ORDER BY id DESC LIMIT 1").pluck().get())
    .toContain('1 skipped CSV row');
});

it('migrates an older batch without inventing a zero skipped count or losing its decisions', async () => {
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,Legacy,,']);
  const original = await readQueue(url);
  db.exec('ALTER TABLE carrier_invoices DROP COLUMN skipped_lines; ALTER TABLE carrier_invoices DROP COLUMN review_version');
  initSchema();
  initSchema();
  const { invoices, summary } = await readInvoiceSummary();
  expect(invoices[0]).toMatchObject({ skipped_lines: null, review_version: 0 });
  expect(summary.unknownSkippedBatches).toBe(1);
  expect((await readQueue(url)).items).toEqual(original.items);
});

it('rejects foreign currency amounts, headers and mixed currency invoices before writing any rows', async () => {
  expect(parseMoneyToCentavos('$9.50')).toBeNull();
  expect(parseMoneyToCentavos('USD 9.50')).toBeNull();
  for (const [charge, amount, currency] of [
    ['Amount', 'USD 3.00', ''], ['Amount (USD)', '3.00', ''], ['Amount', '3.00', 'EUR'], ['Amount', '$3.00', ''],
  ]) {
    const csv = [`Timestamp,Called,Duration,${charge},Currency`,
      '2026-11-01 10:00,09175550111,20,3.00,PHP', `2026-11-01 11:00,09175550112,20,${amount},${currency}`].join('\n');
    const response = await fetch(base + '/accounting/reconciliation/invoices', {
      method: 'POST', headers: reviewHeaders(), body: makeCsvForm(csv, 'currency.csv', {
        billingPeriodId: String(periodId), providerName: 'Test', invoiceNumber: 'Currency',
        mapping: JSON.stringify({ startedAtColumn: 'Timestamp', calledNumberColumn: 'Called',
          durationColumn: 'Duration', chargeColumn: charge }),
      }),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('Philippine pesos');
  }
  expect(db.prepare('SELECT COUNT(*) FROM carrier_invoices').pluck().get()).toBe(0);
});

it('warns about late and rerated calls until matching is refreshed, excluding next-period calls', async () => {
  const original = { key: 'rated', startedAt: '2026-11-01T10:00:00Z', calledParty: '09175550111',
    durationSec: 20, baseCostCentavos: 300, subscriberChargeCentavos: 400 };
  const call = insertCall(original);
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,One,,']);
  const initial = (await readInvoiceSummary()).summary;
  expect(initial).toMatchObject({ changedItems: 0, unreviewedCalls: 0, matchedCount: 1 });
  for (const [key, startedAt] of [['late', '2026-11-30T23:59:59Z'], ['next', '2026-12-01T00:00:00Z']]) {
    const id = insertCall({ ...original, key, startedAt });
    db.prepare('UPDATE logical_calls SET billing_period_id=NULL WHERE id=?').run(id);
  }
  const late = (await readInvoiceSummary()).summary;
  expect(late.unreviewedCalls).toBe(1);
  expect(late.revision).not.toBe(initial.revision);
  db.prepare('UPDATE logical_calls SET base_cost_centavos=700 WHERE id=?').run(call);
  expect((await readInvoiceSummary()).summary).toMatchObject({ changedItems: 1, unreviewedCalls: 1 });
  expect((await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(), body: JSON.stringify(toleranceBody) })).status).toBe(200);
  expect((await readInvoiceSummary()).summary).toMatchObject({ changedItems: 0, unreviewedCalls: 0, smdrTotalCentavos: 1000 });
  db.prepare('DELETE FROM logical_calls WHERE id=?').run(call);
  expect((await readInvoiceSummary()).summary.changedItems).toBe(1);
  const lock = await fetch(base + '/accounting/periods/' + periodId + '/lock', { method: 'POST', headers: billingHeaders() });
  expect(lock.status).toBe(200);
  expect(db.prepare("SELECT details FROM audit_logs WHERE action='LOCK_BILLING_PERIOD' ORDER BY id DESC LIMIT 1").pluck().get())
    .toContain('1 changed item');
});

it('keeps paging and exports on the reviewed version until a refresh', async () => {
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,Review,,']);
  const version = (await readInvoiceSummary()).invoices[0].review_version;
  const { items } = await readQueue(url);
  expect((await fetch(base + '/accounting/reconciliation/items/' + items[0].id, {
    method: 'PATCH', headers: billingHeaders(), body: JSON.stringify({ resolutionStatus: 'disputed', resolutionNote: 'Changed' }),
  })).status).toBe(200);
  for (const path of ['/items', '/export.csv']) {
    const read = (v: string) => fetch(url + path + '?expectedVersion=' + v, { headers: reviewHeaders() });
    for (const invalid of ['-1', 'bad', '', '1&expectedVersion=1', '9007199254740992']) {
      expect((await read(invalid)).status).toBe(400);
    }
    expect((await read(String(version))).status).toBe(409);
    expect(db.prepare("SELECT count(*) FROM audit_logs WHERE action='EXPORT_CARRIER_RECONCILIATION'").pluck().get()).toBe(0);
    const latest = await read(String(version + 1));
    expect(latest.status).toBe(200);
    expect(await latest.text()).toContain('Changed');
  }
});

it('uses the remote extension to resolve simultaneous calls sharing the same trunk pair', async () => {
  for (const ext of ['5501', '5502']) {
    const id = insertCall({ key: ext, startedAt: '2026-11-01T10:00:00Z', calledParty: '84226888',
      durationSec: 20, baseCostCentavos: 300, subscriberChargeCentavos: 400, extensionNumber: ext, destinationType: 'LOCAL' });
    db.prepare("UPDATE logical_calls SET calling_party='T3', called_party='T001', trunk_identifier='T001' WHERE id=?").run(id);
  }
  const url = await reconcileLines([
    '2026-11-01 10:00,84226888,20,3.00,Second,5502,T001',
    '2026-11-01 10:00,84226888,20,3.00,First,5501,T001',
  ]);
  const { items } = await (await fetch(url + '/items', { headers: reviewHeaders() })).json();
  expect(items).toContainEqual(expect.objectContaining({ carrier_ref: 'Second', smdr_extension: '5502' }));
  expect(items).toContainEqual(expect.objectContaining({ carrier_ref: 'First', smdr_extension: '5501' }));
});

it('detects changed SMDR evidence at the same cost and reopens approvals without losing notes', async () => {
  const callId = insertCall({ key: 'evidence', startedAt: '2026-11-01T10:00:00Z', calledParty: '09175550111',
    durationSec: 20, baseCostCentavos: 300, subscriberChargeCentavos: 400 });
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,5.00,Variance,,',
    '2026-11-01 11:00,09175550222,20,4.00,Carrier only,,']);
  const rows = (await readQueue(url)).items;
  const pair = db.prepare('SELECT id FROM carrier_reconciliation_items WHERE logical_call_id=?').pluck().get(callId);
  const patch = () => fetch(base + '/accounting/reconciliation/items/' + pair, { method: 'PATCH',
    headers: billingHeaders(), body: JSON.stringify({ resolutionStatus: 'accepted', resolutionNote: 'Agreed rate' }) });
  expect((await patch()).status).toBe(200);
  // An identical re-rate with a new charge history ID must not invalidate the decision.
  db.prepare("INSERT INTO call_charges(logical_call_id, trace_json) VALUES (?, '{}')").run(callId);
  expect((await readInvoiceSummary()).summary.changedItems).toBe(0);
  db.prepare('UPDATE logical_calls SET billable_duration_sec=25 WHERE id=?').run(callId);
  const changed = (await readInvoiceSummary()).summary;
  expect(changed.changedItems).toBe(1);
  expect((await patch()).status).toBe(409);
  expect((await fetch(url + '/bulk-resolve', { method: 'POST', headers: billingHeaders(),
    body: JSON.stringify({ itemIds: rows.map(row => row.id), resolutionStatus: 'resolved' }) })).status).toBe(409);
  expect((await readQueue(url)).items).toContainEqual(expect.objectContaining({ evidence_stale: 0, resolution_status: 'open' }));
  // The same pair, amounts, time deltas and discrepancy reason still have a different route.
  db.prepare("UPDATE logical_calls SET billable_duration_sec=20, trunk_identifier='T77' WHERE id=?").run(callId);
  const replaced = (await readInvoiceSummary()).summary;
  expect(replaced.changedItems).toBe(1);
  expect(replaced.revision).not.toBe(changed.revision);
  expect((await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(), body: JSON.stringify(toleranceBody) })).status).toBe(200);
  expect((await readInvoiceSummary()).summary.changedItems).toBe(0);
  expect((await readQueue(url)).items).toContainEqual(expect.objectContaining({
    evidence_stale: 0, resolution_status: 'open', resolution_note: 'Agreed rate', resolved_by: null,
  }));
});

it('leaves older batches reviewable after rematching without inventing historical evidence', async () => {
  insertCall({ key: 'legacy', startedAt: '2026-11-01T10:00:00Z', calledParty: '09175550111',
    durationSec: 20, baseCostCentavos: 300, subscriberChargeCentavos: 400 });
  const url = await reconcileLines(['2026-11-01 10:00,09175550111,20,3.00,Legacy,,']);
  db.exec('ALTER TABLE carrier_reconciliation_items DROP COLUMN evidence_revision');
  initSchema();
  initSchema();
  expect((await readInvoiceSummary()).summary.changedItems).toBe(1);
  expect((await readQueue(url)).items[0]).toMatchObject({ evidence_stale: 1 });
  expect((await fetch(url + '/rerun', { method: 'POST', headers: billingHeaders(), body: JSON.stringify(toleranceBody) })).status).toBe(200);
  expect((await readInvoiceSummary()).summary.changedItems).toBe(0);
});
