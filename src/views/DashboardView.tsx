import { formatMarkup } from '../lib/money.ts';
import {
  Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, CircleDollarSign,
  Clock3, GitCompareArrows, Pause, PhoneCall, PhoneMissed, Play, RefreshCw, Wallet,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CallDetailDrawer } from '../components/CallDetailDrawer.tsx';
import { EChartPanel } from '../components/EChartPanel.tsx';
import { PeriodComparison } from '../components/PeriodComparison.tsx';
import {
  buildTrendOverlaySeries,
  formatChartTooltipHtml,
  HorizontalAttributionChart,
  InteractiveSparkline,
  SegmentedDonutBreakdown,
  TelemetryGauge,
  type DonutSliceItem,
  type HorizontalBarItem,
  type SparkPoint,
} from '../components/charts/TelemetryCharts.tsx';
import { apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import { destinationColor, getChartTheme, rgbaFromHex } from '../lib/chart-theme.ts';
import {
  computeDashboardComparisonBadges,
  getDashboardTrend,
  type DashboardTrendData,
  type PeriodComparisonPayload,
  type PeriodDeltaBadge,
} from '../lib/dashboard-trends.ts';
import { formatEmployeeExtension } from '../lib/formatEmployeeExtension.ts';
import type { CallFilterPreset, UiThemeSettings, UserRole } from '../types/smdr.ts';

interface DashboardData extends DashboardTrendData {
  refreshedAt: string;
  kpis: {
    totalCalls: number;
    outboundCalls: number;
    inboundCalls: number;
    internalCalls: number;
    privateTrunkCalls: number;
    noAnswerCalls: number;
    unratedCalls: number;
    totalDurationSec: number;
    baseCostCentavos: number;
    subscriberChargeCentavos: number;
    taxCentavos: number;
  };
  byDestination: Array<{ name: string; count: number; subscriberChargeCentavos: number }>;
  byDepartment: Array<{ id: number | null; name: string; calls: number; chargeCentavos: number }>;
  trunkGroups: Array<{
    id: number; groupCode: string; name: string; trunkType: string;
    calls: number; durationSec: number; baseCostCentavos: number;
  }>;
  topExtensions: Array<{
    pbxId: number; pbxName: string; extension: string | null; employeeId: number | null; employeeName: string;
    calls: number; durationSec: number; chargeCentavos: number;
  }>;
  controllers: Array<{
    id: number; name: string; siteName: string; status: string;
    parserProfile: string; lastDetectedProfile?: string | null;
    recordsReceived: number; errorCount: number; lastRecordAt: string | null;
  }>;
  recentCalls: Array<{
    id: number; startedAt: string; displayFrom: string; displayTo: string; billingStatus: string;
    direction: string; outcome: string; chargeCentavos: number;
  }>;
  openQuarantine: number;
  openAlerts: number;
  simulator: { listening: boolean; port: number };
}

interface DashboardViewProps {
  siteFilter: string;
  darkMode: boolean;
  accentHue?: UiThemeSettings['accentHue'];
  userRole?: UserRole;
  onNavigate: (tab: string, preset?: CallFilterPreset) => void;
  onOpenQuarantine?: () => void;
  onAlertsChanged?: () => void;
  onAlertCount?: (count: number) => void;
}

const dateWindows = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']] as const;
type DateWindow = typeof dateWindows[number][0];

const directionLabels: Record<string, string> = { OUTBOUND: 'Outbound', INBOUND: 'Inbound', INTERNAL: 'Internal', PRIVATE_TRUNK: 'Private Trunk', OTHER: 'Other' };
const destinationLabels: Record<string, string> = {
  LOCAL: 'Local', NDD: 'Domestic LD', MOBILE: 'Mobile', IDD: 'International',
  INTERNAL: 'Internal', PRIVATE_TRUNK: 'Private Trunk', TRANSIT: 'Transit', PRIVATE_NETWORK: 'Internal (legacy)', TOLL_FREE: 'Toll-free', SPECIAL_SERVICE: 'Special',
  INVALID: 'Invalid', UNKNOWN: 'Unknown',
};

function Metric({
  label, value, detail, sparkPoints, sparkRangeLabel, delta, color, dark, icon, formatSpark, invertDelta = false, onClick,
}: {
  label: string;
  value: string;
  detail: string;
  sparkPoints: SparkPoint[];
  sparkRangeLabel?: string;
  delta?: PeriodDeltaBadge | null;
  color: string;
  dark: boolean;
  icon: ReactNode;
  formatSpark?: (v: number) => string;
  invertDelta?: boolean;
  onClick?: () => void;
}) {
  const deltaClass = delta
    ? delta.direction === 'flat'
      ? 'dash-metric-delta-flat'
      : (invertDelta ? delta.direction === 'down' : delta.direction === 'up')
        ? 'dash-metric-delta-up'
        : 'dash-metric-delta-down'
    : '';

  const content = (
    <>
      <div className="dash-metric-top">
        <div className="dash-metric-label">
          <span className="dash-metric-icon" style={{ color }}>{icon}</span>
          <span>{label}</span>
        </div>
        {delta && (
          <span className={`dash-metric-delta ${deltaClass}`} title={delta.label}>
            {delta.label}
          </span>
        )}
      </div>
      <div className="dash-metric-body">
        <div>
          <div className="dash-metric-value">{value}</div>
          <div className="dash-metric-detail">{detail}</div>
        </div>
        <div className="dash-spark-wrap" title={sparkRangeLabel}>
          <InteractiveSparkline
            points={sparkPoints}
            color={color}
            dark={dark}
            height={46}
            formatValue={formatSpark}
            label={sparkRangeLabel ? `${label} trend (${sparkRangeLabel})` : `${label} trend`}
          />
        </div>
      </div>
    </>
  );

  return onClick
    ? <button type="button" onClick={onClick} className="dash-panel dash-metric dash-clickable">{content}</button>
    : <div className="dash-panel dash-metric">{content}</div>;
}

function PanelHeading({ title, children, subtitle }: { title: string; children?: ReactNode; subtitle?: string }) {
  return (
    <header className="dash-panel-heading">
      <div>
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children}
    </header>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="dash-empty">{children}</p>;
}

export function DashboardView({
  siteFilter, darkMode, accentHue = 'burgundy', userRole, onNavigate, onOpenQuarantine, onAlertsChanged, onAlertCount,
}: DashboardViewProps) {
  const [snapshot, setSnapshot] = useState<{ scope: string; data: DashboardData } | null>(null);
  const [dateWindow, setDateWindow] = useState<DateWindow>('all');
  const [granularity, setGranularity] = useState<'day' | 'hour'>('hour');
  const [dimension, setDimension] = useState<'traffic' | 'spend'>('traffic');
  const [destMetric, setDestMetric] = useState<'spend' | 'calls'>('spend');
  const [gaugeMode, setGaugeMode] = useState<'answer' | 'collectors'>('answer');
  const [progressionMode, setProgressionMode] = useState<'buckets' | 'trunks'>('buckets');
  const [comparePeriods, setComparePeriods] = useState(false);
  const [live, setLive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [simRunning, setSimRunning] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [activeCallId, setActiveCallId] = useState<number | null>(null);
  const lastRequest = useRef('');
  const simRefreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(simRefreshTimer.current);
    };
  }, []);

  const scope = `${siteFilter}:${dateWindow}`;
  const data = snapshot?.scope === scope ? snapshot.data : null;
  const refresh = () => setRefreshCount((count) => count + 1);

  useEffect(() => {
    const requestKey = `${scope}:${refreshCount}`;
    if (!live && lastRequest.current === requestKey) {
      setLoading(false);
      return;
    }
    const request = new AbortController();
    const params = new URLSearchParams();
    if (siteFilter !== 'all') params.set('siteId', siteFilter);
    if (dateWindow !== 'all') params.set('window', dateWindow);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;

    async function fetchSnapshot(initial: boolean) {
      if (initial) {
        setLoading(true);
        setError('');
      }
      try {
        if (initial || !document.hidden) {
          const result = await apiFetch<DashboardData>(`/api/v1/dashboard/summary?${params}`, { signal: request.signal });
          if (!request.signal.aborted) {
            consecutiveErrors = 0;
            lastRequest.current = requestKey;
            setSnapshot({ scope, data: result });
            onAlertCount?.(result.openAlerts);
            setError('');
          }
        }
      } catch (err) {
        if (!request.signal.aborted) {
          consecutiveErrors += 1;
          lastRequest.current = requestKey;
          setError(err instanceof Error ? err.message : 'Unable to load dashboard metrics.');
        }
      } finally {
        if (!request.signal.aborted) {
          if (initial) setLoading(false);
          if (live) {
            const delayMs = consecutiveErrors === 0
              ? 15000
              : Math.min(60000, 15000 * (2 ** Math.min(consecutiveErrors, 2)));
            timer = setTimeout(() => void fetchSnapshot(false), delayMs);
          }
        }
      }
    }

    void fetchSnapshot(true);
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [dateWindow, siteFilter, scope, live, refreshCount, onAlertCount]);

  const [periodComparisonState, setPeriodComparisonState] = useState<{
    key: string;
    data: PeriodComparisonPayload;
  } | null>(null);
  const compStartDate = data?.range.startDate ?? null;
  const compEndDate = data?.range.endDate ?? null;
  const compKey =
    dateWindow !== 'all' && compStartDate && compEndDate && compStartDate <= compEndDate
      ? `${scope}:${compStartDate}:${compEndDate}:${refreshCount}`
      : null;

  useEffect(() => {
    if (!compKey || !compStartDate || !compEndDate) return;
    const controller = new AbortController();
    const filters = {
      startDate: compStartDate,
      endDate: compEndDate,
      ...(siteFilter !== 'all' ? { siteId: Number(siteFilter) } : {}),
    };
    apiFetch<PeriodComparisonPayload>('/api/v1/reports/compare', {
      method: 'POST',
      body: JSON.stringify({ reportType: 'detailed_calls', filters }),
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setPeriodComparisonState({ key: compKey, data: result });
        }
      })
      .catch(() => {
        // Badges simply stay hidden when comparison data is unavailable.
      });
    return () => controller.abort();
  }, [compKey, compStartDate, compEndDate, siteFilter]);

  const periodComparisonData = compKey && periodComparisonState?.key === compKey ? periodComparisonState.data : null;
  const comparisonBadges = useMemo(
    () => computeDashboardComparisonBadges(periodComparisonData, dateWindow),
    [periodComparisonData, dateWindow],
  );

  async function simulate(fragmented: boolean) {
    if (simRunning) return;
    setSimRunning(true);
    setNotice('');
    setError('');
    try {
      const result = await apiFetch<{ sentCount: number; activeSockets: number }>('/api/v1/simulator/burst', {
        method: 'POST', body: JSON.stringify({ fragmented }),
      });
      if (!mountedRef.current) return;
      setNotice(result.activeSockets
        ? `Sent ${result.sentCount} sample records to ${result.activeSockets} collector connection(s).`
        : 'The simulator has no connected collectors.');
      clearTimeout(simRefreshTimer.current);
      simRefreshTimer.current = setTimeout(() => {
        if (!mountedRef.current) return;
        refresh();
        void onAlertsChanged?.();
      }, 400);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'The sample burst failed.');
      }
    } finally {
      if (mountedRef.current) setSimRunning(false);
    }
  }

  const dateFilters: CallFilterPreset = {
    startDate: data?.range.startDate ?? undefined, endDate: data?.range.endDate ?? undefined,
  };
  const comparisonFilters: CallFilterPreset = {
    ...dateFilters, siteId: siteFilter === 'all' ? undefined : Number(siteFilter),
  };
  const calls = (filters?: CallFilterPreset) => onNavigate('calls', { ...dateFilters, ...filters });
  const selectWindow = (window: DateWindow) => {
    setDateWindow(window);
    setGranularity(window === 'today' ? 'hour' : 'day');
  };

  const chartTheme = useMemo(() => getChartTheme(darkMode, accentHue), [darkMode, accentHue]);
  const directionColors = useMemo(
    () => chartTheme.series.slice(0, 5),
    [chartTheme]
  );

  const trend = useMemo(() => (data ? getDashboardTrend(data, granularity) : null), [data, granularity]);
  const series = useMemo(() => trend?.points ?? [], [trend]);
  const interval = trend?.interval ?? granularity;

  const formatBucketLabel = useMemo(
    () => (label: string) => (interval === 'day' ? label.slice(5).replace('-', '/') : label),
    [interval]
  );

  const primaryDelta = dimension === 'traffic' ? comparisonBadges.calls : comparisonBadges.internalCharges;

  // 1. Primary Time-Series Histogram + Rolling Avg / Carrier Cost Overlay
  const rollingColor = chartTheme.series[4];
  const primaryComboOption = useMemo(() => {
    const labels = series.map((point) => point.label);
    const totalCallsPerBucket = series.map((row) => row.calls);
    const rollingAvg = buildTrendOverlaySeries(totalCallsPerBucket);

    return {
      color: directionColors,
      tooltip: {
        ...chartTheme.tooltip,
        trigger: 'axis',
        axisPointer: {
          type: 'shadow',
          shadowStyle: { color: darkMode ? 'rgba(255,255,255,0.035)' : 'rgba(15,23,42,0.035)' },
        },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { dataIndex?: number; axisValueLabel?: string } | undefined;
          const idx = typeof first?.dataIndex === 'number' ? first.dataIndex : -1;
          const row = idx >= 0 ? series[idx] : undefined;
          if (!row) return '';
          if (dimension === 'traffic') {
            return formatChartTooltipHtml(chartTheme, row.label, [
              { name: 'Total calls', value: row.calls.toLocaleString(), color: chartTheme.ink },
              { name: 'Outbound', value: row.outbound.toLocaleString(), color: directionColors[0] },
              { name: 'Inbound', value: row.inbound.toLocaleString(), color: directionColors[1] },
              { name: 'Internal', value: row.internal.toLocaleString(), color: directionColors[2] },
              { name: 'Private Trunk', value: row.privateTrunk.toLocaleString(), color: directionColors[3] },
              { name: '3-pt rolling avg', value: String(rollingAvg[idx] ?? 0), color: rollingColor },
            ]);
          }
          const margin = row.charge - row.baseCostCentavos;
          return formatChartTooltipHtml(chartTheme, row.label, [
            { name: 'Internal charges', value: formatPhp(row.charge), color: chartTheme.accent },
            { name: 'Carrier cost', value: formatPhp(row.baseCostCentavos), color: chartTheme.series[1] },
            { name: 'Billing margin', value: formatPhp(margin), color: chartTheme.series[2] },
          ]);
        },
      },
      grid: { top: 14, right: 12, bottom: 26, left: dimension === 'spend' ? 68 : 38 },
      xAxis: {
        type: 'category',
        data: labels,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: chartTheme.axisLine } },
        axisLabel: {
          color: chartTheme.axisLabel,
          fontSize: 11,
          hideOverlap: true,
          formatter: formatBucketLabel,
        },
      },
      yAxis: {
        type: 'value',
        minInterval: dimension === 'traffic' ? 1 : undefined,
        splitNumber: 4,
        axisLabel: {
          color: chartTheme.axisLabel,
          fontSize: 11,
          fontFamily: '"JetBrains Mono", monospace',
          formatter: (value: number) => (dimension === 'spend' ? formatPhp(value) : String(value)),
        },
        splitLine: { lineStyle: { color: chartTheme.splitLine, type: 'dashed' } },
      },
      series: dimension === 'traffic'
        ? [
            ...(['outbound', 'inbound', 'internal', 'privateTrunk', 'other'] as const).map((direction, index) => ({
              name: directionLabels[direction === 'privateTrunk' ? 'PRIVATE_TRUNK' : direction.toUpperCase()],
              type: 'bar',
              stack: 'calls',
              barMaxWidth: 18,
              itemStyle: {
                color: directionColors[index],
                borderRadius: index === 0 ? [0, 0, 0, 0] : [3, 3, 0, 0],
              },
              emphasis: { focus: 'series' },
              data: series.map((row) =>
                direction === 'other'
                  ? Math.max(0, row.calls - row.outbound - row.inbound - row.internal - row.privateTrunk)
                  : row[direction]
              ),
            })),
            {
              name: 'Rolling avg',
              type: 'line',
              smooth: 0.4,
              showSymbol: false,
              symbol: 'circle',
              symbolSize: 6,
              z: 5,
              itemStyle: { color: rollingColor },
              lineStyle: { width: 2, type: 'dashed', color: rollingColor },
              data: rollingAvg,
            },
          ]
        : [
            {
              name: 'Internal charges',
              type: 'bar',
              barMaxWidth: 20,
              itemStyle: {
                borderRadius: [5, 5, 0, 0],
                color: {
                  type: 'linear',
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: chartTheme.accent },
                    { offset: 1, color: rgbaFromHex(chartTheme.accent, 0.36) },
                  ],
                },
              },
              data: series.map((row) => row.charge),
            },
            {
              name: 'Carrier cost',
              type: 'line',
              smooth: 0.38,
              showSymbol: series.filter((row) => row.baseCostCentavos !== 0).length <= 3,
              symbol: 'circle',
              symbolSize: 6,
              itemStyle: { color: chartTheme.series[1] },
              lineStyle: { width: 2.2, type: 'dashed', color: chartTheme.series[1] },
              areaStyle: {
                color: {
                  type: 'linear',
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: rgbaFromHex(chartTheme.series[1], darkMode ? 0.22 : 0.14) },
                    { offset: 1, color: rgbaFromHex(chartTheme.series[1], 0.01) },
                  ],
                },
              },
              data: series.map((row) => row.baseCostCentavos),
            },
          ],
    };
  }, [series, dimension, chartTheme, directionColors, rollingColor, darkMode, formatBucketLabel]);

  // 2. Dual Segmented Donuts Data
  const directionDonutItems = useMemo<DonutSliceItem[]>(() => {
    if (!data) return [];
    const base = [
      { id: 'OUTBOUND', count: data.kpis.outboundCalls },
      { id: 'INBOUND', count: data.kpis.inboundCalls },
      { id: 'INTERNAL', count: data.kpis.internalCalls },
      { id: 'PRIVATE_TRUNK', count: data.kpis.privateTrunkCalls },
      {
        id: 'OTHER',
        count: Math.max(
          0,
          data.kpis.totalCalls - data.kpis.outboundCalls - data.kpis.inboundCalls - data.kpis.internalCalls - data.kpis.privateTrunkCalls
        ),
      },
    ];
    return base
      .filter((d) => d.id !== 'OTHER' || d.count > 0)
      .map((d, idx) => ({
        id: d.id,
        label: directionLabels[d.id],
        value: d.count,
        color: directionColors[idx],
        disabled: d.id === 'OTHER',
      }));
  }, [data, directionColors]);

  const destinationDonutItems = useMemo<DonutSliceItem[]>(() => {
    if (!data) return [];
    const rows = [...data.byDestination].sort((a, b) =>
      destMetric === 'spend'
        ? b.subscriberChargeCentavos - a.subscriberChargeCentavos
        : b.count - a.count
    );
    return rows.map((row) => {
      const value = destMetric === 'spend' ? row.subscriberChargeCentavos : row.count;
      return {
        id: row.name,
        label: destinationLabels[row.name] ?? row.name,
        value,
        formattedValue: destMetric === 'spend' ? formatPhp(value) : value.toLocaleString(),
        color: destinationColor(chartTheme, row.name),
      };
    });
  }, [data, destMetric, chartTheme]);

  // 3. Department Attribution Horizontal Bar Items
  const departmentBarItems = useMemo<HorizontalBarItem[]>(() => {
    if (!data) return [];
    return data.byDepartment.map((row, idx) => ({
      id: row.id === null ? 'unassigned' : String(row.id),
      label: row.name,
      value: row.chargeCentavos,
      secondary: `${row.calls.toLocaleString()} calls`,
      color: chartTheme.series[idx % chartTheme.series.length],
    }));
  }, [data, chartTheme]);

  const departmentAvgSpend = useMemo(() => {
    if (!data || !data.byDepartment.length) return 0;
    const total = data.byDepartment.reduce((sum, d) => sum + d.chargeCentavos, 0);
    return Math.round(total / data.byDepartment.length);
  }, [data]);

  // 4. Key Performance Triad Sparklines
  const sparkWindow = useMemo(() => series.slice(-16), [series]);
  const sparkRangeLabel = useMemo(() => {
    if (sparkWindow.length === 0) return undefined;
    const first = formatBucketLabel(sparkWindow[0].label);
    const last = formatBucketLabel(sparkWindow[sparkWindow.length - 1].label);
    return sparkWindow.length < series.length
      ? `Last ${sparkWindow.length} ${interval}s (${first}–${last})`
      : `${first}–${last}`;
  }, [sparkWindow, series.length, interval, formatBucketLabel]);
  const answerRatePct = data?.kpis.totalCalls
    ? Math.round(((data.kpis.totalCalls - data.kpis.noAnswerCalls) * 1000) / data.kpis.totalCalls) / 10
    : 0;
  const avgDurationSec = data?.kpis.totalCalls
    ? Math.round(data.kpis.totalDurationSec / data.kpis.totalCalls)
    : 0;
  const billingMarginCentavos = data
    ? data.kpis.subscriberChargeCentavos - data.kpis.baseCostCentavos
    : 0;

  const answerRateSparks = useMemo<SparkPoint[]>(
    () =>
      sparkWindow.map((pt) => ({
        label: formatBucketLabel(pt.label),
        value: pt.calls > 0 ? Math.round(((pt.calls - pt.noAnswerCalls) * 1000) / pt.calls) / 10 : 0,
      })),
    [sparkWindow, formatBucketLabel]
  );

  const marginSparks = useMemo<SparkPoint[]>(
    () =>
      sparkWindow.map((pt) => ({
        label: formatBucketLabel(pt.label),
        value: pt.charge - pt.baseCostCentavos,
      })),
    [sparkWindow, formatBucketLabel]
  );

  // 5. Collector & SLA Gauge Calculation
  const enabledControllers = data?.controllers.filter(c => c.status !== 'disabled') ?? [];
  const disabledCount = (data?.controllers.length ?? 0) - enabledControllers.length;
  const connectedControllers = enabledControllers.filter(c => c.status === 'connected').length;
  const collectorSlaPct = enabledControllers.length
    ? Math.round((connectedControllers * 1000) / enabledControllers.length) / 10
    : 0;

  // 6. Answered vs Unanswered Paired Dual-Series Columns
  const outcomeSeries = useMemo(() => {
    const active = series.filter((s) => s.calls > 0);
    const slice = active.length >= 4 ? series.slice(-14) : series.slice(-12);
    return slice;
  }, [series]);

  const outcomeBarOption = useMemo(() => {
    return {
      color: [chartTheme.good, chartTheme.warn],
      tooltip: {
        ...chartTheme.tooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { dataIndex?: number } | undefined;
          const row = typeof first?.dataIndex === 'number' ? outcomeSeries[first.dataIndex] : undefined;
          if (!row) return '';
          const answered = Math.max(0, row.calls - row.noAnswerCalls);
          const rate = row.calls > 0 ? Math.round((answered * 100) / row.calls) : 0;
          return formatChartTooltipHtml(chartTheme, row.label, [
            { name: 'Answered', value: answered.toLocaleString(), color: chartTheme.good },
            { name: 'Unanswered', value: row.noAnswerCalls.toLocaleString(), color: chartTheme.warn },
            { name: 'Answer rate', value: `${rate}%`, color: chartTheme.ink },
          ]);
        },
      },
      grid: { top: 14, right: 10, bottom: 26, left: 36 },
      xAxis: {
        type: 'category',
        data: outcomeSeries.map((pt) => pt.label),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: chartTheme.axisLine } },
        axisLabel: {
          color: chartTheme.axisLabel,
          fontSize: 11,
          hideOverlap: true,
          formatter: formatBucketLabel,
        },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        splitNumber: 3,
        axisLabel: { color: chartTheme.axisLabel, fontSize: 11, fontFamily: '"JetBrains Mono", monospace' },
        splitLine: { lineStyle: { color: chartTheme.splitLine, type: 'dashed' } },
      },
      series: [
        {
          name: 'Answered',
          type: 'bar',
          barMaxWidth: 14,
          barGap: '22%',
          itemStyle: {
            borderRadius: [5, 5, 0, 0],
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: chartTheme.good },
                { offset: 1, color: rgbaFromHex(chartTheme.good, 0.45) },
              ],
            },
          },
          data: outcomeSeries.map((pt) => Math.max(0, pt.calls - pt.noAnswerCalls)),
        },
        {
          name: 'Unanswered',
          type: 'bar',
          barMaxWidth: 14,
          itemStyle: {
            borderRadius: [5, 5, 0, 0],
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: chartTheme.warn },
                { offset: 1, color: rgbaFromHex(chartTheme.warn, 0.45) },
              ],
            },
          },
          data: outcomeSeries.map((pt) => pt.noAnswerCalls),
        },
      ],
    };
  }, [outcomeSeries, chartTheme, formatBucketLabel]);

  // 7. Bucket Progression (Stepped Bars + % change indicators) OR Trunk Group Load
  const progressionBuckets = useMemo(() => {
    const nonEmpty = series.filter((pt) => pt.calls > 0 || pt.charge > 0);
    const chosen = (nonEmpty.length >= 2 ? nonEmpty : series).slice(-7);
    return chosen.map((pt, idx) => {
      const prev = idx > 0 ? chosen[idx - 1].calls : null;
      const pct = prev && prev > 0 ? Math.round(((pt.calls - prev) / prev) * 100) : null;
      return {
        ...pt,
        shortLabel: formatBucketLabel(pt.label),
        pctDelta: pct,
      };
    });
  }, [series, formatBucketLabel]);

  const progressionOption = useMemo(() => {
    if (progressionMode === 'trunks' && data) {
      const topTrunks = data.trunkGroups.slice(0, 6);
      return {
        color: [chartTheme.accent, chartTheme.series[2]],
        tooltip: {
          ...chartTheme.tooltip,
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : [params];
            const first = list[0] as { dataIndex?: number } | undefined;
            const tg = typeof first?.dataIndex === 'number' ? topTrunks[first.dataIndex] : undefined;
            if (!tg) return '';
            return formatChartTooltipHtml(chartTheme, `${tg.name} (${tg.groupCode})`, [
              { name: 'Calls', value: tg.calls.toLocaleString(), color: chartTheme.accent },
              { name: 'Talk time', value: formatDuration(tg.durationSec), color: chartTheme.series[2] },
              { name: 'Carrier cost', value: formatPhp(tg.baseCostCentavos), color: chartTheme.series[1] },
            ]);
          },
        },
        grid: { top: 24, right: 12, bottom: 28, left: 38 },
        xAxis: {
          type: 'category',
          data: topTrunks.map((tg) => tg.groupCode || tg.name),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: chartTheme.axisLine } },
          axisLabel: { color: chartTheme.axisLabel, fontSize: 11, interval: 0, width: 70, overflow: 'truncate' },
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          splitNumber: 3,
          axisLabel: { color: chartTheme.axisLabel, fontSize: 11, fontFamily: '"JetBrains Mono", monospace' },
          splitLine: { lineStyle: { color: chartTheme.splitLine, type: 'dashed' } },
        },
        series: [
          {
            name: 'Calls',
            type: 'bar',
            barMaxWidth: 26,
            label: {
              show: true,
              position: 'top',
              color: chartTheme.ink,
              fontFamily: '"JetBrains Mono", monospace',
              fontSize: 11,
              fontWeight: 600,
              formatter: '{c}',
            },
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
                  { offset: 1, color: rgbaFromHex(chartTheme.accent, 0.35) },
                ],
              },
            },
            data: topTrunks.map((tg) => tg.calls),
          },
        ],
      };
    }

    return {
      tooltip: {
        ...chartTheme.tooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { dataIndex?: number } | undefined;
          const b = typeof first?.dataIndex === 'number' ? progressionBuckets[first.dataIndex] : undefined;
          if (!b) return '';
          return formatChartTooltipHtml(chartTheme, b.label, [
            { name: 'Calls', value: b.calls.toLocaleString(), color: chartTheme.accent },
            { name: 'Internal charge', value: formatPhp(b.charge), color: chartTheme.series[1] },
            {
              name: 'Step change',
              value: b.pctDelta === null ? 'Baseline' : `${b.pctDelta > 0 ? '+' : ''}${b.pctDelta}%`,
              color: b.pctDelta !== null && b.pctDelta >= 0 ? chartTheme.good : chartTheme.warn,
            },
          ]);
        },
      },
      grid: { top: 24, right: 12, bottom: 40, left: 36 },
      xAxis: {
        type: 'category',
        data: progressionBuckets.map((b) => b.shortLabel),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: chartTheme.axisLine } },
        axisLabel: {
          color: chartTheme.axisLabel,
          fontSize: 11,
          lineHeight: 15,
          interval: 0,
          formatter: (val: string, idx: number) => {
            const delta = progressionBuckets[idx]?.pctDelta;
            if (delta === null || delta === undefined) return `${val}\n{flat|—}`;
            const tag = delta > 0 ? 'pos' : delta < 0 ? 'neg' : 'flat';
            const sign = delta > 0 ? '+' : '';
            return `${val}\n{${tag}|${sign}${delta}%}`;
          },
          rich: {
            pos: { color: chartTheme.good, fontSize: 11, fontWeight: 700, fontFamily: '"JetBrains Mono", monospace' },
            neg: { color: chartTheme.danger, fontSize: 11, fontWeight: 700, fontFamily: '"JetBrains Mono", monospace' },
            flat: { color: chartTheme.muted, fontSize: 11, fontFamily: '"JetBrains Mono", monospace' },
          },
        },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        splitNumber: 3,
        axisLabel: { color: chartTheme.axisLabel, fontSize: 11, fontFamily: '"JetBrains Mono", monospace' },
        splitLine: { lineStyle: { color: chartTheme.splitLine, type: 'dashed' } },
      },
      series: [
        {
          name: 'Calls',
          type: 'bar',
          barMaxWidth: 28,
          label: {
            show: true,
            position: 'top',
            color: chartTheme.ink,
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: 11,
            fontWeight: 600,
          },
          itemStyle: {
            borderRadius: [6, 6, 0, 0],
          },
          data: progressionBuckets.map((b, idx) => {
            const isLast = idx === progressionBuckets.length - 1;
            const baseColor = isLast ? chartTheme.accent : chartTheme.series[1];
            return {
              value: b.calls,
              itemStyle: {
                borderRadius: [6, 6, 0, 0],
                color: {
                  type: 'linear',
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: baseColor },
                    { offset: 1, color: rgbaFromHex(baseColor, isLast ? 0.55 : 0.30) },
                  ],
                },
              },
            };
          }),
        },
      ],
    };
  }, [progressionMode, data, progressionBuckets, chartTheme]);

  return (
    <div className="dashboard" aria-busy={loading}>
      <header className="dash-heading">
        <div>
          <h1>Operations overview</h1>
          <p>{data?.range.startDate && data.range.endDate
            ? data.range.startDate === data.range.endDate ? data.range.startDate : `${data.range.startDate} to ${data.range.endDate}`
            : 'All recorded call activity'}</p>
        </div>
        <div className="dash-toolbar">
          <div className="dash-segment" role="group" aria-label="Dashboard date range">
            {dateWindows.map(([window, label]) => (
              <button key={window} type="button" aria-pressed={dateWindow === window} onClick={() => selectWindow(window)}>{label}</button>
            ))}
          </div>
          <button type="button" className="dash-action" aria-pressed={live} aria-label={live ? 'Pause live updates' : 'Resume live updates'}
            title={live ? 'Refreshes every 15 seconds' : 'Live updates paused'} onClick={() => setLive(!live)}>
            {live ? <span className={`dash-live-dot ${error ? 'dash-live-error' : ''}`} /> : <Pause size={13} aria-hidden="true" />}
            {live ? 'Live' : 'Paused'}
          </button>
          <button type="button" className="dash-action dash-icon-action" disabled={loading}
            aria-label="Refresh dashboard" title="Refresh dashboard" onClick={refresh}><RefreshCw size={15} aria-hidden="true" /></button>
          <button type="button" className="dash-action" aria-pressed={comparePeriods}
            onClick={() => {
              if (!comparePeriods && dateWindow === 'all') selectWindow('7d');
              setComparePeriods(!comparePeriods);
            }}>
            <GitCompareArrows size={15} aria-hidden="true" /> Compare <span className="sr-only">with previous period</span>
          </button>
        </div>
      </header>

      {error && <div role="alert" className="dash-message dash-message-error">{error} <button type="button" className="dash-link" onClick={refresh}>Retry</button></div>}
      {notice && <p role="status" className="dash-message">{notice}</p>}

      {!data && !error && (
        <div aria-label="Loading call activity" className="grid gap-3.5">
          <div className="dash-metrics">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="dash-panel dash-metric">
                <div className="flex items-center justify-between gap-2">
                  <div className="dash-skeleton-block h-4 w-28" />
                  <div className="dash-skeleton-block h-4 w-10" />
                </div>
                <div className="mt-5 space-y-2">
                  <div className="dash-skeleton-block h-7 w-32" />
                  <div className="dash-skeleton-block h-3 w-24" />
                </div>
              </div>
            ))}
          </div>
          <div className="dash-grid dash-grid-primary">
            <div className="dash-panel dash-traffic min-h-[270px] flex flex-col justify-between">
              <div className="dash-skeleton-block h-5 w-44" />
              <div className="dash-skeleton-block h-44 w-full" />
            </div>
            <div className="dash-panel dash-direction min-h-[270px] flex flex-col justify-between">
              <div className="dash-skeleton-block h-5 w-32" />
              <div className="dash-skeleton-block h-40 w-full" />
            </div>
            <div className="dash-panel dash-destination min-h-[270px] flex flex-col justify-between">
              <div className="dash-skeleton-block h-5 w-32" />
              <div className="dash-skeleton-block h-40 w-full" />
            </div>
          </div>
        </div>
      )}

      {data && (
        <>
          <div className="dash-metrics">
            <Metric
              label="Correlated calls"
              value={data.kpis.totalCalls.toLocaleString()}
              detail="View call records"
              color={chartTheme.accent}
              dark={darkMode}
              icon={<PhoneCall size={15} aria-hidden="true" />}
              sparkPoints={sparkWindow.map((row) => ({ label: formatBucketLabel(row.label), value: row.calls }))}
              sparkRangeLabel={sparkRangeLabel}
              delta={comparisonBadges.calls}
              onClick={() => calls()}
            />
            <Metric
              label="Internal charges"
              value={formatPhp(data.kpis.subscriberChargeCentavos)}
              detail={`${formatPhp(data.kpis.taxCentavos)} VAT recorded`}
              color={chartTheme.series[1]}
              dark={darkMode}
              icon={<Wallet size={15} aria-hidden="true" />}
              sparkPoints={sparkWindow.map((row) => ({ label: formatBucketLabel(row.label), value: row.charge }))}
              sparkRangeLabel={sparkRangeLabel}
              delta={comparisonBadges.internalCharges}
              formatSpark={formatPhp}
            />
            <Metric
              label="Carrier cost"
              value={formatPhp(data.kpis.baseCostCentavos)}
              detail={`${formatPhp(billingMarginCentavos)} billing margin`}
              color={chartTheme.series[2]}
              dark={darkMode}
              icon={<CircleDollarSign size={15} aria-hidden="true" />}
              sparkPoints={sparkWindow.map((row) => ({ label: formatBucketLabel(row.label), value: row.baseCostCentavos }))}
              sparkRangeLabel={sparkRangeLabel}
              delta={comparisonBadges.carrierCost}
              invertDelta
              formatSpark={formatPhp}
            />
            <Metric
              label="Unanswered calls"
              value={data.kpis.noAnswerCalls.toLocaleString()}
              detail={data.kpis.totalCalls ? `${(100 * data.kpis.noAnswerCalls / data.kpis.totalCalls).toFixed(1)}% of calls` : 'No calls in range'}
              color={chartTheme.warn}
              dark={darkMode}
              icon={<PhoneMissed size={15} aria-hidden="true" />}
              sparkPoints={sparkWindow.map((row) => ({ label: formatBucketLabel(row.label), value: row.noAnswerCalls }))}
              sparkRangeLabel={sparkRangeLabel}
              delta={comparisonBadges.unanswered}
              invertDelta
              onClick={() => calls({ outcome: 'UNANSWERED' })}
            />
          </div>

          {comparePeriods && <PeriodComparison filters={comparisonFilters} refreshKey={refreshCount} darkMode={darkMode} accentHue={accentHue} />}

          {/* Primary Telemetry Row: Wide Histogram + Overlay | Dual Segmented Donuts */}
          <div className="dash-grid dash-grid-primary">
            <section className="dash-panel dash-traffic">
              <PanelHeading
                title={dimension === 'traffic' ? 'Call traffic' : 'Spend over time'}
                subtitle={interval === 'hour' ? 'By hour of day · with rolling baseline' : `By ${interval} · with rolling baseline`}
              >
                <div className="dash-chart-controls">
                  <div className="dash-segment" role="group" aria-label="Chart metric">
                    <button type="button" aria-pressed={dimension === 'traffic'} onClick={() => setDimension('traffic')}>Calls</button>
                    <button type="button" aria-pressed={dimension === 'spend'} onClick={() => setDimension('spend')}>Spend</button>
                  </div>
                  <div className="dash-segment" role="group" aria-label="Chart intervals">
                    <button type="button" aria-pressed={granularity === 'day'} onClick={() => setGranularity('day')}>{interval === 'month' ? 'Month' : 'Day'}</button>
                    <button type="button" aria-pressed={granularity === 'hour'} onClick={() => setGranularity('hour')}>Hour</button>
                  </div>
                </div>
              </PanelHeading>

              <div className="dash-headline-kpi">
                <strong>
                  {dimension === 'traffic'
                    ? data.kpis.totalCalls.toLocaleString()
                    : formatPhp(data.kpis.subscriberChargeCentavos)}
                </strong>
                {primaryDelta && (
                  <span className={
                    primaryDelta.direction === 'up'
                      ? 'dash-metric-delta-up'
                      : primaryDelta.direction === 'down'
                        ? 'dash-metric-delta-down'
                        : 'dash-metric-delta-flat'
                  }>
                    {primaryDelta.label}
                  </span>
                )}
              </div>

              <div className="dash-legend" aria-label="Chart legend">
                {(dimension === 'traffic'
                  ? [
                      ...directionDonutItems.map((d) => ({ id: d.id, label: d.label, color: d.color, dashed: false })),
                      { id: 'rolling', label: 'Rolling avg', color: rollingColor, dashed: true },
                    ]
                  : [
                      { id: 'charges', label: 'Internal charges', color: chartTheme.accent, dashed: false },
                      { id: 'carrier', label: 'Carrier cost', color: chartTheme.series[1], dashed: true },
                    ]
                ).map(({ id, label, color, dashed }) => (
                  <span key={id}>
                    <i className={dashed ? 'dash-legend-dash' : undefined} style={{ background: color, color }} />
                    {label}
                  </span>
                ))}
              </div>

              {data.kpis.totalCalls > 0
                ? <EChartPanel
                    option={primaryComboOption}
                    height={216}
                    dark={darkMode}
                    label={`${dimension === 'traffic' ? 'Call activity' : 'Internal charges and carrier cost'} grouped by ${interval}`}
                  />
                : <div className="dash-chart-empty"><Empty>No calls in this period.</Empty></div>}
            </section>

            <section className="dash-panel dash-direction">
              <PanelHeading title="Direction mix" subtitle="Share of correlated calls" />
              {data.kpis.totalCalls > 0 ? (
                <SegmentedDonutBreakdown
                  items={directionDonutItems}
                  totalDisplay={data.kpis.totalCalls.toLocaleString()}
                  totalLabel="Total calls"
                  dark={darkMode}
                  accentHue={accentHue}
                  ariaLabel="Distribution of calls by direction"
                  onSelect={(item) => calls({ direction: item.id })}
                />
              ) : (
                <div className="dash-chart-empty"><Empty>No direction data yet.</Empty></div>
              )}
            </section>

            <section className="dash-panel dash-destination">
              <PanelHeading title="Destination mix" subtitle="Call categories">
                <div className="dash-segment" role="group" aria-label="Destination metric">
                  <button type="button" aria-pressed={destMetric === 'spend'} onClick={() => setDestMetric('spend')}>₱</button>
                  <button type="button" aria-pressed={destMetric === 'calls'} onClick={() => setDestMetric('calls')}>Calls</button>
                </div>
              </PanelHeading>
              {destinationDonutItems.some((item) => item.value > 0) ? (
                <SegmentedDonutBreakdown
                  items={destinationDonutItems}
                  totalDisplay={
                    destMetric === 'spend'
                      ? formatPhp(data.kpis.subscriberChargeCentavos)
                      : data.kpis.totalCalls.toLocaleString()
                  }
                  totalLabel={destMetric === 'spend' ? 'Billed' : 'Calls'}
                  dark={darkMode}
                  accentHue={accentHue}
                  formatItemValue={(v) => (destMetric === 'spend' ? formatPhp(v) : v.toLocaleString())}
                  ariaLabel="Breakdown by call destination"
                  onSelect={(item) => calls({ destinationType: item.id })}
                />
              ) : (
                <div className="dash-chart-empty"><Empty>No destination activity in this period.</Empty></div>
              )}
            </section>

            {/* Middle Analytics Row: Horizontal Attribution | Sparkline Triad | Semi-Circular Gauge */}
            <section className="dash-panel dash-departments">
              <PanelHeading title="Department spend" subtitle="Ranked attribution vs average">
                <button type="button" className="dash-link" onClick={() => onNavigate('accounting')}>
                  Accounting <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              </PanelHeading>
              {departmentBarItems.length === 0 ? (
                <div className="dash-chart-empty"><Empty>No department activity in this period.</Empty></div>
              ) : (
                <HorizontalAttributionChart
                  items={departmentBarItems}
                  dark={darkMode}
                  accentHue={accentHue}
                  formatValue={formatPhp}
                  targetValue={departmentAvgSpend}
                  targetLabel="Avg"
                  ariaLabel="Department spend attribution bar chart"
                  onSelect={(item) =>
                    calls({ departmentId: item.id === 'unassigned' ? 'unassigned' : Number(item.id) })
                  }
                />
              )}
            </section>

            <section className="dash-panel dash-triad">
              <PanelHeading title="Call efficiency" subtitle="Answer quality, duration & yield" />
              <div className="dash-triad-grid">
                <div className="dash-triad-item">
                  <div>
                    <div className="dash-triad-item-label">Answer rate</div>
                    <div className="dash-triad-item-val" style={{ color: chartTheme.goodText }}>
                      {answerRatePct.toFixed(1)}%
                    </div>
                    <div className="dash-triad-item-sub">
                      {(data.kpis.totalCalls - data.kpis.noAnswerCalls).toLocaleString()} answered
                    </div>
                  </div>
                  <div className="dash-triad-spark">
                    <InteractiveSparkline
                      points={answerRateSparks}
                      color={chartTheme.good}
                      dark={darkMode}
                      height={58}
                      formatValue={(v) => `${v.toFixed(1)}%`}
                      label="Answer rate sparkline"
                    />
                  </div>
                </div>

                <div className="dash-triad-item">
                  <div>
                    <div className="dash-triad-item-label">Avg talk time</div>
                    <div className="dash-triad-item-val" style={{ color: chartTheme.series[1] }}>
                      {formatDuration(avgDurationSec)}
                    </div>
                    <div className="dash-triad-item-sub">
                      {formatDuration(data.kpis.totalDurationSec)} total
                    </div>
                  </div>
                  <div className="dash-triad-spark">
                    <InteractiveSparkline
                      points={sparkWindow.map((pt) => ({
                        label: formatBucketLabel(pt.label),
                        value: pt.calls ? Math.round(pt.totalDurationSec / pt.calls) : 0,
                      }))}
                      color={chartTheme.series[1]}
                      dark={darkMode}
                      height={58}
                      formatValue={formatDuration}
                      label="Average talk time sparkline"
                    />
                  </div>
                </div>

                <div className="dash-triad-item">
                  <div>
                    <div className="dash-triad-item-label">Billing margin</div>
                    <div className="dash-triad-item-val" style={{ color: chartTheme.accent }}>
                      {formatPhp(billingMarginCentavos)}
                    </div>
                    <div className="dash-triad-item-sub">
                      {formatMarkup(data.kpis.baseCostCentavos, data.kpis.subscriberChargeCentavos)}
                    </div>
                  </div>
                  <div className="dash-triad-spark">
                    <InteractiveSparkline
                      points={marginSparks}
                      color={chartTheme.accent}
                      dark={darkMode}
                      height={58}
                      formatValue={formatPhp}
                      label="Billing margin sparkline"
                    />
                  </div>
                </div>
              </div>
            </section>

            <section className="dash-panel dash-health">
              <PanelHeading title="Collector health" subtitle="PBX telemetry & completion SLA">
                <div className="dash-chart-controls">
                  <div className="dash-segment" role="group" aria-label="Gauge metric">
                    <button type="button" aria-pressed={gaugeMode === 'answer'} onClick={() => setGaugeMode('answer')}>SLA</button>
                    <button type="button" aria-pressed={gaugeMode === 'collectors'} onClick={() => setGaugeMode('collectors')}>PBX</button>
                  </div>
                  <button className="dash-link" onClick={() => onNavigate('pbx')} type="button">
                    Systems <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                </div>
              </PanelHeading>

              <div className="dash-gauge-split">
                {gaugeMode === 'collectors' && !enabledControllers.length ? (
                  <p className="self-center text-center text-xs text-muted">
                    {disabledCount ? 'All collectors disabled' : 'No collectors configured'}
                  </p>
                ) : <TelemetryGauge
                  value={gaugeMode === 'answer' ? answerRatePct : collectorSlaPct}
                  label={gaugeMode === 'answer' ? 'Answer rate' : 'Collectors online'}
                  dark={darkMode}
                  accentHue={accentHue}
                  height={154}
                  ariaLabel={gaugeMode === 'answer' ? 'Call answer rate gauge' : 'PBX collectors online gauge'}
                />}
                <div className="dash-gauge-stats">
                  <div className="dash-gauge-stat">
                    <span>Collectors online{disabledCount > 0 && enabledControllers.length > 0 && ` · ${disabledCount} disabled`}</span>
                    <strong style={{ color: !enabledControllers.length ? undefined :
                      connectedControllers === enabledControllers.length ? chartTheme.goodText : chartTheme.warnText }}>
                      {enabledControllers.length ? `${connectedControllers} / ${enabledControllers.length}` : disabledCount ? `${disabledCount} disabled` : '—'}
                    </strong>
                  </div>
                  <div className="dash-gauge-stat">
                    <span>Unrated calls</span>
                    <strong style={{ color: data.kpis.unratedCalls ? chartTheme.warnText : undefined }}>{data.kpis.unratedCalls.toLocaleString()}</strong>
                  </div>
                  <div className="dash-gauge-stat">
                    <span>Quarantined</span>
                    <strong style={{ color: data.openQuarantine > 0 ? chartTheme.warnText : undefined }}>
                      {data.openQuarantine.toLocaleString()}
                    </strong>
                  </div>
                  <div className="dash-gauge-stat">
                    <span>Open alerts</span>
                    <strong style={{ color: data.openAlerts > 0 ? chartTheme.dangerText : undefined }}>
                      {data.openAlerts.toLocaleString()}
                    </strong>
                  </div>
                </div>
              </div>

              {data.controllers.length > 0 && (
                <ul className="dash-collector-list">
                  {data.controllers.map((controller) => (
                    <li key={controller.id}>
                      <div className="min-w-0">
                        <p className="truncate">{controller.name}</p>
                        <small className="block truncate">
                          {controller.siteName} · {controller.lastDetectedProfile || controller.parserProfile}
                        </small>
                      </div>
                      <span className={`dash-status ${controller.status === 'connected' ? 'dash-status-good'
                        : controller.status === 'disabled' ? 'dash-status-muted' : 'dash-status-warning'}`}>
                        {controller.status === 'connected' ? 'Connected' : controller.status === 'disabled' ? 'Disabled' : 'Offline'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="dash-health-actions">
                {onOpenQuarantine && <button type="button" onClick={onOpenQuarantine}>{data.openQuarantine} quarantined</button>}
                <button type="button" onClick={() => onNavigate('alerts')}>{data.openAlerts} open alerts</button>
                <button type="button" onClick={() => calls({ billingStatus: 'UNRATED' })}>{data.kpis.unratedCalls} unrated</button>
              </div>
            </section>

            {/* Bottom Comparison Row: Dual-Series Outcomes | Period Progression / Trunk Load */}
            <section className="dash-panel dash-outcomes">
              <PanelHeading
                title="Answered vs unanswered"
                subtitle="Completion reliability across recent intervals"
              >
                <div className="dash-legend" style={{ marginBottom: 0 }}>
                  <span><i style={{ background: chartTheme.good }} />Answered ({(data.kpis.totalCalls - data.kpis.noAnswerCalls).toLocaleString()})</span>
                  <span><i style={{ background: chartTheme.warn }} />Unanswered ({data.kpis.noAnswerCalls.toLocaleString()})</span>
                </div>
              </PanelHeading>
              {data.kpis.totalCalls > 0 ? (
                <EChartPanel
                  option={outcomeBarOption}
                  height={208}
                  dark={darkMode}
                  label="Answered versus unanswered call volume"
                />
              ) : (
                <div className="dash-chart-empty"><Empty>No outcome records in this period.</Empty></div>
              )}
            </section>

            <section className="dash-panel dash-progression">
              <PanelHeading
                title={progressionMode === 'buckets' ? 'Interval progression' : 'Trunk group volume'}
                subtitle={progressionMode === 'buckets' ? 'Active buckets with step-over-step % change' : 'Traffic distribution across mapped trunks'}
              >
                <div className="dash-segment" role="group" aria-label="Progression mode">
                  <button type="button" aria-pressed={progressionMode === 'buckets'} onClick={() => setProgressionMode('buckets')}>Intervals</button>
                  <button type="button" aria-pressed={progressionMode === 'trunks'} onClick={() => setProgressionMode('trunks')}>Trunks</button>
                </div>
              </PanelHeading>
              {(progressionMode === 'buckets' ? progressionBuckets.some((b) => b.calls > 0) : data.trunkGroups.length > 0) ? (
                <EChartPanel
                  option={progressionOption}
                  height={208}
                  dark={darkMode}
                  label={progressionMode === 'buckets' ? 'Step-over-step call progression' : 'Trunk group call volume'}
                  onChartClick={
                    progressionMode === 'trunks'
                      ? (info) => {
                          if (typeof info.dataIndex !== 'number') return;
                          const tg = data.trunkGroups.slice(0, 6)[info.dataIndex];
                          if (tg) calls({ trunkKey: `TG:${tg.id}`, trunkLabel: tg.name });
                        }
                      : undefined
                  }
                />
              ) : (
                <div className="dash-chart-empty"><Empty>No progression data in this scope.</Empty></div>
              )}
            </section>

            {/* Operational Tables Strip */}
            <section className="dash-panel dash-activity">
              <PanelHeading title="Recent call activity">
                <button className="dash-link" onClick={() => calls()} type="button">Call records <ArrowUpRight size={13} aria-hidden="true" /></button>
              </PanelHeading>
              {data.recentCalls.length === 0 && <Empty>No calls in this period.</Empty>}
              <ul className="dash-event-list">
                {data.recentCalls.map((call) => (
                  <li key={call.id}>
                    <button type="button" onClick={() => setActiveCallId(call.id)}>
                      <span className="dash-event-icon">
                        {call.direction === 'INBOUND' ? <ArrowDownLeft size={15} aria-hidden="true" /> : call.direction === 'OUTBOUND' ? <ArrowUpRight size={15} aria-hidden="true" /> : <ArrowRight size={15} aria-hidden="true" />}
                      </span>
                      <span className="min-w-0">
                        <strong className="block truncate">{call.displayFrom} → {call.displayTo}</strong>
                        <small>{formatTimestamp(call.startedAt)} · {call.outcome.toLowerCase().replaceAll('_', ' ')}</small>
                      </span>
                      <strong className="dash-event-charge">{call.billingStatus === 'UNRATED' ? 'Unrated' : formatPhp(call.chargeCentavos)}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="dash-panel dash-table-card">
              <PanelHeading title="Top extensions"><button className="dash-link" onClick={() => calls()} type="button">Call records <ArrowUpRight size={13} aria-hidden="true" /></button></PanelHeading>
              {!data.topExtensions.length ? <Empty>No extension activity in this period.</Empty> : (
                <div className="dash-table-wrap">
                  <table className="dash-table">
                    <thead><tr><th>Extension / owner</th><th>Calls</th><th>Talk time</th><th>Charge</th></tr></thead>
                    <tbody>{data.topExtensions.map((item) => {
                      const hasEmployee = Boolean(item.employeeName && item.employeeName !== 'Unassigned');
                      const ownerDisplay = hasEmployee
                        ? formatEmployeeExtension(item.employeeName, item.extension, 'System')
                        : (item.extension ?? 'System');
                      const scopeLabel = hasEmployee
                        ? `${ownerDisplay} · ${item.pbxName}`
                        : `${item.extension ?? 'System'} · Unassigned · ${item.pbxName}`;
                      return (
                        <tr key={JSON.stringify([item.pbxId, item.extension, item.employeeId])}>
                          <td>
                            <button className="dash-link" type="button" onClick={() => calls({
                              pbxId: item.pbxId,
                              employeeId: item.employeeId ?? 'unassigned',
                              extensionNumber: item.extension ?? '',
                              scopeLabel,
                            })}>{ownerDisplay}</button>
                            <small>{hasEmployee ? item.pbxName : `Unassigned · ${item.pbxName}`}</small>
                          </td>
                          <td>{item.calls}</td><td>{formatDuration(item.durationSec)}</td><td>{formatPhp(item.chargeCentavos)}</td>
                        </tr>
                      );
                    })}</tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="dash-panel dash-table-card">
              <PanelHeading title="Trunk group usage">
                <button className="dash-link" onClick={() => onNavigate('organization')} type="button">Trunk mapping <ArrowUpRight size={13} aria-hidden="true" /></button>
              </PanelHeading>
              {!data.trunkGroups.length ? <Empty>No trunk groups in scope.</Empty> : (
                <div className="dash-table-wrap">
                  <table className="dash-table">
                    <thead><tr><th>Trunk group</th><th>Calls</th><th>Talk time</th><th>Carrier cost</th></tr></thead>
                    <tbody>{data.trunkGroups.map((group) => <tr key={group.id}>
                      <td><button className="dash-link" type="button" onClick={() => calls({ trunkKey: `TG:${group.id}`, trunkLabel: group.name })}>{group.name}</button>
                        <small>{group.groupCode} · {group.trunkType}</small></td>
                      <td>{group.calls}</td><td>{formatDuration(group.durationSec)}</td><td>{formatPhp(group.baseCostCentavos)}</td>
                    </tr>)}</tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <footer className="dash-footer">
            <span><Activity size={14} aria-hidden="true" /> Updated {formatTimestamp(data.refreshedAt)} UTC</span>
            <span><Clock3 size={14} aria-hidden="true" /> Average duration {formatDuration(avgDurationSec)}</span>
            {data.simulator.listening && ['Super Administrator', 'System Administrator'].includes(userRole ?? '') && (
              <div>
                <button type="button" className="dash-action" disabled={simRunning} onClick={() => void simulate(false)}><Play size={13} aria-hidden="true" /> Sample burst</button>
                <button type="button" className="dash-action" disabled={simRunning} onClick={() => void simulate(true)}>Test fragmentation</button>
              </div>
            )}
          </footer>
        </>
      )}
      <CallDetailDrawer callId={activeCallId} onClose={() => setActiveCallId(null)} />
    </div>
  );
}
