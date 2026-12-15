import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  PhoneIncoming,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  Search,
  UserX,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CallDetailDrawer } from '../components/CallDetailDrawer.tsx';
import { apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import type {
  CallDirectionBucket,
  CallDirectionSummary,
  CallFilterPreset,
  CallRecordRow,
  SiteCollectionGap,
  UnknownExtensionCallRow,
  UnknownExtensionSummaryItem,
  ZeroUsageExtensionRow,
} from '../types/smdr.ts';

interface CallRecordsViewProps {
  siteFilter: string;
  initialFilters?: CallFilterPreset | null;
  onClearInitialFilters?: () => void;
}

type RecordsViewMode = 'calls' | 'unknown_extensions' | 'zero_usage';
type SortKey = 'started_at' | 'duration' | 'base_cost' | 'charge' | 'total_with_tax';

const EMPTY_BUCKET: CallDirectionBucket = {
  count: 0,
  answeredCount: 0,
  durationSec: 0,
  baseCostCentavos: 0,
  subscriberChargeCentavos: 0,
  taxCentavos: 0,
};

const EMPTY_DIRECTION_SUMMARY: CallDirectionSummary = {
  ALL: { ...EMPTY_BUCKET },
  OUTBOUND: { ...EMPTY_BUCKET },
  INBOUND: { ...EMPTY_BUCKET },
  INTERNAL: { ...EMPTY_BUCKET },
};

function centavosToPhpInput(val?: number): string {
  if (val === undefined || !Number.isFinite(val)) return '';
  const php = val / 100;
  return Number.isInteger(php) ? String(php) : php.toFixed(2);
}

function phpInputToCentavos(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  return String(Math.round(Number(trimmed) * 100));
}

function getCallResolvedExtension(c: CallRecordRow): string {
  const raw = (c.resolved_extension ?? c.extension_number ?? '').trim();
  if (raw) return raw;
  const fallback = (c.direction === 'INBOUND' ? c.called_party : c.calling_party)?.trim() || '';
  if (!fallback || /^(system|unknown)$/i.test(fallback) || /^[txc]\d+$/i.test(fallback)) return '';
  return fallback;
}

function formatCallOwnerExtension(c: CallRecordRow): string {
  const ext = getCallResolvedExtension(c);
  const emp = c.employee_name?.trim();
  if (emp && ext) return `${emp} - ${ext}`;
  if (emp) return emp;
  if (ext) return ext;
  return c.site_name;
}

function formatPartyWithEmployee(party: string, employeeName?: string | null): string {
  const cleanParty = party?.trim() || '—';
  const emp = employeeName?.trim();
  if (emp && cleanParty !== '—') return `${emp} - ${cleanParty}`;
  return cleanParty;
}

export function CallRecordsView({ siteFilter, initialFilters, onClearInitialFilters }: CallRecordsViewProps) {
  const [viewMode, setViewMode] = useState<RecordsViewMode>(initialFilters?.view || 'calls');

  // Main Call Records state
  const [calls, setCalls] = useState<CallRecordRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [directionCounts, setDirectionCounts] = useState<{ ALL: number; OUTBOUND: number; INBOUND: number; INTERNAL: number }>({
    ALL: 0,
    OUTBOUND: 0,
    INBOUND: 0,
    INTERNAL: 0,
  });
  const [directionSummary, setDirectionSummary] = useState<CallDirectionSummary>(EMPTY_DIRECTION_SUMMARY);
  const [summaryLoaded, setSummaryLoaded] = useState(false);

  const [direction, setDirection] = useState(initialFilters?.direction || 'ALL');
  const [destType, setDestType] = useState(initialFilters?.destinationType || 'ALL');
  const [billingStatus, setBillingStatus] = useState(initialFilters?.billingStatus || 'ALL');
  const [outcome, setOutcome] = useState(initialFilters?.outcome || 'ALL');
  const [searchField, setSearchField] = useState<NonNullable<CallFilterPreset['searchField']>>(initialFilters?.searchField || 'any');
  const [searchOp, setSearchOp] = useState<NonNullable<CallFilterPreset['searchOp']>>(initialFilters?.searchOp || 'contains');
  const [search, setSearch] = useState(initialFilters?.search || '');
  const [debouncedSearch, setDebouncedSearch] = useState(initialFilters?.search || '');
  const [startDate, setStartDate] = useState(initialFilters?.startDate || '');
  const [endDate, setEndDate] = useState(initialFilters?.endDate || '');
  const [minDur, setMinDur] = useState(initialFilters?.minDur !== undefined ? String(initialFilters.minDur) : '');

  // Independent finance charge filters (in PHP display units)
  const [minBaseCostPhp, setMinBaseCostPhp] = useState(centavosToPhpInput(initialFilters?.minBaseCost));
  const [maxBaseCostPhp, setMaxBaseCostPhp] = useState(centavosToPhpInput(initialFilters?.maxBaseCost));
  const [minSubtotalPhp, setMinSubtotalPhp] = useState(
    centavosToPhpInput(initialFilters?.minSubtotal ?? initialFilters?.minCost)
  );
  const [maxSubtotalPhp, setMaxSubtotalPhp] = useState(centavosToPhpInput(initialFilters?.maxSubtotal));
  const [minTotalWithTaxPhp, setMinTotalWithTaxPhp] = useState(centavosToPhpInput(initialFilters?.minTotalWithTax));
  const [maxTotalWithTaxPhp, setMaxTotalWithTaxPhp] = useState(centavosToPhpInput(initialFilters?.maxTotalWithTax));

  // Drill-through scope filters
  const [departmentId, setDepartmentId] = useState<number | 'unassigned' | null>(initialFilters?.departmentId ?? null);
  const [departmentName, setDepartmentName] = useState<string>(initialFilters?.departmentName || '');
  const [billingPeriodId, setBillingPeriodId] = useState<number | null>(initialFilters?.billingPeriodId ?? null);
  const [periodLabel, setPeriodLabel] = useState<string>(initialFilters?.periodLabel || '');
  const [overrideSiteId, setOverrideSiteId] = useState<number | null>(initialFilters?.siteId ?? null);
  const [extensionScope, setExtensionScope] = useState<
    Pick<CallFilterPreset, 'extensionNumber' | 'pbxId' | 'employeeId'> | null | undefined
  >(initialFilters);
  const extensionNumber = extensionScope?.extensionNumber;
  const pbxId = extensionScope?.pbxId;
  const employeeId = extensionScope?.employeeId;
  const [trunkKey, setTrunkKey] = useState<string>(initialFilters?.trunkKey || '');
  const [trunkLabel, setTrunkLabel] = useState<string>(initialFilters?.trunkLabel || '');
  const [scopeLabel, setScopeLabel] = useState<string>(initialFilters?.scopeLabel || '');
  const [defaultDrawerTab, setDefaultDrawerTab] = useState<CallFilterPreset['defaultDrawerTab']>(initialFilters?.defaultDrawerTab);

  const [afterHoursOnly, setAfterHoursOnly] = useState(Boolean(initialFilters?.afterHours));
  const [sortBy, setSortBy] = useState<SortKey>('started_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Unknown Extensions view state
  const [unknownExceptionType, setUnknownExceptionType] = useState<'ALL' | 'missing_directory' | 'unassigned_on_date'>('ALL');
  const [unknownCalls, setUnknownCalls] = useState<UnknownExtensionCallRow[]>([]);
  const [unknownSummary, setUnknownSummary] = useState({
    totalCalls: 0,
    missingDirectoryCalls: 0,
    unassignedOnDateCalls: 0,
    distinctExtensions: 0,
  });
  const [unknownByExtension, setUnknownByExtension] = useState<UnknownExtensionSummaryItem[]>([]);
  const [unknownTotal, setUnknownTotal] = useState(0);
  const [unknownPage, setUnknownPage] = useState(1);

  // Zero Usage view state
  const [zeroSilenceFilter, setZeroSilenceFilter] = useState<'ALL' | 'genuine' | 'gap'>('ALL');
  const [zeroRows, setZeroRows] = useState<ZeroUsageExtensionRow[]>([]);
  const [zeroSiteGaps, setZeroSiteGaps] = useState<SiteCollectionGap[]>([]);
  const [zeroPeriod, setZeroPeriod] = useState<{ start: string; end: string }>({ start: '', end: '' });
  const [zeroSummary, setZeroSummary] = useState({
    totalAssignedInventory: 0,
    zeroUsageCount: 0,
    genuineZeroUsageCount: 0,
    collectionGapCount: 0,
    sitesWithGapsCount: 0,
  });
  const [zeroTotal, setZeroTotal] = useState(0);
  const [zeroPage, setZeroPage] = useState(1);

  const [exportOpen, setExportOpen] = useState(false);
  const [copyNotice, setCopyNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedCallId, setSelectedCallId] = useState<number | null>(null);

  useEffect(() => {
    if (!initialFilters) return;
    setViewMode(initialFilters.view || 'calls');
    setDirection(initialFilters.direction || 'ALL');
    setDestType(initialFilters.destinationType || 'ALL');
    setBillingStatus(initialFilters.billingStatus || 'ALL');
    setOutcome(initialFilters.outcome || 'ALL');
    setSearchField(initialFilters.searchField || 'any');
    setSearchOp(initialFilters.searchOp || 'contains');
    setSearch(initialFilters.search || '');
    setDebouncedSearch(initialFilters.search || '');
    setStartDate(initialFilters.startDate || '');
    setEndDate(initialFilters.endDate || '');
    setMinDur(initialFilters.minDur !== undefined ? String(initialFilters.minDur) : '');
    setMinBaseCostPhp(centavosToPhpInput(initialFilters.minBaseCost));
    setMaxBaseCostPhp(centavosToPhpInput(initialFilters.maxBaseCost));
    setMinSubtotalPhp(centavosToPhpInput(initialFilters.minSubtotal ?? initialFilters.minCost));
    setMaxSubtotalPhp(centavosToPhpInput(initialFilters.maxSubtotal));
    setMinTotalWithTaxPhp(centavosToPhpInput(initialFilters.minTotalWithTax));
    setMaxTotalWithTaxPhp(centavosToPhpInput(initialFilters.maxTotalWithTax));
    setDepartmentId(initialFilters.departmentId ?? null);
    setDepartmentName(initialFilters.departmentName || '');
    setBillingPeriodId(initialFilters.billingPeriodId ?? null);
    setPeriodLabel(initialFilters.periodLabel || '');
    setOverrideSiteId(initialFilters.siteId ?? null);
    setExtensionScope(initialFilters);
    setTrunkKey(initialFilters.trunkKey || '');
    setTrunkLabel(initialFilters.trunkLabel || '');
    setScopeLabel(initialFilters.scopeLabel || '');
    setDefaultDrawerTab(initialFilters.defaultDrawerTab);
    setAfterHoursOnly(Boolean(initialFilters.afterHours));
  }, [initialFilters]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadSeqRef = useRef(0);

  async function loadCalls(targetPage = page) {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({
        page: String(targetPage),
        limit: '25',
        direction,
        destinationType: destType,
        billingStatus,
        outcome,
        sortBy,
        sortDir,
      });
      if (overrideSiteId) {
        qs.set('siteId', String(overrideSiteId));
      } else if (siteFilter !== 'all') {
        qs.set('siteId', siteFilter);
      }
      if (pbxId !== undefined) qs.set('pbxId', String(pbxId));
      if (employeeId !== undefined) qs.set('employeeId', String(employeeId));
      if (extensionNumber !== undefined) qs.set('extensionNumber', extensionNumber);
      if (departmentId !== null) qs.set('departmentId', String(departmentId));
      if (billingPeriodId !== null) qs.set('billingPeriodId', String(billingPeriodId));
      if (trunkKey) qs.set('trunkKey', trunkKey);
      if (debouncedSearch.trim()) {
        qs.set('search', debouncedSearch.trim());
        qs.set('searchField', searchField);
        qs.set('searchOp', searchOp);
      }
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      if (minDur.trim() !== '' && /^\d+$/.test(minDur.trim())) qs.set('minDur', minDur.trim());

      const minBaseC = phpInputToCentavos(minBaseCostPhp);
      const maxBaseC = phpInputToCentavos(maxBaseCostPhp);
      const minSubC = phpInputToCentavos(minSubtotalPhp);
      const maxSubC = phpInputToCentavos(maxSubtotalPhp);
      const minTotC = phpInputToCentavos(minTotalWithTaxPhp);
      const maxTotC = phpInputToCentavos(maxTotalWithTaxPhp);
      if (minBaseC !== null) qs.set('minBaseCost', minBaseC);
      if (maxBaseC !== null) qs.set('maxBaseCost', maxBaseC);
      if (minSubC !== null) qs.set('minSubtotal', minSubC);
      if (maxSubC !== null) qs.set('maxSubtotal', maxSubC);
      if (minTotC !== null) qs.set('minTotalWithTax', minTotC);
      if (maxTotC !== null) qs.set('maxTotalWithTax', maxTotC);
      if (afterHoursOnly) qs.set('afterHours', '1');

      const res = await apiFetch<{
        items: CallRecordRow[];
        total: number;
        page: number;
        directionCounts?: { ALL: number; OUTBOUND: number; INBOUND: number; INTERNAL: number };
        directionSummary?: CallDirectionSummary;
      }>(`/api/v1/calls?${qs}`);
      if (seq !== loadSeqRef.current) return;
      setCalls(res.items);
      setTotal(res.total);
      setPage(res.page);
      if (res.directionCounts) {
        setDirectionCounts(res.directionCounts);
      }
      if (res.directionSummary) {
        setDirectionSummary(res.directionSummary);
      } else if (res.directionCounts) {
        setDirectionSummary({
          ALL: { ...EMPTY_BUCKET, count: res.directionCounts.ALL },
          OUTBOUND: { ...EMPTY_BUCKET, count: res.directionCounts.OUTBOUND },
          INBOUND: { ...EMPTY_BUCKET, count: res.directionCounts.INBOUND },
          INTERNAL: { ...EMPTY_BUCKET, count: res.directionCounts.INTERNAL },
        });
      }
      setSummaryLoaded(true);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load call records');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }

  async function loadUnknownExtensions(targetPage = unknownPage) {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({
        view: 'unknown_extensions',
        page: String(targetPage),
        limit: '25',
        exceptionType: unknownExceptionType,
      });
      if (overrideSiteId) {
        qs.set('siteId', String(overrideSiteId));
      } else if (siteFilter !== 'all') {
        qs.set('siteId', siteFilter);
      }
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      if (debouncedSearch.trim()) qs.set('search', debouncedSearch.trim());

      const res = await apiFetch<{
        summary: {
          totalCalls: number;
          missingDirectoryCalls: number;
          unassignedOnDateCalls: number;
          distinctExtensions: number;
        };
        summaryByExtension: UnknownExtensionSummaryItem[];
        items: UnknownExtensionCallRow[];
        total: number;
        page: number;
      }>(`/api/v1/calls/exceptions?${qs}`);
      if (seq !== loadSeqRef.current) return;
      setUnknownSummary(res.summary);
      setUnknownByExtension(res.summaryByExtension ?? []);
      setUnknownCalls(res.items);
      setUnknownTotal(res.total);
      setUnknownPage(res.page);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load unknown extension exceptions');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }

  async function loadZeroUsage(targetPage = zeroPage) {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({
        view: 'zero_usage',
        page: String(targetPage),
        limit: '25',
        silenceFilter: zeroSilenceFilter,
      });
      if (overrideSiteId) {
        qs.set('siteId', String(overrideSiteId));
      } else if (siteFilter !== 'all') {
        qs.set('siteId', siteFilter);
      }
      if (departmentId !== null) {
        qs.set('departmentId', String(departmentId));
      }
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      if (debouncedSearch.trim()) qs.set('search', debouncedSearch.trim());

      const res = await apiFetch<{
        periodStart: string;
        periodEnd: string;
        summary: {
          totalAssignedInventory: number;
          zeroUsageCount: number;
          genuineZeroUsageCount: number;
          collectionGapCount: number;
          sitesWithGapsCount: number;
        };
        siteGaps: SiteCollectionGap[];
        items: ZeroUsageExtensionRow[];
        total: number;
        page: number;
      }>(`/api/v1/calls/exceptions?${qs}`);
      if (seq !== loadSeqRef.current) return;
      setZeroPeriod({ start: res.periodStart, end: res.periodEnd });
      setZeroSummary(res.summary);
      setZeroSiteGaps(res.siteGaps ?? []);
      setZeroRows(res.items);
      setZeroTotal(res.total);
      setZeroPage(res.page);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load zero usage inventory');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (viewMode === 'calls') {
      loadCalls(1);
    } else if (viewMode === 'unknown_extensions') {
      loadUnknownExtensions(1);
    } else {
      loadZeroUsage(1);
    }
  }, [
    viewMode,
    direction,
    destType,
    billingStatus,
    outcome,
    siteFilter,
    overrideSiteId,
    pbxId,
    employeeId,
    extensionNumber,
    departmentId,
    billingPeriodId,
    trunkKey,
    debouncedSearch,
    searchField,
    searchOp,
    startDate,
    endDate,
    minDur,
    minBaseCostPhp,
    maxBaseCostPhp,
    minSubtotalPhp,
    maxSubtotalPhp,
    minTotalWithTaxPhp,
    maxTotalWithTaxPhp,
    afterHoursOnly,
    sortBy,
    sortDir,
    unknownExceptionType,
    zeroSilenceFilter,
  ]);

  function handleClearScopeOnly() {
    setDepartmentId(null);
    setDepartmentName('');
    setBillingPeriodId(null);
    setPeriodLabel('');
    setOverrideSiteId(null);
    setExtensionScope(null);
    setTrunkKey('');
    setTrunkLabel('');
    setScopeLabel('');
    setDefaultDrawerTab(undefined);
    onClearInitialFilters?.();
  }

  function handleResetFilters() {
    setDirection('ALL');
    setDestType('ALL');
    setBillingStatus('ALL');
    setOutcome('ALL');
    setSearchField('any');
    setSearchOp('contains');
    setSearch('');
    setDebouncedSearch('');
    setStartDate('');
    setEndDate('');
    setMinDur('');
    setMinBaseCostPhp('');
    setMaxBaseCostPhp('');
    setMinSubtotalPhp('');
    setMaxSubtotalPhp('');
    setMinTotalWithTaxPhp('');
    setMaxTotalWithTaxPhp('');
    setDepartmentId(null);
    setDepartmentName('');
    setBillingPeriodId(null);
    setPeriodLabel('');
    setOverrideSiteId(null);
    setExtensionScope(null);
    setTrunkKey('');
    setTrunkLabel('');
    setScopeLabel('');
    setDefaultDrawerTab(undefined);
    setAfterHoursOnly(false);
    setUnknownExceptionType('ALL');
    setZeroSilenceFilter('ALL');
    onClearInitialFilters?.();
  }

  function handleSort(column: SortKey) {
    if (sortBy === column) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(column);
      setSortDir('desc');
    }
  }

  function escapeCsvCell(val: string | number): string {
    let s = String(val);
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    return `"${s.replace(/"/g, '""')}"`;
  }

  function buildExportRows() {
    const header = [
      'Timestamp',
      'Controller',
      'Employee',
      'Calling',
      'Called',
      'Destination',
      'Direction',
      'Category',
      'Outcome',
      'Billing',
      'Tariff Version',
      'Matched Rule',
      'Duration',
      'Carrier Cost PHP',
      'Subscriber Subtotal PHP',
      'VAT PHP',
      'Total With Tax PHP',
    ];
    const rows = calls.map((c) => [
      formatTimestamp(c.started_at),
      c.pbx_name,
      formatCallOwnerExtension(c),
      formatPartyWithEmployee(c.calling_party, c.calling_employee_name),
      formatPartyWithEmployee(c.called_party, c.called_employee_name),
      c.normalized_number || c.dialed_digits || '',
      c.direction,
      c.destination_type,
      c.outcome,
      c.billing_status,
      c.rate_version_name || '',
      c.matched_rule_name || '',
      formatDuration(c.total_duration_sec),
      (c.base_cost_centavos / 100).toFixed(2),
      (c.subscriber_charge_centavos / 100).toFixed(2),
      (c.tax_centavos / 100).toFixed(2),
      ((c.subscriber_charge_centavos + c.tax_centavos) / 100).toFixed(2),
    ]);
    return { header, rows };
  }

  function handleDownloadCsv() {
    const { header, rows } = buildExportRows();
    const csv = [header, ...rows].map((r) => r.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `smdr_calls_page_${page}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleCopyFormat(fmt: 'csv' | 'tsv' | 'json') {
    if (calls.length === 0) return;
    let payload = '';
    if (fmt === 'json') {
      payload = JSON.stringify(calls, null, 2);
    } else {
      const { header, rows } = buildExportRows();
      const sep = fmt === 'tsv' ? '\t' : ',';
      payload = [header, ...rows]
        .map((r) => r.map((cell) => (fmt === 'csv' ? escapeCsvCell(cell) : String(cell).replace(/\t/g, ' '))).join(sep))
        .join('\n');
    }
    try {
      await navigator.clipboard.writeText(payload);
      setCopyNotice(`Copied ${calls.length} rows as ${fmt.toUpperCase()} to clipboard.`);
      setTimeout(() => setCopyNotice(''), 2500);
    } catch {
      setCopyNotice('Clipboard write unavailable in this context.');
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / 25));
  const unknownTotalPages = Math.max(1, Math.ceil(unknownTotal / 25));
  const zeroTotalPages = Math.max(1, Math.ceil(zeroTotal / 25));

  const hasFinanceFilters =
    minBaseCostPhp !== '' ||
    maxBaseCostPhp !== '' ||
    minSubtotalPhp !== '' ||
    maxSubtotalPhp !== '' ||
    minTotalWithTaxPhp !== '' ||
    maxTotalWithTaxPhp !== '';

  const hasDrillScope =
    departmentId !== null || billingPeriodId !== null || overrideSiteId !== null || trunkKey !== '' ||
    pbxId !== undefined || employeeId !== undefined || extensionNumber !== undefined;

  const hasFilters =
    direction !== 'ALL' ||
    destType !== 'ALL' ||
    billingStatus !== 'ALL' ||
    outcome !== 'ALL' ||
    search.trim() !== '' ||
    startDate !== '' ||
    endDate !== '' ||
    minDur !== '' ||
    hasFinanceFilters ||
    hasDrillScope ||
    afterHoursOnly;

  function renderSortHeader(label: string, col: SortKey, alignRight = false) {
    const active = sortBy === col;
    return (
      <button
        type="button"
        onClick={() => handleSort(col)}
        className={`inline-flex items-center gap-1 font-medium hover:text-slate-900 dark:hover:text-slate-100 ${
          alignRight ? 'ml-auto' : ''
        }`}
      >
        <span>{label}</span>
        {active && (sortDir === 'desc' ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />)}
      </button>
    );
  }

  const allTotalWithTaxCentavos =
    directionSummary.ALL.subscriberChargeCentavos + directionSummary.ALL.taxCentavos;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Call Records</h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Correlated calls, extension directory exceptions, zero-usage inventory audit, and independent finance charge filtering.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="glass-seg" role="tablist" aria-label="Call Records views">
            {(
              [
                ['calls', 'All Calls'],
                ['unknown_extensions', 'Unknown Extensions'],
                ['zero_usage', 'Zero Usage'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={viewMode === id}
                onClick={() => setViewMode(id)}
                className="glass-seg-btn text-slate-700 dark:text-slate-300"
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              if (viewMode === 'calls') loadCalls(page);
              else if (viewMode === 'unknown_extensions') loadUnknownExtensions(unknownPage);
              else loadZeroUsage(zeroPage);
            }}
            disabled={loading}
            className="glass-btn-secondary p-2 shrink-0 disabled:opacity-60"
            title="Refresh active view"
            aria-label="Refresh active view"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {viewMode === 'calls' && (
            <button
              type="button"
              onClick={() => setExportOpen((o) => !o)}
              disabled={calls.length === 0}
              className="glass-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>
          )}
        </div>
      </div>

      {hasDrillScope && viewMode === 'calls' && (
        <div className="glass-notice px-4 py-2.5 text-xs rounded-[14px] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-slate-800 dark:text-slate-200">
            <span className="font-semibold">Drill-through scope:</span>
            {scopeLabel && <span>{scopeLabel}</span>}
            {departmentId !== null && (
              <span>
                Department:{' '}
                <strong>{departmentId === 'unassigned' ? 'Unassigned' : departmentName || `#${departmentId}`}</strong>
              </span>
            )}
            {billingPeriodId !== null && (
              <span>
                Period: <strong>{periodLabel || `#${billingPeriodId}`}</strong>
              </span>
            )}
            {trunkKey && (
              <span>
                Trunk: <strong>{trunkLabel || trunkKey}</strong>
              </span>
            )}
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
              · {total.toLocaleString()} calls · Carrier {formatPhp(directionSummary.ALL.baseCostCentavos)} · Subtotal{' '}
              {formatPhp(directionSummary.ALL.subscriberChargeCentavos)} · VAT{' '}
              {formatPhp(directionSummary.ALL.taxCentavos)} · Incl. VAT {formatPhp(allTotalWithTaxCentavos)}
            </span>
          </div>
          <button
            type="button"
            onClick={handleClearScopeOnly}
            className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium whitespace-nowrap"
          >
            <X className="w-3 h-3" />
            <span>Clear scope</span>
          </button>
        </div>
      )}

      {viewMode === 'calls' && exportOpen && (
        <div className="glass-panel p-3.5 flex flex-wrap items-center justify-between gap-3 ui-notice-enter">
          <div className="text-xs text-slate-700 dark:text-slate-300">
            Export {calls.length} visible row(s) on page {page}:
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopyFormat('csv')}
              className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleCopyFormat('tsv')}
              className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy Excel TSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleCopyFormat('json')}
              className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy JSON</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadCsv}
              className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download CSV</span>
            </button>
          </div>
        </div>
      )}

      {copyNotice && (
        <div className="glass-notice px-4 py-2 text-xs rounded-[14px] text-slate-900 dark:text-slate-100">
          {copyNotice}
        </div>
      )}

      {errorMsg && (
        <div className="px-4 py-2.5 text-xs rounded-[14px] border border-red-400/40 bg-red-500/15 backdrop-blur-sm text-red-900 dark:text-red-200">
          {errorMsg}
        </div>
      )}

      {viewMode === 'calls' && (
        <>
          {/* Inbound / Outbound / Internal Call Summary Cards */}
          {loading && !summaryLoaded ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {[1, 2, 3].map((n) => (
                <div key={n} className="glass-panel p-4 h-36 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {(
                [
                  {
                    key: 'INBOUND',
                    label: 'Inbound Calls',
                    icon: PhoneIncoming,
                    iconColor: 'text-sky-700 dark:text-sky-300',
                  },
                  {
                    key: 'OUTBOUND',
                    label: 'Outbound Calls',
                    icon: PhoneOutgoing,
                    iconColor: 'text-[var(--dashboard-accent)]',
                  },
                  {
                    key: 'INTERNAL',
                    label: 'Internal Calls',
                    icon: ArrowLeftRight,
                    iconColor: 'text-indigo-700 dark:text-indigo-300',
                  },
                ] as const
              ).map(({ key, label, icon: Icon, iconColor }) => {
                const bucket = directionSummary[key];
                const totalAll = directionSummary.ALL.count;
                const sharePct = totalAll > 0 ? ((bucket.count / totalAll) * 100).toFixed(1) : '0.0';
                const answerRate = bucket.count > 0 ? Math.round((bucket.answeredCount / bucket.count) * 100) : 0;
                const avgSec = bucket.count > 0 ? Math.round(bucket.durationSec / bucket.count) : 0;
                const missedCount = Math.max(0, bucket.count - bucket.answeredCount);
                const active = direction === key;

                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDirection((prev) => (prev === key ? 'ALL' : key))}
                    className={`glass-panel p-4 text-left transition-all cursor-pointer ${
                      active
                        ? 'ring-2 ring-[var(--dashboard-accent)]/70 bg-white/85 dark:bg-slate-900/70'
                        : 'hover:bg-white/75 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-7 h-7 rounded-lg bg-slate-900/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                          <Icon className={`w-3.5 h-3.5 ${iconColor}`} />
                        </span>
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">{label}</span>
                      </div>
                      <span className="text-[11px] font-medium tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {active ? `Filtered · ${sharePct}%` : `${sharePct}% of total`}
                      </span>
                    </div>

                    <div className="mt-2.5 flex items-baseline justify-between gap-2">
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100">
                          {bucket.count.toLocaleString()}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">calls</span>
                      </div>
                      <span className="text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300">
                        {bucket.answeredCount.toLocaleString()} answered ({answerRate}%)
                      </span>
                    </div>

                    <div className="mt-2.5 space-y-1" aria-hidden="true">
                      <div className="glass-track h-1.5 w-full flex">
                        <div
                          className="h-full rounded-l-full"
                          style={{
                            width: `${answerRate}%`,
                            background:
                              key === 'OUTBOUND'
                                ? 'var(--dashboard-accent)'
                                : key === 'INBOUND'
                                  ? '#0284c7'
                                  : '#4f46e5',
                          }}
                        />
                        {missedCount > 0 && bucket.count > 0 && (
                          <div
                            className="h-full bg-amber-500/75 rounded-r-full"
                            style={{ width: `${Math.max(0, 100 - answerRate)}%` }}
                          />
                        )}
                      </div>
                    </div>

                    <div className="mt-2.5 pt-2.5 border-t border-slate-200/60 dark:border-white/10 grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">Talk Time</div>
                        <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                          {formatDuration(bucket.durationSec)}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          Avg {formatDuration(avgSec)}
                        </div>
                      </div>
                      <div className="text-right">
                        {key === 'OUTBOUND' || bucket.subscriberChargeCentavos > 0 ? (
                          <>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Incl. VAT / Subtotal</div>
                            <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                              {formatPhp(bucket.subscriberChargeCentavos + bucket.taxCentavos)}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              Base {formatPhp(bucket.baseCostCentavos)} · Sub {formatPhp(bucket.subscriberChargeCentavos)}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">Unanswered / Other</div>
                            <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                              {missedCount.toLocaleString()}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">No PSTN toll charge</div>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Filter Bar */}
          <div className="glass-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={searchField}
                onChange={(e) => setSearchField(e.target.value as NonNullable<CallFilterPreset['searchField']>)}
                aria-label="Search field"
                className="glass-input px-2.5 py-1.5 text-xs"
              >
                <option value="any">Field: Any</option>
                <option value="ext">Extension</option>
                <option value="party">Dialed / Party</option>
                <option value="emp">Employee</option>
                <option value="acct">Account Code</option>
                <option value="cid">Call ID</option>
              </select>

              <select
                value={searchOp}
                onChange={(e) => setSearchOp(e.target.value as NonNullable<CallFilterPreset['searchOp']>)}
                aria-label="Search match operator"
                className="glass-input px-2.5 py-1.5 text-xs"
              >
                <option value="contains">Contains</option>
                <option value="starts">Starts with</option>
                <option value="ends">Ends with</option>
                <option value="exact">Exact</option>
              </select>

              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (debouncedSearch !== search) {
                        setDebouncedSearch(search);
                      } else {
                        loadCalls(1);
                      }
                    }
                  }}
                  placeholder="Filter calls by extension, party, employee, or Call ID..."
                  className="glass-input w-full pl-9 pr-8 py-1.5 text-xs"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="glass-seg">
                {(
                  [
                    ['ALL', 'All', directionCounts.ALL],
                    ['OUTBOUND', 'Outbound', directionCounts.OUTBOUND],
                    ['INBOUND', 'Inbound', directionCounts.INBOUND],
                    ['INTERNAL', 'Internal', directionCounts.INTERNAL],
                  ] as const
                ).map(([d, label, count]) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={direction === d}
                    onClick={() => setDirection(d)}
                    className="glass-seg-btn text-slate-700 dark:text-slate-300"
                  >
                    {label} <span className="opacity-65 ml-1 tabular-nums">{count}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={destType}
                onChange={(e) => setDestType(e.target.value)}
                aria-label="Destination category"
                className="glass-input px-2.5 py-1.5 text-xs"
              >
                <option value="ALL">All Categories</option>
                <option value="LOCAL">Local</option>
                <option value="NDD">NDD</option>
                <option value="MOBILE">Mobile</option>
                <option value="IDD">IDD</option>
                <option value="TOLL_FREE">Toll-Free</option>
                <option value="PRIVATE_NETWORK">Internal / Tie</option>
                <option value="INVALID">Invalid</option>
              </select>

              <select
                value={outcome}
                onChange={(e) => setOutcome(e.target.value)}
                aria-label="Call outcome"
                className="glass-input px-2.5 py-1.5 text-xs"
              >
                <option value="ALL">All Outcomes</option>
                <option value="ANSWERED">Answered</option>
                <option value="NOT_ANSWERED">All Unanswered / Failed</option>
                <option value="UNANSWERED">Unanswered</option>
                <option value="BUSY">Busy</option>
                <option value="FAILED">Failed</option>
                <option value="TOLL_DENIED">Toll Denied</option>
                <option value="DND">DND</option>
              </select>

              <select
                value={billingStatus}
                onChange={(e) => setBillingStatus(e.target.value)}
                aria-label="Billing state"
                className="glass-input px-2.5 py-1.5 text-xs"
              >
                <option value="ALL">All Billing States</option>
                <option value="RATED">Rated</option>
                <option value="FREE">Free</option>
                <option value="UNRATED">Unrated</option>
              </select>

              <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                <span>From</span>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="glass-input px-2 py-1 text-xs font-mono"
                />
                <span>To</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="glass-input px-2 py-1 text-xs font-mono"
                />
              </div>

              <input
                type="number"
                min={0}
                value={minDur}
                onChange={(e) => setMinDur(e.target.value)}
                placeholder="Min sec"
                aria-label="Minimum duration seconds"
                className="glass-input w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums"
              />

              {afterHoursOnly && (
                <button
                  type="button"
                  onClick={() => setAfterHoursOnly(false)}
                  className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-[11px] whitespace-nowrap"
                  title="Clear outside-business-hours filter"
                >
                  <span>After hours</span>
                  <X className="w-3 h-3" />
                </button>
              )}

              {hasFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="glass-btn-secondary px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ml-auto"
                >
                  Reset All
                </button>
              )}
            </div>

            {/* Independent Finance Amount Filters */}
            <div className="pt-2.5 border-t border-slate-200/60 dark:border-white/10 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap w-28 shrink-0">
                  Carrier Cost (₱)
                </span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={minBaseCostPhp}
                  onChange={(e) => setMinBaseCostPhp(e.target.value)}
                  placeholder="Min"
                  aria-label="Min carrier cost PHP"
                  className="glass-input w-full min-w-0 px-2 py-1 text-xs font-mono tabular-nums"
                />
                <span className="text-slate-400">–</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={maxBaseCostPhp}
                  onChange={(e) => setMaxBaseCostPhp(e.target.value)}
                  placeholder="Max"
                  aria-label="Max carrier cost PHP"
                  className="glass-input w-full min-w-0 px-2 py-1 text-xs font-mono tabular-nums"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap w-32 shrink-0">
                  Subscriber Sub. (₱)
                </span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={minSubtotalPhp}
                  onChange={(e) => setMinSubtotalPhp(e.target.value)}
                  placeholder="Min"
                  aria-label="Min subscriber subtotal PHP"
                  className="glass-input w-full min-w-0 px-2 py-1 text-xs font-mono tabular-nums"
                />
                <span className="text-slate-400">–</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={maxSubtotalPhp}
                  onChange={(e) => setMaxSubtotalPhp(e.target.value)}
                  placeholder="Max"
                  aria-label="Max subscriber subtotal PHP"
                  className="glass-input w-full min-w-0 px-2 py-1 text-xs font-mono tabular-nums"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap w-28 shrink-0">
                  Total incl. Tax (₱)
                </span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={minTotalWithTaxPhp}
                  onChange={(e) => setMinTotalWithTaxPhp(e.target.value)}
                  placeholder="Min"
                  aria-label="Min total with tax PHP"
                  className="glass-input w-full min-w-0 px-2 py-1 text-xs font-mono tabular-nums"
                />
                <span className="text-slate-400">–</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={maxTotalWithTaxPhp}
                  onChange={(e) => setMaxTotalWithTaxPhp(e.target.value)}
                  placeholder="Max"
                  aria-label="Max total with tax PHP"
                  className="glass-input w-full min-w-0 px-2 py-1 text-xs font-mono tabular-nums"
                />
              </div>
            </div>
          </div>

          {/* High-Density Data Table */}
          <div className="glass-panel overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="text-left px-4 py-2.5">{renderSortHeader('Started', 'started_at')}</th>
                    <th className="text-left px-4 py-2.5 font-medium">Controller / Owner</th>
                    <th className="text-left px-4 py-2.5 font-medium">Calling → Called</th>
                    <th className="text-left px-4 py-2.5 font-medium">Destination</th>
                    <th className="text-left px-4 py-2.5 font-medium">Tariff / Rule</th>
                    <th className="text-right px-4 py-2.5">{renderSortHeader('Duration', 'duration', true)}</th>
                    <th className="text-right px-4 py-2.5">{renderSortHeader('Carrier Cost', 'base_cost', true)}</th>
                    <th className="text-right px-4 py-2.5">{renderSortHeader('Subtotal', 'charge', true)}</th>
                    <th className="text-right px-4 py-2.5">{renderSortHeader('Total incl. VAT', 'total_with_tax', true)}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                  {loading && calls.length === 0 ? (
                    [1, 2, 3, 4, 5].map((n) => (
                      <tr key={n}>
                        <td colSpan={9} className="px-4 py-3">
                          <div className="h-5 rounded-lg bg-slate-200/60 dark:bg-white/10 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : calls.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        <div>No call records matched your active filters.</div>
                        {hasFilters && (
                          <button
                            type="button"
                            onClick={handleResetFilters}
                            className="mt-2 text-[var(--dashboard-accent)] font-medium hover:underline"
                          >
                            Clear active filters
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    calls.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => setSelectedCallId(c.id)}
                        className="hover:bg-white/45 dark:hover:bg-white/5 cursor-pointer transition-colors"
                      >
                        <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {formatTimestamp(c.started_at)}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{c.pbx_name}</div>
                          <div className="text-slate-600 dark:text-slate-400">
                            <span className={c.employee_name ? 'font-medium text-slate-800 dark:text-slate-200' : 'font-mono'}>
                              {formatCallOwnerExtension(c)}
                            </span>
                            {c.department_name ? ` · ${c.department_name}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono">
                          <div>
                            {formatPartyWithEmployee(c.calling_party, c.calling_employee_name)} →{' '}
                            {formatPartyWithEmployee(c.called_party, c.called_employee_name)}
                          </div>
                          <div className="text-slate-600 dark:text-slate-400">
                            {c.leg_count > 1 ? `${c.leg_count} legs · Transfer` : c.call_identifier || 'Single leg'}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono">
                          <div>{c.normalized_number || c.dialed_digits || '—'}</div>
                          <div className="text-slate-600 dark:text-slate-400">
                            {c.trunk_group_name || c.trunk_identifier || 'Internal'} · {c.direction} / {c.destination_type}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-800 dark:text-slate-200">
                            {c.matched_rule_name || c.billing_status}
                          </div>
                          <div
                            className={
                              c.billing_status === 'UNRATED'
                                ? 'text-amber-700 dark:text-amber-400'
                                : c.outcome !== 'ANSWERED'
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-slate-600 dark:text-slate-400'
                            }
                          >
                            {c.rate_version_name || '—'} · {c.outcome}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatDuration(c.total_duration_sec)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {formatPhp(c.base_cost_centavos)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {formatPhp(c.subscriber_charge_centavos)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {formatPhp(c.subscriber_charge_centavos + c.tax_centavos)}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            VAT {formatPhp(c.tax_centavos)}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-200/60 dark:border-white/10 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span className="tabular-nums">
                Showing {calls.length} of {total.toLocaleString()} logical calls · Page {page} of {totalPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={page <= 1}
                  onClick={() => loadCalls(page - 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Previous page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  disabled={page >= totalPages}
                  onClick={() => loadCalls(page + 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {viewMode === 'unknown_extensions' && (
        <div className="space-y-4">
          {/* Unknown Extensions Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="glass-panel p-4">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <UserX className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Exception Calls</span>
              </div>
              <div className="text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100 mt-1.5">
                {unknownSummary.totalCalls.toLocaleString()}
              </div>
            </div>
            <div className="glass-panel p-4">
              <div className="text-xs text-slate-600 dark:text-slate-400">Missing from Directory</div>
              <div className="text-2xl font-bold font-display tabular-nums text-rose-700 dark:text-rose-300 mt-1.5">
                {unknownSummary.missingDirectoryCalls.toLocaleString()}
              </div>
            </div>
            <div className="glass-panel p-4">
              <div className="text-xs text-slate-600 dark:text-slate-400">Unassigned on Call Date</div>
              <div className="text-2xl font-bold font-display tabular-nums text-amber-700 dark:text-amber-300 mt-1.5">
                {unknownSummary.unassignedOnDateCalls.toLocaleString()}
              </div>
            </div>
            <div className="glass-panel p-4">
              <div className="text-xs text-slate-600 dark:text-slate-400">Distinct Extensions</div>
              <div className="text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100 mt-1.5">
                {unknownSummary.distinctExtensions.toLocaleString()}
              </div>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="glass-panel p-4 flex flex-wrap items-center gap-2.5 text-xs">
            <div className="glass-seg" role="group" aria-label="Unknown extension filter">
              {(
                [
                  ['ALL', 'All Exceptions'],
                  ['missing_directory', 'Missing Directory'],
                  ['unassigned_on_date', 'Unassigned on Date'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={unknownExceptionType === id}
                  onClick={() => setUnknownExceptionType(id)}
                  className="glass-seg-btn text-slate-700 dark:text-slate-300"
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by extension, dialed party, or PBX..."
                className="glass-input w-full pl-9 pr-8 py-1.5 text-xs"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>From</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
              <span>To</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
            </div>

            {hasFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="glass-btn-secondary px-3 py-1.5 text-xs font-medium whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>

          {/* Extension Rollup Table */}
          {unknownByExtension.length > 0 && (
            <div className="glass-panel overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200/60 dark:border-white/10 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Unattributed Extensions Summary
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {unknownByExtension.length} extension groups · Click row to filter calls
                </span>
              </div>
              <div className="overflow-x-auto max-h-60">
                <table className="w-full text-xs">
                  <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400 sticky top-0">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Extension</th>
                      <th className="text-left px-4 py-2 font-medium">Site / PBX</th>
                      <th className="text-left px-4 py-2 font-medium">Exception Reason</th>
                      <th className="text-right px-4 py-2 font-medium">Calls</th>
                      <th className="text-right px-4 py-2 font-medium">Talk Time</th>
                      <th className="text-right px-4 py-2 font-medium">Charge</th>
                      <th className="text-right px-4 py-2 font-medium">Last Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                    {unknownByExtension.map((grp) => (
                      <tr
                        key={`${grp.pbxId}-${grp.extensionNumber}-${grp.exceptionCode}`}
                        onClick={() => setSearch(grp.extensionNumber)}
                        className="hover:bg-white/45 dark:hover:bg-white/5 cursor-pointer transition-colors"
                      >
                        <td className="px-4 py-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {grp.extensionNumber}
                          {grp.directoryLabel ? (
                            <span className="font-sans font-normal text-slate-500 dark:text-slate-400 ml-1.5">
                              ({grp.directoryLabel})
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-2 text-slate-700 dark:text-slate-300">
                          {grp.siteName} · {grp.pbxName}
                        </td>
                        <td
                          className={`px-4 py-2 font-medium ${
                            grp.exceptionCode === 'missing_directory'
                              ? 'text-rose-700 dark:text-rose-300'
                              : 'text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {grp.exceptionReason}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums">
                          {grp.callCount.toLocaleString()}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums">
                          {formatDuration(grp.totalDurationSec)}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums">
                          {formatPhp(grp.subscriberChargeCentavos)}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatTimestamp(grp.lastSeenAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Matching Calls Table */}
          <div className="glass-panel overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200/60 dark:border-white/10 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Calls from Unknown or Unassigned Extensions
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Click any call to inspect SMDR & rating trace
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">Started</th>
                    <th className="text-left px-4 py-2.5 font-medium">Extension</th>
                    <th className="text-left px-4 py-2.5 font-medium">Exception Reason</th>
                    <th className="text-left px-4 py-2.5 font-medium">Site / PBX</th>
                    <th className="text-left px-4 py-2.5 font-medium">Calling → Called</th>
                    <th className="text-right px-4 py-2.5 font-medium">Duration</th>
                    <th className="text-right px-4 py-2.5 font-medium">Incl. VAT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                  {loading && unknownCalls.length === 0 ? (
                    [1, 2, 3].map((n) => (
                      <tr key={n}>
                        <td colSpan={7} className="px-4 py-3">
                          <div className="h-5 rounded-lg bg-slate-200/60 dark:bg-white/10 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : unknownCalls.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        All calls in the active scope belong to extensions present in the directory with an active assignment on the call date.
                      </td>
                    </tr>
                  ) : (
                    unknownCalls.map((c) => (
                      <tr
                        key={`${c.id}-${c.resolved_extension}`}
                        onClick={() => setSelectedCallId(c.id)}
                        className="hover:bg-white/45 dark:hover:bg-white/5 cursor-pointer transition-colors"
                      >
                        <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                          {formatTimestamp(c.started_at)}
                        </td>
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {c.resolved_extension}
                          {c.directory_label && (
                            <div className="font-sans font-normal text-[11px] text-slate-500 dark:text-slate-400">
                              Dir label: {c.directory_label}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <div
                            className={`font-medium ${
                              c.exception_code === 'missing_directory'
                                ? 'text-rose-700 dark:text-rose-300'
                                : 'text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {c.exception_reason}
                          </div>
                          {c.nearest_assignment && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              Other window: {c.nearest_assignment}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                          <div>{c.site_name}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{c.pbx_name}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono">
                          <div>
                            {c.calling_party} → {c.called_party}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {c.direction} · {c.destination_type}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatDuration(c.total_duration_sec)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">
                          {formatPhp(c.subscriber_charge_centavos + c.tax_centavos)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="px-4 py-3 border-t border-slate-200/60 dark:border-white/10 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span className="tabular-nums">
                Showing {unknownCalls.length} of {unknownTotal.toLocaleString()} exception calls · Page {unknownPage} of {unknownTotalPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={unknownPage <= 1}
                  onClick={() => loadUnknownExtensions(unknownPage - 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Previous exception page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  disabled={unknownPage >= unknownTotalPages}
                  onClick={() => loadUnknownExtensions(unknownPage + 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Next exception page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {viewMode === 'zero_usage' && (
        <div className="space-y-4">
          {/* Zero Usage Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
            <div className="glass-panel p-4">
              <div className="text-xs text-slate-600 dark:text-slate-400">Assigned Inventory</div>
              <div className="text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100 mt-1.5">
                {zeroSummary.totalAssignedInventory.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {zeroPeriod.start && zeroPeriod.end ? `${zeroPeriod.start} to ${zeroPeriod.end}` : 'Active period'}
              </div>
            </div>
            <div className="glass-panel p-4">
              <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                <PhoneOff className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                <span>Zero-Usage Total</span>
              </div>
              <div className="text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100 mt-1.5">
                {zeroSummary.zeroUsageCount.toLocaleString()}
              </div>
            </div>
            <div className="glass-panel p-4">
              <div className="text-xs text-slate-600 dark:text-slate-400">Genuine Zero Usage</div>
              <div className="text-2xl font-bold font-display tabular-nums text-emerald-700 dark:text-emerald-400 mt-1.5">
                {zeroSummary.genuineZeroUsageCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Site collector active</div>
            </div>
            <div className="glass-panel p-4">
              <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Collection Gap Silence</span>
              </div>
              <div className="text-2xl font-bold font-display tabular-nums text-amber-700 dark:text-amber-300 mt-1.5">
                {zeroSummary.collectionGapCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Verify site ingestion</div>
            </div>
            <div className="glass-panel p-4">
              <div className="text-xs text-slate-600 dark:text-slate-400">Sites Flagged</div>
              <div
                className={`text-2xl font-bold font-display tabular-nums mt-1.5 ${
                  zeroSummary.sitesWithGapsCount > 0
                    ? 'text-rose-700 dark:text-rose-300'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {zeroSummary.sitesWithGapsCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                of {zeroSiteGaps.length} sites in scope
              </div>
            </div>
          </div>

          {/* Site Collection Gap Audit Strip */}
          {zeroSiteGaps.length > 0 && (
            <div className="glass-panel overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200/60 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Site Collection Health & Gap Flags
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Distinguishes true zero extension activity from PBX collector outages, disabled collection, or zero site-wide ingestion.
                  </p>
                </div>
              </div>
              <div className="divide-y divide-slate-200/50 dark:divide-white/10 text-xs">
                {zeroSiteGaps.map((sg) => (
                  <div key={sg.siteId} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {sg.siteName}{' '}
                        <span className="font-mono font-normal text-slate-500 dark:text-slate-400">
                          ({sg.siteCode})
                        </span>
                      </div>
                      <div className="text-slate-600 dark:text-slate-400 tabular-nums mt-0.5">
                        {sg.callsInPeriod.toLocaleString()} calls captured in period · {sg.connectedPbxCount}/{sg.pbxCount} PBX connected
                        {sg.lastRecordAt ? ` · Last record ${formatTimestamp(sg.lastRecordAt)}` : ' · No records received'}
                      </div>
                    </div>
                    <div className="text-right">
                      {sg.hasCollectionGap ? (
                        <div className="text-amber-700 dark:text-amber-300 font-medium">
                          Collection Gap Flagged: {sg.gapReasons.join(' · ')}
                        </div>
                      ) : (
                        <div className="text-emerald-700 dark:text-emerald-400 font-medium">
                          Healthy collection · Silence reflects genuine zero usage
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filter Bar */}
          <div className="glass-panel p-4 flex flex-wrap items-center gap-2.5 text-xs">
            <div className="glass-seg" role="group" aria-label="Silence classification filter">
              {(
                [
                  ['ALL', 'All Zero Usage'],
                  ['genuine', 'Genuine Zero Usage'],
                  ['gap', 'Collection Gap Only'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={zeroSilenceFilter === id}
                  onClick={() => setZeroSilenceFilter(id)}
                  className="glass-seg-btn text-slate-700 dark:text-slate-300"
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by extension, employee, department, or site..."
                className="glass-input w-full pl-9 pr-8 py-1.5 text-xs"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>From</span>
              <input
                type="date"
                value={startDate || zeroPeriod.start}
                onChange={(e) => {
                  const nextStart = e.target.value;
                  setStartDate(nextStart);
                  if (nextStart && !endDate && zeroPeriod.end) setEndDate(zeroPeriod.end);
                }}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
              <span>To</span>
              <input
                type="date"
                value={endDate || zeroPeriod.end}
                onChange={(e) => {
                  const nextEnd = e.target.value;
                  setEndDate(nextEnd);
                  if (nextEnd && !startDate && zeroPeriod.start) setStartDate(zeroPeriod.start);
                }}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
            </div>

            {(hasFilters || zeroSilenceFilter !== 'ALL') && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="glass-btn-secondary px-3 py-1.5 text-xs font-medium whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>

          {/* Assigned Inventory Zero Usage Table */}
          <div className="glass-panel overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">Extension</th>
                    <th className="text-left px-4 py-2.5 font-medium">Assigned Employee</th>
                    <th className="text-left px-4 py-2.5 font-medium">Department</th>
                    <th className="text-left px-4 py-2.5 font-medium">Site / PBX</th>
                    <th className="text-left px-4 py-2.5 font-medium">Assignment Window</th>
                    <th className="text-left px-4 py-2.5 font-medium">Last Call Ever</th>
                    <th className="text-left px-4 py-2.5 font-medium">Diagnosis</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                  {loading && zeroRows.length === 0 ? (
                    [1, 2, 3].map((n) => (
                      <tr key={n}>
                        <td colSpan={7} className="px-4 py-3">
                          <div className="h-5 rounded-lg bg-slate-200/60 dark:bg-white/10 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : zeroRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        Every extension in the active assigned inventory recorded at least one call during {zeroPeriod.start} to {zeroPeriod.end}.
                      </td>
                    </tr>
                  ) : (
                    zeroRows.map((row) => (
                      <tr key={row.extensionId} className="hover:bg-white/45 dark:hover:bg-white/5">
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {row.extensionNumber}
                          {row.extensionLabel && (
                            <div className="font-sans font-normal text-[11px] text-slate-500 dark:text-slate-400">
                              {row.extensionLabel}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{row.employeeName}</div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {row.employeeCode}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">{row.departmentName}</td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                          <div>{row.siteName}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{row.pbxName}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {row.effectiveFrom} → {row.effectiveTo || 'Present'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {row.lastCallAt ? formatTimestamp(row.lastCallAt) : 'Never'}
                        </td>
                        <td className="px-4 py-2.5">
                          {row.hasCollectionGap ? (
                            <div>
                              <div className="font-semibold text-amber-700 dark:text-amber-300">
                                Collection Gap Flagged
                              </div>
                              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                                {row.collectionGapReasons.join(' · ')}
                              </div>
                            </div>
                          ) : (
                            <div>
                              <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                                Genuine Zero Usage
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                Site stream healthy
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="px-4 py-3 border-t border-slate-200/60 dark:border-white/10 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span className="tabular-nums">
                Showing {zeroRows.length} of {zeroTotal.toLocaleString()} zero-usage extensions · Page {zeroPage} of {zeroTotalPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={zeroPage <= 1}
                  onClick={() => loadZeroUsage(zeroPage - 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Previous zero usage page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  disabled={zeroPage >= zeroTotalPages}
                  onClick={() => loadZeroUsage(zeroPage + 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Next zero usage page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <CallDetailDrawer
        callId={selectedCallId}
        initialTab={defaultDrawerTab}
        onClose={() => setSelectedCallId(null)}
      />
    </div>
  );
}
