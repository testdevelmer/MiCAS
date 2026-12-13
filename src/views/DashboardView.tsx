import {
  Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, Building2, CircleDollarSign,
  Clock3, GitCompareArrows, Network, Pause, PhoneCall, PhoneMissed, Play, RefreshCw, Wallet,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CallDetailDrawer } from '../components/CallDetailDrawer.tsx';
import { EChartPanel } from '../components/EChartPanel.tsx';
import { PeriodComparison } from '../components/PeriodComparison.tsx';
import { apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import { getDashboardTrend, type DashboardTrendData } from '../lib/dashboard-trends.ts';
import { getAccentHex } from '../lib/theme.ts';
import type { CallFilterPreset, UiThemeSettings, UserRole } from '../types/smdr.ts';

interface DashboardData extends DashboardTrendData {
  refreshedAt: string;
  kpis: {
    totalCalls: number;
    outboundCalls: number;
    inboundCalls: number;
    internalCalls: number;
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
    id: number; startedAt: string; callingParty: string; calledParty: string;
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

const directionLabels: Record<string, string> = { OUTBOUND: 'Outbound', INBOUND: 'Inbound', INTERNAL: 'Internal', OTHER: 'Other' };
const destinationLabels: Record<string, string> = {
  LOCAL: 'Local', NDD: 'Domestic long distance', MOBILE: 'Mobile', IDD: 'International',
  PRIVATE_NETWORK: 'Private network', TOLL_FREE: 'Toll-free', SPECIAL_SERVICE: 'Special service',
  INVALID: 'Invalid', UNKNOWN: 'Unknown',
};

function Metric({
  label, value, detail, points, color, icon, onClick,
}: {
  label: string; value: string; detail: string; points: number[]; color: string; icon: ReactNode; onClick?: () => void;
}) {
  const maximum = Math.max(1, ...points);
  const content = (
    <>
      <div className="dash-metric-label"><span className="dash-metric-icon" style={{ color }}>{icon}</span>{label}</div>
      <div className="dash-metric-value">{value}</div>
      <div className="dash-metric-detail">{detail}</div>
      {points.length > 1 && (
        <div className="dash-spark" aria-hidden="true" style={{ color }}>
          {points.map((point, index) => (
            <span key={index} style={{ height: `${point > 0 ? Math.max(13, 100 * point / maximum) : 0}%` }} />
          ))}
        </div>
      )}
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
  const [comparePeriods, setComparePeriods] = useState(false);
  const [live, setLive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [simRunning, setSimRunning] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [activeCallId, setActiveCallId] = useState<number | null>(null);
  const lastRequest = useRef('');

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

    async function fetchSnapshot(initial: boolean) {
      if (initial) {
        setLoading(true);
        setError('');
      }
      try {
        if (initial || !document.hidden) {
          const result = await apiFetch<DashboardData>(`/api/v1/dashboard/summary?${params}`, { signal: request.signal });
          if (!request.signal.aborted) {
            lastRequest.current = requestKey;
            setSnapshot({ scope, data: result });
            onAlertCount?.(result.openAlerts);
            setError('');
          }
        }
      } catch (err) {
        if (!request.signal.aborted) {
          lastRequest.current = requestKey;
          setError(err instanceof Error ? err.message : 'Unable to load dashboard metrics.');
        }
      } finally {
        if (!request.signal.aborted) {
          if (initial) setLoading(false);
          if (live) timer = setTimeout(() => void fetchSnapshot(false), 15000);
        }
      }
    }

    void fetchSnapshot(true);
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [dateWindow, siteFilter, scope, live, refreshCount, onAlertCount]);

  async function simulate(fragmented: boolean) {
    setSimRunning(true);
    setNotice('');
    try {
      const result = await apiFetch<{ sentCount: number; activeSockets: number }>('/api/v1/simulator/burst', {
        method: 'POST', body: JSON.stringify({ fragmented }),
      });
      setNotice(result.activeSockets
        ? `Sent ${result.sentCount} sample records to ${result.activeSockets} collector connection(s).`
        : 'The simulator has no connected collectors.');
      setTimeout(() => { refresh(); void onAlertsChanged?.(); }, 400);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'The sample burst failed.');
    } finally {
      setSimRunning(false);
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
  const accent = getAccentHex(accentHue, darkMode);
  const accentRgb = (() => {
    const clean = accent.replace('#', '');
    if (clean.length !== 6) return '136, 19, 55';
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? '136, 19, 55' : `${r}, ${g}, ${b}`;
  })();
  const directionColors = [
    accent,
    darkMode ? '#a5b4fc' : '#4f46e5',
    darkMode ? '#5eead4' : '#0f766e',
    darkMode ? '#94a3b8' : '#64748b',
  ];
  const palette = [accent, darkMode ? '#a5b4fc' : '#4f46e5', darkMode ? '#5eead4' : '#0f766e', darkMode ? '#fbbf24' : '#b45309', '#6ea9e9', '#ec83c7'];
  const axisColor = darkMode ? '#b5a3b0' : '#645361';
  const axisLine = darkMode ? 'rgba(255, 255, 255, 0.12)' : 'rgba(30, 18, 28, 0.10)';

  const trend = data ? getDashboardTrend(data, granularity) : null;
  const series = trend?.points ?? [];
  const interval = trend?.interval ?? granularity;
  const maxDestination = (data?.byDestination ?? []).reduce((max, row) => Math.max(max, row.subscriberChargeCentavos), 1);
  const maxDepartment = (data?.byDepartment ?? []).reduce((max, row) => Math.max(max, row.chargeCentavos), 1);
  const chartOption = {
    color: directionColors,
    animationDurationUpdate: 240,
    tooltip: {
      trigger: 'axis',
      backgroundColor: darkMode ? 'rgba(24, 14, 21, 0.94)' : 'rgba(255, 255, 255, 0.96)',
      borderColor: darkMode ? 'rgba(255, 255, 255, 0.14)' : 'rgba(30, 18, 28, 0.12)',
      textStyle: { color: darkMode ? '#f8f4f7' : '#1a1019', fontSize: 12 },
      valueFormatter: (value: number) => dimension === 'spend' ? formatPhp(value) : value.toLocaleString(),
    },
    grid: { top: 18, right: 14, bottom: 28, left: dimension === 'spend' ? 74 : 40 },
    xAxis: {
      type: 'category',
      data: series.map((point) => point.label),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: axisLine } },
      axisLabel: {
        color: axisColor, fontSize: 10.5, hideOverlap: true,
        formatter: (value: string) => interval === 'day' ? value.slice(5).replace('-', '/') : value,
      },
    },
    yAxis: {
      type: 'value', minInterval: dimension === 'traffic' ? 1 : undefined, splitNumber: 4,
      axisLabel: { color: axisColor, fontSize: 10.5, formatter: (value: number) => dimension === 'spend' ? formatPhp(value) : String(value) },
      splitLine: { lineStyle: { color: axisLine, type: 'dashed' } },
    },
    series: dimension === 'traffic'
      ? (['outbound', 'inbound', 'internal', 'other'] as const).map((direction, index) => ({
          name: directionLabels[direction.toUpperCase()], type: 'bar', stack: 'calls', barMaxWidth: 18,
          itemStyle: { color: directionColors[index], borderRadius: [4, 4, 0, 0] },
          data: series.map((row) => direction === 'other' ? Math.max(0, row.calls - row.outbound - row.inbound - row.internal) : row[direction]),
        }))
      : [
          { name: 'Internal charges', type: 'line', smooth: 0.35, showSymbol: series.filter((row) => row.charge !== 0).length <= 3,
            itemStyle: { color: accent }, lineStyle: { width: 2.8 },
            areaStyle: {
              color: {
                type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
                colorStops: [
                  { offset: 0, color: `rgba(${accentRgb}, ${darkMode ? 0.28 : 0.22})` },
                  { offset: 1, color: `rgba(${accentRgb}, 0.01)` },
                ],
              },
            },
            data: series.map((row) => row.charge) },
          { name: 'Carrier cost', type: 'line', smooth: 0.35, showSymbol: series.filter((row) => row.baseCostCentavos !== 0).length <= 3,
            itemStyle: { color: directionColors[1] }, lineStyle: { width: 2, type: 'dashed' },
            data: series.map((row) => row.baseCostCentavos) },
        ],
  };

  const directions = data ? [
    { id: 'OUTBOUND', count: data.kpis.outboundCalls },
    { id: 'INBOUND', count: data.kpis.inboundCalls },
    { id: 'INTERNAL', count: data.kpis.internalCalls },
    { id: 'OTHER', count: Math.max(0, data.kpis.totalCalls - data.kpis.outboundCalls - data.kpis.inboundCalls - data.kpis.internalCalls) },
  ].map((direction, index) => ({ ...direction, color: directionColors[index], label: directionLabels[direction.id] })) : [];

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
            {live ? <span className={`dash-live-dot ${error ? 'dash-live-error' : ''}`} /> : <Pause size={13} />}
            {live ? 'Live' : 'Paused'}
          </button>
          <button type="button" className="dash-action dash-icon-action" disabled={loading}
            aria-label="Refresh dashboard" title="Refresh dashboard" onClick={refresh}><RefreshCw size={15} /></button>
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

      {!data && !error && <div className="dash-panel"><Empty>Loading call activity…</Empty></div>}

      {data && (
        <>
          <div className="dash-metrics">
            <Metric label="Correlated calls" value={data.kpis.totalCalls.toLocaleString()} detail="View call records"
              color={accent} icon={<PhoneCall size={16} />} points={series.slice(-16).map((row) => row.calls)} onClick={() => calls()} />
            <Metric label="Internal charges" value={formatPhp(data.kpis.subscriberChargeCentavos)}
              detail={`${formatPhp(data.kpis.taxCentavos)} VAT recorded`} color={directionColors[1]}
              icon={<Wallet size={16} />} points={series.slice(-16).map((row) => row.charge)} />
            <Metric label="Carrier cost" value={formatPhp(data.kpis.baseCostCentavos)}
              detail={`${formatPhp(data.kpis.subscriberChargeCentavos - data.kpis.baseCostCentavos)} billing margin`}
              color={directionColors[2]} icon={<CircleDollarSign size={16} />}
              points={series.slice(-16).map((row) => row.baseCostCentavos)} />
            <Metric label="Unanswered calls" value={data.kpis.noAnswerCalls.toLocaleString()}
              detail={data.kpis.totalCalls ? `${(100 * data.kpis.noAnswerCalls / data.kpis.totalCalls).toFixed(1)}% of calls` : 'No calls in range'}
              color={darkMode ? '#f5bd78' : '#99600f'} icon={<PhoneMissed size={16} />}
              points={series.slice(-16).map((row) => row.noAnswerCalls)} onClick={() => calls({ outcome: 'UNANSWERED' })} />
          </div>

          {comparePeriods && <PeriodComparison filters={comparisonFilters} refreshKey={refreshCount} />}

          <div className="dash-grid dash-grid-primary">
            <section className="dash-panel dash-traffic">
              <PanelHeading title={dimension === 'traffic' ? 'Call traffic' : 'Spend over time'}
                subtitle={interval === 'hour' ? 'By hour of day' : `By ${interval}`}>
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
              <div className="dash-legend" aria-label="Chart legend">
                {(dimension === 'traffic'
                  ? directions.filter((direction) => direction.id !== 'OTHER' || direction.count > 0)
                  : [{ id: 'charges', label: 'Internal charges', color: accent }, { id: 'carrier', label: 'Carrier cost', color: directionColors[1] }]
                ).map(({ id, label, color }) => <span key={id}><i style={{ background: color }} />{label}</span>)}
              </div>
              {data.kpis.totalCalls > 0
                ? <EChartPanel option={chartOption} height={238} dark={darkMode}
                    label={`${dimension === 'traffic' ? 'Call activity' : 'Internal charges and carrier cost'} grouped by ${interval}`} />
                : <div className="dash-chart-empty"><Empty>No calls in this period.</Empty></div>}
            </section>

            <section className="dash-panel dash-direction">
              <PanelHeading title="Direction mix" subtitle="Share of correlated calls" />
              <div className="dash-donut">
                {data.kpis.totalCalls > 0 && (
                  <EChartPanel dark={darkMode} height={170} label="Distribution of calls by direction" option={{
                    color: directionColors,
                    tooltip: {
                      trigger: 'item',
                      backgroundColor: darkMode ? 'rgba(24, 14, 21, 0.94)' : 'rgba(255, 255, 255, 0.96)',
                      borderColor: darkMode ? 'rgba(255, 255, 255, 0.14)' : 'rgba(30, 18, 28, 0.12)',
                      textStyle: { color: darkMode ? '#f8f4f7' : '#1a1019', fontSize: 12 },
                    },
                    series: [{ type: 'pie', radius: ['68%', '88%'], startAngle: 90, padAngle: 2, label: { show: false },
                      itemStyle: { borderRadius: 6 },
                      data: directions.filter((item) => item.count > 0).map((item) => ({ name: item.label, value: item.count })) }],
                  }} />
                )}
                <div className="dash-donut-value"><strong>{data.kpis.totalCalls.toLocaleString()}</strong><span>Calls</span></div>
              </div>
              <div className="dash-mix-list">
                {directions.filter((item) => item.id !== 'OTHER' || item.count > 0).map((item) => (
                  <button key={item.id} type="button" disabled={item.id === 'OTHER'} onClick={() => calls({ direction: item.id })}>
                    <span><i style={{ background: item.color }} />{item.label}</span>
                    <span>{item.count.toLocaleString()} <small>{data.kpis.totalCalls ? Math.round(item.count * 100 / data.kpis.totalCalls) : 0}%</small></span>
                  </button>
                ))}
              </div>
            </section>

            <section className="dash-panel dash-health">
              <PanelHeading title="Collector health" subtitle="Current connection state">
                <button className="dash-link" onClick={() => onNavigate('pbx')} type="button">PBX systems <ArrowUpRight size={13} /></button>
              </PanelHeading>
              <div className="dash-health-total">
                <Network size={19} aria-hidden="true" />
                <strong>{data.controllers.filter((controller) => controller.status === 'connected').length}<small> / {data.controllers.length}</small></strong>
                <span>Connected</span>
              </div>
              {!data.controllers.length && <Empty>No collectors configured for this site.</Empty>}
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
              <div className="dash-health-actions">
                {onOpenQuarantine && <button type="button" onClick={onOpenQuarantine}>{data.openQuarantine} quarantined</button>}
                <button type="button" onClick={() => onNavigate('alerts')}>{data.openAlerts} open alerts</button>
                <button type="button" onClick={() => calls({ billingStatus: 'UNRATED' })}>{data.kpis.unratedCalls} unrated</button>
              </div>
            </section>

            <section className="dash-panel dash-destination">
              <PanelHeading title="Charges by destination" />
              {data.byDestination.length === 0 && <Empty>No destination activity in this period.</Empty>}
              <div className="dash-rank-list">
                {data.byDestination.map((item, index) => (
                  <button key={item.name} type="button" className="dash-rank-row"
                    onClick={() => calls({ destinationType: item.name })}>
                    <span>{destinationLabels[item.name] ?? item.name}</span><strong>{formatPhp(item.subscriberChargeCentavos)}</strong>
                    <span className="dash-meter" aria-hidden="true"><i style={{
                      background: palette[index % palette.length],
                      width: `${Math.max(0, 100 * item.subscriberChargeCentavos / maxDestination)}%`,
                    }} /></span>
                  </button>
                ))}
              </div>
            </section>

            <section className="dash-panel dash-departments">
              <PanelHeading title="Department spend">
                <button type="button" className="dash-link" onClick={() => onNavigate('accounting')}>Accounting <ArrowUpRight size={13} /></button>
              </PanelHeading>
              {data.byDepartment.length === 0 && <Empty>No department activity in this period.</Empty>}
              <div className="dash-rank-list">
                {data.byDepartment.map((item) => (
                  <button key={item.id ?? 'unassigned'} type="button" className="dash-rank-row" onClick={() => calls({ departmentId: item.id ?? 'unassigned' })}>
                    <span className="flex items-center gap-2"><Building2 size={13} aria-hidden="true" />{item.name}</span>
                    <strong>{formatPhp(item.chargeCentavos)}</strong>
                    <span className="dash-meter" aria-hidden="true"><i style={{
                      background: accent,
                      width: `${Math.max(0, 100 * item.chargeCentavos / maxDepartment)}%`,
                    }} /></span>
                  </button>
                ))}
              </div>
            </section>

            <section className="dash-panel dash-activity">
              <PanelHeading title="Recent call activity">
                <button className="dash-link" onClick={() => calls()} type="button">Call records <ArrowUpRight size={13} /></button>
              </PanelHeading>
              {data.recentCalls.length === 0 && <Empty>No calls in this period.</Empty>}
              <ul className="dash-event-list">
                {data.recentCalls.map((call) => (
                  <li key={call.id}>
                    <button type="button" onClick={() => setActiveCallId(call.id)} aria-label={`Open call #${call.id}`}>
                      <span className="dash-event-icon">
                        {call.direction === 'INBOUND' ? <ArrowDownLeft size={15} /> : call.direction === 'OUTBOUND' ? <ArrowUpRight size={15} /> : <ArrowRight size={15} />}
                      </span>
                      <span className="min-w-0">
                        <strong className="block truncate">{call.callingParty} → {call.calledParty}</strong>
                        <small>{formatTimestamp(call.startedAt)} · {call.outcome.toLowerCase().replaceAll('_', ' ')}</small>
                      </span>
                      <strong className="dash-event-charge">{formatPhp(call.chargeCentavos)}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <div className="dash-grid dash-grid-tables">
            <section className="dash-panel">
              <PanelHeading title="Top extensions"><button className="dash-link" onClick={() => calls()} type="button">Call records <ArrowUpRight size={13} /></button></PanelHeading>
              {!data.topExtensions.length ? <Empty>No extension activity in this period.</Empty> : (
                <div className="dash-table-wrap">
                  <table className="dash-table">
                    <thead><tr><th>Extension / owner</th><th>Calls</th><th>Talk time</th><th>Charge</th></tr></thead>
                    <tbody>{data.topExtensions.map((item) => <tr key={JSON.stringify([item.pbxId, item.extension, item.employeeId])}>
                      <td>
                        <button className="dash-link" type="button" onClick={() => calls({
                          pbxId: item.pbxId,
                          employeeId: item.employeeId ?? 'unassigned',
                          extensionNumber: item.extension ?? '',
                          scopeLabel: `${item.extension ?? 'System'} · ${item.employeeName} · ${item.pbxName}`,
                        })}>{item.extension ?? 'System'}</button>
                        <small>{item.employeeName} · {item.pbxName}</small>
                      </td>
                      <td>{item.calls}</td><td>{formatDuration(item.durationSec)}</td><td>{formatPhp(item.chargeCentavos)}</td>
                    </tr>)}</tbody>
                  </table>
                </div>
              )}
            </section>
            <section className="dash-panel">
              <PanelHeading title="Trunk group usage">
                <button className="dash-link" onClick={() => onNavigate('organization')} type="button">Trunk mapping <ArrowUpRight size={13} /></button>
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
            <span><Clock3 size={14} aria-hidden="true" /> Average duration {formatDuration(data.kpis.totalCalls
              ? Math.round(data.kpis.totalDurationSec / data.kpis.totalCalls) : 0)}</span>
            {data.simulator.listening && ['Super Administrator', 'System Administrator'].includes(userRole ?? '') && (
              <div>
                <button type="button" className="dash-action" disabled={simRunning} onClick={() => void simulate(false)}><Play size={13} /> Sample burst</button>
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
