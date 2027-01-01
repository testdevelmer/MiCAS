import { percentageCentavos } from './money.ts';

export function fmtPhpCentavos(centavos: number): string {
  return `₱${(centavos / 100).toFixed(2)}`;
}

// Check the longest HHHH:MM:SS record, rounded up, with room for the
// highest configurable markup (300%) and VAT (50%) even after a bulk edit.
export function safeTariffAmounts(rule: Pick<Parameters<typeof calculateChargeFromRule>[0],
  'initialChargeCentavos' | 'initialIntervalSec' | 'subsequentChargeCentavos' | 'subsequentIntervalSec' |
  'connectionFeeCentavos' | 'minimumChargeCentavos' | 'fixedFeeCentavos'>): boolean {
  const remaining = Math.max(0, 10_000 * 3600 - 1 - rule.initialIntervalSec);
  const intervals = Math.ceil(remaining / rule.subsequentIntervalSec);
  const cost = Math.max(rule.minimumChargeCentavos ?? 0,
    rule.connectionFeeCentavos + rule.initialChargeCentavos + intervals * rule.subsequentChargeCentavos);
  const subtotal = cost * 4 + (rule.fixedFeeCentavos ?? 0);
  return Number.isSafeInteger(subtotal + Math.ceil(subtotal / 2));
}

export function calculateChargeFromRule(params: {
  durationSec: number;
  initialChargeCentavos: number;
  initialIntervalSec: number;
  subsequentChargeCentavos: number;
  subsequentIntervalSec: number;
  connectionFeeCentavos: number;
  subscriberMarkupPct: number;
  roundingMode: 'ceil' | 'proportional';
  taxPercent: number;
  minDurationSec?: number;
  minimumChargeCentavos?: number;
  fixedFeeCentavos?: number;
}): {
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  taxCentavos: number;
  subsequentUnitsDisplay: string;
  subsequentCostCentavos: number;
  minimumAdjustmentCentavos: number;
  markupAmountCentavos: number;
  fixedFeeCentavos: number;
  traceSteps: Array<[string, string]>;
} {
  const traceSteps: Array<[string, string]> = [];
  if (params.durationSec <= 0 || (params.minDurationSec && params.durationSec < params.minDurationSec)) {
    traceSteps.push([
      `Duration ${params.durationSec}s is below the minimum of ${params.minDurationSec || 1}s to cost`,
      fmtPhpCentavos(0),
    ]);
    traceSteps.push(['Billed price', fmtPhpCentavos(0)]);
    return {
      baseCostCentavos: 0,
      subscriberChargeCentavos: 0,
      taxCentavos: 0,
      subsequentUnitsDisplay: '0',
      subsequentCostCentavos: 0,
      minimumAdjustmentCentavos: 0,
      markupAmountCentavos: 0,
      fixedFeeCentavos: 0,
      traceSteps,
    };
  }

  traceSteps.push([`Initial interval of ${params.initialIntervalSec}s`, fmtPhpCentavos(params.initialChargeCentavos)]);

  const remainingSec = Math.max(0, params.durationSec - params.initialIntervalSec);
  let subsequentCostCentavos = 0;
  let subsequentUnitsDisplay = '0';

  if (remainingSec > 0 && params.subsequentIntervalSec > 0) {
    if (params.roundingMode === 'ceil') {
      const units = Math.ceil(remainingSec / params.subsequentIntervalSec);
      subsequentUnitsDisplay = String(units);
      subsequentCostCentavos = units * params.subsequentChargeCentavos;
      traceSteps.push([
        `${remainingSec}s remaining, ceil(${remainingSec} / ${params.subsequentIntervalSec}) = ${units} intervals × ${fmtPhpCentavos(params.subsequentChargeCentavos)}`,
        fmtPhpCentavos(subsequentCostCentavos),
      ]);
    } else {
      // Integer rational multiplication before rounding to centavos
      const exactUnits = remainingSec / params.subsequentIntervalSec;
      subsequentUnitsDisplay = exactUnits.toFixed(2);
      subsequentCostCentavos = Math.round(
        (remainingSec * params.subsequentChargeCentavos) / params.subsequentIntervalSec
      );
      traceSteps.push([
        `${remainingSec}s remaining, proportional: ${remainingSec} / ${params.subsequentIntervalSec} = ${subsequentUnitsDisplay} intervals × ${fmtPhpCentavos(params.subsequentChargeCentavos)}`,
        fmtPhpCentavos(subsequentCostCentavos),
      ]);
    }
  } else {
    traceSteps.push([`0s remaining after initial interval`, fmtPhpCentavos(0)]);
  }

  if (params.connectionFeeCentavos > 0) {
    traceSteps.push(['Connection fee', fmtPhpCentavos(params.connectionFeeCentavos)]);
  }

  let baseCostCentavos =
    params.connectionFeeCentavos + params.initialChargeCentavos + subsequentCostCentavos;

  let minimumAdjustmentCentavos = 0;
  if (params.minimumChargeCentavos && baseCostCentavos < params.minimumChargeCentavos) {
    minimumAdjustmentCentavos = params.minimumChargeCentavos - baseCostCentavos;
    baseCostCentavos = params.minimumChargeCentavos;
    traceSteps.push(['Raised to minimum charge', fmtPhpCentavos(baseCostCentavos)]);
  }

  traceSteps.push(['Provider cost', fmtPhpCentavos(baseCostCentavos)]);

  const markupSubtotal = baseCostCentavos + percentageCentavos(baseCostCentavos, params.subscriberMarkupPct);
  const markupAmountCentavos = markupSubtotal - baseCostCentavos;
  if (params.subscriberMarkupPct > 0 || markupAmountCentavos > 0) {
    traceSteps.push([`Markup ${params.subscriberMarkupPct}%`, fmtPhpCentavos(markupAmountCentavos)]);
  }

  const fixedFeeCentavos = params.fixedFeeCentavos ?? 0;
  if (fixedFeeCentavos > 0) {
    traceSteps.push(['Fixed fee per call', fmtPhpCentavos(fixedFeeCentavos)]);
  }

  const subscriberChargeCentavos = markupSubtotal + fixedFeeCentavos;
  const taxCentavos = percentageCentavos(subscriberChargeCentavos, params.taxPercent);
  if (params.taxPercent > 0 || taxCentavos > 0) {
    traceSteps.push([`VAT ${params.taxPercent}%`, fmtPhpCentavos(taxCentavos)]);
  }
  traceSteps.push(['Billed price (incl. VAT)', fmtPhpCentavos(subscriberChargeCentavos + taxCentavos)]);

  return {
    baseCostCentavos,
    subscriberChargeCentavos,
    taxCentavos,
    subsequentUnitsDisplay,
    subsequentCostCentavos,
    minimumAdjustmentCentavos,
    markupAmountCentavos,
    fixedFeeCentavos,
    traceSteps,
  };
}
