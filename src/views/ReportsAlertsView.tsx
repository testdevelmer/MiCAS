import { phpToCentavos } from '../lib/money.ts';
import { fixedReportGrouping, isNumericReportColumn } from '../lib/report-columns.ts';
import { ReportSummaryCharts } from '../components/charts/ReportSummaryCharts.tsx';
import type { ReportDatasetResult as ReportPreviewData, ReportDrillFilter, ReportViewMode, ReconciliationTotals } from '../server/reports.ts';
import { escapeCsvCell } from '../lib/csv.ts';
import { PeriodComparison } from '../components/PeriodComparison.tsx';
import { Check, ChevronDown, Columns3, Copy, Download, ExternalLink, FileSpreadsheet, FileText, GitCompareArrows, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CallDetailDrawer } from '../components/CallDetailDrawer.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import {
  HorizontalAttributionChart,
  SegmentedDonutBreakdown,
} from '../components/charts/TelemetryCharts.tsx';
import { apiDownload, apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import { destinationColor, getChartTheme, useDocumentTheme } from '../lib/chart-theme.ts';
import { isDepartmentScopedRole } from '../lib/permissions.ts';
import { formatEmployeeExtension } from '../lib/formatEmployeeExtension.ts';
import type { CallFilterPreset, CallRecordRow, ReportScheduleRun, ReportSettings, SavedReport, UserRole } from '../types/smdr.ts';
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

interface ReportDepartmentOption {
  id: number;
  name: string;
  division: string;
}

interface ReportJob {
  id: number;
  report_type: string;
  format: string;
  file_name: string;
  row_count: number;
  generated_by: string;
  created_at: string;
}

interface ReportSchedule {
  id: number;
  name: string;
  report_type: string;
  frequency: string;
  format: string;
  recipients: string;
  enabled: number;
  configured?: number;
  missing_settings?: number;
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
  onAlertsChanged?: () => void;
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

export function ReportsAlertsView({
  mode,
  siteFilter,
  userRole,
  onAlertsChanged,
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
  const [departments, setDepartments] = useState<ReportDepartmentOption[]>([]);
  const [jobs, setJobs] = useState<ReportJob[]>([]);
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
  const availableReports = savedReports.filter(report => !report.unavailable);
  const [savedName, setSavedName] = useState('');
  const [activeSavedReport, setActiveSavedReport] = useState<number | null>(null);
  const [savedSite, setSavedSite] = useState<{ id?: number; global: string } | null>(null);
  const [chosenColumns, setChosenColumns] = useState<string[] | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [comparePeriods, setComparePeriods] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [copiedCsv, setCopiedCsv] = useState(false);
  const [drillFilter, setDrillFilter] = useState<ReportDrillFilter | null>(null);
  const [drillTitle, setDrillTitle] = useState('');
  const [drillTrunkLabel, setDrillTrunkLabel] = useState('');
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState('');
  const [drillData, setDrillData] = useState<{
    items: CallRecordRow[];
    total: number;
    page: number;
    limit: number;
    totals: ReconciliationTotals;
  } | null>(null);
  const [selectedDrillCallId, setSelectedDrillCallId] = useState<number | null>(null);
  const [showAddSchedule, setShowAddSchedule] = useState(false);
  const [schedName, setSchedName] = useState('Monthly department chargeback');
  const [schedFrequency, setSchedFrequency] = useState('monthly');
  const [scheduleTemplate, setScheduleTemplate] = useState('monthly');
  const [historySchedule, setHistorySchedule] = useState<number | null>(null);
  const [scheduleRuns, setScheduleRuns] = useState<ReportScheduleRun[]>([]);
  const [scheduleBusy, setScheduleBusy] = useState<number | null>(null);
  const [schedFormat, setSchedFormat] = useState<'pdf' | 'xlsx' | 'csv'>('pdf');
  const [schedRecipients, setSchedRecipients] = useState('');

  // Alerts state
  const [alertTab, setAlertTab] = useState<'feed' | 'rules' | 'delivery'>('feed');
  const [alertFilter, setAlertFilter] = useState<'all' | 'open' | 'ack'>('all');
  const [alertPage, setAlertPage] = useState(1);
  const [loadingAlerts, setLoadingAlerts] = useState(true);
  const alertRequest = useRef(0);
  const alertFeedRef = useRef<HTMLDivElement>(null);
  const [refreshAlerts, setRefreshAlerts] = useState(0);
  const [ruleDrafts, setRuleDrafts] = useState<Record<number, string>>({});
  const [savingRuleId, setSavingRuleId] = useState<number | null>(null);
  const [ackingAll, setAckingAll] = useState(false);
  const [alerts, setAlerts] = useState<{
    rules: AlertRule[];
    events: AlertEvent[];
    pagination?: { page: number; pages: number; total: number; open: number; throughId: number | null };
    departmentSpend?: DepartmentSpend[];
  }>({
    rules: [],
    events: [],
    departmentSpend: [],
  });

  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const catalogSectionRef = useRef<HTMLElement | null>(null);
  const catalogRequest = useRef(0);
  const historyRequest = useRef(0);
  const drillRequestRef = useRef(0);
  const [catalogHeight, setCatalogHeight] = useState<number | null>(null);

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
    const requestId = ++catalogRequest.current;
    try {
      const res = await apiFetch<{
        catalog: ReportItem[];
        groupOptions?: ReportGroupOption[];
        sites?: ReportSiteOption[];
        departments?: ReportDepartmentOption[];
        jobs: ReportJob[];
        schedules?: ReportSchedule[];
      }>('/api/v1/reports/catalog');
      if (requestId !== catalogRequest.current) return;
      setCatalog(res.catalog);
      setGroupOptions(res.groupOptions ?? []);
      setReportSites(res.sites ?? []);
      setDepartments(res.departments ?? []);
      setJobs(res.jobs);
      setSchedules(res.schedules ?? []);
      const saved = await apiFetch<{ reports: SavedReport[] }>('/api/v1/reports/saved');
      if (requestId === catalogRequest.current) setSavedReports(saved.reports);
    } catch (err) {
      if (requestId !== catalogRequest.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load report catalog');
    }
  }

  useEffect(() => {
    if (mode !== 'reports') return;
    setRowLimit(100);
    setCopiedCsv(false);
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

  async function openReconciliationDrilldown(filter: ReportDrillFilter, title: string, trunkLabel = '', page = 1) {
    const requestId = ++drillRequestRef.current;
    setDrillFilter(filter);
    setDrillTitle(title);
    setDrillTrunkLabel(trunkLabel);
    setDrillData(null);
    setDrillLoading(true);
    setDrillError('');
    try {
      const res = await apiFetch<{
        items: CallRecordRow[];
        total: number;
        page: number;
        limit: number;
        totals: ReconciliationTotals;
      }>('/api/v1/reports/drilldown', {
        method: 'POST',
        body: JSON.stringify({
          ...filter,
          departmentId: filter.departmentUnassigned ? 'unassigned' : filter.departmentId,
          page,
          limit: 25,
        }),
      });
      if (requestId === drillRequestRef.current) setDrillData(res);
    } catch (err) {
      if (requestId === drillRequestRef.current) {
        setDrillError(err instanceof Error ? err.message : 'Failed to load reconciliation calls');
      }
    } finally {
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
      departmentId: filter.departmentUnassigned ? 'unassigned' : filter.departmentId,
      direction: filter.direction,
      destinationType: filter.destinationType === 'INTERNAL' ? 'PRIVATE_NETWORK' : filter.destinationType,
      trunkKey: filter.trunkKey,
      trunkLabel: drillTrunkLabel || filter.trunkKey,
      search: filter.search,
      defaultDrawerTab: 'accounting',
      scopeLabel: title,
    };
  }

  function loadAlerts() {
    setRefreshAlerts(value => value + 1);
  }

  useEffect(() => {
    if (mode !== 'alerts') return;
    const seq = ++alertRequest.current;
    const controller = new AbortController();
    setLoadingAlerts(true);
    setErrorMsg('');
    const qs = new URLSearchParams({ status: alertFilter, page: String(alertPage) });
    if (numericSiteId) qs.set('siteId', String(numericSiteId));
    apiFetch<typeof alerts>(`/api/v1/alerts?${qs}`, { signal: controller.signal }).then(res => {
      if (seq !== alertRequest.current || controller.signal.aborted) return;
      setAlerts(res);
      setAlertPage(res.pagination?.page ?? 1);
    }).catch(err => {
      if (controller.signal.aborted || seq !== alertRequest.current) return;
      setAlerts({ rules: [], events: [] });
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load alerts');
    }).finally(() => {
      if (!controller.signal.aborted && seq === alertRequest.current) setLoadingAlerts(false);
    });
    return () => controller.abort();
  }, [mode, numericSiteId, alertFilter, alertPage, refreshAlerts]);

  useEffect(() => {
    setNotice('');
    setErrorMsg('');
    if (mode === 'reports') {
      setSavedSite(null);
      setActiveSavedReport(null);
      loadReports();
    }
  }, [mode, siteFilter]);

  async function handleExport(format: 'csv' | 'xlsx' | 'pdf') {
    if (!preview) return;
    setExporting(true);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ jobId: number; fileName: string }>('/api/v1/reports/generate', {
        method: 'POST',
        body: JSON.stringify({
          reportType: selectedReport,
          format,
          ...currentReportSettings,
        }),
      });
      await apiDownload(`/api/v1/reports/${res.jobId}/download`, res.fileName);
      setNotice(`Generated and downloaded ${res.fileName}.`);
      loadReports();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Report export failed');
    } finally {
      setExporting(false);
    }
  }

  async function handleCopyCsv() {
    if (!preview) return;
    setErrorMsg('');
    const rows = [preview.columns, ...preview.rows];
    if (preview.footer) rows.push(preview.footer);
    try {
      const text = rows.map(row => row.map(escapeCsvCell).join(',')).join('\n');
      await navigator.clipboard.writeText(text);
      setCopiedCsv(true);
      setTimeout(() => setCopiedCsv(false), 1800);
    } catch {
      setErrorMsg('Clipboard access is unavailable. Use CSV download instead.');
    }
  }

  async function saveCurrentReport(event: FormEvent) {
    event.preventDefault();
    if (!preview) return;
    setErrorMsg('');
    try {
      const saved = await apiFetch<{ id: number }>('/api/v1/reports/saved', {
        method: 'POST', body: JSON.stringify({
          name: savedName.trim(), reportType: selectedReport, filters: currentReportSettings,
        }),
      });
      setActiveSavedReport(saved.id);
      setSavedName('');
      setNotice('Report settings saved.');
      await loadReports();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save report.');
    }
  }

  function applySavedReport(report: SavedReport) {
    const filters = report.filters;
    setTierFilter('ALL');
    setTrunkFilter(filters.trunkKey ?? '');
    const departmentId = filters.departmentId ? String(filters.departmentId) : '';
    const group = filters.groupBy ?? catalog.find((item) => item.id === report.reportType)?.defaultGroup ?? 'dept';
    setActiveSavedReport(report.id);
    setSelectedReport(report.reportType);
    setGroupBy(group);
    setSavedSite(filters.siteId === numericSiteId ? null : { id: filters.siteId, global: siteFilter });
    setStartDate(filters.startDate ?? '');
    setEndDate(filters.endDate ?? '');
    setDepartmentFilter(departmentId);
    setDirectionFilter(filters.direction ?? '');
    setDestinationFilter(filters.destinationType === 'INTERNAL' ? 'PRIVATE_NETWORK' : filters.destinationType ?? '');
    setSearchFilter(filters.search ?? '');
    setViewMode(filters.viewMode ?? 'standard');
    setChosenColumns(filters.columns ?? null);
    refreshPreview();
  }

  function selectReport(item: ReportItem) {
    setSelectedReport(item.id);
    setSavedSite(null);
    setTrunkFilter('');
    setChosenColumns(null);
    setActiveSavedReport(null);
    setGroupBy(item.defaultGroup || groupBy);
    refreshPreview();
  }

  async function removeSavedReport(id: number) {
    try {
      await apiFetch('/api/v1/reports/saved/' + id, { method: 'DELETE' });
      setActiveSavedReport(active => active === id ? null : active);
      await loadReports();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to remove saved report.');
    }
  }

  async function loadScheduleHistory(id: number) {
    const requestId = ++historyRequest.current;
    setHistorySchedule(id);
    setScheduleRuns([]);
    try {
      const response = await apiFetch<{ runs: ReportScheduleRun[] }>(`/api/v1/reports/schedules/${id}/runs`);
      if (requestId === historyRequest.current) setScheduleRuns(response.runs);
    } catch (err) {
      if (requestId === historyRequest.current) setErrorMsg(err instanceof Error ? err.message : 'Unable to load run history.');
    }
  }

  async function executeSchedule(schedule: ReportSchedule) {
    setScheduleBusy(schedule.id);
    setErrorMsg('');
    try {
      if (!schedule.configured) {
        await apiFetch(`/api/v1/reports/schedules/${schedule.id}`, {
          method: 'PUT', body: JSON.stringify({ activateExecution: true, enabled: true }),
        });
        setNotice('Automatic execution enabled.');
        await loadReports();
      } else {
        await apiFetch(`/api/v1/reports/schedules/${schedule.id}/run`, { method: 'POST' });
        setDeliveryRefreshKey((k) => k + 1);
        await loadScheduleHistory(schedule.id);
        await loadReports();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to execute the schedule.');
    } finally {
      setScheduleBusy(null);
    }
  }

  async function handleToggleSchedule(s: ReportSchedule) {
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; enabled: boolean }>(`/api/v1/reports/schedules/${s.id}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !s.enabled }),
      });
      setNotice(`Scheduled report "${s.name}" ${res.enabled ? 'activated' : 'paused'}.`);
      await loadReports();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update scheduled report');
    }
  }

  async function handleCreateSchedule(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setNotice('');
    const createdName = schedName.trim();
    const saved = availableReports.find((report) => `saved:${report.id}` === scheduleTemplate);
    if (scheduleTemplate === 'current' && !preview) return;
    if (scheduleTemplate.startsWith('saved:') && !saved) {
      setErrorMsg('Select an available saved report before scheduling.');
      return;
    }
    const templateReport = scheduleTemplate === 'monthly' ? 'monthly_accounting'
      : scheduleTemplate === 'weekly' ? 'unanswered_failed' : selectedReport;
    try {
      await apiFetch('/api/v1/reports/schedules', {
        method: 'POST',
        body: JSON.stringify({
          name: createdName,
          reportType: saved?.reportType ?? templateReport,
          filters: saved?.filters ?? (scheduleTemplate === 'current' ? currentReportSettings : {
            groupBy: scheduleTemplate === 'weekly' ? 'call' : 'dept',
          }),
          frequency: schedFrequency,
          activateExecution: true,
          format: schedFormat,
          recipients: schedRecipients,
          enabled: true,
        }),
      });
      setSchedName(scheduleTemplate === 'weekly' ? 'Weekly call exceptions' : 'Monthly department chargeback');
      setSchedRecipients('');
      setShowAddSchedule(false);
      setNotice(`Added scheduled report "${createdName}".`);
      await loadReports();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to add scheduled report');
    }
  }

  async function handleAckAlert(id: number) {
    setErrorMsg('');
    try {
      await apiFetch(`/api/v1/alerts/${id}/acknowledge`, { method: 'POST' });
      loadAlerts();
      onAlertsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to acknowledge alert');
    }
  }

  async function handleAckAllAlerts() {
    if (!alerts.pagination?.throughId || loadingAlerts || ackingAll) return;
    setAckingAll(true);
    setErrorMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; updated: number }>('/api/v1/alerts/acknowledge-all', {
        method: 'POST',
        body: JSON.stringify({ siteId: numericSiteId, throughId: alerts.pagination.throughId }),
      });
      setNotice(
        res.updated > 0
          ? `Acknowledged ${res.updated} open alert${res.updated === 1 ? '' : 's'}.`
          : 'No open alerts remaining.'
      );
      loadAlerts();
      onAlertsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to acknowledge open alerts');
    } finally {
      setAckingAll(false);
    }
  }

  async function handleToggleRule(rule: AlertRule) {
    setSavingRuleId(rule.id);
    setErrorMsg('');
    setNotice('');
    try {
      await apiFetch(`/api/v1/alerts/rules/${rule.id}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      setNotice(`${rule.name} ${rule.enabled ? 'disabled' : 'enabled'}.`);
      loadAlerts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update alert rule');
    } finally {
      setSavingRuleId(null);
    }
  }

  async function handleSaveRuleThreshold(rule: AlertRule) {
    if (savingRuleId !== null) return;
    setErrorMsg('');
    setNotice('');
    const draft = ruleDrafts[rule.id] ?? ruleToDisplayThreshold(rule);
    const rawThreshold = displayToRawThreshold(rule, draft);
    if (rawThreshold === null) {
      const unit = ruleUnitLabel(rule.rule_type) ?? 'value';
      setErrorMsg(`Enter a positive ${unit} threshold for ${rule.name}.`);
      return;
    }
    setSavingRuleId(rule.id);
    try {
      await apiFetch(`/api/v1/alerts/rules/${rule.id}`, {
        method: 'PUT',
        body: JSON.stringify({ thresholdValue: rawThreshold }),
      });
      // Preserve unrelated edits and any new input made while this save was pending.
      setRuleDrafts(prev => {
        if (prev[rule.id] !== draft) return prev;
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
      setNotice(`Updated threshold for ${rule.name}.`);
      loadAlerts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update threshold');
    } finally {
      setSavingRuleId(null);
    }
  }

  if (mode === 'alerts') {
    const openCount = alerts.pagination?.open ?? 0;
    const filteredEvents = alerts.events;
    const pagination = alerts.pagination;
    const goToAlertPage = (page: number) => {
      setAlertPage(page);
      alertFeedRef.current?.scrollIntoView({ block: 'start' });
      alertFeedRef.current?.focus({ preventScroll: true });
    };
    const gridRules = alerts.rules.filter((r) => r.rule_type !== 'dept_spend_limit');
    const deptRule = alerts.rules.find((r) => r.rule_type === 'dept_spend_limit') ?? null;
    const deptSpendList = alerts.departmentSpend ?? [];
    const maxDeptSpend = Math.max(...deptSpendList.map((d) => d.subscriberChargeCentavos), 1);
    const deptLimitCentavos =
      deptRule && deptRule.threshold_value > 0 ? deptRule.threshold_value : maxDeptSpend;
    const deptDraft = deptRule ? ruleDrafts[deptRule.id] ?? ruleToDisplayThreshold(deptRule) : '25000';
    const deptSavedDisplay = deptRule ? ruleToDisplayThreshold(deptRule) : '25000';
    const invalidDeptDraft = !!deptRule && displayToRawThreshold(deptRule, deptDraft) === null;
    const deptDirty = Boolean(deptRule && deptDraft !== deptSavedDisplay);

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Alerts</h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              {pagination ? `${openCount} open ${openCount === 1 ? 'alert needs' : 'alerts need'} attention` :
                loadingAlerts ? 'Loading alerts…' : 'Alert count unavailable'} · Rules evaluate completed SMDR records
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={alertTab === 'delivery' ? () => setDeliveryRefreshKey((k) => k + 1) : loadAlerts}
              className="glass-btn-secondary p-2 rounded-[11px] shrink-0"
              title="Refresh alerts"
              aria-label="Refresh alerts"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            {alertTab === 'feed' && openCount > 0 && canAckAlerts && (
              <button
                type="button"
                disabled={ackingAll || loadingAlerts}
                onClick={handleAckAllAlerts}
                className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-xs font-medium whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{ackingAll ? 'Acknowledging...' : `Acknowledge all open (${openCount})`}</span>
              </button>
            )}
            <div className="glass-seg" role="tablist" aria-label="Alerts workspace view">
              <button
                type="button"
                role="tab"
                aria-selected={alertTab === 'feed'}
                onClick={() => setAlertTab('feed')}
                className="glass-seg-btn text-slate-700 dark:text-slate-300"
              >
                Alert Feed
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={alertTab === 'rules'}
                onClick={() => setAlertTab('rules')}
                className="glass-seg-btn text-slate-700 dark:text-slate-300"
              >
                Call Accounting Rules
              </button>
              {canViewDeliveries && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={alertTab === 'delivery'}
                  onClick={() => setAlertTab('delivery')}
                  className="glass-seg-btn text-slate-700 dark:text-slate-300"
                >
                  Delivery Log &amp; Retries
                </button>
              )}
            </div>
          </div>
        </div>

        {notice && (
          <div className="glass-notice px-4 py-2.5 text-xs rounded-[14px] text-slate-900 dark:text-slate-100">
            {notice}
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="px-4 py-2.5 text-xs rounded-[14px] border border-red-400/40 bg-red-500/15 backdrop-blur-sm text-red-900 dark:text-red-200">
            {errorMsg}
          </div>
        )}

        {/* Keep unfinished SMTP and webhook edits when switching tabs. */}
        <div hidden={alertTab !== 'feed'} className="@container">
          <div className={canViewDeliveries ? 'grid items-start gap-5 @min-[900px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]' : ''}>
            <div ref={alertFeedRef} tabIndex={-1} aria-busy={loadingAlerts} className="min-w-0 break-words space-y-4 ui-view-enter scroll-mt-24">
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
                        onClick={() => { setAlertFilter(id); setAlertPage(1); }}
                        className="glass-seg-btn text-slate-700 dark:text-slate-300"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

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
                            {formatTimestamp(ev.created_at)}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {onNavigateCalls && ev.logical_call_id && (
                            <button
                              type="button"
                              onClick={() => onNavigateCalls({ callId: ev.logical_call_id! })}
                              className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[11px] font-medium whitespace-nowrap"
                            >
                              <ExternalLink className="w-3 h-3" />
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
                              onClick={() => handleAckAlert(ev.id)}
                              className="glass-btn-primary inline-flex items-center gap-1 px-3 py-1.5 rounded-[11px] font-semibold whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Acknowledge</span>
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
            {canViewDeliveries && (
              <NotificationSettingsPanel
                canEdit={!userRole || userRole === 'Super Administrator' || userRole === 'System Administrator'}
                onDeliveryActivity={() => setDeliveryRefreshKey((k) => k + 1)}
              />
            )}
          </div>
        </div>
        {alertTab === 'rules' && (
          <div key="rules" className="space-y-5 ui-view-enter">
            {/* Call Accounting Rules Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {gridRules.map((r) => {
                const unit = ruleUnitLabel(r.rule_type);
                const draftVal = ruleDrafts[r.id] ?? ruleToDisplayThreshold(r);
                const savedDisplay = ruleToDisplayThreshold(r);
                const isDirty = draftVal !== savedDisplay;
                const invalidDraft = isDirty && displayToRawThreshold(r, draftVal) === null;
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
                          disabled={!canManageSchedules || savingRuleId !== null}
                          onClick={() => handleToggleRule(r)}
                          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-50 mt-0.5 ${
                            r.enabled ? 'bg-[var(--accent-primary)]' : 'bg-slate-300 dark:bg-slate-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                              r.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                      </div>

                      {unit && (
                        <div className="flex flex-wrap items-end gap-2 text-xs">
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">{unit}</span>
                            <input
                              type="number"
                              min={unit === 'PHP' ? 0.01 : unit === 'Calls' ? 2 : 0}
                              step={unit === 'PHP' ? '0.01' : unit === 'Calls' ? '1' : 'any'}
                              aria-invalid={invalidDraft}
                              disabled={!canManageSchedules}
                              value={draftVal}
                              onChange={(e) =>
                                setRuleDrafts((prev) => ({
                                  ...prev,
                                  [r.id]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && canManageSchedules && isDirty && !invalidDraft) {
                                  e.preventDefault();
                                  handleSaveRuleThreshold(r);
                                }
                              }}
                              className="glass-input w-28 px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                              aria-label={`${r.name} (${unit})`}
                            />
                          </label>
                          {invalidDraft && <span role="alert" className="text-red-700 dark:text-red-300">
                            {unit === 'Calls' ? 'Enter a whole number of at least 2.' : unit === 'PHP'
                              ? 'Enter ₱0.01 to ₱1,000,000 with at most two decimal places.' : 'Enter at least one second in minutes.'}
                          </span>}
                          {canManageSchedules && isDirty && (
                            <button
                              type="button"
                              disabled={savingRuleId !== null || invalidDraft}
                              onClick={() => handleSaveRuleThreshold(r)}
                              className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold"
                            >
                              {savingRuleId === r.id ? 'Saving...' : 'Save'}
                            </button>
                          )}
                        </div>
                      )}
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
                          <ExternalLink className="w-3 h-3" />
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
                    disabled={!canManageSchedules || savingRuleId !== null}
                    onClick={() => handleToggleRule(deptRule)}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-50 mt-0.5 ${
                      deptRule.enabled ? 'bg-[var(--accent-primary)]' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                        deptRule.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                )}
              </div>

              {deptRule && (
                <div className="flex flex-wrap items-end gap-2 text-xs">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">Limit (PHP)</span>
                    <input
                      type="number"
                      min={0.01}
                      step="0.01"
                      aria-invalid={invalidDeptDraft}
                      disabled={!canManageSchedules}
                      value={deptDraft}
                      onChange={(e) =>
                        setRuleDrafts((prev) => ({
                          ...prev,
                          [deptRule.id]: e.target.value,
                        }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canManageSchedules && deptDirty && !invalidDeptDraft) {
                          e.preventDefault();
                          handleSaveRuleThreshold(deptRule);
                        }
                      }}
                      className="glass-input w-36 px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                      aria-label="Department spending limit (PHP)"
                    />
                  </label>
                  {invalidDeptDraft && <span role="alert" className="text-red-700 dark:text-red-300">
                    Enter ₱0.01 to ₱1,000,000 with at most two decimal places.
                  </span>}
                  {canManageSchedules && deptDirty && (
                    <button
                      type="button"
                      disabled={savingRuleId !== null || invalidDeptDraft}
                      onClick={() => handleSaveRuleThreshold(deptRule)}
                      className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold"
                    >
                      {savingRuleId === deptRule.id ? 'Saving...' : 'Save'}
                    </button>
                  )}
                </div>
              )}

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

        {canViewDeliveries && alertTab === 'delivery' && <DeliveryLogPanel canRetry={canManageSchedules} refreshKey={deliveryRefreshKey} />}
      </div>
    );
  }

  const filteredCatalog =
    tierFilter === 'ALL' ? catalog : catalog.filter((item) => item.priority === tierFilter);
  const currentDef = catalog.find((item) => item.id === selectedReport);
  const tierDisplay: Record<string, string> = { P0: 'Core', P1: 'Standard', P2: 'Advanced' };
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

  const previewRows = viewMode === 'standard' ? preview?.rows.length : preview?.reconciliation?.combined.length;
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
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={exporting || !preview}
            onClick={() => handleExport('csv')}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            disabled={exporting || !preview}
            onClick={() => handleExport('xlsx')}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            disabled={exporting || !preview}
            onClick={() => handleExport('pdf')}
            className="glass-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[11px] whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>{exporting ? 'Exporting...' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="glass-notice px-4 py-2.5 text-xs rounded-[14px] text-slate-900 dark:text-slate-100">
          {notice}
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="px-4 py-2.5 text-xs rounded-[14px] border border-red-400/40 bg-red-500/15 backdrop-blur-sm text-red-900 dark:text-red-200">
          {errorMsg}
        </div>
      )}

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

          <div className="p-2 flex-1 min-h-0 overflow-y-auto space-y-0.5">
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
                      color: 'var(--dashboard-accent)',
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
            <div className="grid grid-cols-1 items-center gap-3 @min-[540px]:grid-cols-[1fr_auto] @min-[1050px]:grid-cols-[auto_minmax(0,1fr)_auto]">
              <h2 id="saved-reports-title" className="text-sm font-semibold">Saved reports</h2>
              <form onSubmit={saveCurrentReport}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 @min-[540px]:col-span-2 @min-[540px]:row-start-2 @min-[540px]:grid-cols-[1fr_1fr_auto] @min-[1050px]:col-span-1 @min-[1050px]:row-start-auto">
                <div className="col-span-2 flex min-w-0 gap-2 @min-[540px]:col-span-1">
                  <select aria-label="Open saved report" className="glass-input min-w-0 flex-1 p-2 h-9" value={activeSavedReport ?? ''}
                    onChange={(event) => {
                      const report = availableReports.find((item) => item.id === Number(event.target.value));
                      if (report) applySavedReport(report);
                      else setActiveSavedReport(null);
                    }}>
                    <option value="">Open saved report…</option>
                    {availableReports.map((report) => <option key={report.id} value={report.id}>{report.name}</option>)}
                  </select>
                  {activeSavedReport && (
                    <button type="button" aria-label="Remove saved report" title="Remove saved report"
                      className="glass-btn-secondary grid size-9 shrink-0 place-items-center"
                      onClick={() => void removeSavedReport(activeSavedReport)}>
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <input aria-label="Saved report name" placeholder="Report name" required maxLength={100}
                  className="glass-input min-w-0 p-2 h-9" value={savedName} onChange={(event) => setSavedName(event.target.value)} />
                <button className="glass-btn-secondary px-3 h-9 font-medium disabled:opacity-50" type="submit" disabled={!preview}>Save current report</button>
              </form>
              <div className="flex flex-wrap items-center gap-2 @min-[1050px]:border-l @min-[1050px]:border-[var(--glass-line)] @min-[1050px]:pl-3">
                {hasColumns && (
                  <button type="button" aria-label={`Report columns, ${visibleColumns.length} of ${availableColumns.length} selected`} aria-expanded={columnsOpen} aria-controls="report-column-options"
                    className="glass-btn-secondary inline-flex flex-auto justify-center items-center gap-1.5 px-3 h-9 font-medium aria-expanded:ring-1 ring-[var(--dashboard-accent)]"
                    onClick={() => setColumnsOpen(!columnsOpen)}>
                    <Columns3 className="hidden size-3.5 @min-[310px]:block" aria-hidden="true" />
                    <span className="hidden @min-[420px]:inline">Report columns</span>
                    <span className="@min-[420px]:hidden">Columns</span>
                    <span className="tabular-nums text-muted">{visibleColumns.length}/{availableColumns.length}</span>
                    <ChevronDown className={`size-3.5 ${columnsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                )}
                <button type="button" aria-pressed={comparePeriods} aria-label="Compare with previous period"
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
            {savedReports.filter(report => report.unavailable).map(report => (
              <div key={report.id} className="flex flex-wrap items-center gap-2">
                <span className="break-all">Unable to read the settings for “{report.name}”. Recreate this report to use it.</span>
                <button type="button" className="glass-btn-secondary px-2 py-1"
                  aria-label={`Remove unavailable report ${report.name}`}
                  onClick={() => void removeSavedReport(report.id)}>Remove</button>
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
                <div className="glass-seg" role="tablist" aria-label="Report reconciliation view">
                  {(
                    [
                      ['standard', 'Summary'],
                      ['usage', 'Usage View'],
                      ['cost', 'Cost View'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={viewMode === id}
                      onClick={() => {
                        if (viewMode === id) return;
                        setViewMode(id);
                        setChosenColumns(null);
                      }}
                      className="glass-seg-btn text-slate-700 dark:text-slate-300"
                    >
                      {label}
                    </button>
                  ))}
                </div>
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

            <div className="p-5 space-y-4 text-xs">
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

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Department</span>
                  <select
                    value={departmentFilter}
                    onChange={e => setDepartmentFilter(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">{isDepartmentScopedRole(userRole) ? 'Assigned department' : 'All departments'}</option>
                    {!isDepartmentScopedRole(userRole) && (
                      <option value="unassigned">Unassigned</option>
                    )}
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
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
                    <option value="PRIVATE_NETWORK">Private / Tie</option>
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

              {/* Scope summary line */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
                <span role="status">
                  {currentDef?.name || preview?.title}, {dateRangeLabel}, {currentSiteLabel}.{' '}
                  {preview && <strong className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {preview.totalCalls.toLocaleString()} calls in scope
                  </strong>}
                  {preview?.groupBy === 'call' && viewMode === 'standard' && preview.totalCalls > preview.rows.length &&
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
                    className="text-[var(--dashboard-accent)] font-medium hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <ExternalLink className="w-3 h-3" />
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
              {(viewMode === 'usage' || viewMode === 'cost') && preview?.reconciliation ? (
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
                        <div className="overflow-x-auto max-h-[240px]">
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
                                    <td className="px-3 py-1.5 font-medium text-slate-900 dark:text-slate-100 max-w-[150px] truncate">
                                      <button type="button" className="max-w-full truncate hover:underline"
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

                  {/* Combined Site x Trunk x Destination Reconciliation Table */}
                  <div className="border border-[var(--glass-line)] rounded-[12px] overflow-hidden">
                    <div className="px-3.5 py-2 glass-subsurface border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Site · Trunk · Destination Breakdown ({viewMode === 'usage' ? 'Usage View' : 'Cost View'})
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Both views reconcile to the exact same call records
                      </span>
                    </div>
                    <div className="overflow-x-auto max-h-[340px]">
                      <table className="w-full text-xs">
                        <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b border-[var(--glass-line)] sticky top-0 z-10">
                          <tr>
                            <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Site</th>
                            <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Trunk / Route</th>
                            <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Destination</th>
                            {viewMode === 'usage' ? (
                              <>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Calls</th>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Answered</th>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Talk time</th>
                              </>
                            ) : (
                              <>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Calls</th>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Carrier cost</th>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Internal charge</th>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">VAT</th>
                                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Total incl. VAT</th>
                              </>
                            )}
                            <th className="text-right px-3 py-2 font-medium whitespace-nowrap"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--glass-line)]">
                          {preview.reconciliation.combined.length === 0 ? (
                            <tr>
                              <td
                                colSpan={viewMode === 'usage' ? 7 : 9}
                                className="px-4 py-8 text-center text-slate-500 dark:text-slate-400"
                              >
                                No calls in scope for this report and filter combination.
                              </td>
                            </tr>
                          ) : (
                            preview.reconciliation.combined.slice(0, rowLimit).map((row, idx) => (
                              <tr
                                key={`combined-${idx}-${row.label}`}
                                onClick={() =>
                                  openReconciliationDrilldown(
                                    row.drillFilter,
                                    row.label,
                                    row.trunkLabel || ''
                                  )
                                }
                                className="hover:bg-[var(--glass-hover)] cursor-pointer"
                              >
                                <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                  {row.siteName || 'Unknown Site'}
                                </td>
                                <td className="px-3 py-2 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                  {row.trunkLabel || 'Internal / No Trunk'}
                                </td>
                                <td className="px-3 py-2 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                  {row.destinationLabel || row.destinationType || '-'}
                                </td>
                                {viewMode === 'usage' ? (
                                  <>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                      {row.calls.toLocaleString()}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                      {row.answeredCalls.toLocaleString()}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                      {formatDuration(row.durationSec)}
                                    </td>
                                  </>
                                ) : (
                                  <>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                      {row.calls.toLocaleString()}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                      {formatPhp(row.baseCostCentavos)}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                      {formatPhp(row.subscriberChargeCentavos)}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                      {formatPhp(row.taxCentavos)}
                                    </td>
                                    <td className="px-3 py-2 text-right font-mono tabular-nums font-medium text-[var(--dashboard-accent)] whitespace-nowrap">
                                      {formatPhp(row.totalWithTaxCentavos)}
                                    </td>
                                  </>
                                )}
                                <td className="px-3 py-2 text-right whitespace-nowrap">
                                  <button type="button" className="text-[var(--dashboard-accent)] font-medium hover:underline"
                                    aria-label={`Inspect calls for ${row.label}`}>
                                    Calls
                                  </button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                        {preview.reconciliation.combined.length > 0 && (
                          <tfoot className="glass-subsurface border-t border-[var(--glass-line-2)] font-semibold text-slate-900 dark:text-slate-100">
                            <tr>
                              <td className="px-3 py-2 whitespace-nowrap">Total</td>
                              <td className="px-3 py-2 whitespace-nowrap text-slate-500 dark:text-slate-400">All Trunks</td>
                              <td className="px-3 py-2 whitespace-nowrap text-slate-500 dark:text-slate-400">All Destinations</td>
                              {viewMode === 'usage' ? (
                                <>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                    {preview.reconciliation.totals.calls.toLocaleString()}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                    {preview.reconciliation.totals.answeredCalls.toLocaleString()}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                    {formatDuration(preview.reconciliation.totals.durationSec)}
                                  </td>
                                </>
                              ) : (
                                <>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                    {preview.reconciliation.totals.calls.toLocaleString()}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                    {formatPhp(preview.reconciliation.totals.baseCostCentavos)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                    {formatPhp(preview.reconciliation.totals.subscriberChargeCentavos)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                    {formatPhp(preview.reconciliation.totals.taxCentavos)}
                                  </td>
                                  <td className="px-3 py-2 text-right font-mono tabular-nums text-[var(--dashboard-accent)] whitespace-nowrap">
                                    {formatPhp(preview.reconciliation.totals.totalWithTaxCentavos)}
                                  </td>
                                </>
                              )}
                              <td className="px-3 py-2" />
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                  </div>
                </div>
              ) : (
                /* Standard Summary Output Table */
                <div className="border border-[var(--glass-line)] rounded-[12px] overflow-hidden">
                  <div className="overflow-x-auto max-h-[380px]">
                    {preview ? (
                      <table className="w-full text-xs">
                        <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b border-[var(--glass-line)] sticky top-0 z-10">
                          <tr>
                            {preview.columns.map((col, idx) => (
                              <th
                                key={col}
                                className={`px-3 py-2 font-medium whitespace-nowrap ${
                                  isNumericReportColumn(col) ? 'text-right' : 'text-left'
                                }`}
                              >
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--glass-line)]">
                          {preview.rows.length === 0 ? (
                            <tr>
                              <td
                                colSpan={preview.columns.length}
                                className="px-4 py-8 text-center text-slate-500 dark:text-slate-400"
                              >
                                No calls in scope for this report and filter combination.
                              </td>
                            </tr>
                          ) : (
                            preview.rows.slice(0, rowLimit).map((row, rIdx) => (
                              <tr key={rIdx} className="hover:bg-[var(--glass-hover)]">
                                {row.map((cell, cIdx) => {
                                  const right = isNumericReportColumn(preview.columns[cIdx]);
                                  return (
                                    <td
                                      key={cIdx}
                                      className={`px-3 py-2 whitespace-nowrap ${
                                        right ? 'text-right font-mono tabular-nums' : 'text-left'
                                      } ${cIdx === 0 ? 'font-medium text-slate-900 dark:text-slate-100' : ''}`}
                                    >
                                      {String(cell)}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))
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
                                  }`}
                                >
                                  {String(cell)}
                                </td>
                              ))}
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
              )}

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
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedCsv ? 'Copied CSV' : 'Copy CSV'}</span>
                </button>
                <button
                  type="button"
                  disabled={exporting || !preview}
                  onClick={() => handleExport('csv')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  disabled={exporting || !preview}
                  onClick={() => handleExport('xlsx')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Export Excel</span>
                </button>
                <button
                  type="button"
                  disabled={exporting || !preview}
                  onClick={() => handleExport('pdf')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap disabled:opacity-50"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Export PDF</span>
                </button>
              </div>
            </div>
          </section>

          {/* Scheduled Reports Card */}
          <section className="glass-panel rounded-[18px] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Scheduled reports</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Runs at 06:00 in the enterprise time zone. Reports cover the previous completed calendar period.
                </p>
              </div>
              {canManageSchedules && (
                <button
                  type="button"
                  onClick={() => setShowAddSchedule((v) => !v)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showAddSchedule ? 'Close' : 'Add schedule'}</span>
                </button>
              )}
            </div>

            {showAddSchedule && canManageSchedules && (
              <form
                onSubmit={handleCreateSchedule}
                className="p-4 border-b border-[var(--glass-line)] glass-subsurface grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs items-end ui-notice-enter"
              >
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Report preset</span>
                  <select value={scheduleTemplate} className="glass-input px-2.5 py-1.5"
                    onChange={(event) => {
                      const value = event.target.value;
                      setScheduleTemplate(value);
                      if (value === 'monthly' || value === 'weekly') {
                        setSchedFrequency(value);
                        setSchedName(value === 'monthly' ? 'Monthly department chargeback' : 'Weekly call exceptions');
                      }
                    }}>
                    <option value="monthly">Monthly department chargeback</option>
                    <option value="weekly">Weekly call exceptions</option>
                    <option value="current">Current report settings</option>
                    {availableReports.map((report) => <option key={report.id} value={`saved:${report.id}`}>{report.name}</option>)}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Schedule name</span>
                  <input
                    type="text"
                    required
                    placeholder="Monthly Department Rollup"
                    value={schedName}
                    onChange={(e) => setSchedName(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Cadence</span>
                  <select value={schedFrequency} onChange={(event) => setSchedFrequency(event.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]">
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly · Monday</option>
                    <option value="monthly">Monthly · First day</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Format</span>
                  <select
                    value={schedFormat}
                    onChange={(e) => setSchedFormat(e.target.value as 'pdf' | 'xlsx' | 'csv')}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="pdf">PDF</option>
                    <option value="xlsx">Excel (.xlsx)</option>
                    <option value="csv">CSV</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Recipients</span>
                  <input
                    type="text"
                    required
                    placeholder="finance@example.com"
                    value={schedRecipients}
                    onChange={(e) => setSchedRecipients(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  />
                </label>
                <button
                  type="submit"
                  disabled={scheduleTemplate === 'current' && !preview}
                  className="glass-btn-primary px-3 py-1.5 rounded-[11px] font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  Save schedule
                </button>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b border-[var(--glass-line)]">
                  <tr>
                    <th className="text-left px-4 py-2 font-medium">Report</th>
                    <th className="text-left px-4 py-2 font-medium">Schedule</th>
                    <th className="text-left px-4 py-2 font-medium">Format</th>
                    <th className="text-left px-4 py-2 font-medium">Recipients</th>
                    <th className="text-right px-4 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--glass-line)]">
                  {schedules.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                        No scheduled deliveries configured.
                      </td>
                    </tr>
                  ) : (
                    schedules.map((s) => (
                      <tr key={s.id} className="hover:bg-[var(--glass-hover)]">
                        <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                          {s.name}
                          {Boolean(s.missing_settings) && (
                            <p className="mt-1 max-w-xs whitespace-normal text-xs text-amber-800 dark:text-amber-200">
                              This older schedule has no saved filters. Enabling it includes all sites and departments.
                              Create a new schedule to limit the results.
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{s.frequency}</td>
                        <td className="px-4 py-2.5 font-mono uppercase text-slate-600 dark:text-slate-300">
                          {s.format}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{s.recipients}</td>
                        <td className="px-4 py-2.5 text-right">
                          {canManageSchedules && (
                            <div className="mb-1 flex flex-wrap justify-end gap-2">
                              <button type="button" className="glass-btn-secondary px-2 py-1"
                                onClick={() => void loadScheduleHistory(s.id)}>History</button>
                              <button type="button" className="glass-btn-secondary px-2 py-1"
                                disabled={scheduleBusy !== null}
                                onClick={() => void executeSchedule(s)}>
                                {scheduleBusy === s.id ? 'Working…' : s.configured ? 'Run now' : 'Enable runs'}
                              </button>
                            </div>
                          )}
                          {canManageSchedules && s.configured ? (
                            <button
                              type="button"
                              onClick={() => handleToggleSchedule(s)}
                              className={`font-semibold hover:underline ${
                                s.enabled
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                              title="Click to toggle schedule Active / Paused"
                            >
                              {s.enabled ? 'Active' : 'Paused'}
                            </button>
                          ) : (
                            <span
                              className={`font-semibold ${
                                s.enabled
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {s.configured ? (s.enabled ? 'Active' : 'Paused') : 'Setup required'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {historySchedule !== null && (
            <section className="glass-panel space-y-2 rounded-[18px] p-4 text-xs">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">{schedules.find((schedule) => schedule.id === historySchedule)?.name} · Run history</h2>
                <button type="button" className="glass-btn-secondary px-2 py-1"
                  onClick={() => setHistorySchedule(null)}>Close history</button>
              </div>
              {!scheduleRuns.length && <p>No recorded runs.</p>}
              <ul className="max-h-80 divide-y divide-[var(--glass-line)] overflow-auto">
                {scheduleRuns.map((run) => (
                  <li key={run.id} className="space-y-1 py-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span>{formatTimestamp(run.started_at)} UTC · {run.start_date} to {run.end_date} · {run.status}</span>
                      {run.job_id && <button type="button" className="glass-btn-secondary px-2 py-1"
                        onClick={() => {
                          apiDownload(`/api/v1/reports/${run.job_id}/download`, run.file_name || 'scheduled-report')
                            .catch((error) => setErrorMsg(error.message));
                        }}>Download export</button>}
                    </div>
                    {run.error && <p>{run.error}</p>}
                    {run.deliveries.map((delivery) => (
                      <p key={delivery.recipient}>{delivery.recipient} · {delivery.status === 'unconfigured'
                        ? 'Mail transport unconfigured'
                        : delivery.status === 'submitted' ? 'Accepted by mail transport'
                          : delivery.status === 'retrying' ? 'Queued for automatic retry' : delivery.status === 'pending' ? 'Pending delivery' : 'Delivery failed'}
                        {delivery.error && ` · ${delivery.error}`}</p>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {canViewDeliveries && <DeliveryLogPanel canRetry={canManageSchedules} refreshKey={deliveryRefreshKey} />}

          {/* Export Archive Card (Retained for re-downloading past CSV / XLSX / PDF artifacts) */}
          <section className="glass-panel rounded-[18px] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--glass-line)] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Export archive</h2>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {jobs.length} files
              </span>
            </div>
            <div className="divide-y divide-[var(--glass-line)] text-xs max-h-60 overflow-y-auto">
              {jobs.length === 0 ? (
                <div className="p-4 text-slate-500 dark:text-slate-400">
                  No exported report files yet. Use CSV, Excel, or PDF export above to generate one.
                </div>
              ) : (
                jobs.map((j) => (
                  <div key={j.id} className="px-5 py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-mono font-medium truncate text-slate-900 dark:text-slate-100">
                        {j.file_name}
                      </div>
                      <div className="text-slate-600 dark:text-slate-400 tabular-nums">
                        {j.row_count} rows · {j.format.toUpperCase()} · {j.generated_by} · {formatTimestamp(j.created_at)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        apiDownload(`/api/v1/reports/${j.id}/download`, j.file_name).catch((err) =>
                          setErrorMsg(err instanceof Error ? err.message : 'Download failed')
                        )
                      }
                      className="text-[var(--dashboard-accent)] font-semibold hover:underline shrink-0"
                    >
                      Download
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Reconciliation Calls Drill-Down Modal */}
      <Modal
        open={Boolean(drillFilter)}
        onClose={() => setDrillFilter(null)}
        ariaLabelledBy="reconciliation-drilldown-title"
        size="6xl"
        panelClassName="max-h-[88vh] flex flex-col overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 id="reconciliation-drilldown-title" className="text-sm font-semibold text-strong truncate">
              {drillTitle}
            </h3>
            <p className="text-xs text-muted mt-0.5">
              These calls match the selected breakdown and report filters.
            </p>
          </div>
              <div className="flex items-center gap-2 shrink-0">
                {onNavigateCalls && drillData && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!drillFilter) return;
                      const preset = buildCallPresetFromDrillFilter(drillFilter, drillTitle);
                      setDrillFilter(null);
                      onNavigateCalls(preset);
                    }}
                    className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open in Call Records</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDrillFilter(null)}
                  className="glass-btn-secondary p-1.5 rounded-[11px] shrink-0"
                  aria-label="Close drill-down"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {drillData && (
              <div className="px-5 py-3 glass-subsurface border-b border-[var(--glass-line)] grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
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

            <div className="flex-1 overflow-auto">
              {drillError ? (
                <div className="p-6 text-xs text-red-700 dark:text-red-300">{drillError}</div>
              ) : drillLoading && !drillData ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  Loading underlying call records...
                </div>
              ) : !drillData || drillData.items.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  No call records matched this slice.
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead className="glass-subsurface border-b border-[var(--glass-line)] text-slate-600 dark:text-slate-400 sticky top-0 z-10">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Time</th>
                      <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Extension / Employee</th>
                      <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Site / Trunk</th>
                      <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Other Party</th>
                      <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Dir / Dest</th>
                      <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Talk</th>
                      <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Carrier Cost</th>
                      <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Internal</th>
                      <th className="text-right px-3 py-2 font-medium whitespace-nowrap">VAT</th>
                      <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Total incl. VAT</th>
                      <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Rule</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {drillData.items.map((c) => {
                      const extLabel = c.extension_number || c.calling_party;
                      const otherParty = c.normalized_number || c.dialed_digits || c.called_party || '-';
                      const trunkDisplay = c.trunk_group_name
                        ? `${c.trunk_group_name}${c.trunk_identifier ? ` (${c.trunk_identifier})` : ''}`
                        : c.trunk_identifier || 'No Trunk';
                      return (
                        <tr
                          key={c.id}
                          onClick={() => setSelectedDrillCallId(c.id)}
                          className="hover:bg-[var(--glass-hover)] cursor-pointer"
                          title="Click to inspect tariff version, matched rule, and calculation trace"
                        >
                          <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">
                            <button type="button" aria-label={`Inspect call #${c.id}`} className="hover:underline">
                              {formatTimestamp(c.started_at)}
                            </button>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className={c.employee_name ? 'font-medium text-slate-900 dark:text-slate-100' : 'font-mono font-medium text-slate-900 dark:text-slate-100'}>
                              {formatEmployeeExtension(c.employee_name, extLabel)}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-slate-300">
                            {c.site_name} · {trunkDisplay}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">{otherParty}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {c.direction} / {c.destination_type}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatDuration(c.total_duration_sec)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatPhp(c.base_cost_centavos)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatPhp(c.subscriber_charge_centavos)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatPhp(c.tax_centavos)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-[var(--dashboard-accent)] whitespace-nowrap">
                            {formatPhp(c.subscriber_charge_centavos + c.tax_centavos)}
                          </td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-300 whitespace-nowrap max-w-[160px] truncate">
                            {c.matched_rule_name || c.rate_version_name || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {drillData && drillData.total > 0 && (
              <div className="px-5 py-3 border-t border-[var(--glass-line)] flex items-center justify-between gap-3 text-xs">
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
    </div>
  );
}
