import { percentageCentavos } from '../../lib/money.ts';
import { calculateChargeFromRule, fmtPhpCentavos } from '../../lib/charge.ts';
import { getCompiledSafeRegex } from '../regex-safety.ts';
export { calculateChargeFromRule };
export interface RatingPatternRule {
  id: number;
  rateName: string;
  callType: string;
  pattern: string;
  priority: number;
  initialChargeCentavos: number;
  initialIntervalSec: number;
  subsequentChargeCentavos: number;
  subsequentIntervalSec: number;
  subscriberMarkupPct: number;
  minDurationSec: number;
  connectionFeeCentavos: number;
  minimumChargeCentavos?: number;
  fixedFeeCentavos?: number;
  roundingMode: 'ceil' | 'proportional';
  timeBand: string;
  taxPercent: number;
  enabled: boolean;
}

export interface RatingTrace {
  status: 'RATED' | 'FREE' | 'UNRATED' | 'EXCLUDED';
  reason: string;
  matchedPatternId: number | null;
  matchedRateName: string | null;
  matchedPattern?: string | null;
  matchedCallType?: string | null;
  initialIntervalSec?: number;
  subsequentIntervalSec?: number;
  roundingMode?: 'ceil' | 'proportional';
  subscriberMarkupPct?: number;
  minimumChargeCentavos?: number;
  fixedFeeCentavos?: number;
  markupAmountCentavos?: number;
  durationSec: number;
  initialChargeCentavos: number;
  subsequentUnits: string;
  subsequentChargeCentavos: number;
  connectionFeeCentavos: number;
  baseSubtotalCentavos: number;
  subscriberChargeCentavos: number;
  taxPercent: number;
  taxCentavos: number;
  totalBaseWithTaxCentavos: number;
  totalSubscriberWithTaxCentavos: number;
  traceSteps?: Array<[string, string]>;
  overrideUsed?: boolean;
  overrideReason?: string;
}

export function rateClassifiedCall(params: {
  direction: string;
  destinationType: string;
  outcome: string;
  durationSec: number;
  normalizedDigits: string;
  patterns: RatingPatternRule[];
  localCallsFree?: boolean;
  noEffectiveTariffReason?: string | null;
  tariffOverrideNote?: string | null;
}): RatingTrace {
  if (params.outcome !== 'ANSWERED' || params.durationSec <= 0) {
    return {
      status: 'FREE',
      reason: `Unanswered or zero-duration call (${params.outcome}) carries zero charge by default.`,
      matchedPatternId: null,
      matchedRateName: null,
      durationSec: params.durationSec,
      initialChargeCentavos: 0,
      subsequentUnits: '0',
      subsequentChargeCentavos: 0,
      connectionFeeCentavos: 0,
      baseSubtotalCentavos: 0,
      subscriberChargeCentavos: 0,
      taxPercent: 0,
      taxCentavos: 0,
      totalBaseWithTaxCentavos: 0,
      totalSubscriberWithTaxCentavos: 0,
    };
  }

  if (params.direction === 'INTERNAL' || params.direction === 'TRANSIT' ||
      params.direction === 'PRIVATE_TRUNK' || params.destinationType === 'PRIVATE_TRUNK') {
    return {
      status: 'FREE',
      reason: params.direction === 'PRIVATE_TRUNK' || params.destinationType === 'PRIVATE_TRUNK'
        ? 'Private trunk calls between PBXs are free.' : `${params.direction} call has no external trunk charge.`,
      matchedPatternId: null,
      matchedRateName: null,
      durationSec: params.durationSec,
      initialChargeCentavos: 0,
      subsequentUnits: '0',
      subsequentChargeCentavos: 0,
      connectionFeeCentavos: 0,
      baseSubtotalCentavos: 0,
      subscriberChargeCentavos: 0,
      taxPercent: 0,
      taxCentavos: 0,
      totalBaseWithTaxCentavos: 0,
      totalSubscriberWithTaxCentavos: 0,
    };
  }

  if (params.direction === 'INBOUND' && params.destinationType !== 'TOLL_FREE') {
    return {
      status: 'FREE',
      reason: 'Standard inbound call is zero-rated unless toll-free DNIS rate is configured.',
      matchedPatternId: null,
      matchedRateName: null,
      durationSec: params.durationSec,
      initialChargeCentavos: 0,
      subsequentUnits: '0',
      subsequentChargeCentavos: 0,
      connectionFeeCentavos: 0,
      baseSubtotalCentavos: 0,
      subscriberChargeCentavos: 0,
      taxPercent: 0,
      taxCentavos: 0,
      totalBaseWithTaxCentavos: 0,
      totalSubscriberWithTaxCentavos: 0,
    };
  }

  if (params.destinationType === 'SPECIAL_SERVICE' || params.destinationType === 'TOLL_FREE') {
    return {
      status: 'FREE',
      reason: `${params.destinationType} destination is zero-rated.`,
      matchedPatternId: null,
      matchedRateName: null,
      durationSec: params.durationSec,
      initialChargeCentavos: 0,
      subsequentUnits: '0',
      subsequentChargeCentavos: 0,
      connectionFeeCentavos: 0,
      baseSubtotalCentavos: 0,
      subscriberChargeCentavos: 0,
      taxPercent: 0,
      taxCentavos: 0,
      totalBaseWithTaxCentavos: 0,
      totalSubscriberWithTaxCentavos: 0,
    };
  }

  if (params.destinationType === 'LOCAL' && params.localCallsFree) {
    return {
      status: 'FREE',
      reason: 'Local outbound call is included free in the assigned tariff plan.',
      matchedPatternId: null,
      matchedRateName: 'Included Local Allowance',
      durationSec: params.durationSec,
      initialChargeCentavos: 0,
      subsequentUnits: '0',
      subsequentChargeCentavos: 0,
      connectionFeeCentavos: 0,
      baseSubtotalCentavos: 0,
      subscriberChargeCentavos: 0,
      taxPercent: 0,
      taxCentavos: 0,
      totalBaseWithTaxCentavos: 0,
      totalSubscriberWithTaxCentavos: 0,
    };
  }

  if (params.noEffectiveTariffReason) {
    return {
      status: 'UNRATED',
      reason: params.noEffectiveTariffReason,
      matchedPatternId: null,
      matchedRateName: null,
      durationSec: params.durationSec,
      initialChargeCentavos: 0,
      subsequentUnits: '0',
      subsequentChargeCentavos: 0,
      connectionFeeCentavos: 0,
      baseSubtotalCentavos: 0,
      subscriberChargeCentavos: 0,
      taxPercent: 0,
      taxCentavos: 0,
      totalBaseWithTaxCentavos: 0,
      totalSubscriberWithTaxCentavos: 0,
      traceSteps: [
        ['Tariff coverage check', params.noEffectiveTariffReason],
        ['Billed price (incl. VAT)', fmtPhpCentavos(0)],
      ],
    };
  }

  // Match active digit patterns by specificity/priority — NEVER fall back to arbitrary local rate for unknown destinations!
  const enabledPatterns = params.patterns
    .filter((p) => p.enabled)
    .sort((a, b) => b.priority - a.priority || b.pattern.trim().length - a.pattern.trim().length || a.id - b.id);

  const matched = enabledPatterns.find((p) => {
    if (p.callType !== params.destinationType) return false;
    const pattern = p.pattern.trim();
    if (!pattern) return false;
    if (pattern === '*') return true;
    const re = getCompiledSafeRegex(pattern);
    if (re) return re.test(params.normalizedDigits);
    return params.normalizedDigits.startsWith(pattern);
  });

  if (!matched) {
    return {
      status: 'UNRATED',
      reason: `No active tariff rule matched destination type '${params.destinationType}' (${params.normalizedDigits || 'no digits'}). Marked Unrated to avoid silent mispricing.`,
      matchedPatternId: null,
      matchedRateName: null,
      durationSec: params.durationSec,
      initialChargeCentavos: 0,
      subsequentUnits: '0',
      subsequentChargeCentavos: 0,
      connectionFeeCentavos: 0,
      baseSubtotalCentavos: 0,
      subscriberChargeCentavos: 0,
      taxPercent: 0,
      taxCentavos: 0,
      totalBaseWithTaxCentavos: 0,
      totalSubscriberWithTaxCentavos: 0,
    };
  }

  const calc = calculateChargeFromRule({
    durationSec: params.durationSec,
    initialChargeCentavos: matched.initialChargeCentavos,
    initialIntervalSec: matched.initialIntervalSec,
    subsequentChargeCentavos: matched.subsequentChargeCentavos,
    subsequentIntervalSec: matched.subsequentIntervalSec,
    connectionFeeCentavos: matched.connectionFeeCentavos,
    subscriberMarkupPct: matched.subscriberMarkupPct,
    roundingMode: matched.roundingMode,
    taxPercent: matched.taxPercent,
    minDurationSec: matched.minDurationSec,
    minimumChargeCentavos: matched.minimumChargeCentavos,
    fixedFeeCentavos: matched.fixedFeeCentavos,
  });

  const baseTax = percentageCentavos(calc.baseCostCentavos, matched.taxPercent);
  const overrideSteps: Array<[string, string]> = params.tariffOverrideNote
    ? [['Current tariff override', params.tariffOverrideNote]]
    : [];

  return {
    status: 'RATED',
    reason: params.tariffOverrideNote
      ? `Matched '${matched.rateName}' (${matched.callType}) [Override: ${params.tariffOverrideNote}]`
      : `Matched '${matched.rateName}' (${matched.callType})`,
    matchedPatternId: matched.id,
    matchedRateName: matched.rateName,
    matchedPattern: matched.pattern,
    matchedCallType: matched.callType,
    initialIntervalSec: matched.initialIntervalSec,
    subsequentIntervalSec: matched.subsequentIntervalSec,
    roundingMode: matched.roundingMode,
    subscriberMarkupPct: matched.subscriberMarkupPct,
    minimumChargeCentavos: matched.minimumChargeCentavos ?? 0,
    fixedFeeCentavos: calc.fixedFeeCentavos,
    markupAmountCentavos: calc.markupAmountCentavos,
    durationSec: params.durationSec,
    initialChargeCentavos: matched.initialChargeCentavos,
    subsequentUnits: calc.subsequentUnitsDisplay,
    subsequentChargeCentavos: calc.subsequentCostCentavos,
    connectionFeeCentavos: matched.connectionFeeCentavos,
    baseSubtotalCentavos: calc.baseCostCentavos,
    subscriberChargeCentavos: calc.subscriberChargeCentavos,
    taxPercent: matched.taxPercent,
    taxCentavos: calc.taxCentavos,
    totalBaseWithTaxCentavos: calc.baseCostCentavos + baseTax,
    totalSubscriberWithTaxCentavos: calc.subscriberChargeCentavos + calc.taxCentavos,
    traceSteps: [...overrideSteps, ...calc.traceSteps],
    ...(params.tariffOverrideNote ? { overrideUsed: true, overrideReason: params.tariffOverrideNote } : {}),
  };
}
