import { isTrunkToTrunk } from '../../lib/call-category.ts';
import { alertDestinationSql } from '../alert-rules.ts';
import { accountCenterSql } from '../call-attribution.ts';
import { db } from '../db.ts';
import { classifyCallLeg, type CallOutcome, type AreaCodeRule } from './classifier.ts';
import type { ParsedSmdrResult } from './parser.ts';
import { rateClassifiedCall } from './rating.ts';
import { enqueueEventNotifications } from '../notifications.ts';
import { lookupControllerTrunk, type EffectiveTariffResolution, rateStoredCall, resolveEffectiveTariffForCall, saveRepricedCharge } from './tariffs.ts';

function getActiveAreaCodes(): AreaCodeRule[] {
  return db
    .prepare(
      'SELECT country_code as countryCode, area_code as areaCode, area_name as areaName, subscriber_length as subscriberLength, status FROM area_codes'
    )
    .all() as AreaCodeRule[];
}

function getRatingPatternsForController(pbxId: number, trunkNumber: string | null, callStartedAt: string) {
  return resolveEffectiveTariffForCall({
    pbxId,
    trunkIdentifier: trunkNumber,
    callStartedAt,
  });
}

function resolveEmployeeForExtension(
  pbxId: number,
  extensionNumber: string,
  callDateIso: string
): { employeeId: number | null; departmentId: number | null; costCenterId: number | null } {
  const cleanExt = extensionNumber.trim();
  if (!cleanExt || /^[TXC]/i.test(cleanExt)) {
    return { employeeId: null, departmentId: null, costCenterId: null };
  }
  const datePart = callDateIso.slice(0, 10);
  const row = db
    .prepare(
      `SELECT emp.id as employee_id, emp.department_id, emp.cost_center_id
       FROM extensions ext
       JOIN extension_assignments ea ON ea.extension_id = ext.id
       JOIN employees emp ON emp.id = ea.employee_id
       WHERE ext.pbx_id = ? AND TRIM(ext.extension_number) = ?
         AND ea.effective_from <= ?
         AND (ea.effective_to IS NULL OR ea.effective_to >= ?)
       ORDER BY ea.effective_from DESC, ea.id DESC LIMIT 1`
    )
    .get(pbxId, cleanExt, datePart, datePart) as
    | { employee_id: number; department_id: number | null; cost_center_id: number | null }
    | undefined;

  return {
    employeeId: row?.employee_id ?? null,
    departmentId: row?.department_id ?? null,
    costCenterId: row?.cost_center_id ?? null,
  };
}

function resolveAccountCodeCostCenter(accountCode: string | null): number | null {
  if (!accountCode || !accountCode.trim()) return null;
  const row = db
    .prepare(accountCenterSql)
    .get(accountCode) as { cost_center_id: number | null } | undefined;
  return row?.cost_center_id ?? null;
}

// The parser selects the called trunk for rating when both parties are trunks.
// Require explicit mappings on this PBX before treating transit as outbound.
function isPrivateToPublic(pbxId: number, from: string, to: string, ctx: EffectiveTariffResolution) {
  return ctx.trunkGroupId != null && !ctx.isPrivateTieTrunk &&
    /^[TXC]/i.test(from) && /^[TXC]/i.test(to) &&
    lookupControllerTrunk(pbxId, from)?.trunk_type === 'private';
}

// When replacing a prior private leg or a legacy transit record, the owner is
// the remote caller, never the station that first answered on the local PBX.
function applyTrunkOrigin(id: number, pbxId: number, startedAt: string, from: string, to: string,
  extension: string | null, accountCode: string | null) {
  const owner = resolveEmployeeForExtension(pbxId, extension ?? '', startedAt);
  db.prepare(`UPDATE logical_calls SET calling_party=?, called_party=?, extension_number=?,
    employee_id=?, department_id=?, cost_center_id=? WHERE id=?`).run(
    from, to, extension, owner.employeeId, owner.departmentId,
    resolveAccountCodeCostCenter(accountCode) ?? owner.costCenterId, id);
}

// Use a fresh cache for each explicit re-rating transaction. The stored
// outcome remains authoritative even after raw SMDR retention has run.
export function createRouteReview() {
  type Dialing = { homeAreaCode: string; trunkAccessCode: string; digitInputMode: 'user' | 'smdr' };
  const settings = new Map<number, Dialing>();
  let areaCodes: AreaCodeRule[] | undefined;
  return function review(c: {
    id: number; pbx_id: number; started_at: string; calling_party: string; called_party: string;
    trunk_identifier: string | null; dialed_digits: string | null; ani: string | null; dnis: string | null;
    account_code: string | null; outcome: CallOutcome; total_duration_sec: number; direction: string;
  }, ctx: EffectiveTariffResolution) {
    if (ctx.isPrivateTieTrunk || !c.trunk_identifier) return;
    const from = c.calling_party.trim();
    const to = c.called_party.trim();
    const incoming = /^[TXC]/i.test(from);
    const outgoing = /^[TXC]/i.test(to);
    const channel = outgoing ? to : incoming ? from : null;
    if (channel?.toUpperCase() !== c.trunk_identifier.trim().toUpperCase()) return;

    const tandem = incoming && outgoing;
    // A former private station leg requires a positive public mapping.
    // A provider leg that lost its mapping falls back to inbound/transit.
    const becamePublic = c.direction === 'PRIVATE_TRUNK' && ctx.trunkGroupId !== null;
    if (!tandem && !becamePublic) return;
    const isPrivateToProvider = tandem && isPrivateToPublic(c.pbx_id, from, to, ctx);
    if (!isPrivateToProvider && !becamePublic && c.direction !== 'OUTBOUND') return;

    let dialing = settings.get(c.pbx_id);
    if (!dialing) {
      dialing = db.prepare(`SELECT home_area_code AS homeAreaCode, trunk_access_code AS trunkAccessCode,
        digit_input_mode AS digitInputMode FROM pbx_systems WHERE id=?`).get(c.pbx_id) as Dialing;
      settings.set(c.pbx_id, dialing);
    }
    const route = classifyCallLeg({
      ...dialing, areaCodes: areaCodes ??= getActiveAreaCodes(), callingParty: from, calledParty: to,
      dialedDigits: c.dialed_digits, ani: c.ani, dnis: c.dnis, outcome: c.outcome,
      isPrivateToPublic: isPrivateToProvider,
    });
    if (route.direction === c.direction || route.direction === 'PRIVATE_TRUNK') return;
    if (tandem) {
      const extension = route.direction === 'INBOUND' ? c.dnis?.trim() : route.originatingExtension;
      applyTrunkOrigin(c.id, c.pbx_id, c.started_at, from, to, extension || null, c.account_code);
    }
    db.prepare(`UPDATE logical_calls SET direction=?, destination_type=?, normalized_number=?,
      classification_reason=?, billable_duration_sec=total_duration_sec WHERE id=?`).run(
      route.direction, route.destinationType, route.normalizedDigits || null, route.reason, c.id);
    return { direction: route.direction, destination_type: route.destinationType,
      normalized_number: route.normalizedDigits || null, billable_duration_sec: c.total_duration_sec };
  };
}

interface BillingPeriodInfo {
  id: number | null;
  periodCode: string | null;
  startDate: string | null;
  endDate: string | null;
  status: string;
}

// A legacy date range can overlap a monthly period. A lock always wins.
export function findBillingPeriodInfo(startedAtIso: string): BillingPeriodInfo {
  const datePart = startedAtIso.slice(0, 10);
  const period = db
    .prepare(`SELECT id, period_code, start_date, end_date, status FROM billing_periods
      WHERE start_date <= ? AND end_date >= ?
      ORDER BY (status = 'locked') DESC, start_date DESC, id DESC LIMIT 1`)
    .get(datePart, datePart) as
    | { id: number; period_code: string; start_date: string; end_date: string; status: string }
    | undefined;
  return {
    id: period?.id ?? null,
    periodCode: period?.period_code ?? null,
    startDate: period?.start_date ?? null,
    endDate: period?.end_date ?? null,
    status: period?.status ?? 'open',
  };
}

export function findBillingPeriodById(periodId: number): BillingPeriodInfo | null {
  const period = db
    .prepare('SELECT id, period_code, start_date, end_date, status FROM billing_periods WHERE id = ? LIMIT 1')
    .get(periodId) as
    | { id: number; period_code: string; start_date: string; end_date: string; status: string }
    | undefined;
  if (!period) return null;
  return {
    id: period.id,
    periodCode: period.period_code,
    startDate: period.start_date,
    endDate: period.end_date,
    status: period.status,
  };
}

export function processAndCorrelateParsedLeg(params: {
  rawRecordId: number;
  pbxId: number;
  siteId: number;
  homeAreaCode: string;
  trunkAccessCode: string;
  digitInputMode: 'user' | 'smdr';
  parsed: ParsedSmdrResult;
}): {
  logicalCallId: number | null;
  legId: number | null;
  blockedReason?: 'LOCKED_BILLING_PERIOD';
  blockedMessage?: string;
} {
  const { parsed } = params;
  if (!parsed.ok) return { logicalCallId: null, legId: null };

  return db.transaction(() => {
    // Check if call_leg already exists for idempotency
    const existingLeg = db
      .prepare('SELECT id, logical_call_id FROM call_legs WHERE raw_record_id = ?')
      .get(params.rawRecordId) as { id: number; logical_call_id: number | null } | undefined;
    if (existingLeg) {
      return { logicalCallId: existingLeg.logical_call_id, legId: existingLeg.id };
    }

    // Handle special system records without inflating logical call counts
    if (parsed.recordType === 'time_change' || parsed.recordType === 'clock_malfunction') {
      const legRes = db
        .prepare(
          `INSERT INTO call_legs (
            raw_record_id, logical_call_id, pbx_id, parser_profile, record_type, started_at,
            year_inferred, duration_sec, calling_party, called_party, completion_status,
            parsed_fields_json, diagnostics_json
          ) VALUES (?, NULL, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)`
        )
        .run(
          params.rawRecordId,
          params.pbxId,
          parsed.profileCode ?? 'special',
          parsed.recordType,
          parsed.startedAtIso ?? new Date().toISOString(),
          parsed.callingParty ?? 'SYSTEM',
          parsed.calledParty ?? 'EVENT',
          parsed.completionStatus ?? 'S',
          JSON.stringify(parsed.fields ?? []),
          JSON.stringify(parsed.diagnostics)
        );

      const alertTitle =
        parsed.recordType === 'clock_malfunction'
          ? 'MiVB Clock Malfunction SMDR Record'
          : 'MiVB Time Change SMDR Record';
      const alertSeverity = parsed.recordType === 'clock_malfunction' ? 'critical' : 'info';
      const alertDetails = parsed.diagnostics.join(' ');
      const alertInfo = db.prepare('INSERT INTO alert_events (pbx_id, severity, title, details) VALUES (?, ?, ?, ?)').run(
        params.pbxId,
        alertSeverity,
        alertTitle,
        alertDetails
      );
      enqueueEventNotifications(
        {
          eventType: 'alert',
          severity: alertSeverity,
          title: alertTitle,
          message: alertDetails || alertTitle,
          occurredAt: new Date().toISOString(),
          details: { PBX: params.pbxId, RecordType: parsed.recordType },
        },
        { sourceId: `alert:${Number(alertInfo.lastInsertRowid)}` }
      );

      return { logicalCallId: null, legId: Number(legRes.lastInsertRowid) };
    }

    const startedAtIso = parsed.startedAtIso!;
    const durationSec = parsed.durationSec ?? 0;
    const endedAtIso = new Date(Date.parse(startedAtIso) + durationSec * 1000).toISOString();

    const periodInfo = findBillingPeriodInfo(startedAtIso);
    if (periodInfo.status === 'locked') {
      return {
        logicalCallId: null,
        legId: null,
        blockedReason: 'LOCKED_BILLING_PERIOD' as const,
        blockedMessage: `Billing period ${periodInfo.periodCode ?? periodInfo.id} (${startedAtIso.slice(0, 10)}) is locked; SMDR record held in quarantine for review.`,
      };
    }

    // Correlate identifiers within one controller and nearby reported intervals. MiVB
    // can reuse Call IDs, and minute-resolution records may share a transfer boundary.
    const callId = parsed.callIdentifier ?? null;
    const associatedId = parsed.associatedCallId ?? null;
    const precisionMarginMs = 60_000;
    let logicalCall:
      | {
          id: number;
          total_duration_sec: number;
          billable_duration_sec: number;
          leg_count: number;
          has_transfer: number;
          has_conference: number;
          started_at: string;
          ended_at: string;
          direction: string;
          destination_type: string;
          outcome: string;
          normalized_number: string | null;
          trunk_identifier: string | null;
          trunk_group_id: number | null;
          base_cost_centavos: number;
          subscriber_charge_centavos: number;
          billing_period_id: number | null;
          billing_status: string;
          department_id: number | null;
          classification_reason: string | null;
          account_code: string | null;
          calling_party: string;
          called_party: string;
        }
      | undefined;

    if (callId || associatedId) {
      logicalCall = db.prepare(
        `WITH matching_calls AS (
           SELECT id FROM logical_calls WHERE pbx_id = @pbx AND call_identifier IN (@callId, @associatedId)
           UNION
           SELECT id FROM logical_calls WHERE pbx_id = @pbx AND associated_call_id IN (@callId, @associatedId)
           UNION
           SELECT logical_call_id FROM call_legs WHERE pbx_id = @pbx AND call_identifier IN (@callId, @associatedId)
           UNION
           SELECT logical_call_id FROM call_legs WHERE pbx_id = @pbx AND associated_call_id IN (@callId, @associatedId)
         )
         SELECT lc.id, lc.total_duration_sec, lc.billable_duration_sec, lc.leg_count, lc.has_transfer,
                lc.has_conference, lc.started_at, lc.ended_at, lc.direction, lc.destination_type,
                lc.outcome, lc.normalized_number, lc.trunk_identifier, lc.trunk_group_id,
                lc.base_cost_centavos, lc.subscriber_charge_centavos, lc.billing_period_id, lc.billing_status, lc.department_id,
                lc.classification_reason, lc.account_code, lc.calling_party, lc.called_party
         FROM matching_calls m JOIN logical_calls lc ON lc.id = m.id
         WHERE julianday(lc.started_at) <= julianday(@latestStart)
           AND julianday(lc.ended_at) >= julianday(@earliestEnd)
         ORDER BY abs(julianday(lc.ended_at) - julianday(@start)), lc.id DESC LIMIT 1`
      ).get({
        pbx: params.pbxId, callId, associatedId, start: startedAtIso,
        latestStart: new Date(Date.parse(endedAtIso) + precisionMarginMs).toISOString(),
        earliestEnd: new Date(Date.parse(startedAtIso) - precisionMarginMs).toISOString(),
      }) as typeof logicalCall;
    }

    let minStart = startedAtIso;
    let maxEnd = endedAtIso;
    let targetPeriodInfo = periodInfo;

    if (logicalCall) {
      minStart = logicalCall.started_at < startedAtIso ? logicalCall.started_at : startedAtIso;
      maxEnd = logicalCall.ended_at > endedAtIso ? logicalCall.ended_at : endedAtIso;
      targetPeriodInfo = findBillingPeriodInfo(minStart);

      const matchedById =
        logicalCall.billing_period_id !== null ? findBillingPeriodById(logicalCall.billing_period_id) : null;
      const matchedByStart = findBillingPeriodInfo(logicalCall.started_at);
      const lockedMatchedPeriod =
        matchedById?.status === 'locked'
          ? matchedById
          : matchedByStart.status === 'locked'
            ? matchedByStart
            : targetPeriodInfo.status === 'locked'
              ? targetPeriodInfo
              : null;
      if (lockedMatchedPeriod) {
        return {
          logicalCallId: null,
          legId: null,
          blockedReason: 'LOCKED_BILLING_PERIOD' as const,
          blockedMessage: `Matched call #${logicalCall.id} belongs to locked billing period ${lockedMatchedPeriod.periodCode ?? lockedMatchedPeriod.id} (${(lockedMatchedPeriod.startDate ?? minStart).slice(0, 10)}); leg held in quarantine for review.`,
        };
      }
    }

    // The logical start date determines both the billing period and the effective tariff.
    const areaCodes = getActiveAreaCodes();
    const ratingCtx = getRatingPatternsForController(params.pbxId, parsed.trunkNumber ?? null, minStart);

    const classification = classifyCallLeg({
      callingParty: parsed.callingParty ?? 'UNKNOWN',
      calledParty: parsed.calledParty ?? 'UNKNOWN',
      dialedDigits: parsed.dialedDigits ?? null,
      ani: parsed.ani ?? null,
      dnis: parsed.dnis ?? null,
      completionStatus: parsed.completionStatus ?? 'A',
      durationSec,
      homeAreaCode: params.homeAreaCode,
      trunkAccessCode: params.trunkAccessCode,
      digitInputMode: params.digitInputMode,
      areaCodes,
      isPrivateTieTrunk: ratingCtx.isPrivateTieTrunk,
      isPrivateToPublic: isPrivateToPublic(params.pbxId, parsed.callingParty ?? '', parsed.calledParty ?? '', ratingCtx),
    });

    const dialedTokens = (parsed.dialedDigits ?? '').trim().split(/\s+/).filter(Boolean);
    const inboundDnisExt =
      parsed.dnis?.trim() ||
      (dialedTokens.length >= 2 && /^\d{3,7}$/.test(dialedTokens[1]) && (!parsed.ani || dialedTokens[0] === parsed.ani.trim())
        ? dialedTokens[1]
        : '');
    const providerRoute = classification.originatingExtension !== undefined;
    const primaryExt = providerRoute ? classification.originatingExtension ?? '' :
      classification.direction === 'INBOUND' ||
      (classification.direction === 'PRIVATE_TRUNK' && /^[TXC]/i.test(parsed.callingParty ?? ''))
        ? (!/^[TXC]/i.test(parsed.calledParty ?? '') && parsed.calledParty) ||
          (!/^[TXC]/i.test(parsed.thirdParty ?? '') && parsed.thirdParty) ||
          inboundDnisExt ||
          parsed.calledParty ||
          ''
        : /^[TXC]/i.test(parsed.callingParty ?? '')
        ? parsed.thirdParty || parsed.calledParty || ''
        : parsed.callingParty ?? '';

    const owner = resolveEmployeeForExtension(params.pbxId, primaryExt, startedAtIso);
    // A transfer retains the first nonblank account code. Apply a later
    // leg's account mapping only when accepting its code for the first time.
    const accountCodeCostCenterId = resolveAccountCodeCostCenter(parsed.accountCode ?? null);
    const resolvedCostCenterId = accountCodeCostCenterId ?? owner.costCenterId;

    const privateTrunk = classification.direction === 'PRIVATE_TRUNK';
    const rateResult = rateClassifiedCall({
      direction: classification.direction,
      destinationType: classification.destinationType,
      outcome: classification.outcome,
      durationSec,
      normalizedDigits: classification.normalizedDigits,
      patterns: ratingCtx.patterns,
      localCallsFree: ratingCtx.localCallsFree,
      noEffectiveTariffReason: ratingCtx.noEffectiveTariffReason,
    });

    const transferFlag = parsed.transferFlag?.toUpperCase();
    const isTransfer = transferFlag === 'T' || transferFlag === 'X' || Boolean(parsed.associatedCallId);
    const isConference = transferFlag === 'C';

    let logicalCallId: number;

    if (logicalCall) {
      logicalCallId = logicalCall.id;
      const newLegCount = logicalCall.leg_count + 1;
      const newTotalDuration = logicalCall.total_duration_sec + durationSec;

      // Avoid double-charging internal transfer segments: prefer external trunk leg metadata & charges even when FREE (e.g. local/toll-free/inbound)
      const shouldUpgradeFromTransferLeg =
        (logicalCall.base_cost_centavos === 0 && rateResult.baseSubtotalCentavos > 0) ||
        (providerRoute && logicalCall.direction === 'TRANSIT') ||
        (logicalCall.direction === 'INTERNAL' && classification.direction !== 'INTERNAL') ||
        (logicalCall.direction === 'PRIVATE_TRUNK' && ['INBOUND', 'OUTBOUND'].includes(classification.direction));

      if (shouldUpgradeFromTransferLeg) {
        db.prepare(
          `UPDATE logical_calls
           SET started_at = ?, ended_at = ?, billing_period_id = ?, total_duration_sec = ?, billable_duration_sec = ?,
               leg_count = ?, has_transfer = ?, has_conference = ?,
               direction = ?, destination_type = ?, outcome = ?, billing_status = ?,
               base_cost_centavos = ?, subscriber_charge_centavos = ?, tax_centavos = ?,
               dialed_digits = ?,
               normalized_number = ?, classification_reason = ?, trunk_identifier = ?,
               trunk_group_id = ?,
               account_code = COALESCE(NULLIF(TRIM(account_code), ''), ?),
               extension_number = COALESCE(extension_number, ?),
               employee_id = COALESCE(employee_id, ?),
               department_id = COALESCE(department_id, ?),
               cost_center_id = CASE WHEN NULLIF(TRIM(account_code), '') IS NULL
                                     THEN COALESCE(?, cost_center_id, ?) ELSE cost_center_id END
           WHERE id = ?`
        ).run(
          minStart,
          maxEnd,
          targetPeriodInfo.id,
          newTotalDuration,
          privateTrunk ? 0 : durationSec,
          newLegCount,
          logicalCall.has_transfer || (isTransfer ? 1 : 0),
          logicalCall.has_conference || (isConference ? 1 : 0),
          classification.direction,
          classification.destinationType,
          classification.outcome,
          rateResult.status,
          rateResult.baseSubtotalCentavos,
          rateResult.subscriberChargeCentavos,
          rateResult.taxCentavos,
          parsed.dialedDigits ?? null,
          classification.normalizedDigits || null,
          rateResult.status === 'UNRATED' && ratingCtx.noEffectiveTariffReason
            ? `${classification.reason} ${ratingCtx.noEffectiveTariffReason}`
            : classification.reason,
          parsed.trunkNumber ?? null,
          ratingCtx.trunkGroupId,
          parsed.accountCode ?? null,
          primaryExt || null,
          owner.employeeId,
          owner.departmentId,
          accountCodeCostCenterId,
          resolvedCostCenterId,
          logicalCallId
        );

        if (providerRoute) {
          applyTrunkOrigin(logicalCallId, params.pbxId, minStart, parsed.callingParty!, parsed.calledParty!,
            primaryExt || null, logicalCall.account_code?.trim() || parsed.accountCode || null);
        }

        db.prepare(
          `INSERT INTO call_charges (
            logical_call_id, tariff_plan_id, rate_version_id, digit_pattern_id,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos, trace_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          logicalCallId,
          privateTrunk ? null : ratingCtx.tariffPlanId,
          privateTrunk ? null : ratingCtx.rateVersionId,
          rateResult.matchedPatternId,
          rateResult.baseSubtotalCentavos,
          rateResult.subscriberChargeCentavos,
          rateResult.taxCentavos,
          JSON.stringify({ ...rateResult, sourceRawRecordId: params.rawRecordId })
        );

        evaluateAlertsForCall(
          logicalCallId,
          params.pbxId,
          classification.destinationType,
          newTotalDuration,
          rateResult.subscriberChargeCentavos,
          {
            direction: classification.direction,
            previousDepartmentCharge: logicalCall.department_id === null ? 0 : logicalCall.subscriber_charge_centavos,
            startedAtIso: minStart,
            targetNumber: classification.normalizedDigits || parsed.dialedDigits || parsed.calledParty,
          }
        );
      } else {
        // A later free station leg cannot supply the provider caller's identity.
        const retainOrigin = isTrunkToTrunk(logicalCall);
        db.prepare(
          `UPDATE logical_calls
           SET started_at = ?, ended_at = ?, billing_period_id = ?, total_duration_sec = ?,
               leg_count = ?, has_transfer = ?, has_conference = ?,
               dialed_digits = COALESCE(dialed_digits, ?),
               trunk_identifier = COALESCE(trunk_identifier, ?),
               trunk_group_id = COALESCE(trunk_group_id, ?),
               account_code = COALESCE(NULLIF(TRIM(account_code), ''), ?),
               extension_number = COALESCE(extension_number, ?),
               employee_id = COALESCE(employee_id, ?),
               department_id = COALESCE(department_id, ?),
               cost_center_id = CASE WHEN NULLIF(TRIM(account_code), '') IS NULL
                                     THEN COALESCE(?, cost_center_id, ?) ELSE cost_center_id END
           WHERE id = ?`
        ).run(
          minStart,
          maxEnd,
          targetPeriodInfo.id,
          newTotalDuration,
          newLegCount,
          logicalCall.has_transfer || (isTransfer ? 1 : 0),
          logicalCall.has_conference || (isConference ? 1 : 0),
          parsed.dialedDigits ?? null,
          parsed.trunkNumber ?? null,
          ratingCtx.trunkGroupId,
          parsed.accountCode ?? null,
          retainOrigin ? null : primaryExt || null,
          retainOrigin ? null : owner.employeeId,
          retainOrigin ? null : owner.departmentId,
          accountCodeCostCenterId,
          retainOrigin ? null : resolvedCostCenterId,
          logicalCallId
        );
        // Late internal legs can move the logical start into a different tariff day.
        // Keep the original trunk leg and never replace an explicit price override.
        let becameUnrated = false;
        let subscriberCharge = logicalCall.subscriber_charge_centavos;
        if (logicalCall.direction !== 'PRIVATE_TRUNK' && minStart.slice(0, 10) !== logicalCall.started_at.slice(0, 10)) {
          const overridden = db.prepare(`SELECT CASE WHEN json_valid(trace_json) THEN json_extract(trace_json, '$.overrideUsed') END
            FROM call_charges WHERE logical_call_id = ? ORDER BY id DESC LIMIT 1`).pluck().get(logicalCallId);
          if (!overridden) {
            const ctx = resolveEffectiveTariffForCall({
              pbxId: params.pbxId, trunkIdentifier: logicalCall.trunk_identifier,
              trunkGroupId: logicalCall.trunk_group_id, callStartedAt: minStart,
            });
            if (ctx.tariffPlanId && !ctx.isPrivateTieTrunk) {
              const trace = rateStoredCall(logicalCall, ctx);
              saveRepricedCharge(logicalCallId, ctx, trace);
              subscriberCharge = trace.subscriberChargeCentavos;
              becameUnrated = trace.status === 'UNRATED' && logicalCall.billing_status !== 'UNRATED';
              if (becameUnrated && ctx.noEffectiveTariffReason) {
                const existingReason = logicalCall.classification_reason ?? '';
                if (!existingReason.includes(ctx.noEffectiveTariffReason)) {
                  const nextReason = existingReason
                    ? `${existingReason} ${ctx.noEffectiveTariffReason}`
                    : ctx.noEffectiveTariffReason;
                  db.prepare('UPDATE logical_calls SET classification_reason = ? WHERE id = ?').run(nextReason, logicalCallId);
                }
              } else if (logicalCall.billing_status === 'UNRATED' && trace.status !== 'UNRATED' && logicalCall.classification_reason) {
                const cleanedReason = logicalCall.classification_reason
                  .replace(/\s*(?:No tariff plan is assigned to controller #\d+ for \d{4}-\d{2}-\d{2}|Call date \d{4}-\d{2}-\d{2} precedes the earliest published tariff effective date \([^)]+\) on .+|Call date \d{4}-\d{2}-\d{2} is after the latest published tariff expiry \([^)]+\) on .+|No published tariff version on .+ covers call date \d{4}-\d{2}-\d{2} \(validity gap\))\. Marked Unrated with ₱0\.00 charge\./g, '')
                  .trim();
                if (cleanedReason !== logicalCall.classification_reason) {
                  db.prepare('UPDATE logical_calls SET classification_reason = ? WHERE id = ?').run(cleanedReason, logicalCallId);
                }
              }
            }
          }
        }
        // A late transfer can change the timing, identify the paying
        // department, or move the call to a day without a matching tariff.
        evaluateAlertsForCall(
          logicalCallId, params.pbxId, logicalCall.destination_type, newTotalDuration,
          subscriberCharge,
          {
            direction: logicalCall.direction, startedAtIso: minStart,
            previousDepartmentCharge: logicalCall.department_id === null ? 0 : logicalCall.subscriber_charge_centavos,
            transferUpdate: becameUnrated ? 'unrated' : subscriberCharge > logicalCall.subscriber_charge_centavos ? 'price-increased' : 'timing',
          }
        );
      }
    } else {
      const corrKey = parsed.callIdentifier
        ? `${params.pbxId}:${parsed.callIdentifier}:${params.rawRecordId}`
        : `RAW:${params.pbxId}:${params.rawRecordId}`;

      const lcRes = db
        .prepare(
          `INSERT INTO logical_calls (
            correlation_key, pbx_id, site_id, started_at, ended_at, total_duration_sec, billable_duration_sec,
            time_to_answer_sec, direction, destination_type, outcome, billing_status,
            calling_party, called_party, dialed_digits, normalized_number, classification_reason,
            extension_number, employee_id, department_id, cost_center_id,
            trunk_identifier, trunk_group_id, account_code, ani, dnis,
            call_identifier, associated_call_id, leg_count, has_transfer, has_conference,
            base_cost_centavos, subscriber_charge_centavos, tax_centavos, billing_period_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          corrKey,
          params.pbxId,
          params.siteId,
          startedAtIso,
          endedAtIso,
          durationSec,
          privateTrunk ? 0 : durationSec,
          parsed.timeToAnswerSec ?? null,
          classification.direction,
          classification.destinationType,
          classification.outcome,
          rateResult.status,
          parsed.callingParty ?? 'UNKNOWN',
          parsed.calledParty ?? 'UNKNOWN',
          parsed.dialedDigits ?? null,
          classification.normalizedDigits || null,
          rateResult.status === 'UNRATED' && ratingCtx.noEffectiveTariffReason
            ? `${classification.reason} ${ratingCtx.noEffectiveTariffReason}`
            : classification.reason,
          primaryExt || null,
          owner.employeeId,
          owner.departmentId,
          resolvedCostCenterId,
          parsed.trunkNumber ?? null,
          ratingCtx.trunkGroupId,
          parsed.accountCode ?? null,
          parsed.ani ?? null,
          parsed.dnis ?? null,
          parsed.callIdentifier ?? null,
          parsed.associatedCallId ?? null,
          isTransfer ? 1 : 0,
          isConference ? 1 : 0,
          rateResult.baseSubtotalCentavos,
          rateResult.subscriberChargeCentavos,
          rateResult.taxCentavos,
          periodInfo.id
        );

      logicalCallId = Number(lcRes.lastInsertRowid);

      db.prepare(
        `INSERT INTO call_charges (
          logical_call_id, tariff_plan_id, rate_version_id, digit_pattern_id,
          base_cost_centavos, subscriber_charge_centavos, tax_centavos, trace_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        logicalCallId,
        privateTrunk ? null : ratingCtx.tariffPlanId,
        privateTrunk ? null : ratingCtx.rateVersionId,
        rateResult.matchedPatternId,
        rateResult.baseSubtotalCentavos,
        rateResult.subscriberChargeCentavos,
        rateResult.taxCentavos,
        JSON.stringify({ ...rateResult, sourceRawRecordId: params.rawRecordId })
      );

      evaluateAlertsForCall(
        logicalCallId,
        params.pbxId,
        classification.destinationType,
        durationSec,
        rateResult.subscriberChargeCentavos,
        {
          direction: classification.direction,
          startedAtIso,
          targetNumber: classification.normalizedDigits || parsed.dialedDigits || parsed.calledParty,
        }
      );
    }

    const legInsert = db
      .prepare(
        `INSERT INTO call_legs (
          raw_record_id, logical_call_id, pbx_id, parser_profile, record_type, started_at,
          year_inferred, duration_sec, time_to_answer_sec, long_call_flag,
          calling_party, called_party, dialed_digits, trunk_number, completion_status,
          transfer_flag, third_party, account_code, system_id, ani, dnis,
          call_identifier, call_sequence_id, associated_call_id, network_oli,
          calling_location, called_location, parsed_fields_json, diagnostics_json
        ) VALUES (?, ?, ?, ?, 'call', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.rawRecordId,
        logicalCallId,
        params.pbxId,
        parsed.profileCode ?? 'level2_207',
        startedAtIso,
        parsed.yearInferred ? 1 : 0,
        durationSec,
        parsed.timeToAnswerSec ?? null,
        parsed.longCallFlag ? 1 : 0,
        parsed.callingParty ?? 'UNKNOWN',
        parsed.calledParty ?? 'UNKNOWN',
        parsed.dialedDigits ?? null,
        parsed.trunkNumber ?? null,
        parsed.completionStatus ?? 'A',
        parsed.transferFlag ?? null,
        parsed.thirdParty ?? null,
        parsed.accountCode ?? null,
        parsed.systemId ?? null,
        parsed.ani ?? null,
        parsed.dnis ?? null,
        parsed.callIdentifier ?? null,
        parsed.callSequenceId ?? null,
        parsed.associatedCallId ?? null,
        parsed.networkOli ?? null,
        parsed.callingLocation ?? null,
        parsed.calledLocation ?? null,
        JSON.stringify(parsed.fields ?? []),
        JSON.stringify(parsed.diagnostics)
      );

    return { logicalCallId, legId: Number(legInsert.lastInsertRowid) };
  }).immediate();
}

function isAfterHoursIso(startedAtIso: string): boolean {
  const m = startedAtIso.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const weekday = new Date(Date.UTC(year, month, day)).getUTCDay();
  return weekday === 0 || weekday === 6 || hour < 7 || hour >= 20;
}

function evaluateAlertsForCall(
  logicalCallId: number,
  pbxId: number,
  destinationType: string,
  durationSec: number,
  chargeCentavos: number,
  context?: {
    direction?: string;
    startedAtIso?: string;
    targetNumber?: string | null;
    previousDepartmentCharge?: number;
    transferUpdate?: 'timing' | 'price-increased' | 'unrated';
  }
): void {
  // A late transfer can revisit a call. Use the (call, rule) index once per
  // candidate inside this query instead of preparing a statement per rule.
  const rules = db.prepare(`SELECT r.id, r.name, r.rule_type, r.threshold_value, r.severity
    FROM alert_rules r WHERE r.enabled = 1 AND NOT EXISTS (
      SELECT 1 FROM alert_events ae WHERE ae.logical_call_id = ? AND ae.alert_rule_id = r.id
    ) ORDER BY r.id`).all(logicalCallId) as Array<{
    id: number;
    name: string;
    rule_type: string;
    threshold_value: number;
    severity: string;
  }>;

  const isOutbound = context?.direction === 'OUTBOUND';
  const targetNum = context?.targetNumber?.trim() || '';

  for (const r of rules) {
    if (r.rule_type === 'dept_spend_limit' && chargeCentavos <= (context?.previousDepartmentCharge ?? 0)) continue;
    if (context?.transferUpdate && !['long_duration_sec', 'after_hours', 'dept_spend_limit'].includes(r.rule_type)
        && !(context.transferUpdate === 'price-increased' && r.rule_type === 'high_cost_centavos')
        && !(context.transferUpdate === 'unrated' && r.rule_type === 'unrated_call')) continue;
    const emitAlert = (severityRaw: string, title: string, details: string) => {
      const info = db
        .prepare(
          'INSERT INTO alert_events (alert_rule_id, pbx_id, logical_call_id, severity, title, details) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(r.id, pbxId, logicalCallId, severityRaw, title, details);
      const severity = severityRaw === 'critical' || severityRaw === 'warning' ? severityRaw : 'info';
      enqueueEventNotifications(
        {
          eventType: 'alert',
          severity,
          title,
          message: details,
          occurredAt: new Date().toISOString(),
          details: { CallId: logicalCallId, PBX: pbxId, Destination: destinationType },
        },
        { sourceId: `alert:${Number(info.lastInsertRowid)}` }
      );
    };

    if (r.rule_type === 'dept_spend_limit') {
      const increase = chargeCentavos - (context?.previousDepartmentCharge ?? 0);
      // Avoid re-summing a busy department on every call once it is over budget.
      // Its largest 128 charges plus all credits give a lower bound on spend.
      // If crossing is still possible, use the full total, just like the chart.
      const spend = db.prepare(`
        SELECT d.name, (SELECT SUM(subscriber_charge_centavos) FROM logical_calls WHERE department_id=d.id) AS total
        FROM logical_calls current_call JOIN departments d ON d.id=current_call.department_id
        WHERE current_call.id=? AND
          COALESCE((SELECT SUM(subscriber_charge_centavos) FROM (
            SELECT subscriber_charge_centavos FROM logical_calls
            WHERE department_id=d.id AND subscriber_charge_centavos>0
            ORDER BY subscriber_charge_centavos DESC LIMIT 128
          )), 0) + COALESCE((SELECT SUM(subscriber_charge_centavos) FROM logical_calls
                         WHERE department_id=d.id AND subscriber_charge_centavos<0), 0) < ?
      `).get(logicalCallId, r.threshold_value + increase) as { name: string; total: number } | undefined;
      if (spend && spend.total >= r.threshold_value && spend.total - increase < r.threshold_value) {
        emitAlert(r.severity, r.name,
          `${spend.name} reached ₱${(spend.total / 100).toFixed(2)} against a ₱${(r.threshold_value / 100).toFixed(2)} limit on call #${logicalCallId}.`);
      }
    } else if (r.rule_type === 'unrated_call' && isOutbound &&
        db.prepare("SELECT 1 FROM logical_calls WHERE id=? AND outcome='ANSWERED' AND billing_status='UNRATED'").get(logicalCallId)) {
      emitAlert(r.severity, r.name, `Outbound call #${logicalCallId} has no applicable tariff.`);
    } else if (r.rule_type === 'high_cost_centavos' && chargeCentavos >= r.threshold_value) {
      emitAlert(
        r.severity,
        r.name,
        `Call #${logicalCallId} subscriber charge ₱${(chargeCentavos / 100).toFixed(2)} exceeded threshold ₱${(r.threshold_value / 100).toFixed(2)}.`
      );
    } else if (r.rule_type === 'long_duration_sec' && durationSec >= r.threshold_value) {
      emitAlert(
        r.severity,
        r.name,
        `Call #${logicalCallId} duration ${durationSec}s exceeded threshold ${r.threshold_value}s.`
      );
    } else if (r.rule_type === 'idd_call' && destinationType === 'IDD') {
      emitAlert(
        r.severity,
        r.name,
        `International IDD call #${logicalCallId} detected (${durationSec}s).`
      );
    } else if (r.rule_type === 'after_hours' && isOutbound && context?.startedAtIso && isAfterHoursIso(context.startedAtIso)) {
      emitAlert(
        r.severity,
        r.name,
        `Outside business hours outbound call #${logicalCallId} at ${context.startedAtIso.replace('T', ' ').slice(0, 16)}.`
      );
    } else if (r.rule_type === 'repeated_destination' && isOutbound && targetNum && r.threshold_value >= 2) {
      const cntRow = db
        .prepare(
          `SELECT COUNT(*) as cnt FROM logical_calls
           WHERE pbx_id = ? AND direction = 'OUTBOUND'
             AND ${alertDestinationSql} = ?`
        )
        .get(pbxId, targetNum) as { cnt: number };
      if ((cntRow?.cnt ?? 0) >= r.threshold_value) {
        emitAlert(
          r.severity,
          r.name,
          `Destination ${targetNum} called ${cntRow.cnt} times (threshold ${r.threshold_value}).`
        );
      }
    }
  }
}
