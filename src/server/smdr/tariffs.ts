import { db } from '../db.ts';
import { rateClassifiedCall, type RatingPatternRule, type RatingTrace } from './rating.ts';

export interface EffectiveTariffResolution {
  tariffPlanId: number | null;
  tariffPlanName: string | null;
  localCallsFree: boolean;
  rateVersionId: number | null;
  rateVersionName: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  patterns: RatingPatternRule[];
  isPrivateTieTrunk: boolean;
  trunkGroupId: number | null;
  noEffectiveTariffReason: string | null;
  usedOverride: boolean;
}

export interface PublishedRateVersionSummary {
  id: number;
  version_name: string;
  effective_from: string;
  effective_to: string | null;
  is_active: number;
  status: string;
}

export function lookupControllerTrunk(pbxId: number, identifier: string) {
  return db
    .prepare(
      `SELECT tg.id as trunk_group_id, tg.trunk_type, tg.tariff_plan_id
       FROM trunks t
       JOIN trunk_groups tg ON tg.id = t.trunk_group_id
       WHERE t.pbx_id = ? AND UPPER(TRIM(t.trunk_identifier)) = UPPER(TRIM(?))
       ORDER BY t.id LIMIT 1`
    )
    .get(pbxId, identifier) as
    | { trunk_group_id: number; trunk_type: string; tariff_plan_id: number | null }
    | undefined;
}

export function resolvePlanAndTrunkForControllerCall(
  params: {
    callId?: number;
    pbxId: number;
    trunkIdentifier?: string | null;
    trunkGroupId?: number | null;
  },
  syncTrunkGroup = false
): {
  isPrivateTieTrunk: boolean;
  effectiveTrunkGroupId: number | null;
  tariffPlanId: number | null;
  tariffPlanName: string | null;
  localCallsFree: boolean;
} {
  let tariffPlanId: number | null = null;
  let effectiveTrunkGroupId = params.trunkGroupId ?? null;
  let isPrivateTieTrunk = false;

  if (params.trunkIdentifier && params.trunkIdentifier.trim()) {
    const trunkRow = lookupControllerTrunk(params.pbxId, params.trunkIdentifier);
    effectiveTrunkGroupId = trunkRow?.trunk_group_id ?? null;
    if (syncTrunkGroup && params.callId !== undefined && effectiveTrunkGroupId !== (params.trunkGroupId ?? null)) {
      db.prepare('UPDATE logical_calls SET trunk_group_id = ? WHERE id = ?').run(effectiveTrunkGroupId, params.callId);
    }
    if (trunkRow) {
      isPrivateTieTrunk = trunkRow.trunk_type === 'private';
      tariffPlanId = trunkRow.tariff_plan_id ?? null;
    }
  } else if (effectiveTrunkGroupId) {
    const tg = db
      .prepare('SELECT trunk_type, tariff_plan_id FROM trunk_groups WHERE id = ?')
      .get(effectiveTrunkGroupId) as { trunk_type: string; tariff_plan_id: number | null } | undefined;
    isPrivateTieTrunk = tg?.trunk_type === 'private';
    tariffPlanId = tg?.tariff_plan_id ?? null;
  }

  if (isPrivateTieTrunk) {
    return {
      isPrivateTieTrunk: true,
      effectiveTrunkGroupId,
      tariffPlanId: null,
      tariffPlanName: null,
      localCallsFree: true,
    };
  }

  if (!tariffPlanId) {
    const pbxRow = db
      .prepare('SELECT default_tariff_plan_id FROM pbx_systems WHERE id = ?')
      .get(params.pbxId) as { default_tariff_plan_id: number | null } | undefined;
    tariffPlanId = pbxRow?.default_tariff_plan_id ?? null;
  }

  if (!tariffPlanId) {
    const defPlan = db.prepare('SELECT id FROM tariff_plans WHERE is_default = 1 LIMIT 1').get() as
      | { id: number }
      | undefined;
    tariffPlanId = defPlan?.id ?? null;
  }

  if (!tariffPlanId) {
    return {
      isPrivateTieTrunk: false,
      effectiveTrunkGroupId,
      tariffPlanId: null,
      tariffPlanName: null,
      localCallsFree: true,
    };
  }

  const planRow = db
    .prepare('SELECT name, local_calls_free FROM tariff_plans WHERE id = ?')
    .get(tariffPlanId) as { name: string; local_calls_free: number } | undefined;

  return {
    isPrivateTieTrunk: false,
    effectiveTrunkGroupId,
    tariffPlanId,
    tariffPlanName: planRow?.name ?? null,
    localCallsFree: planRow ? Boolean(planRow.local_calls_free) : true,
  };
}

export function resolvePublishedRateVersionForDate(
  tariffPlanId: number,
  targetDateIso: string
): PublishedRateVersionSummary | null {
  const datePart = targetDateIso.slice(0, 10);
  const row = db
    .prepare(
      `SELECT id, version_name, effective_from, effective_to, is_active, COALESCE(status, 'published') as status
       FROM rate_versions
       WHERE tariff_plan_id = ?
         AND COALESCE(status, 'published') = 'published'
         AND effective_from <= ?
         AND (effective_to IS NULL OR effective_to >= ?)
       ORDER BY effective_from DESC, id DESC
       LIMIT 1`
    )
    .get(tariffPlanId, datePart, datePart) as PublishedRateVersionSummary | undefined;
  return row ?? null;
}

const DEFAULT_BUSINESS_TIMEZONE = 'Asia/Manila';

export function isoDateInTimeZone(date: Date, timeZone?: string | null): string {
  return businessCalendarDate(date, timeZone).asOf;
}

export function businessCalendarDate(date: Date, timeZone?: string | null) {
  const candidates = [timeZone?.trim(), DEFAULT_BUSINESS_TIMEZONE].filter(Boolean) as string[];
  for (const tz of candidates) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(date);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const d = parts.find((p) => p.type === 'day')?.value;
      if (y && m && d) return { asOf: `${y}-${m}-${d}`, timeZone: tz };
    } catch {
      // Try next fallback timezone
    }
  }
  return { asOf: date.toISOString().slice(0, 10), timeZone: 'UTC' };
}

export function getBusinessTimezone(scope?: { pbxId?: number | null; siteId?: number | null }): string {
  if (scope?.pbxId) {
    const row = db
      .prepare('SELECT s.timezone FROM pbx_systems p JOIN sites s ON s.id = p.site_id WHERE p.id = ?')
      .get(scope.pbxId) as { timezone: string | null } | undefined;
    if (row?.timezone?.trim()) return row.timezone.trim();
  }
  if (scope?.siteId) {
    const row = db
      .prepare('SELECT timezone FROM sites WHERE id = ?')
      .get(scope.siteId) as { timezone: string | null } | undefined;
    if (row?.timezone?.trim()) return row.timezone.trim();
  }
  const ent = db
    .prepare('SELECT timezone FROM enterprises ORDER BY id LIMIT 1')
    .get() as { timezone: string | null } | undefined;
  return ent?.timezone?.trim() || DEFAULT_BUSINESS_TIMEZONE;
}

export function getBusinessTodayIso(
  scope?: { pbxId?: number | null; siteId?: number | null },
  now: Date = new Date()
): string {
  return isoDateInTimeZone(now, getBusinessTimezone(scope));
}

export function resolveCurrentActivePublishedRateVersion(
  tariffPlanId: number,
  todayIso: string = getBusinessTodayIso()
): PublishedRateVersionSummary | null {
  // The cached flag can outlive a version's end date or lag a scheduled start.
  return resolvePublishedRateVersionForDate(tariffPlanId, todayIso);
}

export function currentPublishedVersionIds(todayIso: string = getBusinessTodayIso()): number[] {
  // Same inclusive dates and same-day tie break as resolvePublishedRateVersionForDate.
  return db.prepare(`SELECT id FROM (
    SELECT id, tariff_plan_id,
           ROW_NUMBER() OVER (PARTITION BY tariff_plan_id ORDER BY effective_from DESC, id DESC) AS position
    FROM rate_versions
    WHERE COALESCE(status, 'published') = 'published'
      AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
  ) WHERE position = 1 ORDER BY tariff_plan_id`).pluck().all(todayIso, todayIso) as number[];
}

export function loadPatternsForRateVersion(rateVersionId: number): RatingPatternRule[] {
  const rawPatterns = db
    .prepare(
      `SELECT id, rate_name as rateName, call_type as callType, pattern, priority,
              initial_charge_centavos as initialChargeCentavos,
              initial_interval_sec as initialIntervalSec,
              subsequent_charge_centavos as subsequentChargeCentavos,
              subsequent_interval_sec as subsequentIntervalSec,
              subscriber_markup_pct as subscriberMarkupPct,
              min_duration_sec as minDurationSec,
              connection_fee_centavos as connectionFeeCentavos,
              minimum_charge_centavos as minimumChargeCentavos,
              fixed_fee_centavos as fixedFeeCentavos,
              rounding_mode as roundingMode,
              time_band as timeBand,
              tax_percent as taxPercent,
              enabled
       FROM digit_patterns WHERE rate_version_id = ?`
    )
    .all(rateVersionId) as Array<Omit<RatingPatternRule, 'enabled'> & { enabled: number }>;

  return rawPatterns.map((p) => ({ ...p, enabled: Boolean(p.enabled) }));
}

function buildNoEffectiveTariffReason(
  tariffPlanId: number,
  tariffPlanName: string | null,
  callDate: string,
  usedOverride: boolean
): string {
  const planLabel = tariffPlanName ? `"${tariffPlanName}"` : `Plan #${tariffPlanId}`;
  if (usedOverride) {
    return `No active published tariff version exists on ${planLabel} for current-price override on ${callDate}. Marked Unrated with ₱0.00 charge.`;
  }

  const publishedVersions = db
    .prepare(
      `SELECT effective_from, effective_to
       FROM rate_versions
       WHERE tariff_plan_id = ? AND COALESCE(status, 'published') = 'published'
       ORDER BY effective_from ASC, id ASC`
    )
    .all(tariffPlanId) as Array<{ effective_from: string; effective_to: string | null }>;

  if (publishedVersions.length === 0) {
    const draftCount = (
      db
        .prepare("SELECT COUNT(*) as c FROM rate_versions WHERE tariff_plan_id = ? AND COALESCE(status, 'published') = 'draft'")
        .get(tariffPlanId) as { c: number }
    ).c;
    return draftCount > 0
      ? `No published tariff version covers ${callDate} on ${planLabel} (only draft version(s) exist). Marked Unrated with ₱0.00 charge.`
      : `No published tariff version exists on ${planLabel} for ${callDate}. Marked Unrated with ₱0.00 charge.`;
  }

  const earliestFrom = publishedVersions[0].effective_from;
  const openEnded = publishedVersions.some((v) => v.effective_to === null);
  const latestTo = openEnded
    ? null
    : publishedVersions.reduce(
        (max, v) => (v.effective_to && v.effective_to > max ? v.effective_to : max),
        publishedVersions[0].effective_to ?? ''
      );

  if (callDate < earliestFrom) {
    return `Call date ${callDate} precedes the earliest published tariff effective date (${earliestFrom}) on ${planLabel}. Marked Unrated with ₱0.00 charge.`;
  }
  if (latestTo && callDate > latestTo) {
    return `Call date ${callDate} is after the latest published tariff expiry (${latestTo}) on ${planLabel}. Marked Unrated with ₱0.00 charge.`;
  }
  return `No published tariff version on ${planLabel} covers call date ${callDate} (validity gap). Marked Unrated with ₱0.00 charge.`;
}

export function resolveEffectiveTariffForCall(
  params: {
    callId?: number;
    pbxId: number;
    trunkIdentifier?: string | null;
    trunkGroupId?: number | null;
    callStartedAt: string;
  },
  options?: {
    syncTrunkGroup?: boolean;
    useCurrentActiveTariff?: boolean;
    todayIso?: string;
  }
): EffectiveTariffResolution {
  const ctx = resolvePlanAndTrunkForControllerCall(
    {
      callId: params.callId,
      pbxId: params.pbxId,
      trunkIdentifier: params.trunkIdentifier,
      trunkGroupId: params.trunkGroupId,
    },
    Boolean(options?.syncTrunkGroup)
  );

  if (ctx.isPrivateTieTrunk) {
    return {
      tariffPlanId: null,
      tariffPlanName: null,
      localCallsFree: true,
      rateVersionId: null,
      rateVersionName: null,
      effectiveFrom: null,
      effectiveTo: null,
      patterns: [],
      isPrivateTieTrunk: true,
      trunkGroupId: ctx.effectiveTrunkGroupId,
      noEffectiveTariffReason: null,
      usedOverride: false,
    };
  }

  if (!ctx.tariffPlanId) {
    return {
      tariffPlanId: null,
      tariffPlanName: null,
      localCallsFree: true,
      rateVersionId: null,
      rateVersionName: null,
      effectiveFrom: null,
      effectiveTo: null,
      patterns: [],
      isPrivateTieTrunk: false,
      trunkGroupId: ctx.effectiveTrunkGroupId,
      noEffectiveTariffReason: `No tariff plan is assigned to controller #${params.pbxId} for ${params.callStartedAt.slice(0, 10)}. Marked Unrated with ₱0.00 charge.`,
      usedOverride: Boolean(options?.useCurrentActiveTariff),
    };
  }

  const usedOverride = Boolean(options?.useCurrentActiveTariff);
  const todayIso = options?.todayIso ?? getBusinessTodayIso({ pbxId: params.pbxId });
  const rv = usedOverride
    ? resolveCurrentActivePublishedRateVersion(ctx.tariffPlanId, todayIso)
    : resolvePublishedRateVersionForDate(ctx.tariffPlanId, params.callStartedAt);

  if (!rv) {
    return {
      tariffPlanId: ctx.tariffPlanId,
      tariffPlanName: ctx.tariffPlanName,
      localCallsFree: ctx.localCallsFree,
      rateVersionId: null,
      rateVersionName: null,
      effectiveFrom: null,
      effectiveTo: null,
      patterns: [],
      isPrivateTieTrunk: false,
      trunkGroupId: ctx.effectiveTrunkGroupId,
      noEffectiveTariffReason: buildNoEffectiveTariffReason(
        ctx.tariffPlanId,
        ctx.tariffPlanName,
        usedOverride ? todayIso : params.callStartedAt.slice(0, 10),
        usedOverride
      ),
      usedOverride,
    };
  }

  return {
    tariffPlanId: ctx.tariffPlanId,
    tariffPlanName: ctx.tariffPlanName,
    localCallsFree: ctx.localCallsFree,
    rateVersionId: rv.id,
    rateVersionName: rv.version_name,
    effectiveFrom: rv.effective_from,
    effectiveTo: rv.effective_to,
    patterns: loadPatternsForRateVersion(rv.id),
    isPrivateTieTrunk: false,
    trunkGroupId: ctx.effectiveTrunkGroupId,
    noEffectiveTariffReason: null,
    usedOverride,
  };
}

export function rateStoredCall(c: {
  direction: string;
  destination_type: string;
  outcome: string;
  billable_duration_sec: number;
  normalized_number: string | null;
}, ctx: EffectiveTariffResolution, tariffOverrideNote?: string | null) {
  return rateClassifiedCall({
    direction: c.direction,
    destinationType: c.destination_type,
    outcome: c.outcome,
    durationSec: c.billable_duration_sec,
    normalizedDigits: c.normalized_number ?? '',
    patterns: ctx.patterns,
    localCallsFree: ctx.localCallsFree,
    noEffectiveTariffReason: ctx.noEffectiveTariffReason,
    tariffOverrideNote,
  });
}

// Re-pricing changes the amount, but not which captured leg supplied the billable duration.
export function saveRepricedCharge(
  callId: number, ctx: Pick<EffectiveTariffResolution, 'tariffPlanId' | 'rateVersionId'>, trace: RatingTrace
) {
  db.transaction(() => {
    const sourceRawRecordId = db.prepare(`
      SELECT leg.raw_record_id
      FROM call_charges cc
      JOIN call_legs leg ON leg.logical_call_id = cc.logical_call_id
        AND leg.raw_record_id = CASE WHEN json_valid(cc.trace_json) THEN json_extract(cc.trace_json, '$.sourceRawRecordId') END
      WHERE cc.logical_call_id = ?
      ORDER BY cc.id DESC LIMIT 1
    `).pluck().get(callId);
    db.prepare(
      'UPDATE logical_calls SET billing_status = ?, base_cost_centavos = ?, subscriber_charge_centavos = ?, tax_centavos = ? WHERE id = ?'
    ).run(trace.status, trace.baseSubtotalCentavos, trace.subscriberChargeCentavos, trace.taxCentavos, callId);
    db.prepare(
      `INSERT INTO call_charges (logical_call_id, tariff_plan_id, rate_version_id, digit_pattern_id,
         base_cost_centavos, subscriber_charge_centavos, tax_centavos, trace_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      callId, ctx.tariffPlanId, ctx.rateVersionId, trace.matchedPatternId, trace.baseSubtotalCentavos,
      trace.subscriberChargeCentavos, trace.taxCentavos, JSON.stringify({ ...trace, sourceRawRecordId })
    );
  }).immediate();
}

export function refreshActiveRateVersionForPlan(
  tariffPlanId: number,
  todayIso: string = getBusinessTodayIso()
): number | null {
  db.prepare('UPDATE rate_versions SET is_active = 0 WHERE tariff_plan_id = ?').run(tariffPlanId);
  const inForce = resolvePublishedRateVersionForDate(tariffPlanId, todayIso);
  if (inForce) {
    db.prepare('UPDATE rate_versions SET is_active = 1 WHERE id = ?').run(inForce.id);
    return inForce.id;
  }
  return null;
}
