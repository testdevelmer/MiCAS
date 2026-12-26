import { ArrowUpRight, RotateCcw } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch, formatDuration, formatPhp } from '../lib/api.ts';
import { getChartTheme, useDocumentTheme } from '../lib/chart-theme.ts';
import { isDepartmentScopedRole } from '../lib/permissions.ts';
import type { CallFilterPreset, UserRole } from '../types/smdr.ts';

interface DepartmentOption {
  id: number;
  name: string;
}

interface TopSeriesItem {
  key: string;
  extension: string;
  label: string | null;
  totalCalls: number;
}

interface HourlyPoint {
  hour: number;
  label: string;
  totalCalls: number;
  billableCalls: number;
  nonBillableCalls: number;
  answeredCalls: number;
  unansweredCalls: number;
  totalDurationSec: number;
  durationMinutes: number;
  billableDurationSec: number;
  nonBillableDurationSec: number;
  billableDurationMinutes: number;
  nonBillableDurationMinutes: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  subscriberChargePhp: number;
  billableChargeCentavos: number;
  nonBillableChargeCentavos: number;
  billableChargePhp: number;
  nonBillableChargePhp: number;
  [key: string]: number | string;
}

interface ExtensionPoint {
  extension: string;
  label: string | null;
  departmentName: string;
  totalCalls: number;
  billableCalls: number;
  answeredCalls: number;
  unansweredCalls: number;
  totalDurationSec: number;
  billableDurationSec: number;
  nonBillableDurationSec: number;
  durationMinutes: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
  subscriberChargePhp: number;
  peakHour: number | null;
}

interface VolumeTrendsResponse {
  period: {
    id: number;
    period_code: string;
    start_date: string;
    end_date: string;
    status: string;
  } | null;
  filters: {
    departmentId: number | 'unassigned' | null;
    extension: string | null;
    metric: TrendMetric;
  };
  summary: {
    totalCalls: number;
    billableCalls: number;
    answeredCalls: number;
    unansweredCalls: number;
    totalDurationSec: number;
    billableDurationSec: number;
    nonBillableDurationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
    billableChargeCentavos: number;
    nonBillableChargeCentavos: number;
    activeExtensions: number;
    peakHour: number | null;
    peakHourCalls: number;
    peakHourValue: number;
    busiestExtension: string | null;
    busiestExtensionCalls: number;
    busiestExtensionValue: number;
  };
  topSeries: TopSeriesItem[];
  hourly: HourlyPoint[];
  extensions: ExtensionPoint[];
}

type TrendMetric = 'calls' | 'minutes' | 'charge';
type TrendStackMode = 'extension' | 'billing';

export interface CallVolumeTrendsPanelProps {
  periodId: number;
  periodLabel: string;
  refreshVersion: number;
  departments: DepartmentOption[];
  userRole?: UserRole;
  onNavigateCalls?: (preset: CallFilterPreset) => void;
}

function formatHourLabel(hour: number | null): string {
  if (hour === null || !Number.isFinite(hour)) return '—';
  return `${String(hour).padStart(2, '0')}:00`;
}

function formatMetricCompact(value: number, metric: TrendMetric): string {
  if (metric === 'charge') {
    if (Math.abs(value) >= 1000) return `₱${(value / 1000).toFixed(1)}k`;
    return `₱${value.toFixed(0)}`;
  }
  if (metric === 'minutes') {
    return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}m`;
  }
  return value.toLocaleString();
}

function formatMetricTooltip(value: number, metric: TrendMetric): string {
  if (metric === 'charge') {
    return formatPhp(Math.round(value * 100));
  }
  if (metric === 'minutes') {
    return formatDuration(Math.round(value * 60));
  }
  return `${value.toLocaleString()} call${value === 1 ? '' : 's'}`;
}

export function CallVolumeTrendsPanel({
  periodId,
  periodLabel,
  refreshVersion,
  departments,
  userRole,
  onNavigateCalls,
}: CallVolumeTrendsPanelProps) {
  const { dark, accentHue } = useDocumentTheme();
  const gradientPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const primaryGradientId = `${gradientPrefix}-vol-primary`;
  const secondaryGradientId = `${gradientPrefix}-vol-secondary`;
  const chartTheme = useMemo(() => getChartTheme(dark, accentHue), [dark, accentHue]);
  const isDeptScoped = isDepartmentScopedRole(userRole);

  const [metric, setMetric] = useState<TrendMetric>('calls');
  const [stackMode, setStackMode] = useState<TrendStackMode>('extension');
  const [departmentFilter, setDepartmentFilter] = useState<string>('');
  const [selectedExtension, setSelectedExtension] = useState<string | null>(null);
  const [hiddenSeriesKeys, setHiddenSeriesKeys] = useState<Record<string, boolean>>({});
  const [retry, setRetry] = useState(0);

  // Match results to a specific request, including refreshes after a re-rate.
  const request = useMemo(() => {
    const params = new URLSearchParams({ periodId: String(periodId), metric });
    if (!isDeptScoped && departmentFilter) params.set('departmentId', departmentFilter);
    if (selectedExtension) params.set('extension', selectedExtension);
    return { url: `/api/v1/accounting/volume-trends?${params}`, refreshVersion, retry };
  }, [periodId, metric, departmentFilter, selectedExtension, isDeptScoped, refreshVersion, retry]);
  const [result, setResult] = useState<{
    request: typeof request;
    data?: VolumeTrendsResponse;
    error?: string;
  } | null>(null);
  const loading = result?.request !== request;
  const data = loading ? undefined : result?.data;
  const errorMsg = loading ? undefined : result?.error;

  useEffect(() => {
    setSelectedExtension(null);
  }, [periodId]);

  useEffect(() => {
    // Series keys represent rank, so scope/metric changes can map a new extension to the same key.
    setHiddenSeriesKeys({});
  }, [periodId, metric, departmentFilter, selectedExtension]);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<VolumeTrendsResponse>(request.url, { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setResult({ request, data });
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setResult({ request, error: err instanceof Error ? err.message : 'Unable to load call volume trends.' });
      });
    return () => controller.abort();
  }, [request]);

  const metricKeySuffix = metric === 'minutes' ? '_min' : metric === 'charge' ? '_php' : '';
  const totalMetricField =
    metric === 'minutes' ? 'durationMinutes' : metric === 'charge' ? 'subscriberChargePhp' : 'totalCalls';

  const seriesColors = useMemo(() => {
    const map: Record<string, string> = {};
    (data?.topSeries ?? []).forEach((s, idx) => {
      const rank = data?.extensions.findIndex(ext => ext.extension === s.extension) ?? -1;
      map[s.key] = s.key === 'ext_other'
        ? chartTheme.series[chartTheme.series.length - 1]
        : chartTheme.series[(rank < 0 ? idx : rank) % chartTheme.series.length];
    });
    return map;
  }, [data?.extensions, data?.topSeries, chartTheme]);

  const topExtensionsChartData = useMemo(() => {
    const list = (data?.extensions ?? []).slice(0, 10);
    return [...list]
      .map((ext) => ({
        ...ext,
        shortLabel: ext.extension === 'Unassigned' ? 'Unassigned' : `Ext ${ext.extension}`,
        metricValue:
          metric === 'minutes'
            ? ext.durationMinutes
            : metric === 'charge'
              ? ext.subscriberChargePhp
              : ext.totalCalls,
      }))
      .sort((a, b) => b.metricValue - a.metricValue);
  }, [data?.extensions, metric]);

  const hourlyBillingData = useMemo(() => {
    return (data?.hourly ?? []).map((pt) => {
      if (metric === 'calls') {
        return {
          ...pt,
          primaryValue: pt.billableCalls,
          secondaryValue: pt.nonBillableCalls,
        };
      }
      if (metric === 'minutes') {
        return {
          ...pt,
          primaryValue: pt.billableDurationMinutes,
          secondaryValue: pt.nonBillableDurationMinutes,
        };
      }
      return {
        ...pt,
        primaryValue: pt.billableChargePhp,
        secondaryValue: pt.nonBillableChargePhp,
      };
    });
  }, [data?.hourly, metric]);

  const visibleSeries = data?.topSeries.filter(s => !hiddenSeriesKeys[s.key]).length;
  const hasFilters = Boolean(selectedExtension || (!isDeptScoped && departmentFilter));
  const summary = data?.summary;
  const hasCalls = Boolean(summary && summary.totalCalls > 0);
  const canDrillCalls = Boolean(onNavigateCalls && hasCalls);

  function toggleSeriesVisibility(key: string) {
    setHiddenSeriesKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function handleExtensionClick(ext: string) {
    setSelectedExtension((prev) => (prev === ext ? null : ext));
  }

  function handleDrillToCalls() {
    if (!onNavigateCalls || !hasCalls) return;
    const ext = selectedExtension;
    const departmentLabel = departmentFilter === 'unassigned'
      ? 'Unassigned dept'
      : departmentFilter
        ? departments.find((d) => String(d.id) === departmentFilter)?.name ?? `Dept #${departmentFilter}`
        : null;
    onNavigateCalls({
      billingPeriodId: periodId,
      periodLabel,
      ...(ext ? { extensionNumber: ext, extensionSource: 'recorded' as const } : {}),
      ...(departmentFilter === 'unassigned'
        ? { departmentId: 'unassigned' }
        : departmentFilter
          ? { departmentId: Number(departmentFilter) }
          : {}),
      scopeLabel: [
        periodLabel,
        departmentLabel,
        ext ? (ext === 'Unassigned' ? 'Unassigned ext' : `Ext ${ext}`) : null,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  }

  const tooltipSurfaceStyle = {
    backgroundColor: chartTheme.tooltip.backgroundColor,
    border: `1px solid ${chartTheme.tooltip.borderColor}`,
    color: chartTheme.tooltip.textStyle.color,
    borderRadius: 12,
    padding: '10px 12px',
    fontSize: 12,
    boxShadow: chartTheme.dark
      ? '0 12px 30px rgba(0, 0, 0, 0.5)'
      : '0 12px 28px rgba(15, 23, 42, 0.12)',
    backdropFilter: 'blur(12px)',
  } as const;

  return (
    <section aria-busy={loading} className="@container glass-panel rounded-[18px] overflow-hidden">
      {/* Header & Controls */}
      <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Call volume trends by hour &amp; extension
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
            <span>{periodLabel}</span>
            {summary && (
              <>
                <span aria-hidden="true">·</span>
                <span>{summary.totalCalls.toLocaleString()} {summary.totalCalls === 1 ? 'call' : 'calls'}</span>
                <span aria-hidden="true">·</span>
                <span>
                  Peak {formatHourLabel(summary.peakHour)}
                  {summary.peakHourValue > 0 ? ` (${formatMetricTooltip(summary.peakHourValue, metric)})` : ''}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {summary.activeExtensions.toLocaleString()} active ext
                  {summary.activeExtensions === 1 ? '' : 's'}
                </span>
                {selectedExtension && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[var(--dashboard-accent)]">
                      Filtered: {selectedExtension === 'Unassigned' ? 'Unassigned' : `Ext ${selectedExtension}`}
                    </span>
                  </>
                )}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs min-w-0 max-w-full">
          {!isDeptScoped && departments.length > 0 && (
            <select
              aria-label="Filter trends by department"
              value={departmentFilter}
              onChange={(e) => {
                setSelectedExtension(null);
                setDepartmentFilter(e.target.value);
              }}
              className="glass-input max-w-full px-2.5 py-1.5 rounded-[10px] text-xs font-medium"
            >
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
              <option value="unassigned">Unassigned</option>
            </select>
          )}

          <select
            aria-label="Filter trends by extension"
            value={selectedExtension ?? ''}
            onChange={event => setSelectedExtension(event.target.value || null)}
            className="glass-input max-w-full w-48 px-2.5 py-1.5 rounded-[10px] text-xs font-medium"
          >
            <option value="">All extensions</option>
            {selectedExtension && !topExtensionsChartData.some(ext => ext.extension === selectedExtension) && (
              <option value={selectedExtension}>
                {selectedExtension === 'Unassigned' ? 'Unassigned' : `Ext ${selectedExtension}`}
              </option>
            )}
            {topExtensionsChartData.length > 0 && (
              <optgroup label="Top extensions">
                {topExtensionsChartData.map(ext => (
                  <option value={ext.extension} key={ext.extension}>
                    {ext.shortLabel} · {formatMetricTooltip(ext.metricValue, metric)}{ext.label ? ' · ' + ext.label : ''}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <div className="glass-seg" role="group" aria-label="Hourly chart breakdown">
            <button
              type="button"
              aria-pressed={stackMode === 'extension'}
              onClick={() => setStackMode('extension')}
              className="glass-seg-btn text-slate-700 dark:text-slate-300 whitespace-nowrap"
            >
              By Extension
            </button>
            <button
              type="button"
              aria-pressed={stackMode === 'billing'}
              onClick={() => setStackMode('billing')}
              className="glass-seg-btn text-slate-700 dark:text-slate-300 whitespace-nowrap"
            >
              By Billing
            </button>
          </div>

          <div className="glass-seg" role="group" aria-label="Trend metric">
            {(
              [
                ['calls', 'Calls'],
                ['minutes', 'Minutes'],
                ['charge', 'Charge'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={metric === key}
                onClick={() => setMetric(key)}
                className="glass-seg-btn text-slate-700 dark:text-slate-300 whitespace-nowrap"
              >
                {label}
              </button>
            ))}
          </div>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSelectedExtension(null);
                setDepartmentFilter('');
                setHiddenSeriesKeys({});
              }}
              className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[10px] font-medium whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reset</span>
            </button>
          )}

          {canDrillCalls && (
            <button
              type="button"
              onClick={handleDrillToCalls}
              className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[10px] font-medium whitespace-nowrap"
            >
              <span>View calls</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {errorMsg ? (
        <div role="alert" className="flex items-center gap-3 px-4 py-3 text-xs text-red-800 dark:text-red-200 bg-red-500/10">
          {errorMsg}
          <button type="button" className="glass-btn-secondary px-3 py-1" onClick={() => setRetry(n => n + 1)}>
            Retry
          </button>
        </div>
      ) : loading ? (
        <div className="grid grid-cols-1 @min-[840px]:grid-cols-12 divide-y @min-[840px]:divide-y-0 @min-[840px]:divide-x divide-[var(--glass-line)]">
          <div className="@min-[840px]:col-span-7 p-4 h-[330px] animate-pulse bg-[var(--glass-hover)]/30" />
          <div className="@min-[840px]:col-span-5 p-4 h-[330px] animate-pulse bg-[var(--glass-hover)]/20" />
        </div>
      ) : !hasCalls ? (
        <div className="px-4 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
          No call records found for the selected period and filters. Call volume trends by hour and extension will appear here once calls are captured.
        </div>
      ) : (
        <div className="grid grid-cols-1 @min-[840px]:grid-cols-12 divide-y @min-[840px]:divide-y-0 @min-[840px]:divide-x divide-[var(--glass-line)]">
          {/* Hourly Trend Chart */}
          <div className="@min-[840px]:col-span-7 p-4 flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-medium text-slate-800 dark:text-slate-200">
                Hourly volume ({stackMode === 'extension' ? 'stacked by top extensions' : 'billable vs. non-billable'})
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {stackMode === 'extension'
                  ? 'Click legend item to show or hide'
                  : '00:00 – 23:00 call start hour'}
              </div>
            </div>

            <div className="h-[260px] grow w-full">
              <ResponsiveContainer width="100%" height="100%">
                {stackMode === 'extension' ? (
                  <BarChart data={data?.hourly ?? []} margin={{ top: 8, right: 8, left: 0, bottom: 2 }}>
                    <CartesianGrid stroke={chartTheme.splitLine} strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: chartTheme.axisLabel, fontSize: 11 }}
                      axisLine={{ stroke: chartTheme.axisLine }}
                      tickLine={false}
                      interval="equidistantPreserveStart"
                      minTickGap={10}
                    />
                    <YAxis
                      tick={{ fill: chartTheme.axisLabel, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      width={46}
                      tickFormatter={(v: number) => formatMetricCompact(v, metric)}
                      allowDecimals={metric !== 'calls'}
                    />
                    <Tooltip
                      cursor={{ fill: chartTheme.trackBg }}
                      content={({ active, payload, label }) => {
                        if (!active || !payload?.length) return null;
                        const row = payload[0]?.payload as HourlyPoint | undefined;
                        return (
                          <div style={tooltipSurfaceStyle}>
                            <div className="font-semibold text-slate-900 dark:text-slate-100 mb-1.5 font-mono tabular-nums">
                              {String(label)} · {row ? formatMetricTooltip(Number(row[totalMetricField] ?? 0), metric) : ''}
                            </div>
                            <div className="space-y-1">
                              {payload
                                .filter((entry) => Number(entry.value ?? 0) > 0)
                                .map((entry) => (
                                  <div key={String(entry.dataKey)} className="flex items-center justify-between gap-4 text-[11px]">
                                    <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                                      <span
                                        className="inline-block w-2 h-2 rounded-xs shrink-0"
                                        style={{ backgroundColor: String(entry.color || chartTheme.accent) }}
                                      />
                                      <span className="truncate max-w-[160px]">{String(entry.name)}</span>
                                    </span>
                                    <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                                      {formatMetricTooltip(Number(entry.value ?? 0), metric)}
                                    </span>
                                  </div>
                                ))}
                            </div>
                          </div>
                        );
                      }}
                    />
                    {(data?.topSeries ?? []).map((s, idx, arr) => {
                      const isHidden = Boolean(hiddenSeriesKeys[s.key]);
                      const isTopVisible = arr.slice(idx + 1).every((next) => hiddenSeriesKeys[next.key]);
                      return (
                        <Bar
                          key={s.key}
                          dataKey={`${s.key}${metricKeySuffix}`}
                          name={
                            s.extension === 'Other'
                              ? 'Other extensions'
                              : s.extension === 'Unassigned'
                                ? 'Unassigned'
                                : s.label
                                  ? `Ext ${s.extension} (${s.label})`
                                  : `Ext ${s.extension}`
                          }
                          stackId="vol"
                          fill={seriesColors[s.key]}
                          hide={isHidden}
                          radius={isTopVisible ? [4, 4, 0, 0] : [0, 0, 0, 0]}
                          maxBarSize={28}
                        />
                      );
                    })}
                  </BarChart>
                ) : (
                  <AreaChart data={hourlyBillingData} margin={{ top: 8, right: 8, left: 0, bottom: 2 }}>
                    <defs>
                      <linearGradient id={primaryGradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={chartTheme.accent} stopOpacity={0.34} />
                        <stop offset="95%" stopColor={chartTheme.accent} stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id={secondaryGradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={chartTheme.muted} stopOpacity={0.28} />
                        <stop offset="95%" stopColor={chartTheme.muted} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke={chartTheme.splitLine} strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: chartTheme.axisLabel, fontSize: 11 }}
                      axisLine={{ stroke: chartTheme.axisLine }}
                      tickLine={false}
                      interval="equidistantPreserveStart"
                      minTickGap={10}
                    />
                    <YAxis
                      tick={{ fill: chartTheme.axisLabel, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      width={46}
                      tickFormatter={(v: number) => formatMetricCompact(v, metric)}
                      allowDecimals={metric !== 'calls'}
                    />
                    <Tooltip
                      content={({ active, payload, label }) => {
                        if (!active || !payload?.length) return null;
                        const row = payload[0]?.payload as HourlyPoint | undefined;
                        return (
                          <div style={tooltipSurfaceStyle}>
                            <div className="font-semibold text-slate-900 dark:text-slate-100 mb-1.5 font-mono tabular-nums">
                              {String(label)}
                            </div>
                            <div className="space-y-1 text-[11px]">
                              {payload.map((entry) => (
                                <div key={String(entry.dataKey)} className="flex items-center justify-between gap-4">
                                  <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                                    <span
                                      className="inline-block w-2 h-2 rounded-xs shrink-0"
                                      style={{ backgroundColor: String(entry.stroke || chartTheme.accent) }}
                                    />
                                    <span>{String(entry.name)}</span>
                                  </span>
                                  <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                                    {formatMetricTooltip(Number(entry.value ?? 0), metric)}
                                  </span>
                                </div>
                              ))}
                              {row && (
                                <div className="pt-1 mt-1 border-t border-[var(--glass-line)] flex justify-between gap-4 text-slate-500 dark:text-slate-400">
                                  <span>Answered / Unanswered</span>
                                  <span className="font-mono tabular-nums">
                                    {row.answeredCalls.toLocaleString()} / {row.unansweredCalls.toLocaleString()}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="primaryValue"
                      name="Billable"
                      stroke={chartTheme.accent}
                      strokeWidth={2}
                      fill={`url(#${primaryGradientId})`}
                      activeDot={{ r: 4, strokeWidth: 0, fill: chartTheme.accent }}
                    />
                    <Area
                      type="monotone"
                      dataKey="secondaryValue"
                      name="Non-billable"
                      stroke={chartTheme.muted}
                      strokeWidth={1.75}
                      fill={`url(#${secondaryGradientId})`}
                      activeDot={{ r: 4, strokeWidth: 0, fill: chartTheme.muted }}
                    />
                  </AreaChart>
                )}
              </ResponsiveContainer>
            </div>

            {stackMode === 'extension' && (data?.topSeries?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
                {(data?.topSeries ?? []).map((s) => {
                  const isHidden = Boolean(hiddenSeriesKeys[s.key]);
                  return (
                    <button
                      key={s.key}
                      type="button"
                      aria-pressed={!isHidden}
                      disabled={!isHidden && visibleSeries === 1}
                      onClick={() => toggleSeriesVisibility(s.key)}
                      className={`inline-flex items-center gap-1.5 whitespace-nowrap transition-opacity disabled:cursor-not-allowed ${
                        isHidden ? 'opacity-40 line-through' : 'opacity-100'
                      } text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white`}
                    >
                      <span
                        className="inline-block w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: seriesColors[s.key] }}
                      />
                      <span className="font-mono">
                        {s.extension === 'Other'
                          ? 'Other'
                          : s.extension === 'Unassigned'
                            ? 'Unassigned'
                            : s.extension}
                      </span>
                      {s.label && s.extension !== 'Other' && (
                        <span className="text-slate-500 dark:text-slate-400 truncate max-w-[110px]">{s.label}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Extension Volume Bar Chart */}
          <div className="@min-[840px]:col-span-5 p-4 flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-medium text-slate-800 dark:text-slate-200">
                Top extensions
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Click a bar to filter hourly trend
              </div>
            </div>

            <div className="h-[260px] grow w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={topExtensionsChartData}
                  layout="vertical"
                  margin={{ top: 4, right: 14, left: 6, bottom: 2 }}
                >
                  <CartesianGrid stroke={chartTheme.splitLine} strokeDasharray="3 3" horizontal={false} />
                  <XAxis
                    type="number"
                    tick={{ fill: chartTheme.axisLabel, fontSize: 11 }}
                    axisLine={{ stroke: chartTheme.axisLine }}
                    tickLine={false}
                    tickFormatter={(v: number) => formatMetricCompact(v, metric)}
                    allowDecimals={metric !== 'calls'}
                  />
                  <YAxis
                    type="category"
                    dataKey="shortLabel"
                    tick={{ fill: chartTheme.ink, fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={78}
                  />
                  <Tooltip
                    cursor={{ fill: chartTheme.trackBg }}
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const ext = payload[0]?.payload as (ExtensionPoint & { metricValue: number }) | undefined;
                      if (!ext) return null;
                      return (
                        <div style={tooltipSurfaceStyle}>
                          <div className="font-semibold text-slate-900 dark:text-slate-100 mb-1">
                            {ext.extension === 'Unassigned' ? 'Unassigned extension' : `Extension ${ext.extension}`}
                            {ext.label ? ` · ${ext.label}` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
                            {ext.departmentName}
                          </div>
                          <div className="space-y-0.5 text-[11px] tabular-nums font-mono">
                            <div className="flex justify-between gap-4">
                              <span className="font-sans text-slate-600 dark:text-slate-400">Calls</span>
                              <span>{ext.totalCalls.toLocaleString()} ({ext.billableCalls.toLocaleString()} billable)</span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="font-sans text-slate-600 dark:text-slate-400">Duration</span>
                              <span>{formatDuration(ext.totalDurationSec)}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="font-sans text-slate-600 dark:text-slate-400">Billed charge</span>
                              <span>{formatPhp(ext.subscriberChargeCentavos)}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="font-sans text-slate-600 dark:text-slate-400">Peak hour</span>
                              <span>{formatHourLabel(ext.peakHour)}</span>
                            </div>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar
                    dataKey="metricValue"
                    radius={[0, 4, 4, 0]}
                    maxBarSize={20}
                    className="cursor-pointer"
                    onClick={(entry) => {
                      const ext = (entry as unknown as { extension?: string })?.extension;
                      if (ext) handleExtensionClick(ext);
                    }}
                  >
                    {topExtensionsChartData.map((entry, idx) => {
                      const isSelected = selectedExtension === entry.extension;
                      const dimmed = selectedExtension !== null && !isSelected;
                      const color = chartTheme.series[idx % chartTheme.series.length];
                      return (
                        <Cell
                          key={entry.extension}
                          fill={color}
                          fillOpacity={dimmed ? 0.28 : 0.9}
                        />
                      );
                    })}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            {selectedExtension && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                <span>
                  Hourly trend filtered to{' '}
                  <strong className="font-mono text-slate-900 dark:text-slate-100">
                    {selectedExtension === 'Unassigned' ? 'Unassigned' : `Ext ${selectedExtension}`}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedExtension(null)}
                  className="font-medium text-[var(--dashboard-accent)] hover:underline whitespace-nowrap"
                >
                  Show all extensions
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
