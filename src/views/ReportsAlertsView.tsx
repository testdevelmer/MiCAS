import { WorkspaceFeedback } from '../components/ui/WorkspaceFeedback.tsx';
import { departmentLabel, type DepartmentOption } from '../lib/departmentLabel.ts';
import { useClipboardFeedback } from '../lib/useClipboardFeedback.ts';
import { useUnsavedChanges } from '../lib/unsavedChanges.tsx';
import { Tabs, tabPanelProps } from '../components/ui/Tabs.tsx';
import { phpToCentavos } from '../lib/money.ts';
import { fixedReportGrouping, isNumericReportColumn } from '../lib/report-columns.ts';
import { ReportSummaryCharts } from '../components/charts/ReportSummaryCharts.tsx';
import type { ReportDatasetResult as ReportPreviewData, ReportDrillFilter, ReportViewMode, ReconciliationTotals } from '../server/reports.ts';
import { escapeCsvCell } from '../lib/csv.ts';
import { PeriodComparison } from '../components/PeriodComparison.tsx';
import { Check, ChevronDown, Columns3, Copy, Download, ExternalLink, FileSpreadsheet, FileText, GitCompareArrows, RefreshCw, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CallDetailDrawer } from '../components/CallDetailDrawer.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import {
  HorizontalAttributionChart,
  SegmentedDonutBreakdown,
} from '../components/charts/TelemetryCharts.tsx';
import { ApiError, apiDownload, apiFetch, formatDuration, formatPhp, newRequestKey } from '../lib/api.ts';
import { formatServerTime } from '../lib/date.ts';
import { destinationColor, getChartTheme, useDocumentTheme } from '../lib/chart-theme.ts';
import { isDepartmentScopedRole } from '../lib/permissions.ts';
import { ReportCallsTable, type ReportCall } from '../components/ReportCallsTable.tsx';
import type { CallFilterPreset, ReportSettings, SavedReport, UserRole } from '../types/smdr.ts';
import { ReportSchedulesPanel, type ReportSchedule } from '../components/ReportSchedulesPanel.tsx';
import { DeliveryLogPanel } from '../components/DeliveryLogPanel.tsx';
import { NotificationSettingsPanel } from '../components/NotificationSettingsPanel.tsx';

interface ReportItem {
  id: string;
  name: string;
  priority: 'P0' | 'P1' | 'P2';
  tierLabel?: 'Core' | 'Standard' | 'Advanced';
  category: string;
  defaultGroup?: string;
  description: string;
}

interface ReportGroupOption {
  id: string;
  label: string;
}

interface ReportSiteOption {
  id: number;
  name: string;
  site_code: string;
}

interface ExportRequest {
  label: string;
  body: string;
}

interface ExportFile {
  jobId: number;
  fileName: string;
}

interface ReportJob {
  id: number;
  report_type: string;
  format: string;
  file_name: string | null;
  file_available: boolean;
  row_count: number;
  generated_by: string;
  created_at: string;
}

interface AlertRule {
  id: number;
  name: string;
  rule_type: string;
  threshold_value: number;
  severity: string;
  enabled: number;
  description: string;
  matchingCount?: number;
  sampleTarget?: string | null;
}

interface AlertEvent {
  logical_call_id: number | null;
  id: number;
  pbx_name: string | null;
  severity: string;
  title: string;
  details: string;
  acknowledged: number;
  acknowledged_by: string | null;
  created_at: string;
}

interface DepartmentSpend {
  departmentId: number;
  departmentName: string;
  division: string;
  callCount: number;
  baseCostCentavos: number;
  subscriberChargeCentavos: number;
}

export interface ReportsAlertsViewProps {
  mode: 'reports' | 'alerts';
  siteFilter: string;
  userRole?: UserRole;
  routeTab?: string;
  onRouteTabChange?: (tab: string) => void;
  openFeedRequest?: number;
  onAlertCount?: (count: number) => void;
  onNavigateCalls?: (preset: CallFilterPreset) => void;
}

function ruleUnitLabel(ruleType: string): 'PHP' | 'Minutes' | 'Calls' | null {
  if (ruleType === 'high_cost_centavos' || ruleType === 'dept_spend_limit') return 'PHP';
  if (ruleType === 'long_duration_sec') return 'Minutes';
  if (ruleType === 'repeated_destination') return 'Calls';
  return null;
}

function ruleToDisplayThreshold(rule: AlertRule): string {
  if (rule.rule_type === 'high_cost_centavos' || rule.rule_type === 'dept_spend_limit') {
    const php = rule.threshold_value / 100;
    return Number.isInteger(php) ? String(php) : php.toFixed(2);
  }
  if (rule.rule_type === 'long_duration_sec') {
    return String(Number((rule.threshold_value / 60).toFixed(4)));
  }
  if (rule.rule_type === 'repeated_destination') {
    return String(Math.max(2, rule.threshold_value));
  }
  return String(rule.threshold_value);
}

function displayToRawThreshold(rule: AlertRule, rawInput: string): number | null {
  const num = Number(rawInput);
  if (!Number.isFinite(num) || num <= 0 || num > 100000000) return null;
  if (rule.rule_type === 'high_cost_centavos' || rule.rule_type === 'dept_spend_limit') {
    return /^\d*(?:\.\d{1,2})?$/.test(rawInput.trim()) && num <= 1000000 ? phpToCentavos(num) : null;
  }
  if (rule.rule_type === 'long_duration_sec') {
    const seconds = Math.round(num * 60);
    return seconds >= 1 && seconds <= 100000000 ? seconds : null;
  }
  if (rule.rule_type === 'repeated_destination') {
    return Number.isInteger(num) && num >= 2 ? num : null;
  }
  return Math.round(num);
}

function getCallPresetForAlertRule(rule: AlertRule): CallFilterPreset {
  if (rule.rule_type === 'high_cost_centavos') {
    return { minSubtotal: rule.threshold_value };
  }
  if (rule.rule_type === 'long_duration_sec') {
    return { minDur: rule.threshold_value };
  }
  if (rule.rule_type === 'idd_call') {
    return { destinationType: 'IDD' };
  }
  if (rule.rule_type === 'after_hours') {
    return { direction: 'OUTBOUND', afterHours: true };
  }
  if (rule.rule_type === 'repeated_destination') {
    return { repeatMin: Math.max(2, rule.threshold_value) };
  }
  if (rule.rule_type === 'unrated_call') {
    return { billingStatus: 'UNRATED', direction: 'OUTBOUND', outcome: 'ANSWERED' };
  }
  return {};
}

// Keep a useful label width in narrow tables and pin it only when the other
// columns still have room to scroll alongside it.
const firstColumn = '@min-[480px]:sticky left-0 min-w-32 max-w-[clamp(8rem,42cqw,24rem)] whitespace-normal! [overflow-wrap:break-word] border-r border-[var(--glass-line)] shadow-[4px_0_8px_-4px_rgba(15,23,42,0.12)]';

export function ReportsAlertsView({
  mode,
  siteFilter,
  userRole,
  routeTab,
  onRouteTabChange,
  openFeedRequest = 0,
  onAlertCount,
  onNavigateCalls,
}: ReportsAlertsViewProps) {
  const canAckAlerts =
    !userRole ||
    ['Super Administrator', 'System Administrator', 'Billing Administrator', 'Department Manager', 'Supervisor'].includes(
      userRole
    );
  const canManageSchedules =
    !userRole || ['Super Administrator', 'System Administrator', 'Billing Administrator'].includes(userRole);
  const canViewDeliveries =
    !userRole || ['Super Administrator', 'System Administrator', 'Billing Administrator', 'Auditor'].includes(userRole);
  const [deliveryRefreshKey, setDeliveryRefreshKey] = useState(0);
  const docTheme = useDocumentTheme();
  const chartTheme = useMemo(() => getChartTheme(docTheme.dark, docTheme.accentHue), [docTheme]);

  // Reports state
  const [catalog, setCatalog] = useState<ReportItem[]>([]);
  const [groupOptions, setGroupOptions] = useState<ReportGroupOption[]>([]);
  const [reportSites, setReportSites] = useState<ReportSiteOption[]>([]);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [jobs, setJobs] = useState<ReportJob[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [savedError, setSavedError] = useState('');
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [tierFilter, setTierFilter] = useState<'ALL' | 'P0' | 'P1' | 'P2'>('ALL');
  const [selectedReport, setSelectedReport] = useState('department_summary');
  const [groupBy, setGroupBy] = useState('dept');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [directionFilter, setDirectionFilter] = useState('');
  const [destinationFilter, setDestinationFilter] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const [viewMode, setViewMode] = useState<ReportViewMode>('standard');
  const [trunkFilter, setTrunkFilter] = useState('');
  const [previewVersion, setPreviewVersion] = useState(0);
  const [rowLimit, setRowLimit] = useState(100);
  const [savedReports, setSavedReports] = useState<SavedReport[]>([]);
  const availableReports = savedError ? [] : savedReports.filter(report => !report.unavailable);
  const [savedName, setSavedName] = useState('');
  const [savingReport, setSavingReport] = useState(false);
  const [savedReportId, setSavedReportId] = useState<number | null>(null);
  const [savedSite, setSavedSite] = useState<{ id?: number; global: string } | null>(null);
  const [chosenColumns, setChosenColumns] = useState<string[] | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [comparePeriods, setComparePeriods] = useState(false);
  const [generating, setGenerating] = useState<string>();
  const [unconfirmedExport, setUnconfirmedExport] = useState<ExportRequest>();
  const [downloading, setDownloading] = useState<number>();
  const [downloadFailure, setDownloadFailure] = useState<{ file: ExportFile; message: string; archive: boolean }>();
  const exporting = generating !== undefined || downloading !== undefined;
  const exportDisabled = exporting || !!unconfirmedExport;
  const [drillFilter, setDrillFilter] = useState<ReportDrillFilter | null>(null);
  const [drillTitle, setDrillTitle] = useState('');
  const [drillTrunkLabel, setDrillTrunkLabel] = useState('');
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillPage, setDrillPage] = useState(1);
  const [drillError, setDrillError] = useState('');
  const [drillData, setDrillData] = useState<{
    items: ReportCall[];
    total: number;
    page: number;
    limit: number;
    totals: ReconciliationTotals;
  } | null>(null);
  const [selectedDrillCallId, setSelectedDrillCallId] = useState<number | null>(null);
  // Alerts state
  type AlertTabId = 'feed' | 'rules' | 'delivery';
  const resolveAlertTab = (raw?: string): AlertTabId => {
    if (raw === 'rules') return 'rules';
    if (raw === 'delivery' && canViewDeliveries) return 'delivery';
    return 'feed';
  };
  const [alertTab, setAlertTabState] = useState<AlertTabId>(() => resolveAlertTab(routeTab));
  useEffect(() => {
    if (mode !== 'alerts') return;
    setAlertTabState(resolveAlertTab(routeTab));
  }, [mode, routeTab, canViewDeliveries]);
  const setAlertTab = (next: AlertTabId) => {
    if (mode === 'alerts' && onRouteTabChange) {
      onRouteTabChange(next);
    } else {
      setAlertTabState(next);
    }
  };
  const includeRules = alertTab === 'rules';
  const deliveryOnly = alertTab === 'delivery';
  const [feedVisited, setFeedVisited] = useState(false);
  const [openAlertCount, setOpenAlertCount] = useState<number>();
  const focusAfterAck = useRef<number | null>(null);
  useEffect(() => {
    if (mode === 'alerts' && alertTab === 'feed') setFeedVisited(true);
  }, [mode, alertTab]);
  const [alertFilter, setAlertFilter] = useState<'all' | 'open' | 'ack'>(openFeedRequest ? 'open' : 'all');
  const [feedRequest, setFeedRequest] = useState<{ page: number; throughId?: number; expectedRevision?: string }>({ page: 1 });
  const retryAlerts = useRef<HTMLButtonElement>(null);
  const handledBell = useRef(0);
  const [loadingAlerts, setLoadingAlerts] = useState(true);
  const [alertLoadError, setAlertLoadError] = useState('');
  const alertRequest = useRef(0);
  const alertFeedRef = useRef<HTMLDivElement>(null);
  const [ruleDrafts, setRuleDrafts] = useState<Record<number, { value: string; original: number }>>({});
  const [savingRuleId, setSavingRuleId] = useState<number | null>(null);
  const [ackingAlertId, setAckingAlertId] = useState<number | null>(null);
  const [ackingAll, setAckingAll] = useState(false);
  const [confirmAckAll, setConfirmAckAll] = useState<{ count: number; throughId: number; revision: string; scopeLabel: string } | null>(null);
  const [confirmDeleteReport, setConfirmDeleteReport] = useState<{ id: number; name: string } | null>(null);
  const [deletingReport, setDeletingReport] = useState(false);
  const [alerts, setAlerts] = useState<{
    rules: AlertRule[];
    events: AlertEvent[];
    openAlerts?: number;
    pagination?: { page: number; pages: number; total: number; open: number; newOpen: number; throughId: number | null; revision: string };
    departmentSpend?: DepartmentSpend[];
  }>({
    rules: [],
    events: [],
  });

  useUnsavedChanges(mode === 'alerts' && Object.keys(ruleDrafts).length > 0, 'alert-rule-drafts');

  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const catalogSectionRef = useRef<HTMLElement | null>(null);
  const catalogRequest = useRef<AbortController | null>(null);
  const reportsActive = useRef(false);
  const drillRequestRef = useRef(0);
  const drillAbortRef = useRef<AbortController | null>(null);
  const [catalogHeight, setCatalogHeight] = useState<number | null>(null);

  useEffect(() => {
    return () => {
      drillRequestRef.current++;
      drillAbortRef.current?.abort();
      drillAbortRef.current = null;
    };
  }, []);

  const numericSiteId = siteFilter !== 'all' ? Number(siteFilter) : undefined;
  const siteOverride = savedSite?.global === siteFilter ? savedSite : null;
  const reportSiteId = siteOverride ? siteOverride.id : numericSiteId;
  const filters: ReportSettings = {
    siteId: reportSiteId, groupBy: groupBy || undefined, viewMode,
    startDate: startDate || undefined, endDate: endDate || undefined,
    departmentId: departmentFilter === 'unassigned' ? 'unassigned' : departmentFilter ? Number(departmentFilter) : undefined,
    direction: directionFilter || undefined, destinationType: destinationFilter || undefined,
    search: searchFilter.trim() || undefined, trunkKey: trunkFilter || undefined,
  };
  // Keep results tied to the exact run. An obsolete response must never
  // provide the rows or columns for a different preview, export or schedule.
  const body = JSON.stringify({ reportType: selectedReport, ...filters });
  const request = useMemo(() => ({ body, previewVersion }), [body, previewVersion]);
  const [result, setResult] = useState<{ request: typeof request; data?: ReportPreviewData; error?: string }>();
  const rawPreview = result?.request === request ? result.data : undefined;
  const invalidColumns = rawPreview && chosenColumns && (
    chosenColumns.some(column => !rawPreview.columns.includes(column)) ||
    new Set(chosenColumns).size !== chosenColumns.length
  );
  const previewError = invalidColumns ? 'Some saved columns are unavailable. Reset the columns to continue.'
    : result?.request === request ? result.error : undefined;
  const runningReport = !rawPreview && !previewError;
  const refreshPreview = () => setPreviewVersion(version => version + 1);
  const availableColumns = rawPreview?.columns ?? [];
  const selectColumns = invalidColumns ? undefined : chosenColumns ?? undefined;
  const hasColumns = !invalidColumns && availableColumns.length > 0;
  const visibleColumns = selectColumns ?? availableColumns;
  const indices = selectColumns?.map((column) => availableColumns.indexOf(column));
  const preview = invalidColumns ? undefined : rawPreview && indices && selectColumns ? {
    ...rawPreview, columns: selectColumns,
    rows: rawPreview.rows.map((row) => indices.map((index) => row[index])),
    footer: rawPreview.footer ? indices.map((index) => rawPreview.footer![index]) : null,
  } : rawPreview;
  const currentReportSettings: ReportSettings = { ...filters, columns: selectColumns };

  function savedSettings(report: SavedReport) {
    const { groupBy, viewMode, destinationType, search } = report.filters;
    return {
      ...report.filters,
      groupBy: groupBy ?? catalog.find(item => item.id === report.reportType)?.defaultGroup ?? 'dept',
      viewMode: viewMode ?? 'standard',
      destinationType: destinationType === 'PRIVATE_NETWORK' ? 'PRIVATE_TRUNK' : destinationType,
      search: search?.trim() || undefined,
    };
  }

  // Compare the controls, including stale columns that still need a reset.
  // A modified preset can then be reopened directly from the picker.
  const selectedPreset = availableReports.find(report => report.id === savedReportId && report.reportType === selectedReport);
  const presetSettings = selectedPreset && savedSettings(selectedPreset);
  const activeSavedReport = selectedPreset && presetSettings &&
    (Object.keys(filters) as Array<keyof ReportSettings>).every(key => filters[key] === presetSettings[key]) &&
    JSON.stringify(chosenColumns) === JSON.stringify(presetSettings.columns ?? null)
    ? selectedPreset.id : null;

  useLayoutEffect(() => {
    if (mode !== 'reports') {
      setCatalogHeight(null);
      return;
    }

    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const el = catalogSectionRef.current;
      if (!el || window.innerWidth < 1024) {
        setCatalogHeight((prev) => (prev === null ? prev : null));
        return;
      }
      const sidebarEl = document.querySelector<HTMLElement>('[data-app-sidebar="desktop"]');
      const targetBottom = sidebarEl
        ? sidebarEl.getBoundingClientRect().bottom
        : window.innerHeight - 12;
      const gridEl = el.parentElement ?? el;
      const naturalTop = gridEl.getBoundingClientRect().top + window.scrollY;
      const nextHeight = Math.max(320, Math.floor(targetBottom - naturalTop));
      setCatalogHeight((prev) => (prev !== null && Math.abs(prev - nextHeight) < 1 ? prev : nextHeight));
    };

    const scheduleMeasure = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(measure);
    };

    measure();

    const ro = new ResizeObserver(scheduleMeasure);
    ro.observe(document.documentElement);
    const sidebarEl = document.querySelector<HTMLElement>('[data-app-sidebar="desktop"]');
    if (sidebarEl) ro.observe(sidebarEl);
    if (catalogSectionRef.current?.parentElement?.parentElement) {
      ro.observe(catalogSectionRef.current.parentElement.parentElement);
    }

    window.addEventListener('resize', scheduleMeasure);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [mode, notice, errorMsg]);

  async function loadReports() {
    if (!reportsActive.current) return;
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    const { signal } = controller;
    setCatalogLoading(true);
    // A saved-template outage must not withhold jobs or schedule updates.
    const catalogRead = apiFetch<{
      catalog: ReportItem[];
      groupOptions?: ReportGroupOption[];
      sites?: ReportSiteOption[];
      departments?: DepartmentOption[];
      jobs: ReportJob[];
      schedules?: ReportSchedule[];
    }>('/api/v1/reports/catalog', { signal }).then(res => {
      if (signal.aborted) return;
      setCatalogError('');
      setCatalog(res.catalog);
      setGroupOptions(res.groupOptions ?? []);
      setReportSites(res.sites ?? []);
      setDepartments(res.departments ?? []);
      setJobs(res.jobs);
      setSchedules(res.schedules ?? []);
    }).catch(err => {
      if (!signal.aborted) setCatalogError(err instanceof Error ? err.message : 'Unable to load report catalog.');
    }).finally(() => {
      if (!signal.aborted) setCatalogLoading(false);
    });
    const savedRead = apiFetch<{ reports: SavedReport[] }>('/api/v1/reports/saved', { signal }).then(saved => {
      if (signal.aborted) return;
      setSavedReports(saved.reports);
      setSavedError('');
    }).catch(err => {
      if (!signal.aborted) setSavedError(err instanceof Error ? err.message : 'Unable to load saved reports.');
    });
    await Promise.all([catalogRead, savedRead]);
  }

  useEffect(() => {
    if (mode !== 'reports') return;
    setRowLimit(100);
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const data = await apiFetch<ReportPreviewData>('/api/v1/reports/preview', {
          method: 'POST', body: request.body, signal,
        });
        if (!signal.aborted) setResult({ request, data });
      } catch (err) {
        if (!signal.aborted) setResult({ request, error: err instanceof Error ? err.message : 'Unable to run report preview' });
      }
    }, filters.search ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [mode, request, filters.search]);

  function closeDrilldown() {
    drillRequestRef.current++;
    drillAbortRef.current?.abort();
    drillAbortRef.current = null;
    setDrillLoading(false);
    setDrillFilter(null);
  }

  async function openReconciliationDrilldown(filter: ReportDrillFilter, title: string, trunkLabel = '', page = 1) {
    drillAbortRef.current?.abort();
    const controller = new AbortController();
    drillAbortRef.current = controller;
    const requestId = ++drillRequestRef.current;
    setDrillPage(page);
    setDrillFilter(filter);
    setDrillTitle(title);
    setDrillTrunkLabel(trunkLabel);
    setDrillData(null);
    setDrillLoading(true);
    setDrillError('');
    try {
      const res = await apiFetch<{
        items: ReportCall[];
        total: number;
        page: number;
        limit: number;
        totals: ReconciliationTotals;
      }>('/api/v1/reports/drilldown', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          ...filter,
          departmentId: filter.departmentUnassigned ? 'unassigned' : filter.departmentId,
          page,
          limit: 25,
        }),
      });
      if (!controller.signal.aborted && requestId === drillRequestRef.current) setDrillData(res);
    } catch (err) {
      if (!controller.signal.aborted && requestId === drillRequestRef.current) {
        setDrillError(err instanceof Error ? err.message : 'Failed to load reconciliation calls');
      }
    } finally {
      if (drillAbortRef.current === controller) drillAbortRef.current = null;
      if (requestId === drillRequestRef.current) setDrillLoading(false);
    }
  }

  function buildCallPresetFromDrillFilter(filter: ReportDrillFilter, title: string): CallFilterPreset {
    return {
      view: 'calls',
      reportType: filter.reportType,
      startDate: filter.startDate,
      endDate: filter.endDate,
      siteId: filter.siteId,
      pbxId: filter.pbxId,
      departmentId: filter.departmentUnassigned ? 'unassigned' : filter.departmentId,
      direction: filter.direction,
      destinationType: filter.destinationType === 'PRIVATE_NETWORK' ? 'PRIVATE_TRUNK' : filter.destinationType,
      trunkKey: filter.trunkKey,
      primaryTrunkKey: filter.primaryTrunkKey,
      trunkLabel: filter.primaryTrunkKey ? filter.trunkKey : drillTrunkLabel || filter.trunkKey,
      search: filter.search,
      defaultDrawerTab: 'accounting',
      scopeLabel: title,
    };
  }

  function loadAlerts() {
    setFeedRequest({ page: 1 });
  }

  function focusFeed() {
    alertFeedRef.current?.focus({ preventScroll: true });
    alertFeedRef.current?.scrollIntoView({ block: 'start' });
  }

  useLayoutEffect(() => {
    if (!openFeedRequest || handledBell.current === openFeedRequest || alertTab !== 'feed') return;
    handledBell.current = openFeedRequest;
    setAlertFilter('open');
    if (alertRequest.current > 0) loadAlerts();
    focusFeed();
  }, [openFeedRequest, alertTab]);

  function invalidateFeed(message: string) {
    setOpenAlertCount(undefined);
    setAlerts({ rules: [], events: [] });
    setAlertLoadError(message);
  }

  useEffect(() => {
    if (!alertLoadError) return;
    if (document.activeElement === document.body || document.activeElement === alertFeedRef.current) {
      retryAlerts.current?.focus();
    }
  }, [alertLoadError]);

  useEffect(() => {
    if (mode !== 'alerts') return;
    const seq = ++alertRequest.current;
    const controller = new AbortController();
    setLoadingAlerts(true);
    setAlertLoadError('');
    setErrorMsg('');
    const qs = new URLSearchParams();
    if (numericSiteId) qs.set('siteId', String(numericSiteId));
    const fetchAlerts = async () => {
      if (deliveryOnly) {
        const { openAlerts } = await apiFetch<{ openAlerts: number }>(`/api/v1/alerts/count?${qs}`, { signal: controller.signal });
        return { open: openAlerts };
      }
      if (includeRules) {
        qs.set('includeEvents', '0');
      } else {
        qs.set('includeRules', '0');
        qs.set('status', alertFilter);
        qs.set('page', String(feedRequest.page));
        if (feedRequest.throughId && feedRequest.expectedRevision) {
          qs.set('throughId', String(feedRequest.throughId));
          qs.set('expectedRevision', feedRequest.expectedRevision);
        }
      }
      const result = await apiFetch<typeof alerts>(`/api/v1/alerts?${qs}`, { signal: controller.signal });
      const open = result.pagination ? result.pagination.open + result.pagination.newOpen : result.openAlerts;
      return { open, result };
    };
    fetchAlerts().then(({ open, result }) => {
      if (seq !== alertRequest.current || controller.signal.aborted) return;
      setOpenAlertCount(open);
      if (open !== undefined) onAlertCount?.(open);
      if (result) setAlerts(result);
    }).catch(err => {
      if (controller.signal.aborted || seq !== alertRequest.current) return;
      invalidateFeed(err instanceof Error ? err.message : 'Unable to load alerts');
    }).finally(() => {
      if (!controller.signal.aborted && seq === alertRequest.current) setLoadingAlerts(false);
    });
    return () => controller.abort();
  }, [mode, numericSiteId, alertFilter, feedRequest, includeRules, deliveryOnly, onAlertCount]);

  useLayoutEffect(() => {
    const index = focusAfterAck.current;
    if (index === null || loadingAlerts) return;
    focusAfterAck.current = null;
    if (alertTab !== 'feed' || document.activeElement !== document.body) return;
    const feed = alertFeedRef.current;
    const actions = feed?.querySelectorAll<HTMLButtonElement>('[data-ack-alert]');
    const next = actions?.[index] ?? actions?.[index - 1] ?? feed;
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: 'nearest' });
  }, [alerts, alertTab, loadingAlerts]);

  useEffect(() => {
    setNotice('');
    setErrorMsg('');
    if (mode === 'reports') {
      setSavedSite(null);
      setSavedReportId(null);
      reportsActive.current = true;
      void loadReports();
      return () => {
        reportsActive.current = false;
        catalogRequest.current?.abort();
        closeDrilldown();
      };
    } else {
      closeDrilldown();
    }
  }, [mode, siteFilter]);

  async function downloadFile(file: ExportFile, archive: boolean) {
    if (downloading !== undefined) return;
    setDownloading(file.jobId);
    setDownloadFailure(undefined);
    try {
      await apiDownload(`/api/v1/reports/${file.jobId}/download`, file.fileName);
      if (!archive) setNotice(`Downloaded ${file.fileName}.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setJobs(current => current.map(job => job.id === file.jobId ? { ...job, file_available: false } : job));
        const message = 'Export file unavailable. Generate a new export or restore the original file.';
        if (archive) setDownloadFailure({ file, archive, message });
        else setErrorMsg(message);
      } else {
        setDownloadFailure({ file, archive, message: err instanceof Error ? err.message : 'Download failed.' });
      }
    } finally {
      setDownloading(undefined);
    }
  }

  function handleExport(format: 'csv' | 'xlsx' | 'pdf') {
    if (!preview || exportDisabled) return;
    void generateExport({
      label: [preview.title, format.toUpperCase(), currentSiteLabel, dateRangeLabel].join(' · '),
      body: JSON.stringify({ reportType: selectedReport, format, ...currentReportSettings, requestKey: newRequestKey() }),
    });
  }

  async function generateExport(request: ExportRequest) {
    if (exporting) return;
    setGenerating(request.label);
    setUnconfirmedExport(undefined);
    setDownloadFailure(undefined);
    setErrorMsg('');
    setNotice('');
    try {
      const file = await apiFetch<ExportFile>('/api/v1/reports/generate', {
        method: 'POST', body: request.body,
      });
      if (!reportsActive.current) return;
      // Generation committed the job, even if the following transfer fails.
      void loadReports();
      await downloadFile(file, false);
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
        setErrorMsg(err.message);
      } else {
        // Keep the original filters and key even if the user changes the preview.
        setUnconfirmedExport(request);
      }
    } finally {
      setGenerating(undefined);
    }
  }

  const { copied: copiedCsv, copy: copyCsv } = useClipboardFeedback(mode === 'reports' ? rawPreview : null, chosenColumns);

  function handleCopyCsv() {
    if (!preview) return;
    setErrorMsg('');
    const rows = [preview.columns, ...preview.rows];
    if (preview.footer) rows.push(preview.footer);
    const text = rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n');
    void copyCsv(text, () => setErrorMsg('Clipboard access is unavailable. Use CSV download instead.'));
  }

  async function reconcileSavedReports(err: unknown, action: string) {
    if (!reportsActive.current) return;
    if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
      setErrorMsg(err.message);
      if ([404, 409].includes(err.status)) await loadReports();
      return;
    }
    setErrorMsg(`Could not confirm the request to ${action}. Check the saved reports list before trying again.`);
    await loadReports();
  }

  async function saveCurrentReport(event: FormEvent) {
    event.preventDefault();
    if (!preview || savingReport) return;
    setSavingReport(true);
    setNotice('');
    setErrorMsg('');
    try {
      const saved = await apiFetch<{ id: number }>('/api/v1/reports/saved', {
        method: 'POST', body: JSON.stringify({
          name: savedName.trim(), reportType: selectedReport, filters: currentReportSettings,
        }),
      });
      setSavedReportId(current => current === savedReportId ? saved.id : current);
      setSavedName(current => current === savedName ? '' : current);
      setNotice(`Saved report “${savedName.trim()}”.`);
      await loadReports();
    } catch (err) {
      await reconcileSavedReports(err, 'save report');
    } finally {
      setSavingReport(false);
    }
  }

  function applySavedReport(report: SavedReport) {
    const filters = savedSettings(report);
    setTierFilter('ALL');
    setTrunkFilter(filters.trunkKey ?? '');
    const departmentId = filters.departmentId ? String(filters.departmentId) : '';
    setSavedReportId(report.id);
    setSelectedReport(report.reportType);
    setGroupBy(filters.groupBy);
    setSavedSite(filters.siteId === numericSiteId ? null : { id: filters.siteId, global: siteFilter });
    setStartDate(filters.startDate ?? '');
    setEndDate(filters.endDate ?? '');
    setDepartmentFilter(departmentId);
    setDirectionFilter(filters.direction ?? '');
    setDestinationFilter(filters.destinationType === 'PRIVATE_NETWORK' ? 'PRIVATE_TRUNK' : filters.destinationType ?? '');
    setSearchFilter(filters.search ?? '');
    setViewMode(filters.viewMode);
    setChosenColumns(filters.columns ?? null);
    refreshPreview();
  }

  function selectReport(item: ReportItem) {
    setSelectedReport(item.id);
    setSavedSite(null);
    setTrunkFilter('');
    setChosenColumns(null);
    setSavedReportId(null);
    setGroupBy(item.defaultGroup || groupBy);
    refreshPreview();
  }

  async function removeSavedReport(id: number) {
    if (deletingReport) return;
    setDeletingReport(true);
    setNotice('');
    setErrorMsg('');
    try {
      await apiFetch('/api/v1/reports/saved/' + id, { method: 'DELETE' });
      setSavedReportId(active => active === id ? null : active);
      setConfirmDeleteReport(null);
      await loadReports();
    } catch (err) {
      setConfirmDeleteReport(null);
      await reconcileSavedReports(err, 'remove saved report');
    } finally {
      setDeletingReport(false);
    }
  }

  async function handleAckAlert(id: number) {
    if (ackingAlertId !== null || ackingAll) return;
    const position = alerts.events.filter(event => !event.acknowledged).findIndex(event => event.id === id);
    setAckingAlertId(id);
    setNotice('');
    setErrorMsg('');
    try {
      const { updated } = await apiFetch<{ updated: number }>(`/api/v1/alerts/${id}/acknowledge`, {
        method: 'POST', body: JSON.stringify({ siteId: numericSiteId }),
      });
      if (position >= 0) focusAfterAck.current = position;
      setNotice(updated === 0 ? `Alert #${id} was already acknowledged.` : `Alert #${id} acknowledged.`);
      setFeedRequest(current => ({ page: current === feedRequest ? alerts.pagination?.page ?? 1 : current.page }));
    } catch (err) {
      if (err instanceof ApiError && [403, 404, 409].includes(err.status)) invalidateFeed(err.message);
      else setErrorMsg(err instanceof Error ? err.message : 'Failed to acknowledge alert');
    } finally {
      setAckingAlertId(null);
    }
  }

  async function handleAckAllAlerts() {
    if (!confirmAckAll || loadingAlerts || ackingAll || ackingAlertId !== null) return;
    setAckingAll(true);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; updated: number }>('/api/v1/alerts/acknowledge-all', {
        method: 'POST',
        body: JSON.stringify({ siteId: numericSiteId, throughId: confirmAckAll.throughId, expectedRevision: confirmAckAll.revision }),
      });
      setConfirmAckAll(null);
      focusAfterAck.current = -1;
      setNotice(
        res.updated > 0
          ? `Acknowledged ${res.updated} open alert${res.updated === 1 ? '' : 's'}.`
          : 'All alerts in this selection were already acknowledged.'
      );
      loadAlerts();
    } catch (err) {
      setConfirmAckAll(null);
      if (err instanceof ApiError && err.status === 409) invalidateFeed(err.message);
      else setErrorMsg(err instanceof Error ? err.message : 'Failed to acknowledge open alerts');
    } finally {
      setAckingAll(false);
    }
  }

  async function changeRule(rule: AlertRule, action: 'toggle' | 'save') {
    if (savingRuleId !== null || loadingAlerts) return;
    const draft = ruleDrafts[rule.id];
    const threshold = draft && displayToRawThreshold(rule, draft.value);
    if (action === 'save' && (!threshold || draft.original !== rule.threshold_value)) return;
    setSavingRuleId(rule.id);
    setErrorMsg('');
    setNotice('');
    try {
      const changes = action === 'toggle'
        ? { enabled: !rule.enabled, expectedEnabled: Boolean(rule.enabled), expectedThresholdValue: rule.threshold_value }
        : { thresholdValue: threshold, expectedThresholdValue: draft.original };
      const saved = await apiFetch<{ enabled: boolean; thresholdValue: number }>(`/api/v1/alerts/rules/${rule.id}`, {
        method: 'PUT', body: JSON.stringify(changes),
      });
      setAlerts(prev => ({ ...prev, rules: prev.rules.map(item => item.id === rule.id
        ? { ...item, enabled: Number(saved.enabled), threshold_value: saved.thresholdValue } : item) }));
      if (action === 'save') {
        // If the operator continued typing, their newer edit starts from the just-saved value.
        setRuleDrafts(prev => {
          const current = prev[rule.id];
          if (!current) return prev;
          const next = { ...prev };
          if (current.value === draft.value) delete next[rule.id];
          else next[rule.id] = { ...current, original: saved.thresholdValue };
          return next;
        });
      }
      setNotice(action === 'save' ? `Updated threshold for ${rule.name}.`
        : `${rule.name} ${saved.enabled ? 'enabled' : 'disabled'}.`);
      loadAlerts();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setNotice(err.message);
        loadAlerts();
      } else setErrorMsg(err instanceof Error ? err.message : 'Unable to update alert rule.');
    } finally {
      setSavingRuleId(null);
    }
  }

  function thresholdEditor(rule: AlertRule) {
    const unit = ruleUnitLabel(rule.rule_type);
    if (!unit) return null;
    const draft = ruleDrafts[rule.id];
    const saved = ruleToDisplayThreshold(rule);
    const value = draft?.value ?? saved;
    const invalid = displayToRawThreshold(rule, value) === null;
    const conflict = draft && draft.original !== rule.threshold_value;
    const busy = loadingAlerts || savingRuleId !== null;
    const department = rule.rule_type === 'dept_spend_limit';
    function edit(text: string, reviewed = false) {
      setRuleDrafts(prev => {
        const next = { ...prev };
        if (text === saved && savingRuleId !== rule.id) delete next[rule.id];
        else next[rule.id] = {
          value: text, original: reviewed ? rule.threshold_value : prev[rule.id]?.original ?? rule.threshold_value,
        };
        return next;
      });
    }
    return (
      <div className="flex flex-wrap items-end gap-2 text-xs">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] app-muted">{department ? 'Limit (PHP)' : unit}</span>
          <input type="number" min={unit === 'PHP' ? 0.01 : unit === 'Calls' ? 2 : 0.01}
            step={unit === 'PHP' ? '0.01' : unit === 'Calls' ? '1' : 'any'}
            aria-invalid={invalid} disabled={!canManageSchedules} value={value}
            onChange={e => edit(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && draft && !busy && !conflict && !invalid) {
                e.preventDefault();
                void changeRule(rule, 'save');
              }
            }}
            className={`glass-input ${department ? 'w-36' : 'w-28'} px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums`}
            aria-label={department ? 'Department spending limit (PHP)' : `${rule.name} (${unit})`} />
        </label>
        {invalid && <span role="alert" className="text-red-700 dark:text-red-300">
          {unit === 'Calls' ? 'Enter a whole number of at least 2.' : unit === 'PHP'
            ? 'Enter ₱0.01 to ₱1,000,000 with at most two decimal places.' : 'Enter at least one second in minutes.'}
        </span>}
        {canManageSchedules && draft && (
          <button type="button" disabled={busy || invalid || conflict} onClick={() => void changeRule(rule, 'save')}
            className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold disabled:opacity-50">
            {savingRuleId === rule.id ? 'Saving...' : 'Save'}
          </button>
        )}
        {conflict && <div className="basis-full glass-notice rounded-[12px] flex flex-wrap items-center gap-2 p-3">
          <span role="alert">The saved threshold changed to {saved} {unit}.</span>
          <button type="button" disabled={busy} className="glass-btn-secondary px-3 py-2 rounded-[10px]"
            onClick={() => edit(saved)}>Use saved value</button>
          {value !== saved && <button type="button" disabled={busy} className="glass-btn-secondary px-3 py-2 rounded-[10px]"
            onClick={() => edit(value, true)}>Keep my edit</button>}
        </div>}
      </div>
    );
  }

  if (mode === 'alerts') {
    const openCount = openAlertCount ?? 0;
    const filteredEvents = alerts.events;
    const pagination = alerts.pagination;
    const goToAlertPage = (page: number) => {
      if (!pagination?.throughId) return;
      setFeedRequest({ page, throughId: pagination.throughId, expectedRevision: pagination.revision });
      focusFeed();
    };
    const gridRules = alerts.rules.filter((r) => r.rule_type !== 'dept_spend_limit');
    const deptRule = alerts.rules.find((r) => r.rule_type === 'dept_spend_limit') ?? null;
    const deptSpendList = alerts.departmentSpend ?? [];
    const maxDeptSpend = Math.max(...deptSpendList.map((d) => d.subscriberChargeCentavos), 1);
    const deptLimitCentavos =
      deptRule && deptRule.threshold_value > 0 ? deptRule.threshold_value : maxDeptSpend;
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Alerts</h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              {openAlertCount !== undefined ? `${openCount} open ${openCount === 1 ? 'alert needs' : 'alerts need'} attention` :
                loadingAlerts ? 'Loading alerts…' : 'Alert count unavailable'} · Rules evaluate completed SMDR records
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (alertTab === 'delivery') setDeliveryRefreshKey(k => k + 1);
                loadAlerts();
              }}
              className="glass-btn-secondary p-2 rounded-[11px] shrink-0"
              title="Refresh alerts"
              aria-label="Refresh alerts"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            {alertTab === 'feed' && pagination && pagination.open > 0 && canAckAlerts && (
              <button
                type="button"
                disabled={ackingAll || ackingAlertId !== null || loadingAlerts || !alerts.pagination?.throughId}
                onClick={() => {
                  const throughId = alerts.pagination?.throughId;
                  if (!throughId) return;
                  const scopeLabel = numericSiteId === undefined
                    ? 'all sites'
                    : 'the selected site';
                  setConfirmAckAll({ count: pagination.open, throughId, revision: pagination.revision, scopeLabel });
                }}
                className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-xs font-medium whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{ackingAll ? 'Acknowledging...' : `Acknowledge all open (${pagination.open})`}</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Tabs<typeof alertTab>
            idPrefix="alerts"
            ariaLabel="Alerts workspace view"
            value={alertTab}
            onChange={setAlertTab}
            items={[
              { id: 'feed', label: 'Alert Feed' },
              { id: 'rules', label: 'Call Accounting Rules' },
              ...(canViewDeliveries ? [{ id: 'delivery' as const, label: 'Delivery Log & Retries' }] : []),
            ]}
          />
          <WorkspaceFeedback notice={notice} error={errorMsg}>
            {alertLoadError && (
              <div role="alert" className="glass-notice flex flex-wrap items-center gap-2 px-4 py-2.5 text-xs rounded-[14px]">
                <span>{alertLoadError}</span>
                <button type="button" className="glass-btn-secondary px-3 py-2" ref={retryAlerts} onClick={() => { loadAlerts(); if (alertTab === 'feed') focusFeed(); }}>Retry alerts</button>
              </div>
            )}
          </WorkspaceFeedback>
        </div>

        {/* Keep unfinished SMTP and webhook edits when switching tabs. */}
        <div {...tabPanelProps('alerts', 'feed')} hidden={alertTab !== 'feed'} className="@container">
          <div className={canViewDeliveries ? 'grid items-start gap-5 @min-[900px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]' : ''}>
            <div ref={alertFeedRef} role="region" aria-label="Alert events" tabIndex={-1} aria-busy={loadingAlerts} className="min-w-0 break-words space-y-4 ui-view-enter scroll-mt-24">
              <div className="glass-panel rounded-[18px] overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Alert Events</h2>
                    <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                      <span role="status">{loadingAlerts ? 'Loading…' : pagination ? `${pagination.total} ${pagination.total === 1 ? 'event' : 'events'} · Page ${pagination.page} of ${pagination.pages}` : ''}</span>
                    </span>
                  </div>

                  <div className="glass-seg" role="group" aria-label="Filter events">
                    {(
                      [
                        ['all', 'All Events'],
                        ['open', 'Open'],
                        ['ack', 'Acknowledged'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={alertFilter === id}
                        onClick={() => { setAlertFilter(id); loadAlerts(); }}
                        className="glass-seg-btn text-slate-700 dark:text-slate-300"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {!loadingAlerts && pagination && pagination.newOpen > 0 && (
                  <div className="glass-notice flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
                    <span role="status">{pagination.newOpen} new open {pagination.newOpen === 1 ? 'alert is' : 'alerts are'} outside this selection.</span>
                    <button type="button" className="glass-btn-secondary px-3 py-2" onClick={() => {
                      setAlertFilter('open');
                      loadAlerts();
                      focusFeed();
                    }}>Show latest alerts</button>
                  </div>
                )}
                <div className="divide-y divide-[var(--glass-line)] text-xs">
                  {loadingAlerts ? (
                    <div className="p-6 text-center text-muted">Loading alerts…</div>
                  ) : !pagination ? null : filteredEvents.length === 0 ? (
                    <div className="p-6 text-center text-slate-500 dark:text-slate-400">
                      No matching alert events recorded.
                    </div>
                  ) : (
                    filteredEvents.map((ev) => (
                      <div key={ev.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            <span
                              className={`mr-2 font-mono uppercase ${
                                ev.severity === 'critical'
                                  ? 'text-red-600 dark:text-red-400'
                                  : ev.severity === 'high' || ev.severity === 'warning'
                                    ? 'text-amber-700 dark:text-amber-300'
                                    : 'text-[var(--dashboard-accent)]'
                              }`}
                            >
                              [{ev.severity}]
                            </span>
                            {ev.title} · {ev.pbx_name || 'System'}
                          </div>
                          <div className="text-slate-600 dark:text-slate-400 mt-0.5">{ev.details}</div>
                          <div className="text-slate-500 dark:text-slate-400 font-mono mt-0.5 tabular-nums">
                            {formatServerTime(ev.created_at)}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {onNavigateCalls && ev.logical_call_id && (
                            <button
                              type="button"
                              onClick={() => onNavigateCalls({ callId: ev.logical_call_id! })}
                              className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                            >
                              <ExternalLink aria-hidden="true" className="w-3 h-3" />
                              <span>View call #{ev.logical_call_id}</span>
                            </button>
                          )}
                          {ev.acknowledged ? (
                            <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                              Ack by {ev.acknowledged_by}
                            </span>
                          ) : canAckAlerts ? (
                            <button
                              type="button"
                              disabled={ackingAlertId !== null || ackingAll}
                              data-ack-alert={ev.id}
                              aria-label={`${ackingAlertId === ev.id ? 'Acknowledging' : 'Acknowledge'} alert #${ev.id} — ${ev.title}`}
                              onClick={() => handleAckAlert(ev.id)}
                              className="glass-btn-primary inline-flex items-center gap-1 px-3 py-1.5 rounded-[11px] font-semibold whitespace-nowrap disabled:opacity-60"
                            >
                              <Check aria-hidden="true" className="w-3.5 h-3.5" />
                              <span>{ackingAlertId === ev.id ? 'Acknowledging...' : 'Acknowledge'}</span>
                            </button>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-300 font-medium">Open</span>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
                {pagination && pagination.pages > 1 && (
                  <nav aria-label="Alert pages" className="flex flex-wrap gap-3 items-center justify-between p-3 text-xs border-t border-line">
                    <button type="button" className="glass-btn-secondary px-3 py-2" disabled={loadingAlerts || pagination.page === 1}
                      onClick={() => goToAlertPage(pagination.page - 1)}>Previous</button>
                    <span>Page {pagination.page} of {pagination.pages}</span>
                    <button type="button" className="glass-btn-secondary px-3 py-2" disabled={loadingAlerts || pagination.page >= pagination.pages}
                      onClick={() => goToAlertPage(pagination.page + 1)}>Next</button>
                  </nav>
                )}
              </div>

              <div className="glass-panel rounded-[14px] px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                These are post-call alerts based on completed SMDR records. They flag activity after it ends and cannot
                block a call in progress.
              </div>
            </div>
            {canViewDeliveries && (feedVisited || alertTab === 'feed') && (
              <NotificationSettingsPanel
                canEdit={!userRole || userRole === 'Super Administrator' || userRole === 'System Administrator'}
                onDeliveryActivity={() => setDeliveryRefreshKey((k) => k + 1)}
              />
            )}
          </div>
        </div>
        {includeRules && !alerts.departmentSpend && (
          <div {...tabPanelProps('alerts', 'rules')} className="glass-panel p-5 text-sm" aria-busy={loadingAlerts}>
            <span role="status">{alertLoadError ? 'Rule counts and department spending are unavailable.' : 'Loading alert rules…'}</span>
          </div>
        )}
        {includeRules && alerts.departmentSpend && (
          <div {...tabPanelProps('alerts', 'rules')} key="rules" className="space-y-5 ui-view-enter">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Rule settings apply to all sites. Counts and department spending reflect your current selection.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {gridRules.map((r) => {
                const matches = r.matchingCount ?? 0;
                const matchLabel =
                  r.rule_type === 'repeated_destination'
                    ? `${matches} flagged ${matches === 1 ? 'number' : 'numbers'} by PBX`
                    : `${matches} matching ${matches === 1 ? 'call' : 'calls'}`;

                return (
                  <div key={r.id} role="group" aria-label={r.name} className="glass-panel rounded-[18px] p-4 flex flex-col justify-between gap-3 min-w-0">
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{r.name}</div>
                          <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{r.description}</div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={Boolean(r.enabled)}
                          aria-label={`Enable ${r.name}`}
                          disabled={!canManageSchedules || loadingAlerts || savingRuleId !== null}
                          onClick={() => void changeRule(r, 'toggle')}
                          className={`relative inline-flex items-center h-6 w-10 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-50 mt-0.5 ${
                            r.enabled ? 'bg-[var(--accent-primary)]' : 'bg-slate-300 dark:bg-slate-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                              r.enabled ? 'translate-x-5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>

                      {thresholdEditor(r)}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--glass-line)] text-xs">
                      <span
                        className={`font-medium tabular-nums ${
                          matches > 0
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {matchLabel}
                      </span>
                      {onNavigateCalls && matches > 0 && (
                        <button
                          type="button"
                          onClick={() => onNavigateCalls(getCallPresetForAlertRule(r))}
                          className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium whitespace-nowrap"
                        >
                          <ExternalLink aria-hidden="true" className="w-3 h-3" />
                          <span>View calls</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Department Spending Limit */}
            <div className="glass-panel rounded-[18px] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {deptRule ? deptRule.name : 'Department spending limit'}
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Alerts fire when a new call or transfer brings cumulative department charges to the limit. The chart shows the selected site scope.
                  </p>
                </div>
                {deptRule && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(deptRule.enabled)}
                    aria-label={`Enable ${deptRule.name}`}
                    disabled={!canManageSchedules || loadingAlerts || savingRuleId !== null}
                    onClick={() => void changeRule(deptRule, 'toggle')}
                    className={`relative inline-flex items-center h-6 w-10 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-50 mt-0.5 ${
                      deptRule.enabled ? 'bg-[var(--accent-primary)]' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        deptRule.enabled ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                )}
              </div>

              {deptRule && thresholdEditor(deptRule)}

              {deptSpendList.length === 0 ? (
                <div className="text-xs text-slate-500 dark:text-slate-400">No departmental spend recorded yet.</div>
              ) : (
                <div className="space-y-4 pt-1">
                  <HorizontalAttributionChart
                    items={deptSpendList.map((dept) => {
                      const rawPct = Math.round((dept.subscriberChargeCentavos / deptLimitCentavos) * 100);
                      const isOver = dept.subscriberChargeCentavos >= deptLimitCentavos;
                      const isWarn = !isOver && rawPct >= 80;
                      return {
                        id: String(dept.departmentId),
                        label: dept.departmentName,
                        value: dept.subscriberChargeCentavos,
                        secondary: `${dept.callCount.toLocaleString()} calls · ${rawPct}% of limit`,
                        color: isOver ? chartTheme.danger : isWarn ? chartTheme.warn : chartTheme.accent,
                      };
                    })}
                    dark={docTheme.dark}
                    accentHue={docTheme.accentHue}
                    formatValue={formatPhp}
                    targetValue={deptLimitCentavos}
                    targetLabel="Limit"
                    ariaLabel="Department spend versus spending limit threshold"
                    onSelect={(item) =>
                      onNavigateCalls?.({ departmentId: Number(item.id) })
                    }
                  />
                  <div className="space-y-2 border-t border-[var(--glass-line)] pt-3">
                    {deptSpendList.map((dept) => {
                      const rawPct = Math.round((dept.subscriberChargeCentavos / deptLimitCentavos) * 100);
                      const isOver = dept.subscriberChargeCentavos >= deptLimitCentavos;
                      const isWarn = !isOver && rawPct >= 80;
                      return (
                        <div key={dept.departmentId} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {dept.departmentName}{' '}
                            <span className="text-slate-500 dark:text-slate-400 font-normal">({dept.division})</span>
                          </span>
                          <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {dept.callCount.toLocaleString()} calls ·{' '}
                            <strong
                              className={
                                isOver
                                  ? 'text-red-600 dark:text-red-400'
                                  : isWarn
                                    ? 'text-amber-700 dark:text-amber-300'
                                    : 'text-[var(--dashboard-accent)]'
                              }
                            >
                              {formatPhp(dept.subscriberChargeCentavos)}
                            </strong>{' '}
                            <span className="text-slate-500 dark:text-slate-400">
                              ({rawPct}% of {formatPhp(deptLimitCentavos)})
                            </span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {canViewDeliveries && alertTab === 'delivery' && (
          <div {...tabPanelProps('alerts', 'delivery')}>
            <DeliveryLogPanel canRetry={canManageSchedules} refreshKey={deliveryRefreshKey} />
          </div>
        )}


        <Modal
          open={confirmAckAll !== null}
          onClose={() => { if (!ackingAll) setConfirmAckAll(null); }}
          ariaLabelledBy="confirm-ack-all-title"
          size="sm"
          panelClassName="p-5 space-y-4"
        >
          <div>
            <h2 id="confirm-ack-all-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Acknowledge open alerts?
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
              This will acknowledge <strong>{confirmAckAll?.count ?? 0}</strong> open{' '}
              {(confirmAckAll?.count ?? 0) === 1 ? 'alert' : 'alerts'} for{' '}
              <strong>{confirmAckAll?.scopeLabel ?? 'all sites'}</strong>. New alerts since this feed loaded will stay open. This action cannot be undone.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              autoFocus
              disabled={ackingAll}
              onClick={() => setConfirmAckAll(null)}
              className="glass-btn-secondary px-3 py-1.5 rounded-[10px] text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={ackingAll}
              onClick={() => void handleAckAllAlerts()}
              className="glass-btn-primary px-3 py-1.5 rounded-[10px] text-xs font-medium disabled:opacity-60"
            >
              {ackingAll
                ? 'Acknowledging...'
                : `Acknowledge ${confirmAckAll?.count ?? 0} ${(confirmAckAll?.count ?? 0) === 1 ? 'alert' : 'alerts'}`}
            </button>
          </div>
        </Modal>
      </div>
    );
  }

  const filteredCatalog =
    tierFilter === 'ALL' ? catalog : catalog.filter((item) => item.priority === tierFilter);
  const currentDef = catalog.find((item) => item.id === selectedReport);
  const tierDisplay: Record<string, string> = { P0: 'Core', P1: 'Standard', P2: 'Advanced' };
  const selectedDepartment = departments.find(d => d.id === Number(departmentFilter));
  const missingDepartment = !!departmentFilter && departmentFilter !== 'unassigned' && !selectedDepartment;
  const currentSiteLabel = reportSiteId === undefined
    ? 'all sites'
    : reportSites.find((site) => site.id === reportSiteId)?.name ?? `Site #${reportSiteId}`;
  const dateRangeLabel =
    startDate && endDate
      ? `${startDate} to ${endDate}`
      : startDate
        ? `from ${startDate}`
        : endDate
          ? `through ${endDate}`
          : 'all recorded dates';
  const hasExtraFilters = Boolean(
    startDate || endDate || departmentFilter || directionFilter || destinationFilter || trunkFilter || searchFilter.trim()
  );

  const availableFiles = jobs.filter(job => job.file_available).length;
  const previewRows = preview?.rows.length;
  // Usage and cost rows are projected from combined in the same order. Keep
  // their drill filters even when all identifying columns have been hidden.
  const breakdown = viewMode === 'standard' ? undefined : preview?.reconciliation.combined;
  const topTrunks = [...(preview?.reconciliation?.byTrunk ?? [])]
    .sort((a, b) => viewMode === 'usage' ? b.calls - a.calls : b.totalWithTaxCentavos - a.totalWithTaxCentavos)
    .slice(0, 6);

  const fixedGrouping = fixedReportGrouping(selectedReport, viewMode);
  const reportDrillFilter: ReportDrillFilter = {
    reportType: selectedReport,
    startDate: filters.startDate, endDate: filters.endDate, siteId: reportSiteId,
    departmentId: typeof filters.departmentId === 'number' ? filters.departmentId : undefined,
    departmentUnassigned: filters.departmentId === 'unassigned' || undefined,
    direction: filters.direction, destinationType: filters.destinationType,
    search: filters.search, trunkKey: filters.trunkKey,
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Reports</h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Run any report against the selected date range, site, and filters. Scheduling, CSV, Excel, and PDF export run against live records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              loadReports();
              refreshPreview();
            }}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0"
            title="Refresh reports catalog and preview"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={exportDisabled || !preview}
            onClick={() => handleExport('csv')}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            disabled={exportDisabled || !preview}
            onClick={() => handleExport('xlsx')}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            disabled={exportDisabled || !preview}
            onClick={() => handleExport('pdf')}
            className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[11px] whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Download PDF</span>
          </button>
        </div>
      </div>

      {generating && <p role="status" className="text-xs app-muted [overflow-wrap:anywhere]">Exporting {generating}…</p>}
      {unconfirmedExport && (
        <div role="alert" className="glass-notice flex flex-wrap items-center gap-2 p-3 text-xs [overflow-wrap:anywhere]">
          <span className="min-w-0 flex-auto">
            Could not confirm the export of {unconfirmedExport.label}. Retry with the original settings to avoid duplicates.
          </span>
          <button type="button" disabled={exporting} className="glass-btn-secondary rounded-[10px] px-3 py-2"
            onClick={() => void generateExport(unconfirmedExport)}>Retry export</button>
          <button type="button" className="glass-btn-secondary rounded-[10px] px-3 py-2"
            onClick={() => setUnconfirmedExport(undefined)}>Dismiss</button>
        </div>
      )}
      {downloadFailure && !downloadFailure.archive && (
        <div role="alert" className="glass-notice flex flex-wrap items-center gap-2 p-3 text-xs [overflow-wrap:anywhere]">
          <span>Export saved. {downloadFailure.message}</span>
          <button type="button" disabled={exporting} className="glass-btn-secondary rounded-[10px] px-3 py-2"
            onClick={() => void downloadFile(downloadFailure.file, false)}>Retry download</button>
        </div>
      )}
      {catalogError && <div role="alert" className="glass-notice px-4 py-2.5 text-xs rounded-[14px]">
        Report catalog unavailable. {catalogError} Use Refresh to try again.
      </div>}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)] gap-5 items-start">
        <label className="lg:hidden flex flex-col min-w-0 gap-1.5 text-xs font-semibold">
          Report catalog
          <select className="glass-input p-2.5 w-full" value={selectedReport} disabled={!catalog.length}
            onChange={(event) => {
              const item = catalog.find(entry => entry.id === event.target.value);
              if (item) selectReport(item);
            }}>
            {Object.entries(tierDisplay).map(([tier, label]) => (
              <optgroup key={tier} label={label}>
                {catalog.filter(item => item.priority === tier).map(item =>
                  <option key={item.id} value={item.id}>{item.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        {/* Left Sidebar: Report Catalog */}
        <section
          ref={catalogSectionRef}
          style={catalogHeight !== null ? { height: `${catalogHeight}px` } : undefined}
          className="glass-panel rounded-[18px] overflow-hidden hidden lg:flex flex-col lg:sticky lg:top-[84px]"
        >
          <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Report catalog</h2>
            <div className="glass-seg" role="group" aria-label="Filter report tiers">
              {(
                [
                  ['ALL', 'All'],
                  ['P0', 'Core'],
                  ['P1', 'Standard'],
                  ['P2', 'Advanced'],
                ] as const
              ).map(([tier, label]) => (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={tierFilter === tier}
                  onClick={() => setTierFilter(tier)}
                  className="glass-seg-btn text-slate-700 dark:text-slate-300"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div tabIndex={0} role="region" aria-label="Report catalog" className="p-2 flex-1 min-h-0 overflow-y-auto space-y-0.5">
            {filteredCatalog.map((item) => {
              const selected = selectedReport === item.id;
              const tier = item.tierLabel || tierDisplay[item.priority] || item.priority;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => selectReport(item)}
                  style={
                    selected
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          borderColor: 'var(--accent-soft-border)',
                        }
                      : undefined
                  }
                  className={`w-full flex items-center gap-2.5 text-left px-3 py-2.5 rounded-[12px] border transition-colors ${
                    selected
                      ? 'text-slate-950 dark:text-white'
                      : 'border-transparent hover:bg-[var(--glass-hover)] text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <span
                    className="px-2 py-0.5 rounded-[6px] text-[11px] font-medium shrink-0"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      color: 'var(--workspace-ink)',
                    }}
                  >
                    {tier}
                  </span>
                  <span className="text-xs font-medium leading-snug truncate" title={item.description}>
                    {item.name}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Right Stack: Active Report Runner + Scheduled Reports + Export Archive */}
        <div className="space-y-5 min-w-0">
          <section aria-labelledby="saved-reports-title" className="@container glass-panel flex flex-col gap-3 rounded-[18px] p-4 text-xs">
            {savedError && <div role="alert" className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
              <span>Saved reports unavailable. {savedError}</span>
              <button type="button" className="glass-btn-secondary px-3 py-2 rounded-[10px]"
                onClick={() => void loadReports()}>Retry saved reports</button>
            </div>}
            <div className="grid grid-cols-1 items-center gap-3 @min-[540px]:grid-cols-[1fr_auto] @min-[1050px]:grid-cols-[auto_minmax(0,1fr)_auto]">
              <h2 id="saved-reports-title" className="text-sm font-semibold">Saved reports</h2>
              <form onSubmit={saveCurrentReport}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 @min-[540px]:col-span-2 @min-[540px]:row-start-2 @min-[540px]:grid-cols-[1fr_1fr_auto] @min-[1050px]:col-span-1 @min-[1050px]:row-start-auto">
                <div className="col-span-2 flex min-w-0 gap-2 @min-[540px]:col-span-1">
                  <select aria-label="Open saved report" disabled={Boolean(savedError)} className="glass-input min-w-0 flex-1 p-2 h-9" value={activeSavedReport ?? ''}
                    onChange={(event) => {
                      const report = availableReports.find((item) => item.id === Number(event.target.value));
                      if (report) applySavedReport(report);
                      else setSavedReportId(null);
                    }}>
                    <option value="">Open saved report…</option>
                    {availableReports.map((report) => <option key={report.id} value={report.id}>{report.name}</option>)}
                  </select>
                  {activeSavedReport && (
                    <button type="button" aria-label="Remove saved report" title="Remove saved report"
                      className="glass-btn-secondary grid size-9 shrink-0 place-items-center"
                      onClick={() => {
                        const target = savedReports.find((r) => r.id === activeSavedReport);
                        setConfirmDeleteReport({
                          id: activeSavedReport,
                          name: target?.name ?? 'this saved report',
                        });
                      }}>
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <input aria-label="Saved report name" placeholder="Report name" required maxLength={100}
                  className="glass-input min-w-0 p-2 h-9" value={savedName} onChange={(event) => setSavedName(event.target.value)} />
                <button className="glass-btn-secondary px-3 h-9 font-medium disabled:opacity-50" type="submit" disabled={!preview || savingReport}>
                  {savingReport ? 'Saving…' : 'Save current report'}
                </button>
              </form>
              <div className="flex flex-wrap items-center gap-2 @min-[1050px]:border-l @min-[1050px]:border-[var(--glass-line)] @min-[1050px]:pl-3">
                {hasColumns && (
                  <button type="button" aria-expanded={columnsOpen} aria-controls="report-column-options"
                    className="glass-btn-secondary inline-flex flex-auto justify-center items-center gap-1.5 px-3 h-9 font-medium aria-expanded:ring-1 ring-[var(--dashboard-accent)]"
                    onClick={() => setColumnsOpen(!columnsOpen)}>
                    <Columns3 className="hidden size-3.5 @min-[310px]:block" aria-hidden="true" />
                    <span className="hidden @min-[420px]:inline">Report columns</span>
                    <span className="@min-[420px]:hidden">Columns</span>
                    <span className="tabular-nums text-muted">{visibleColumns.length}/{availableColumns.length}</span>
                    <ChevronDown className={`size-3.5 ${columnsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                )}
                <button type="button" aria-pressed={comparePeriods}
                  className="glass-btn-secondary inline-flex flex-auto justify-center items-center gap-1.5 px-3 h-9 font-medium aria-pressed:ring-1 ring-[var(--dashboard-accent)]"
                  onClick={() => setComparePeriods(!comparePeriods)}>
                  <GitCompareArrows className="hidden size-3.5 @min-[310px]:block" aria-hidden="true" />
                  <span className="hidden @min-[420px]:inline">Compare with previous period</span>
                  <span className="@min-[420px]:hidden">Compare periods</span>
                </button>
              </div>
            </div>
            {hasColumns && (
              <div id="report-column-options" role="group" aria-label="Report columns" hidden={!columnsOpen}>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,175px),1fr))] gap-x-4 gap-y-1 border-t border-[var(--glass-line)] pt-3">
                  {availableColumns.map((column) => (
                    <label key={column} className="flex items-center gap-2 py-1 [overflow-wrap:anywhere]">
                      <input type="checkbox" checked={visibleColumns.includes(column)}
                        disabled={visibleColumns.length === 1 && visibleColumns.includes(column)}
                        onChange={(event) => setChosenColumns(event.target.checked
                          ? availableColumns.filter((item) => item === column || visibleColumns.includes(item))
                          : visibleColumns.filter((item) => item !== column))} />
                      {column}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {!savedError && savedReports.filter(report => report.unavailable).map(report => (
              <div key={report.id} className="flex flex-wrap items-center gap-2">
                <span className="break-all">Unable to read the settings for “{report.name}”. Recreate this report to use it.</span>
                <button type="button" className="glass-btn-secondary px-2 py-1"
                  aria-label={`Remove unavailable report ${report.name}`}
                  onClick={() => setConfirmDeleteReport({ id: report.id, name: report.name })}>Remove</button>
              </div>
            ))}
            {trunkFilter && (
              <button type="button" className="glass-btn-secondary px-2 py-1" onClick={() => setTrunkFilter('')}>
                Trunk {trunkFilter} · Clear trunk filter
              </button>
            )}
            {siteOverride && (
              <button type="button" className="glass-btn-secondary px-2 py-1" onClick={() => {
                setSavedSite(null);
              }}>
                Saved scope · {currentSiteLabel} · Use global site filter
              </button>
            )}
          </section>

          {comparePeriods && preview && <PeriodComparison filters={filters} reportType={selectedReport} refreshKey={previewVersion} />}

          {/* Active Report Runner */}
          <section className="glass-panel rounded-[18px] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {currentDef?.name || preview?.title || 'Report'}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  {(currentDef?.tierLabel || tierDisplay[currentDef?.priority || 'P0'] || 'Core')} report
                  {currentDef?.description ? ` · ${currentDef.description}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={runningReport}
                  onClick={refreshPreview}
                  className="glass-btn-primary px-3.5 py-2 text-xs font-semibold rounded-[11px] whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {runningReport ? 'Running...' : 'Run report'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 px-5 pt-4">
              <Tabs<typeof viewMode>
                idPrefix="reconciliation"
                ariaLabel="Report reconciliation view"
                value={viewMode}
                onChange={id => {
                  if (viewMode === id) return;
                  setViewMode(id);
                  setChosenColumns(null);
                }}
                items={[
                  { id: 'standard', label: 'Summary' },
                  { id: 'usage', label: 'Usage View' },
                  { id: 'cost', label: 'Cost View' },
                ]}
              />
              <WorkspaceFeedback notice={notice} error={errorMsg} />
            </div>

            <div {...tabPanelProps('reconciliation', viewMode)} className="p-5 space-y-4 text-xs">
              {/* Filter & Grouping Toolbar */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 items-end">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Group by</span>
                  {fixedGrouping ? (
                    <input className="glass-input px-2.5 py-1.5 rounded-[11px]" readOnly value={fixedGrouping} />
                  ) : <select
                    value={groupBy}
                    onChange={(e) => {
                      const nextGroup = e.target.value;
                      setGroupBy(nextGroup);
                      setChosenColumns(null);
                    }}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    {(groupOptions.length > 0
                      ? groupOptions
                      : [
                          { id: 'ext', label: 'Extension' },
                          { id: 'emp', label: 'Employee' },
                          { id: 'dept', label: 'Department' },
                          { id: 'site', label: 'Site' },
                          { id: 'dest', label: 'Destination type' },
                          { id: 'day', label: 'Day' },
                          { id: 'hour', label: 'Hour' },
                          { id: 'tg', label: 'Trunk group' },
                          { id: 'acct', label: 'Account code' },
                          { id: 'div', label: 'Division' },
                          { id: 'num', label: 'Called number' },
                          { id: 'call', label: 'Call' },
                        ]
                    ).map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>}
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Start date</span>
                  <input
                    type="date"
                    aria-label="Report start date"
                    value={startDate}
                    onChange={e => setStartDate(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">End date</span>
                  <input
                    type="date"
                    aria-label="Report end date"
                    value={endDate}
                    onChange={e => setEndDate(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                  />
                </label>

                <label className="flex min-w-0 flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Department</span>
                  <select
                    title={selectedDepartment && departmentLabel(selectedDepartment)}
                    value={departmentFilter}
                    onChange={e => setDepartmentFilter(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">{isDepartmentScopedRole(userRole) ? 'Assigned department' : 'All departments'}</option>
                    {!isDepartmentScopedRole(userRole) && (
                      <option value="unassigned">Unassigned</option>
                    )}
                    {missingDepartment && <option value={departmentFilter} disabled>
                      {catalogLoading ? 'Loading department…' : `Unavailable department #${departmentFilter}`}
                    </option>}
                    {departments.map(d => <option key={d.id} value={d.id}>{departmentLabel(d)}</option>)}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Direction</span>
                  <select value={directionFilter} onChange={e => setDirectionFilter(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]">
                    <option value="">All directions</option>
                    <option value="OUTBOUND">Outbound</option>
                    <option value="INBOUND">Inbound</option>
                    <option value="INTERNAL">Internal</option>
                    <option value="PRIVATE_TRUNK">Private Trunk</option>
                    <option value="TRANSIT">Transit</option>
                    <option value="UNKNOWN">Unknown</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Destination</span>
                  <select value={destinationFilter} onChange={e => setDestinationFilter(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]">
                    <option value="">All destinations</option>
                    <option value="LOCAL">Local</option>
                    <option value="NDD">NDD</option>
                    <option value="MOBILE">Mobile</option>
                    <option value="IDD">IDD</option>
                    <option value="TOLL_FREE">Toll-free</option>
                    <option value="INTERNAL">Internal</option>
                    <option value="PRIVATE_TRUNK">Private Trunk</option>
                    <option value="TRANSIT">Transit</option>
                    <option value="SPECIAL_SERVICE">Special service</option>
                    <option value="INVALID">Invalid</option>
                    <option value="UNKNOWN">Unknown</option>
                  </select>
                </label>

                <div className="flex items-end gap-1.5 sm:col-span-2 xl:col-span-3">
                  <label className="flex flex-col gap-1 flex-1 min-w-0">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Search extension, number, account or employee</span>
                    <input
                      type="text"
                      maxLength={80}
                      placeholder="Ext, number, code..."
                      value={searchFilter}
                      onChange={(e) => setSearchFilter(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          refreshPreview();
                        }
                      }}
                      className="glass-input px-2.5 py-1.5 rounded-[11px] w-full"
                    />
                  </label>
                  {hasExtraFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setStartDate('');
                        setEndDate('');
                        setDepartmentFilter('');
                        setDirectionFilter('');
                        setDestinationFilter('');
                        setSearchFilter('');
                        setTrunkFilter('');
                      }}
                      className="glass-btn-secondary px-2.5 py-1.5 rounded-[11px] whitespace-nowrap shrink-0"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {selectedReport === 'trunk_concurrency' && (
                <p className="app-muted leading-relaxed">
                  Peaks use public trunk activity within the selected dates, including calls already in progress.
                  Each matching call counts once. Usage and cost show the full call under its primary route.
                </p>
              )}

              {/* Scope summary line */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
                <span role="status">
                  {[currentDef?.name || preview?.title, dateRangeLabel, currentSiteLabel].filter(Boolean).join(', ')}.{' '}
                  {preview && <strong className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {preview.totalCalls.toLocaleString()} {preview.totalCalls === 1 ? 'call' : 'calls'} in scope
                  </strong>}
                  {preview?.groupBy === 'call' && !fixedGrouping && viewMode === 'standard' && preview.totalCalls > preview.rows.length &&
                    ` · First ${preview.rows.length} calls in preview. Download for all calls.`}
                </span>
                {preview?.reconciliation && preview.reconciliation.totals.calls > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      openReconciliationDrilldown(
                        reportDrillFilter,
                        `${currentDef?.name || 'Report'} · All Matching Calls`
                      )
                    }
                    className="min-h-6 text-[var(--dashboard-accent)] font-medium hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <ExternalLink aria-hidden="true" className="w-3 h-3" />
                    <span>Inspect matching calls ({preview.reconciliation.totals.calls.toLocaleString()})</span>
                  </button>
                )}
              </div>

              {viewMode === 'standard' && preview && rawPreview && (
                <ReportSummaryCharts
                  report={rawPreview}
                  filter={reportDrillFilter}
                  financial={currentDef?.category === 'Financial'}
                  dark={docTheme.dark}
                  accentHue={docTheme.accentHue}
                  onDrill={openReconciliationDrilldown}
                />
              )}

              {/* Usage View vs Cost View Reconciliation Panels */}
              {breakdown && preview && (
                <div className="space-y-4">
                  {/* Shared Reconciliation Totals Bar */}
                  <div className="glass-subsurface border border-[var(--glass-line)] rounded-[14px] p-4 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-7 gap-3">
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">Calls</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                        {preview.reconciliation.totals.calls.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">Answered</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                        {preview.reconciliation.totals.answeredCalls.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">Talk Time</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                        {formatDuration(preview.reconciliation.totals.durationSec)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">Carrier Cost</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                        {formatPhp(preview.reconciliation.totals.baseCostCentavos)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">Internal Charge</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                        {formatPhp(preview.reconciliation.totals.subscriberChargeCentavos)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">VAT</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                        {formatPhp(preview.reconciliation.totals.taxCentavos)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">Total incl. VAT</div>
                      <div className="text-sm font-bold font-mono tabular-nums text-[var(--dashboard-accent)] mt-0.5">
                        {formatPhp(preview.reconciliation.totals.totalWithTaxCentavos)}
                      </div>
                    </div>
                  </div>

                  {/* Interactive Reconciliation Visual Breakdown: Destination Ring & Trunk Attribution */}
                  {preview.reconciliation.totals.calls > 0 && (
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))] gap-3">
                      <div className="flex flex-col min-w-0 glass-subsurface border border-[var(--glass-line)] rounded-[14px] p-3.5">
                        <div className="flex flex-wrap gap-1 items-center justify-between mb-2">
                          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            Destination {viewMode === 'usage' ? 'call share' : 'cost distribution'}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">Click slice to drill down</span>
                        </div>
                        <SegmentedDonutBreakdown
                          items={preview.reconciliation.byDestination.map((row, idx) => {
                            const val = viewMode === 'usage' ? row.calls : row.totalWithTaxCentavos;
                            return {
                              id: String(idx),
                              label: row.label,
                              value: val,
                              formattedValue: viewMode === 'usage' ? row.calls.toLocaleString() : formatPhp(val),
                              color: destinationColor(chartTheme, row.destinationType),
                            };
                          })}
                          totalDisplay={
                            viewMode === 'usage'
                              ? preview.reconciliation.totals.calls.toLocaleString()
                              : formatPhp(preview.reconciliation.totals.totalWithTaxCentavos)
                          }
                          totalLabel={viewMode === 'usage' ? 'Calls' : 'Incl. VAT'}
                          dark={docTheme.dark}
                          accentHue={docTheme.accentHue}
                          formatItemValue={(v) => (viewMode === 'usage' ? v.toLocaleString() : formatPhp(v))}
                          ariaLabel="Destination reconciliation breakdown"
                          onSelect={(item) => {
                            const matched = preview.reconciliation?.byDestination[Number(item.id)];
                            if (matched) {
                              openReconciliationDrilldown(
                                matched.drillFilter,
                                `By Destination: ${matched.label}`,
                                matched.trunkLabel || ''
                              );
                            }
                          }}
                        />
                      </div>

                      <div className="flex flex-col min-w-0 glass-subsurface border border-[var(--glass-line)] rounded-[14px] p-3.5">
                        <div className="flex flex-wrap gap-1 items-center justify-between mb-1">
                          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            Trunk / route {viewMode === 'usage' ? 'volume' : 'cost ranking'}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">Click bar to drill down</span>
                        </div>
                        <HorizontalAttributionChart
                          items={topTrunks.map((row, idx) => ({
                            id: String(idx),
                            label: row.label,
                            value: viewMode === 'usage' ? row.calls : row.totalWithTaxCentavos,
                            secondary: `${row.calls.toLocaleString()} calls · ${formatDuration(row.durationSec)}`,
                            color: chartTheme.series[idx % chartTheme.series.length],
                          }))}
                          dark={docTheme.dark}
                          accentHue={docTheme.accentHue}
                          formatValue={(v) => (viewMode === 'usage' ? v.toLocaleString() : formatPhp(v))}
                          ariaLabel="Trunk and route reconciliation attribution"
                          onSelect={(item) => {
                            const matched = topTrunks[Number(item.id)];
                            if (matched) {
                              openReconciliationDrilldown(
                                matched.drillFilter,
                                `By Trunk / Route: ${matched.label}`,
                                matched.trunkLabel || ''
                              );
                            }
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* 3 Dimension Tables: By Site, By Trunk / Route, By Destination */}
                  <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
                    {(
                      [
                        ['By Site', preview.reconciliation.bySite],
                        ['By Trunk / Route', preview.reconciliation.byTrunk],
                        ['By Destination', preview.reconciliation.byDestination],
                      ] as const
                    ).map(([dimTitle, dimRows]) => (
                      <div
                        key={dimTitle}
                        className="border border-[var(--glass-line)] rounded-[12px] overflow-hidden flex flex-col"
                      >
                        <div className="px-3 py-2 glass-subsurface border-b border-[var(--glass-line)] flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">{dimTitle}</span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">Click row to reconcile calls</span>
                        </div>
                        <div tabIndex={0} role="region" aria-label={`${dimTitle} breakdown table`} className="overflow-x-auto max-h-[240px]">
                          <table className="w-full text-xs">
                            <thead className="border-b border-[var(--glass-line)] text-slate-500 dark:text-slate-400">
                              <tr>
                                <th className="text-left px-3 py-1.5 font-medium">{dimTitle.replace('By ', '')}</th>
                                {viewMode === 'usage' ? (
                                  <>
                                    <th className="text-right px-2 py-1.5 font-medium">Calls</th>
                                    <th className="text-right px-2 py-1.5 font-medium">Ans</th>
                                    <th className="text-right px-3 py-1.5 font-medium">Talk</th>
                                  </>
                                ) : (
                                  <>
                                    <th className="text-right px-2 py-1.5 font-medium">Carrier</th>
                                    <th className="text-right px-2 py-1.5 font-medium">Charge</th>
                                    <th className="text-right px-3 py-1.5 font-medium">incl. VAT</th>
                                  </>
                                )}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--glass-line)]">
                              {dimRows.length === 0 ? (
                                <tr>
                                  <td colSpan={4} className="px-3 py-4 text-center text-slate-500 dark:text-slate-400">
                                    No records
                                  </td>
                                </tr>
                              ) : (
                                dimRows.map((row, idx) => (
                                  <tr
                                    key={`${dimTitle}-${idx}-${row.label}`}
                                    onClick={() =>
                                      openReconciliationDrilldown(
                                        row.drillFilter,
                                        `${dimTitle}: ${row.label}`,
                                        row.trunkLabel || ''
                                      )
                                    }
                                    className="hover:bg-[var(--glass-hover)] cursor-pointer"
                                    title="Click to inspect exact underlying call records"
                                  >
                                    <td className="px-3 py-1.5 font-medium text-slate-900 dark:text-slate-100 max-w-[150px] whitespace-normal">
                                      <button type="button" className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere] hover:underline"
                                        aria-label={`Inspect ${dimTitle} · ${row.label}`}>{row.label}</button>
                                    </td>
                                    {viewMode === 'usage' ? (
                                      <>
                                        <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                                          {row.calls.toLocaleString()}
                                        </td>
                                        <td className="px-2 py-1.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                                          {row.answeredCalls.toLocaleString()}
                                        </td>
                                        <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                          {formatDuration(row.durationSec)}
                                        </td>
                                      </>
                                    ) : (
                                      <>
                                        <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                                          {formatPhp(row.baseCostCentavos)}
                                        </td>
                                        <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                                          {formatPhp(row.subscriberChargeCentavos)}
                                        </td>
                                        <td className="px-3 py-1.5 text-right font-mono tabular-nums font-medium text-[var(--dashboard-accent)]">
                                          {formatPhp(row.totalWithTaxCentavos)}
                                        </td>
                                      </>
                                    )}
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="border border-[var(--glass-line)] rounded-[12px] overflow-hidden">
                {breakdown && (
                  <div className="px-3.5 py-2 glass-subsurface border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      Site · Trunk · Destination Breakdown ({viewMode === 'usage' ? 'Usage View' : 'Cost View'})
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Both views reconcile to the exact same call records
                    </span>
                  </div>
                )}
                <div tabIndex={0} role="region" aria-label={breakdown ? 'Site trunk destination breakdown table' : 'Report preview table'}
                  className="@container overflow-x-auto max-h-[380px]">
                  {preview ? (
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b border-[var(--glass-line)] sticky top-0 z-10">
                        <tr>
                          {preview.columns.map((col, idx) => (
                            <th
                              key={col}
                              className={`px-3 py-2 font-medium whitespace-nowrap ${
                                isNumericReportColumn(col) ? 'text-right' : 'text-left'
                              } ${
                                idx === 0
                                  ? `${firstColumn} z-20 bg-[#f4f7fa]/95 dark:bg-[#102247]/95`
                                  : ''
                              }`}
                            >
                              {col}
                            </th>
                          ))}
                          {breakdown && <th scope="col" className="px-3 py-2 text-right font-medium">Details</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {preview.rows.length === 0 ? (
                          <tr>
                            <td
                              colSpan={preview.columns.length + (breakdown ? 1 : 0)}
                              className="px-4 py-8 text-center text-slate-500 dark:text-slate-400"
                            >
                              No calls in scope for this report and filter combination.
                            </td>
                          </tr>
                        ) : (
                          preview.rows.slice(0, rowLimit).map((row, rIdx) => {
                            const detail = breakdown?.[rIdx];
                            const inspect = detail ? () => openReconciliationDrilldown(
                              detail.drillFilter, detail.label, detail.trunkLabel || ''
                            ) : undefined;
                            return (
                              <tr key={rIdx} onClick={inspect} className={`hover:bg-[var(--glass-hover)] ${detail ? 'cursor-pointer' : ''}`}>
                                {row.map((cell, cIdx) => {
                                  const right = isNumericReportColumn(preview.columns[cIdx]);
                                  return (
                                    <td
                                      key={cIdx}
                                      className={`px-3 py-2 whitespace-nowrap ${
                                        right ? 'text-right font-mono tabular-nums' : 'text-left'
                                      } ${
                                        cIdx === 0
                                          ? `${firstColumn} z-[1] font-medium text-slate-900 dark:text-slate-100 bg-white/95 dark:bg-[#0d1c3d]/95`
                                          : ''
                                      }`}
                                    >
                                      {String(cell)}
                                    </td>
                                  );
                                })}
                                {breakdown && (
                                  <td className="px-3 py-2 text-right whitespace-nowrap">
                                    {detail && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          inspect?.();
                                        }}
                                        className="text-[var(--dashboard-accent)] font-medium hover:underline"
                                        aria-label={`Inspect calls for ${detail.label}`}
                                      >
                                        Calls
                                      </button>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                      {preview.footer && preview.rows.length > 0 && (
                        <tfoot className="glass-subsurface border-t border-[var(--glass-line-2)] font-semibold text-slate-900 dark:text-slate-100">
                          <tr>
                            {preview.footer.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                className={`px-3 py-2 whitespace-nowrap ${
                                  isNumericReportColumn(preview.columns[cIdx]) ? 'text-right font-mono tabular-nums' : 'text-left'
                                } ${
                                  cIdx === 0
                                    ? `${firstColumn} z-[1] bg-[#f4f7fa]/95 dark:bg-[#102247]/95`
                                    : ''
                                }`}
                              >
                                {String(cell)}
                              </td>
                            ))}
                            {breakdown && <td className="px-3 py-2 text-right">{!preview.columns.includes('Site') && 'Total'}</td>}
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  ) : (
                    <div className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                      {previewError ? <span role="alert" className="text-red-800 dark:text-red-200">{previewError}</span>
                        : <span role="status">Loading report…</span>}
                      {invalidColumns && <button type="button" className="glass-btn-secondary p-2 ml-2"
                        onClick={() => setChosenColumns(null)}>Reset columns</button>}
                    </div>
                  )}
                </div>
              </div>
              {previewRows !== undefined && previewRows > rowLimit && (
                <button type="button" className="glass-btn-secondary px-3 py-2 rounded-[11px]"
                  onClick={() => setRowLimit(limit => limit + 100)}>
                  Show more rows ({rowLimit} of {previewRows.toLocaleString()} shown)
                </button>
              )}

              {/* Action row below table */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!preview || preview.rows.length === 0}
                  title="Copy the preview rows. Download CSV for the full report."
                  onClick={handleCopyCsv}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  {copiedCsv ? (
                    <Check aria-hidden="true" className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                  )}
                  <span aria-live="polite">{copiedCsv ? 'Copied CSV' : 'Copy CSV'}</span>
                </button>
                <button
                  type="button"
                  disabled={exportDisabled || !preview}
                  onClick={() => handleExport('csv')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  <Download aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  disabled={exportDisabled || !preview}
                  onClick={() => handleExport('xlsx')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  <FileSpreadsheet aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Export Excel</span>
                </button>
                <button
                  type="button"
                  disabled={exportDisabled || !preview}
                  onClick={() => handleExport('pdf')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  <FileText aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Export PDF</span>
                </button>
              </div>
            </div>
          </section>

          {canManageSchedules && (
            <ReportSchedulesPanel schedules={schedules} catalogError={catalogError} sites={reportSites} departments={departments}
              siteId={numericSiteId} reportType={selectedReport} reportName={currentDef?.name ?? selectedReport}
              current={preview ? currentReportSettings : undefined} saved={availableReports} reload={loadReports}
              refreshKey={deliveryRefreshKey} onDeliveryActivity={() => setDeliveryRefreshKey(k => k + 1)} />
          )}

          {canViewDeliveries && <DeliveryLogPanel canRetry={canManageSchedules} refreshKey={deliveryRefreshKey}
            onRetry={() => setDeliveryRefreshKey(k => k + 1)} />}

          <section className="@container glass-panel rounded-[18px] overflow-hidden [overflow-wrap:anywhere]">
            <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Export archive</h2>
              {!catalogError && !catalogLoading && <span className="text-[11px] app-muted tabular-nums">
                {availableFiles} {availableFiles === 1 ? 'file' : 'files'} available
              </span>}
            </div>
            {downloadFailure?.archive && <p role="alert" className="px-4 py-2 text-xs text-red-700 dark:text-red-300">
              {downloadFailure.file.fileName} · {downloadFailure.message}
            </p>}
            <div tabIndex={0} role="region" aria-label="Export archive" aria-busy={catalogLoading}
              className="divide-y divide-[var(--glass-line)] text-xs max-h-60 overflow-y-auto">
              {catalogLoading ? <p role="status" className="p-4 app-muted">Refreshing exports…</p> :
                catalogError ? <div className="p-4 flex flex-wrap items-center gap-2">
                  <span>{jobs.length ? 'Export list may be out of date.' : 'Export archive unavailable.'}</span>
                  <button type="button" className="glass-btn-secondary rounded-[10px] px-3 py-2"
                    onClick={() => void loadReports()}>Retry archive</button>
                </div> : !jobs.length && (
                  <p className="p-4 app-muted">No exported report files yet. Use CSV, Excel, or PDF export above to generate one.</p>
                )}
              {jobs.map(j => (
                <div key={j.id} className="px-4 py-3 flex flex-col @min-[440px]:flex-row @min-[440px]:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono font-medium">{j.file_name || `Report #${j.id}`}</p>
                    <p className="app-muted tabular-nums">{j.row_count} rows · {j.format.toUpperCase()} · {j.generated_by} · {formatServerTime(j.created_at)}</p>
                  </div>
                  {!j.file_available && <span className="app-muted shrink-0">Export file unavailable</span>}
                  {j.file_available && j.file_name && <button type="button" disabled={exporting} aria-label={`Download ${j.file_name}`}
                    onClick={() => j.file_name && void downloadFile({ jobId: j.id, fileName: j.file_name }, true)}
                    className="glass-btn-secondary px-3 py-2 rounded-[10px] shrink-0 disabled:opacity-60">
                    {downloading === j.id ? 'Downloading…' : 'Download'}
                  </button>}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Reconciliation Calls Drill-Down Modal */}
      <Modal
        open={Boolean(drillFilter)}
        onClose={closeDrilldown}
        ariaLabelledBy="reconciliation-drilldown-title"
        size="6xl"
        panelClassName="max-h-[88dvh] flex flex-col overflow-y-auto [overflow-wrap:anywhere]"
      >
        <div className="px-4 py-3 shrink-0 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 id="reconciliation-drilldown-title" className="text-sm font-semibold text-strong">
              {drillTitle}
            </h3>
            <p className="text-xs text-muted mt-0.5">
              These calls match the selected breakdown and report filters.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 ml-auto">
            {onNavigateCalls && drillData && (
              <button
                type="button"
                onClick={() => {
                  if (!drillFilter) return;
                  const preset = buildCallPresetFromDrillFilter(drillFilter, drillTitle);
                  closeDrilldown();
                  onNavigateCalls(preset);
                }}
                className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <ExternalLink aria-hidden="true" className="w-3.5 h-3.5" />
                <span>Open in Call Records</span>
              </button>
            )}
            <button
              type="button"
              onClick={closeDrilldown}
              className="glass-btn-secondary p-1.5 rounded-[11px] shrink-0"
              aria-label="Close drill-down"
            >
              <X aria-hidden="true" className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 overflow-y-auto @container" key={drillPage}>
          {drillData && (
            <div className="px-4 py-3 glass-subsurface border-b border-[var(--glass-line)] grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Calls</div>
                <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {drillData.totals.calls.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Answered</div>
                <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {drillData.totals.answeredCalls.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Talk Time</div>
                <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatDuration(drillData.totals.durationSec)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Carrier Cost</div>
                <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatPhp(drillData.totals.baseCostCentavos)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Internal Charge</div>
                <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatPhp(drillData.totals.subscriberChargeCentavos)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">VAT</div>
                <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatPhp(drillData.totals.taxCentavos)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Total incl. VAT</div>
                <div className="font-mono font-bold tabular-nums text-[var(--dashboard-accent)]">
                  {formatPhp(drillData.totals.totalWithTaxCentavos)}
                </div>
              </div>
            </div>
          )}

          {drillError ? (
            <div role="alert" className="p-4 text-xs text-red-700 dark:text-red-300">
              {drillError}
              <button type="button" className="glass-btn-secondary ml-2 px-3 py-2"
                onClick={() => drillFilter && openReconciliationDrilldown(drillFilter, drillTitle, drillTrunkLabel, drillPage)}>
                Retry loading calls
              </button>
            </div>
          ) : drillLoading && !drillData ? (
            <div role="status" className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Loading underlying call records...
            </div>
          ) : !drillData || drillData.items.length === 0 ? (
            <div role="status" className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No call records matched this slice.
            </div>
          ) : (
            <ReportCallsTable calls={drillData.items} onInspect={setSelectedDrillCallId} />
          )}
        </div>

        {drillData && drillData.total > drillData.limit && (
          <div className="px-4 py-2 border-t border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <span className="text-slate-600 dark:text-slate-400 tabular-nums">
              Showing {((drillData.page - 1) * drillData.limit + 1).toLocaleString()}–
              {Math.min(drillData.page * drillData.limit, drillData.total).toLocaleString()} of{' '}
              {drillData.total.toLocaleString()} matching calls
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={drillLoading || drillData.page <= 1}
                onClick={() => {
                  if (drillFilter) openReconciliationDrilldown(drillFilter, drillTitle, drillTrunkLabel, drillData.page - 1);
                }}
                className="glass-btn-secondary px-2.5 py-1 rounded-[9px] font-medium disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={drillLoading || drillData.page * drillData.limit >= drillData.total}
                onClick={() => {
                  if (drillFilter) openReconciliationDrilldown(drillFilter, drillTitle, drillTrunkLabel, drillData.page + 1);
                }}
                className="glass-btn-secondary px-2.5 py-1 rounded-[9px] font-medium disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </Modal>

      <CallDetailDrawer
        callId={selectedDrillCallId}
        initialTab="accounting"
        onClose={() => setSelectedDrillCallId(null)}
      />

      <Modal
        open={confirmDeleteReport !== null}
        onClose={() => { if (!deletingReport) setConfirmDeleteReport(null); }}
        ariaLabelledBy="confirm-delete-report-title"
        size="sm"
        panelClassName="p-5 space-y-4"
      >
        <div>
          <h2 id="confirm-delete-report-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Remove saved report?
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
            Remove <strong className="break-words">“{confirmDeleteReport?.name}”</strong> from your saved reports?
            Existing call records and exports are not affected.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={deletingReport}
            onClick={() => setConfirmDeleteReport(null)}
            className="glass-btn-secondary px-3 py-1.5 rounded-[10px] text-xs font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={deletingReport}
            onClick={() => {
              if (confirmDeleteReport) void removeSavedReport(confirmDeleteReport.id);
            }}
            className="px-3 py-1.5 rounded-[10px] text-xs font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
          >
            {deletingReport ? 'Removing...' : 'Remove report'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
