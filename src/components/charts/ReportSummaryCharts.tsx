import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { formatDuration, formatPhp } from '../../lib/api.ts';
import { destinationColor, getChartTheme } from '../../lib/chart-theme.ts';
import type { ReportDatasetResult, ReportDrillFilter, ReconciliationTotals } from '../../server/reports.ts';
import type { UiAccentHue } from '../../types/smdr.ts';
import { EChartPanel } from '../EChartPanel.tsx';
import { SegmentedDonutBreakdown } from './TelemetryCharts.tsx';

const count = (value: number) => value.toLocaleString();
const metrics = {
  calls: ['Calls', count],
  answeredCalls: ['Answered', count],
  durationSec: ['Talk time', formatDuration],
  baseCostCentavos: ['Carrier cost', formatPhp],
  subscriberChargeCentavos: ['Internal charge', formatPhp],
  totalWithTaxCentavos: ['Total incl. VAT', formatPhp],
  margin: ['Margin', formatPhp],
} as const;

type Metric = keyof typeof metrics;
type Point = { label: string; value: number; detail?: string; totals?: ReconciliationTotals; drillFilter?: ReportDrillFilter };
type Props = {
  report: ReportDatasetResult;
  filter: ReportDrillFilter;
  financial: boolean;
  dark: boolean;
  accentHue: UiAccentHue;
  onDrill: (filter: ReportDrillFilter, title: string, trunk?: string) => void;
};

// The table omits empty buckets. Keep time spacing uniform in the graph.
function trendPoints(rows: Point[], hourly: boolean, startDate?: string, endDate?: string): Point[] {
  if (!rows.length) return [];
  const byLabel = new Map(rows.map(row => [row.label, row]));
  const at = (label: string) => byLabel.get(label) ?? { label, value: 0 };
  if (hourly) return Array.from({ length: 24 }, (_, hour) => at(String(hour).padStart(2, '0') + ':00'));

  const start = Date.parse(startDate || rows[0].label);
  const end = Date.parse(endDate || rows[rows.length - 1].label);
  const days = (end - start) / 86_400_000 + 1;
  // Guard against malformed or extremely distant timestamps in historical imports.
  if (!Number.isInteger(days) || days < rows.length || days > 10_000) return rows;
  return Array.from({ length: days }, (_, i) => at(new Date(start + i * 86_400_000).toISOString().slice(0, 10)));
}

function Trend({ points, title, dark, accentHue, format, onInspectDay }: Pick<Props, 'dark' | 'accentHue'> & {
  onInspectDay?: (day: string) => void;
  points: Point[]; title: string; format: (value: number) => string;
}) {
  const [index, setIndex] = useState(() => {
    let last = points.length - 1;
    while (last > 0 && !points[last].totals) last--;
    return last;
  });
  useEffect(() => {
    let last = points.length - 1;
    while (last > 0 && !points[last].totals) last--;
    setIndex(Math.max(0, last));
  }, [points.length, points[0]?.label, points[points.length - 1]?.label]);
  const activeIndex = Math.max(0, Math.min(index, points.length - 1));
  const point = points[activeIndex];
  const option = useMemo(() => {
    const theme = getChartTheme(dark, accentHue);
    return {
      grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
      tooltip: { ...theme.tooltip, trigger: 'axis', confine: true, valueFormatter: format },
      xAxis: {
        type: 'category', data: points.map(p => p.label),
        axisLabel: { color: theme.axisLabel, fontSize: 10, hideOverlap: true },
        axisTick: { show: false }, axisLine: { lineStyle: { color: theme.axisLine } },
      },
      yAxis: {
        type: 'value', minInterval: 1, splitNumber: 3,
        axisLabel: { color: theme.axisLabel, fontSize: 10, formatter: format },
        splitLine: { lineStyle: { color: theme.splitLine } },
      },
      series: [{
        name: title, type: 'line', symbol: 'circle', symbolSize: 7,
        color: theme.accent, areaStyle: { opacity: 0.1 },
        data: points.map(p => p.value),
      }],
    };
  }, [points, title, format, dark, accentHue]);

  return (
    <>
      <EChartPanel option={option} dark={dark} height={155} className="grow" label={title} activeSliceIndex={activeIndex}
        onSliceHover={i => { if (i !== null) setIndex(i); }}
        onChartClick={({ dataIndex }) => { if (dataIndex !== undefined) setIndex(dataIndex); }} />
      <div className="flex items-center flex-wrap gap-2 text-[11px] tabular-nums">
        <span>{point.label} · <strong>{format(point.value)}</strong></span>
        {points.length > 1 && (
          <input type="range" aria-label="Inspect trend point" aria-valuetext={point.label + ' · ' + format(point.value)}
            min={0} max={points.length - 1} value={activeIndex} onChange={e => setIndex(e.target.valueAsNumber)}
            className="min-w-20 flex-1 accent-[var(--dashboard-accent)]" />
        )}
        {onInspectDay && (
          <button type="button" aria-label={`Inspect calls on ${point.label}`} disabled={!point.totals?.calls}
            className="glass-btn-secondary inline-flex items-center gap-1 px-2 py-1 disabled:opacity-50"
            onClick={() => onInspectDay(point.label)}>
            <ExternalLink className="w-3 h-3" aria-hidden="true" /> View calls
          </button>
        )}
      </div>
    </>
  );
}

export function ReportSummaryCharts({ report, filter, financial, dark, accentHue, onDrill }: Props) {
  const { reconciliation, summaryGroups, summaryPeaks, groupBy } = report;
  const theme = useMemo(() => getChartTheme(dark, accentHue), [dark, accentHue]);
  const [metric, setMetric] = useState<Metric>(() => {
    if (report.reportType === 'base_vs_subscriber') return 'margin';
    if (report.reportType === 'long_duration_calls') return 'durationSec';
    if (report.reportType === 'high_cost_calls' || (financial && reconciliation.totals.totalWithTaxCentavos)) {
      return 'totalWithTaxCentavos';
    }
    return 'calls';
  });
  const [channels, setChannels] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const trend = !!summaryGroups && (groupBy === 'day' || groupBy === 'hour');
  useEffect(() => {
    setExpanded(null);
  }, [report.reportType, groupBy, filter.startDate, filter.endDate]);
  const dimension = summaryPeaks ? 'Controller / trunk' : summaryGroups ? report.columns[0] : 'Trunk / route';
  const [metricName, format] = summaryPeaks
    ? [channels ? 'Peak channels' : 'Peak calls', count] as const
    : metrics[metric];

  const points = useMemo<Point[]>(() => {
    if (summaryPeaks) {
      return summaryPeaks.map(t => ({
        label: t.label, value: channels ? t.channels : t.calls,
        detail: t.calls + ' peak calls · ' + t.channels + ' peak channels · Capacity ' + (t.capacity ?? 'unknown'),
      })).sort((a, b) => b.value - a.value);
    }
    // A detail table may contain only the first 500 calls. Its route totals cover every match.
    const rows: Array<ReconciliationTotals & { label: string; drillFilter?: ReportDrillFilter }> =
      summaryGroups ?? reconciliation.byTrunk;
    const result: Point[] = rows.map(row => ({
      label: row.label, drillFilter: row.drillFilter, totals: row,
      value: metric === 'margin' ? row.subscriberChargeCentavos - row.baseCostCentavos : row[metric],
    }));
    return trend ? trendPoints(result, groupBy === 'hour', filter.startDate, filter.endDate) : result.sort((a, b) => b.value - a.value);
  }, [reconciliation, summaryGroups, summaryPeaks, channels, metric, trend, groupBy, filter.startDate, filter.endDate]);

  if (!points.length && !reconciliation.totals.calls) return null;
  const bars = trend ? [] : points.slice(0, 5);
  // Margins can be negative. Put losses to the left of a shared zero baseline.
  const finiteValues = bars.map(p => (Number.isFinite(p.value) ? p.value : 0));
  const minimum = Math.min(0, ...finiteValues);
  const span = Math.max(0, ...finiteValues) - minimum || 1;
  const bySite = !!summaryGroups && groupBy === 'dest';
  const slices = bySite ? reconciliation.bySite : reconciliation.byDestination;
  const split = points.length > 0 && slices.length > 0;
  const panel = 'min-w-0 flex flex-col glass-subsurface border border-[var(--glass-line)] rounded-[14px] p-3.5';
  return (
    <section className="@container" aria-label="Report summary charts">
      <div className={split ? 'grid gap-3 @min-[740px]:grid-cols-2' : 'grid gap-3'}>
        {points.length > 0 && (
          <div className={panel}>
            <div className="flex flex-wrap gap-2 items-center justify-between mb-2">
              <h3 className="font-semibold">{trend ? (groupBy === 'day' ? 'Daily trend' : 'Hourly distribution') : dimension}{!trend && points.length > 5 && ' · Top 5'}</h3>
              <select className="glass-input px-2 py-1 max-w-full text-[11px]" aria-label="Summary chart metric"
                value={summaryPeaks ? (channels ? 'channels' : 'calls') : metric}
                onChange={e => {
                  setExpanded(null);
                  if (summaryPeaks) setChannels(e.target.value === 'channels');
                  else setMetric(e.target.value as Metric);
                }}>
                {summaryPeaks ? <>
                  <option value="calls">Peak calls</option>
                  <option value="channels">Peak channels</option>
                </> : Object.entries(metrics).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}
              </select>
            </div>
            {trend ? (
              <Trend points={points} title={metricName + ' by ' + dimension.toLowerCase()}
                format={format} dark={dark} accentHue={accentHue}
                onInspectDay={groupBy === 'day' ? day => onDrill(
                  { ...filter, startDate: day, endDate: day }, `Daily calls · ${day}`
                ) : undefined} />
            ) : (
              <div className="grid grow content-stretch gap-1" role="group" aria-label={metricName + ' by ' + dimension.toLowerCase()}>
                {bars.map((point, i) => {
                  const safeValue = Number.isFinite(point.value) ? point.value : 0;
                  return (
                  <button key={`${point.label}-${i}`} type="button" className="min-w-0 w-full text-left px-1 py-1.5 rounded-lg hover:bg-[var(--glass-hover)]"
                    aria-expanded={point.drillFilter ? undefined : expanded === i}
                    onClick={() => point.drillFilter
                      ? onDrill(point.drillFilter, 'Trunk / route · ' + point.label, point.label)
                      : setExpanded(expanded === i ? null : i)}>
                    <span className="flex items-center gap-2 text-[11px]">
                      <span className="truncate" title={point.label}>{point.label}</span>
                      <strong className="ml-auto tabular-nums">{format(point.value)}</strong>
                      {point.drillFilter ? <ExternalLink size={12} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" className={expanded === i ? 'rotate-180' : ''} />}
                    </span>
                    <span className="relative block mt-1 h-1.5 rounded-full bg-[var(--glass-line)]">
                      {minimum < 0 && <span className="absolute -inset-y-0.5 border-l border-current" style={{ left: (-100 * minimum / span) + '%' }} />}
                      <span className="absolute rounded-full h-full" style={{
                        left: (100 * (Math.min(0, safeValue) - minimum) / span) + '%',
                        width: (100 * Math.abs(safeValue) / span) + '%',
                        backgroundColor: safeValue < 0 ? theme.danger : theme.accent,
                      }} />
                    </span>
                    {expanded === i && <span className="block mt-2 text-[11px] break-words app-muted">
                      {point.label} · {point.totals
                        ? count(point.totals.answeredCalls) + ' of ' + count(point.totals.calls) + ' answered · '
                          + formatDuration(point.totals.durationSec) + ' · ' + formatPhp(point.totals.totalWithTaxCentavos) + ' incl. VAT'
                        : point.detail}
                    </span>}
                  </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {slices.length > 0 && (
          <div className={panel}>
            <div className="flex flex-wrap items-center justify-between gap-1 mb-2">
              <h3 className="font-semibold">Calls by {bySite ? 'site' : 'destination'}</h3>
              <span className="text-[11px] app-muted">Select to inspect calls</span>
            </div>
            <SegmentedDonutBreakdown dark={dark} accentHue={accentHue}
              ariaLabel={bySite ? 'Summary call share by site' : 'Summary call share by destination'}
              totalLabel="Calls" totalDisplay={count(reconciliation.totals.calls)}
              items={slices.map((row, i) => ({
                id: String(i), label: row.label, value: row.calls,
                color: bySite ? theme.series[i % theme.series.length] : destinationColor(theme, row.destinationType),
              }))}
              onSelect={({ id }) => {
                const row = slices[Number(id)];
                if (!row) return;
                onDrill(row.drillFilter, (bySite ? 'Site' : 'Destination') + ' · ' + row.label);
              }} />
          </div>
        )}
      </div>
    </section>
  );
}
