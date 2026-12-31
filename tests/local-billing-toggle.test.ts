import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testDataDir = vi.hoisted(() => {
  const dir = `/tmp/micas-local-toggle-vitest-${process.pid}-${Date.now()}`;
  process.env.SMDR_DATA_DIR = dir;
  return dir;
});

import { signToken } from '../src/server/auth.ts';
import { db, initSchema } from '../src/server/db.ts';
import { apiRouter } from '../src/server/routes.ts';
import { seedInitialData } from '../src/server/seed.ts';
import { loadPatternsForRateVersion, rateStoredCall, resolveEffectiveTariffForCall } from '../src/server/smdr/tariffs.ts';
import type { UserRole } from '../src/types/smdr.ts';

beforeAll(() => {
  initSchema();
  seedInitialData();
});

beforeEach(() => {
  db.exec('SAVEPOINT local_toggle_fixture');
});

afterEach(() => {
  db.exec('ROLLBACK TO local_toggle_fixture; RELEASE local_toggle_fixture');
});

afterAll(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors during teardown
  }
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('Local billing toggle persistence and rating enforcement', () => {
  it('persists Local: Free <-> Local: Billed without erasing saved local rates and enforces rating strictly for LOCAL calls only', async () => {
    db.prepare(
      `INSERT INTO users (username, full_name, email, role, password_hash, active, token_version)
       VALUES ('localtoggleadmin', 'Local Toggle Admin', 'localtoggle@example.com', 'Billing Administrator', 'unused', 1, 1)`
    ).run();
    const user = db
      .prepare('SELECT id, username, full_name, email, role, department_id, token_version FROM users WHERE username = ?')
      .get('localtoggleadmin') as {
      id: number;
      username: string;
      full_name: string;
      email: string;
      role: UserRole;
      department_id: number | null;
      token_version: number;
    };
    const token = signToken({
      id: user.id,
      username: user.username,
      fullName: user.full_name,
      email: user.email,
      role: user.role,
      departmentId: user.department_id,
      tokenVersion: user.token_version,
    });

    const pbxId = Number(db.prepare('SELECT id FROM pbx_systems ORDER BY id LIMIT 1').pluck().get());
    const plan = db
      .prepare('SELECT id, is_default, local_calls_free FROM tariff_plans WHERE is_default = 1 LIMIT 1')
      .get() as { id: number; is_default: number; local_calls_free: number };
    db.prepare('UPDATE pbx_systems SET default_tariff_plan_id = ? WHERE id = ?').run(plan.id, pbxId);

    const activeVersion = db
      .prepare(
        "SELECT id FROM rate_versions WHERE tariff_plan_id = ? AND COALESCE(status, 'published') = 'published' ORDER BY effective_from DESC, id DESC LIMIT 1"
      )
      .get(plan.id) as { id: number };

    // Configure non-zero local rule rates so we can prove they survive Free -> Billed toggling.
    const existingLocal = db
      .prepare("SELECT id FROM digit_patterns WHERE rate_version_id = ? AND call_type = 'LOCAL' LIMIT 1")
      .get(activeVersion.id) as { id: number } | undefined;
    if (existingLocal) {
      db.prepare(
        `UPDATE digit_patterns
         SET initial_charge_centavos = 350,
             subsequent_charge_centavos = 250,
             connection_fee_centavos = 100,
             minimum_charge_centavos = 200,
             subscriber_markup_pct = 15,
             fixed_fee_centavos = 50,
             tax_percent = 12,
             enabled = 1
         WHERE id = ?`
      ).run(existingLocal.id);
    } else {
      db.prepare(
        `INSERT INTO digit_patterns (
           rate_version_id, rate_name, call_type, pattern, priority,
           initial_charge_centavos, initial_interval_sec, subsequent_charge_centavos, subsequent_interval_sec,
           subscriber_markup_pct, min_duration_sec, connection_fee_centavos, minimum_charge_centavos,
           fixed_fee_centavos, rounding_mode, time_band, tax_percent, enabled
         ) VALUES (?, 'Local Landline', 'LOCAL', '^[2-8]', 10, 350, 60, 250, 60, 15, 0, 100, 200, 50, 'ceil', 'all', 12, 1)`
      ).run(activeVersion.id);
    }

    const beforeLocalPatterns = loadPatternsForRateVersion(activeVersion.id).filter((p) => p.callType === 'LOCAL');
    expect(beforeLocalPatterns.length).toBeGreaterThan(0);

    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');
      const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      };

      const fetchPlan = async () => {
        const res = await fetch(`${baseUrl}/tariffs`, { headers });
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          plans: Array<{ id: number; local_calls_free: number; revision: string }>;
        };
        return body.plans.find((p) => p.id === plan.id)!;
      };

      const sampleLocalCall = {
        direction: 'OUTBOUND',
        destination_type: 'LOCAL',
        outcome: 'ANSWERED',
        billable_duration_sec: 120,
        normalized_number: '88881234',
      };
      const sampleMobileCall = {
        direction: 'OUTBOUND',
        destination_type: 'MOBILE',
        outcome: 'ANSWERED',
        billable_duration_sec: 120,
        normalized_number: '09171234567',
      };

      // Switch to Local: Billed (localCallsFree: false)
      const initial = await fetchPlan();
      const billRes = await fetch(`${baseUrl}/tariffs/plans/${plan.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ localCallsFree: false, expectedRevision: initial.revision }),
      });
      expect(billRes.status).toBe(200);
      expect((await fetchPlan()).local_calls_free).toBe(0);

      const billedCtx = resolveEffectiveTariffForCall({
        pbxId,
        callStartedAt: '2026-12-30T10:00:00Z',
      });
      const billedLocalTrace = rateStoredCall(sampleLocalCall, billedCtx);
      const billedMobileTrace = rateStoredCall(sampleMobileCall, billedCtx);
      expect(billedLocalTrace.status).toBe('RATED');
      expect(billedLocalTrace.totalSubscriberWithTaxCentavos).toBeGreaterThan(0);

      // Switch to Local: Free (localCallsFree: true)
      const billedPlan = await fetchPlan();
      const freeRes = await fetch(`${baseUrl}/tariffs/plans/${plan.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ localCallsFree: true, expectedRevision: billedPlan.revision }),
      });
      expect(freeRes.status).toBe(200);
      expect((await fetchPlan()).local_calls_free).toBe(1);

      const freeCtx = resolveEffectiveTariffForCall({
        pbxId,
        callStartedAt: '2026-12-30T10:00:00Z',
      });
      const freeLocalTrace = rateStoredCall(sampleLocalCall, freeCtx);
      const freeMobileTrace = rateStoredCall(sampleMobileCall, freeCtx);
      expect(freeLocalTrace.status).toBe('FREE');
      expect(freeLocalTrace.baseSubtotalCentavos).toBe(0);
      expect(freeLocalTrace.subscriberChargeCentavos).toBe(0);
      expect(freeLocalTrace.taxCentavos).toBe(0);
      expect(freeLocalTrace.totalSubscriberWithTaxCentavos).toBe(0);

      // Non-local call rating is completely unchanged
      expect(freeMobileTrace.status).toBe(billedMobileTrace.status);
      expect(freeMobileTrace.totalSubscriberWithTaxCentavos).toBe(billedMobileTrace.totalSubscriberWithTaxCentavos);

      // Configured local rates are preserved in DB while Free
      const duringFreeLocalPatterns = loadPatternsForRateVersion(activeVersion.id).filter(
        (p) => p.callType === 'LOCAL'
      );
      expect(duringFreeLocalPatterns).toEqual(beforeLocalPatterns);

      // Switch back to Local: Billed — exact same rates and charge are restored
      const freePlan = await fetchPlan();
      const restoreRes = await fetch(`${baseUrl}/tariffs/plans/${plan.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ localCallsFree: false, expectedRevision: freePlan.revision }),
      });
      expect(restoreRes.status).toBe(200);
      const restoredCtx = resolveEffectiveTariffForCall({
        pbxId,
        callStartedAt: '2026-12-30T10:00:00Z',
      });
      const restoredLocalTrace = rateStoredCall(sampleLocalCall, restoredCtx);
      expect(restoredLocalTrace.status).toBe('RATED');
      expect(restoredLocalTrace.totalSubscriberWithTaxCentavos).toBe(billedLocalTrace.totalSubscriberWithTaxCentavos);
      expect(loadPatternsForRateVersion(activeVersion.id).filter((p) => p.callType === 'LOCAL')).toEqual(
        beforeLocalPatterns
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
