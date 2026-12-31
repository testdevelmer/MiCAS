interface TrendTotals {
  calls: number;
  totalDurationSec: number;
  outbound: number;
  inbound: number;
  internal: number;
  privateTrunk: number;
  noAnswerCalls: number;
  baseCostCentavos: number;
}

export interface DashboardTrendData {
  range: { startDate: string | null; endDate: string | null };
  byHour: Array<TrendTotals & { hour: string; costCentavos: number }>;
  byDay: Array<TrendTotals & { date: string; chargeCentavos: number }>;
}

type TrendPoint = TrendTotals & { label: string; charge: number };
type TrendInterval = 'hour' | 'day' | 'month';

const DAY_MS = 86_400_000;
const emptyTotals: TrendTotals = {
  calls: 0, totalDurationSec: 0, outbound: 0, inbound: 0, internal: 0, privateTrunk: 0, noAnswerCalls: 0, baseCostCentavos: 0,
};

function monthIndex(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

function monthLabel(index: number) {
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`;
}

export function getDashboardTrend(data: DashboardTrendData, granularity: 'hour' | 'day'): {
  interval: TrendInterval;
  points: TrendPoint[];
} {
  if (granularity === 'hour') {
    const hours = new Map(data.byHour.map((row) => [row.hour, row]));
    const points = Array.from({ length: 24 }, (_, index) => {
      const hour = String(index).padStart(2, '0');
      const row = hours.get(hour);
      return { ...emptyTotals, ...row, label: `${hour}:00`, charge: row?.costCentavos ?? 0 };
    });
    return { interval: 'hour', points };
  }

  const first = data.range.startDate ?? data.byDay[0]?.date;
  const last = data.range.endDate ?? data.byDay.at(-1)?.date;
  if (!first || !last) return { interval: 'day', points: [] };
  const firstTime = Date.parse(first);
  const dayCount = (Date.parse(last) - firstTime) / DAY_MS + 1;
  if (!Number.isInteger(dayCount) || dayCount < 1) return { interval: 'day', points: [] };

  if (dayCount <= 366) {
    const days = new Map(data.byDay.map((row) => [row.date, row]));
    const points = Array.from({ length: dayCount }, (_, index) => {
      const label = new Date(firstTime + index * DAY_MS).toISOString().slice(0, 10);
      const row = days.get(label);
      return { ...emptyTotals, ...row, label, charge: row?.chargeCentavos ?? 0 };
    });
    return { interval: 'day', points };
  }

  const months = new Map<number, TrendPoint>();
  const firstMonth = monthIndex(first);
  const lastMonth = monthIndex(last);
  // Bound the number of empty buckets for very sparse historical imports.
  if (lastMonth - firstMonth < 600) {
    for (let index = firstMonth; index <= lastMonth; index++) {
      months.set(index, { ...emptyTotals, label: monthLabel(index), charge: 0 });
    }
  }
  for (const row of data.byDay) {
    const index = monthIndex(row.date);
    const point = months.get(index) ?? { ...emptyTotals, label: monthLabel(index), charge: 0 };
    point.calls += row.calls;
    point.totalDurationSec += row.totalDurationSec;
    point.outbound += row.outbound;
    point.inbound += row.inbound;
    point.internal += row.internal;
    point.privateTrunk += row.privateTrunk;
    point.noAnswerCalls += row.noAnswerCalls;
    point.baseCostCentavos += row.baseCostCentavos;
    point.charge += row.chargeCentavos;
    months.set(index, point);
  }
  return { interval: 'month', points: [...months.values()].sort((a, b) => a.label.localeCompare(b.label)) };
}

export type DashboardDateWindow = 'today' | '7d' | '30d' | 'all';
export type ComparisonMetricKey = 'calls' | 'carrierCost' | 'internalCharges' | 'unanswered';
export type PeriodDeltaBadge = {
  pct: number;
  direction: 'up' | 'down' | 'flat';
  label: string;
};

export interface PeriodComparisonTotals {
  calls: number;
  carrierCost: number;
  internalCharges: number;
  unanswered: number;
}

export interface PeriodComparisonPayload {
  current: { startDate: string; endDate: string; totals: PeriodComparisonTotals };
  previous: { startDate: string; endDate: string; totals: PeriodComparisonTotals };
}

export function windowComparisonLabel(dateWindow: DashboardDateWindow): string | null {
  switch (dateWindow) {
    case 'today':
      return 'previous day';
    case '7d':
      return 'previous 7 days';
    case '30d':
      return 'previous 30 days';
    case 'all':
    default:
      return null;
  }
}

export function computePeriodDelta(
  currentValue: number,
  previousValue: number,
  dateWindow: DashboardDateWindow,
): PeriodDeltaBadge | null {
  const periodLabel = windowComparisonLabel(dateWindow);
  if (!periodLabel) return null;
  if (!Number.isFinite(currentValue) || !Number.isFinite(previousValue) || previousValue <= 0) {
    return null;
  }
  const pct = Math.round(((currentValue - previousValue) / previousValue) * 1000) / 10;
  const normalizedPct = Object.is(pct, -0) ? 0 : pct;
  const direction: 'up' | 'down' | 'flat' =
    normalizedPct > 0.4 ? 'up' : normalizedPct < -0.4 ? 'down' : 'flat';
  const sign = normalizedPct > 0 ? '+' : '';
  return {
    pct: normalizedPct,
    direction,
    label: `${sign}${normalizedPct}% vs ${periodLabel}`,
  };
}

export function computeDashboardComparisonBadges(
  comparison: PeriodComparisonPayload | null,
  dateWindow: DashboardDateWindow,
): Record<ComparisonMetricKey, PeriodDeltaBadge | null> {
  if (!comparison || dateWindow === 'all') {
    return { calls: null, carrierCost: null, internalCharges: null, unanswered: null };
  }
  return {
    calls: computePeriodDelta(comparison.current.totals.calls, comparison.previous.totals.calls, dateWindow),
    carrierCost: computePeriodDelta(comparison.current.totals.carrierCost, comparison.previous.totals.carrierCost, dateWindow),
    internalCharges: computePeriodDelta(comparison.current.totals.internalCharges, comparison.previous.totals.internalCharges, dateWindow),
    unanswered: computePeriodDelta(comparison.current.totals.unanswered, comparison.previous.totals.unanswered, dateWindow),
  };
}

