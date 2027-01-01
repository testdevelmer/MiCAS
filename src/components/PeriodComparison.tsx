import { useEffect, useMemo, useState } from 'react';
import type { PeriodComparisonPayload } from '../lib/dashboard-trends.ts';
import { apiFetch, formatPhp, formatTimestamp } from '../lib/api.ts';
import { getChartTheme, rgbaFromHex, useDocumentTheme } from '../lib/chart-theme.ts';
import type { CallRecordRow, ReportSettings, UiThemeSettings } from '../types/smdr.ts';
import { CallDetailDrawer } from './CallDetailDrawer.tsx';
import { EChartPanel } from './EChartPanel.tsx';
import { formatChartTooltipHtml } from './charts/TelemetryCharts.tsx';

const compactNumber = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const previousSeries = 'Previous period';
const metrics = [
  { id: 'calls', label: 'Call volume', currency: false },
  { id: 'carrierCost', label: 'Carrier cost', currency: true },
  { id: 'internalCharges', label: 'Internal charges', currency: true },
  { id: 'unanswered', label: 'Unanswered calls', currency: false },
] as const;
type Metric = typeof metrics[number]['id'];
type Period = 'current' | 'previous';
type Drilldown = { items: CallRecordRow[]; total: number; page: number; limit: number };

export function PeriodComparison({
  filters,
  reportType = 'detailed_calls',
  refreshKey = 0,
  snapshot,
  darkMode,
  accentHue,
}: {
  filters: ReportSettings;
  reportType?: string;
  refreshKey?: number;
  snapshot?: PeriodComparisonPayload;
  darkMode?: boolean;
  accentHue?: UiThemeSettings['accentHue'];
}) {
  const docTheme = useDocumentTheme();
  const isDark = darkMode ?? docTheme.dark;
  const resolvedHue = accentHue ?? docTheme.accentHue;
  const chartTheme = useMemo(() => getChartTheme(isDark, resolvedHue), [isDark, resolvedHue]);

  const request = JSON.stringify({ reportType, filters });
  const hasBothDates = Boolean(filters.startDate && filters.endDate);
  const invertedRange = Boolean(filters.startDate && filters.endDate && filters.startDate > filters.endDate);
  const validRange = hasBothDates && !invertedRange;
  const [summary, setComparison] = useState<PeriodComparisonPayload | null>(null);
  const comparison = snapshot ?? summary;
  const usingSnapshot = snapshot !== undefined;
  const [drilldown, setDrilldown] = useState<Drilldown | null>(null);
  const [metric, setMetric] = useState<Metric | null>(null);
  const [chartGroup, setChartGroup] = useState<'volume' | 'billing'>('volume');
  const [period, setPeriod] = useState<Period>('current');
  const [page, setPage] = useState(1);
  const [callId, setCallId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [summaryRetry, setSummaryRetry] = useState(0);
  const [recordsRetry, setRecordsRetry] = useState(0);
  const [drillError, setDrillError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setComparison(null);
    setMetric(null);
    setError('');
    if (validRange && !usingSnapshot) {
      apiFetch<PeriodComparisonPayload>('/api/v1/reports/compare', { method: 'POST', body: request, signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) setComparison(result); })
        .catch((err) => {
          if (!controller.signal.aborted) {
            setError(err instanceof Error ? err.message : 'Unable to load period comparison.');
          }
        });
    }
    return () => controller.abort();
  }, [request, validRange, refreshKey, summaryRetry, usingSnapshot]);

  // New snapshot objects with unchanged totals should not interrupt a drill-down.
  const drillTotals = comparison && JSON.stringify(comparison[period].totals);
  useEffect(() => {
    setDrilldown(null);
    setDrillError('');
    if (!metric || !drillTotals) return;
    const controller = new AbortController();
    const body = JSON.stringify({ ...JSON.parse(request), metric, period, page });
    apiFetch<Drilldown>('/api/v1/reports/compare', { method: 'POST', body, signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setDrilldown(result); })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setDrillError(err instanceof Error ? err.message : 'Unable to load contributing calls.');
        }
      });
    return () => controller.abort();
  }, [request, metric, period, page, drillTotals, recordsRetry]);

  const comparisonChartOption = useMemo(() => {
    if (!comparison) return null;
    const selectedIds: Metric[] =
      chartGroup === 'volume' ? ['calls', 'unanswered'] : ['internalCharges', 'carrierCost'];
    const labels = selectedIds.map((id) => metrics.find((m) => m.id === id)?.label ?? id);
    const isCurrency = chartGroup === 'billing';
    const fmt = (val: number) => (isCurrency ? formatPhp(val) : val.toLocaleString());

    return {
      color: [chartTheme.accent, chartTheme.muted],
      tooltip: {
        ...chartTheme.tooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { dataIndex?: number } | undefined;
          const idx = typeof first?.dataIndex === 'number' ? first.dataIndex : -1;
          const id = idx >= 0 ? selectedIds[idx] : undefined;
          if (!id) return '';
          const cur = comparison.current.totals[id];
          const prev = comparison.previous.totals[id];
          const diff = cur - prev;
          const pct = prev > 0 ? `${diff > 0 ? '+' : ''}${Math.round(((cur - prev) * 1000) / prev) / 10}%` : '—';
          const positiveGood = id !== 'unanswered' && id !== 'carrierCost';
          const varianceColor =
            diff === 0
              ? chartTheme.muted
              : (positiveGood ? diff > 0 : diff < 0)
                ? chartTheme.good
                : chartTheme.warn;
          return formatChartTooltipHtml(chartTheme, labels[idx], [
            { name: 'Current', value: fmt(cur), color: chartTheme.accent },
            { name: 'Previous', value: fmt(prev), color: chartTheme.muted },
            { name: 'Variance', value: `${diff > 0 ? '+' : ''}${fmt(diff)} (${pct})`, color: varianceColor },
          ]);
        },
      },
      grid: { top: 22, right: 14, bottom: 26, left: isCurrency ? 58 : 44 },
      xAxis: {
        type: 'category',
        data: isCurrency ? ['Charges', 'Cost'] : ['Calls', 'Unanswered'],
        axisTick: { show: false },
        axisLine: { lineStyle: { color: chartTheme.axisLine } },
        axisLabel: { interval: 0, color: chartTheme.ink, fontSize: 11, fontWeight: 600 },
      },
      yAxis: {
        type: 'value',
        splitNumber: 3,
        minInterval: isCurrency ? undefined : 1,
        axisLabel: {
          color: chartTheme.axisLabel,
          fontSize: 10.5,
          fontFamily: '"JetBrains Mono", monospace',
          formatter: (val: number) => isCurrency
            ? '₱' + compactNumber.format(val / 100) : compactNumber.format(val),
        },
        splitLine: { lineStyle: { color: chartTheme.splitLine, type: 'dashed' } },
      },
      series: [
        {
          name: 'Current period',
          type: 'bar',
          barMaxWidth: 32,
          barGap: '24%',
          itemStyle: {
            borderRadius: [6, 6, 0, 0],
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: chartTheme.accent },
                { offset: 1, color: rgbaFromHex(chartTheme.accent, 0.42) },
              ],
            },
          },
          data: selectedIds.map((id) => comparison.current.totals[id]),
        },
        {
          name: previousSeries,
          type: 'bar',
          barMaxWidth: 32,
          itemStyle: {
            borderRadius: [6, 6, 0, 0],
            color: isDark ? 'rgba(148, 163, 184, 0.38)' : 'rgba(100, 116, 139, 0.28)',
          },
          data: selectedIds.map((id) => comparison.previous.totals[id]),
        },
      ],
    };
  }, [comparison, chartGroup, chartTheme, isDark]);

  return (
    <>
      <section aria-label="Previous period comparison" className="@container glass-panel min-w-0 [overflow-wrap:anywhere] space-y-3 rounded-[18px] p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Previous period comparison</h2>
            {comparison && (
              <p className="text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                {comparison.current.startDate} to {comparison.current.endDate} vs {comparison.previous.startDate} to {comparison.previous.endDate}
              </p>
            )}
          </div>
          {comparison && (
            <div className="glass-seg" role="group" aria-label="Comparison chart metric group">
              <button
                type="button"
                className="glass-seg-btn"
                aria-pressed={chartGroup === 'volume'}
                onClick={() => setChartGroup('volume')}
              >
                Call counts
              </button>
              <button
                type="button"
                className="glass-seg-btn"
                aria-pressed={chartGroup === 'billing'}
                onClick={() => setChartGroup('billing')}
              >
                Billing spend
              </button>
            </div>
          )}
        </div>

        {!hasBothDates && <p>Select both report dates to compare with the preceding period of equal length.</p>}
        {invertedRange && <p role="alert" className="text-red-700 dark:text-red-300">Start date must be on or before end date to compare periods.</p>}
        {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-red-700 dark:text-red-300">
          {error}
          <button type="button" className="glass-btn-secondary px-3 py-2"
            onClick={() => setSummaryRetry(n => n + 1)}>Retry comparison</button>
        </div>}
        {validRange && !comparison && !error && <p role="status">Loading comparison…</p>}
        {comparison && (
          <>
            <div className="grid grid-cols-1 @min-[720px]:grid-cols-12 gap-3 items-stretch">
              <div className="@min-[720px]:col-span-5 min-w-0 glass-subsurface rounded-xl border border-[var(--glass-line)] p-3">
                <div className="flex flex-wrap gap-1 items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {chartGroup === 'volume' ? 'Volume variance' : 'Spend variance'}
                  </span>
                  <span className="inline-flex items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <i aria-hidden="true" className="inline-block w-2 h-2 rounded-xs" style={{ background: chartTheme.accent }} />
                      Current
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <i aria-hidden="true" className="inline-block w-2 h-2 rounded-xs bg-slate-400/60" />
                      Previous
                    </span>
                  </span>
                </div>
                {comparisonChartOption && (
                  <EChartPanel
                    option={comparisonChartOption}
                    height={156}
                    dark={isDark}
                    label="Current versus previous period bar comparison"
                    onChartClick={(info) => {
                      if (typeof info.dataIndex !== 'number') return;
                      const chosen: Metric =
                        chartGroup === 'volume'
                          ? (info.dataIndex === 0 ? 'calls' : 'unanswered')
                          : (info.dataIndex === 0 ? 'internalCharges' : 'carrierCost');
                      setMetric(chosen);
                      setPeriod(info.seriesName === previousSeries ? 'previous' : 'current');
                      setPage(1);
                    }}
                  />
                )}
              </div>

              <div className="@min-[720px]:col-span-7 grid grid-cols-1 @min-[340px]:grid-cols-2 gap-2">
                {metrics.map(({ id, label, currency }) => {
                  const current = comparison.current.totals[id];
                  const previous = comparison.previous.totals[id];
                  const delta = current - previous;
                  const pct = previous > 0 ? Math.round(((current - previous) * 1000) / previous) / 10 : null;
                  const format = (n: number) => (currency ? formatPhp(n) : n.toLocaleString());
                  const positiveGood = id !== 'unanswered' && id !== 'carrierCost';
                  const deltaTone =
                    delta === 0
                      ? 'text-slate-500 dark:text-slate-400'
                      : (positiveGood ? delta > 0 : delta < 0)
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400';

                  return (
                    <button key={id} type="button" aria-pressed={metric === id}
                      className={`glass-btn-secondary rounded-xl p-3 text-left flex flex-col justify-between ${
                        metric === id ? 'ring-2 ring-[var(--dashboard-accent)]/60' : ''
                      }`}
                      onClick={() => { setMetric(id); setPeriod('current'); setPage(1); }}>
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">{label}</span>
                        {pct !== null && (
                          <span className={`font-mono text-[11px] font-semibold tabular-nums ${deltaTone}`}>
                            {pct > 0 ? `+${pct}%` : `${pct}%`}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5">
                        <span className="block text-base font-bold font-display tabular-nums">
                          {delta > 0 ? '+' : ''}{format(delta)}
                        </span>
                        <span className="block text-[11px] text-slate-600 dark:text-slate-400 tabular-nums mt-0.5">
                          {format(current)} vs {format(previous)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {metric && (
              <div className="space-y-2 border-t border-[var(--glass-line)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">{metrics.find((item) => item.id === metric)?.label} · Contributing records</h3>
                  <div className="glass-seg" role="group" aria-label="Comparison period">
                    {(['current', 'previous'] as const).map((item) => (
                      <button type="button" key={item} className="glass-seg-btn" aria-pressed={period === item}
                        onClick={() => { setPeriod(item); setPage(1); }}>
                        {item === 'current' ? 'Current' : 'Previous'}
                      </button>
                    ))}
                  </div>
                </div>
                {drillError && <div role="alert" className="flex flex-wrap items-center gap-2 text-red-700 dark:text-red-300">
                  {drillError}
                  <button type="button" className="glass-btn-secondary px-3 py-2"
                    onClick={() => setRecordsRetry(n => n + 1)}>Retry records</button>
                </div>}
                {!drilldown && !drillError && <p role="status">Loading records…</p>}
                {drilldown?.items.length === 0 && <p>No contributing calls in this period.</p>}
                {!!drilldown?.items.length && (
                  <ul className="max-h-64 divide-y divide-[var(--glass-line)] overflow-auto">
                    {drilldown.items.map((call) => (
                      <li key={call.id}>
                        <button type="button" className="w-full px-2 py-2 text-left hover:bg-[var(--glass-hover)]"
                          onClick={() => setCallId(call.id)}>
                          <span className="font-semibold">#{call.id} · {call.calling_party} → {call.called_party}</span>
                          <span className="mx-2">{formatTimestamp(call.started_at)} UTC · {call.outcome}</span>
                          {metric === 'carrierCost' && <span>{formatPhp(call.base_cost_centavos)}</span>}
                          {metric === 'internalCharges' && <span>{formatPhp(call.subscriber_charge_centavos)}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {drilldown && drilldown.total > drilldown.limit && (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button type="button" className="glass-btn-secondary px-2 py-1" disabled={drilldown.page === 1}
                      onClick={() => setPage(drilldown.page - 1)}>Previous page</button>
                    <span role="status">Page {drilldown.page} of {Math.ceil(drilldown.total / drilldown.limit)}</span>
                    <button type="button" className="glass-btn-secondary px-2 py-1" disabled={drilldown.page * drilldown.limit >= drilldown.total}
                      onClick={() => setPage(drilldown.page + 1)}>Next page</button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
      <CallDetailDrawer callId={callId} onClose={() => setCallId(null)} />
    </>
  );
}
