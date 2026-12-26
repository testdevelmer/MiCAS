import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-audit-pass19-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { runReconciliationForInvoice } from '../src/server/carrier-reconciliation.ts';
import { db, initSchema } from '../src/server/db.ts';
import {
  resolveEffectiveTariffForCall,
  resolvePlanAndTrunkForControllerCall,
} from '../src/server/smdr/tariffs.ts';
import { seedTestData } from './seed-test-data.ts';

let pbxId = 0;
let siteId = 0;

beforeAll(() => {
  initSchema();
  seedTestData();
  const pbx = db.prepare('SELECT id, site_id FROM pbx_systems ORDER BY id LIMIT 1').get() as {
    id: number;
    site_id: number;
  };
  pbxId = pbx.id;
  siteId = pbx.site_id;
});

afterAll(() => {
  db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Pass 19 regression tests', () => {
  it('reports the override date (todayIso) when current-price override finds no active published tariff version', () => {
    const planIns = db
      .prepare("INSERT INTO tariff_plans (name, currency, description, local_calls_free) VALUES (?, 'PHP', ?, 1)")
      .run('Pass19 Empty Plan', 'Plan with no published versions');
    const planId = Number(planIns.lastInsertRowid);
    const tgIns = db
      .prepare("INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, tariff_plan_id) VALUES (?, ?, ?, 'public', ?)")
      .run(pbxId, 'P19-OVR', 'Pass19 Override Group', planId);
    const tgId = Number(tgIns.lastInsertRowid);
    db.prepare('INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier) VALUES (?, ?, ?)').run(
      pbxId,
      tgId,
      'T901'
    );

    const res = resolveEffectiveTariffForCall(
      {
        pbxId,
        trunkIdentifier: 'T901',
        callStartedAt: '2025-03-14T08:00:00Z',
      },
      {
        useCurrentActiveTariff: true,
        todayIso: '2026-12-26',
      }
    );

    expect(res.usedOverride).toBe(true);
    expect(res.rateVersionId).toBeNull();
    expect(res.noEffectiveTariffReason).toContain('2026-12-26');
    expect(res.noEffectiveTariffReason).not.toContain('2025-03-14');
  });

  it('deterministically resolves the lowest trunk row id on legacy case/whitespace duplicate trunk identifiers', () => {
    const planFirst = Number(
      db
        .prepare("INSERT INTO tariff_plans (name, currency, description, local_calls_free) VALUES (?, 'PHP', ?, 1)")
        .run('Pass19 First Plan', 'Expected deterministic winner').lastInsertRowid
    );
    const planSecond = Number(
      db
        .prepare("INSERT INTO tariff_plans (name, currency, description, local_calls_free) VALUES (?, 'PHP', ?, 1)")
        .run('Pass19 Second Plan', 'Later duplicate row').lastInsertRowid
    );
    const tgFirst = Number(
      db
        .prepare("INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, tariff_plan_id) VALUES (?, ?, ?, 'public', ?)")
        .run(pbxId, 'P19-DUP1', 'Pass19 Dup First', planFirst).lastInsertRowid
    );
    const tgSecond = Number(
      db
        .prepare("INSERT INTO trunk_groups (pbx_id, group_code, name, trunk_type, tariff_plan_id) VALUES (?, ?, ?, 'public', ?)")
        .run(pbxId, 'P19-DUP2', 'Pass19 Dup Second', planSecond).lastInsertRowid
    );

    db.prepare('INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier) VALUES (?, ?, ?)').run(
      pbxId,
      tgFirst,
      ' t950 '
    );
    db.prepare('INSERT INTO trunks (pbx_id, trunk_group_id, trunk_identifier) VALUES (?, ?, ?)').run(
      pbxId,
      tgSecond,
      'T950'
    );

    const ctx = resolvePlanAndTrunkForControllerCall({
      pbxId,
      trunkIdentifier: 't950',
    });

    expect(ctx.effectiveTrunkGroupId).toBe(tgFirst);
    expect(ctx.tariffPlanId).toBe(planFirst);
    expect(ctx.tariffPlanName).toBe('Pass19 First Plan');
  });

  it('pairs identical-score carrier invoice lines and SMDR calls deterministically by lineIdx and callIdx', () => {
    const periodIns = db
      .prepare(
        `INSERT INTO billing_periods (period_code, start_date, end_date, status)
         VALUES ('PASS19-2026-01', '2026-01-01', '2026-01-31', 'open')`
      )
      .run();
    const periodId = Number(periodIns.lastInsertRowid);

    const call1 = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, billing_period_id, started_at, ended_at,
            total_duration_sec, billable_duration_sec, direction, destination_type,
            outcome, billing_status, calling_party, called_party, normalized_number,
            base_cost_centavos
          ) VALUES (?, ?, ?, ?, ?, ?, 60, 60, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '1001', '09171234567', '09171234567', 500)`
        )
        .run('p19-call-1', pbxId, siteId, periodId, '2026-01-10T10:00:00Z', '2026-01-10T10:01:00Z')
        .lastInsertRowid
    );
    const call2 = Number(
      db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, billing_period_id, started_at, ended_at,
            total_duration_sec, billable_duration_sec, direction, destination_type,
            outcome, billing_status, calling_party, called_party, normalized_number,
            base_cost_centavos
          ) VALUES (?, ?, ?, ?, ?, ?, 60, 60, 'OUTBOUND', 'MOBILE', 'ANSWERED', 'RATED', '1001', '09171234567', '09171234567', 500)`
        )
        .run('p19-call-2', pbxId, siteId, periodId, '2026-01-10T10:00:00Z', '2026-01-10T10:01:00Z')
        .lastInsertRowid
    );

    const invId = Number(
      db
        .prepare(
          `INSERT INTO carrier_invoices (
            billing_period_id, provider_name, invoice_number, source_filename,
            source_checksum, column_mapping_json, uploaded_by
          ) VALUES (?, 'TestCarrier', 'INV-P19', 'p19.csv', 'checksum-p19', '{}', 'tester')`
        )
        .run(periodId).lastInsertRowid
    );

    const lineMs = Date.parse('2026-01-10T10:00:00Z');
    const line1 = Number(
      db
        .prepare(
          `INSERT INTO carrier_invoice_lines (
            invoice_id, line_number, started_at, started_at_ms, called_number_raw,
            called_number_norm, duration_sec, charge_centavos, raw_row_json
          ) VALUES (?, 1, '2026-01-10T10:00:00Z', ?, '09171234567', '09171234567', 60, 500, '{}')`
        )
        .run(invId, lineMs).lastInsertRowid
    );
    const line2 = Number(
      db
        .prepare(
          `INSERT INTO carrier_invoice_lines (
            invoice_id, line_number, started_at, started_at_ms, called_number_raw,
            called_number_norm, duration_sec, charge_centavos, raw_row_json
          ) VALUES (?, 2, '2026-01-10T10:00:00Z', ?, '09171234567', '09171234567', 60, 500, '{}')`
        )
        .run(invId, lineMs).lastInsertRowid
    );

    const result = runReconciliationForInvoice(invId, {
      timeToleranceSec: 120,
      durationToleranceSec: 10,
      amountToleranceCentavos: 50,
    });
    expect(result.matched_count).toBe(2);

    const pairs = db
      .prepare(
        `SELECT invoice_line_id, logical_call_id
         FROM carrier_reconciliation_items
         WHERE invoice_id = ?
         ORDER BY invoice_line_id ASC`
      )
      .all(invId) as Array<{ invoice_line_id: number; logical_call_id: number }>;

    expect(pairs).toEqual([
      { invoice_line_id: line1, logical_call_id: call1 },
      { invoice_line_id: line2, logical_call_id: call2 },
    ]);
  });
});
